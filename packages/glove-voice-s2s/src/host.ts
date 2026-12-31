// ─────────────────────────────────────────────────────────────────────────────
// S2SHost — what a continuous provider leaves to the host.
//
// GPT-Live has no turns. It never says that its speech has been played, that
// the caller has finished a sentence, or that an interruption is over, and it
// says so in its `capabilities`. A host that ignores this gets a call that
// looks fine until the first barge-in: the adapter drops all output until
// somebody calls `resumeOutput()`, no pause is ever reported, and the
// transcript holds fragments but nothing anybody said.
//
// This layer supplies the missing half, for a host that has nothing better:
//
//   - A PLAYBACK CLOCK. PCM plays in real time, so its length says when it has
//     been heard. That drives `agent_speech_started` / `agent_speech_stopped`.
//   - RECOVERY. After an interruption, output resumes once the sentence that
//     was cut off has stopped arriving.
//   - WHOLE UTTERANCES. Fragments are joined into a final `user_transcript`
//     and `agent_transcript_done`.
//   - A STREAM WITHOUT HOLES. When the microphone stops (mute, a page in the
//     background), silence goes out in its place.
//
// It emits on the adapter itself, so everything that listens to an adapter
// (RealtimeAgent, a room, an avatar) works with a continuous provider as it
// does with a turn-based one. It does nothing for what an adapter reports
// itself.
//
// The clock is an estimate. A host that knows its real playback state should
// call `notifyPlaybackState()` and `resumeOutput()` itself and leave this off.
// ─────────────────────────────────────────────────────────────────────────────

import type { S2SAdapter, S2SAudioFormat, S2SEvents, S2STranscriptFragment } from "./types";

export interface S2SHostOptions {
  /** Quiet after the agent's last sound before it counts as a pause. Default 700 ms. */
  pauseMs?: number;
  /** How long without a word ends an utterance. Default 1000 ms. */
  utteranceGapMs?: number;
  /** After an interruption, how long the cut-off speech must have stopped before output resumes. Default 400 ms. */
  resumeAfterMs?: number;
  /** Resume output at the latest this long after an interruption. Default 5000 ms. */
  resumeWithinMs?: number;
  /**
   * Send silence once the microphone has been quiet on the wire this long, to
   * adapters that need an unbroken stream (`capabilities.audioInput:
   * "continuous"`). `false` never does. Default 500 ms.
   */
  silenceAfterMs?: number | false;
}

/** How often the clock is read. */
const TICK_MS = 50;
/** Silence goes out in frames of this length, at the pace of real time. */
const SILENCE_FRAME_MS = 100;
/** After a stall, the most silence sent at once. */
const MAX_SILENCE_BURST_MS = 500;
/** Once the agent answers, the caller's last words may still be on their way. */
const ANSWERED_MS = 400;
/** Below this peak (about -42 dBFS) a chunk is a pause, not speech. */
const AUDIBLE_PEAK = 256;

interface Utterance {
  text: string;
  /** When it is over, unless more of it arrives. */
  due: number;
  /** The agent has begun to speak since its last word. */
  answered?: boolean;
}

function audible(pcm: Int16Array): boolean {
  for (let i = 0; i < pcm.length; i++) {
    if (pcm[i] >= AUDIBLE_PEAK || pcm[i] <= -AUDIBLE_PEAK) return true;
  }
  return false;
}

export class S2SHost {
  private readonly pauseMs: number;
  private readonly utteranceGapMs: number;
  private readonly resumeAfterMs: number;
  private readonly resumeWithinMs: number;
  private readonly silenceAfterMs: number | false;
  private readonly playback: boolean;
  private readonly utterances: boolean;

  private bound: Array<[keyof S2SEvents, (...args: never[]) => void]> = [];
  private timer: ReturnType<typeof setInterval> | undefined;

  /** When everything received so far will have been played. */
  private playedAt = 0;
  /** When the last audible part of it will have been played. */
  private spokenAt = 0;
  private speaking = false;

  /** An interruption that output hasn't resumed from. */
  private cut: { at: number; quietFrom: number } | undefined;
  private resuming = false;

  private user: Utterance | undefined;
  /** `order` tells whether it began before the caller last spoke. */
  private agent: (Utterance & { order: number }) | undefined;
  private begun = 0;
  /** When the caller last began to speak, in the same count. */
  private callerBegan = 0;

  /** When the microphone audio sent so far runs out. */
  private heardUntil: number | undefined;
  private filling = false;
  private draining = false;
  private silence: Int16Array | undefined;

  constructor(
    private readonly adapter: S2SAdapter,
    options: S2SHostOptions = {},
  ) {
    this.pauseMs = options.pauseMs ?? 700;
    this.utteranceGapMs = options.utteranceGapMs ?? 1_000;
    this.resumeAfterMs = options.resumeAfterMs ?? 400;
    this.resumeWithinMs = options.resumeWithinMs ?? 5_000;
    this.silenceAfterMs =
      adapter.mode === "transport" && adapter.capabilities?.audioInput === "continuous"
        ? (options.silenceAfterMs ?? 500)
        : false;
    this.playback = adapter.capabilities?.speechLifecycle === "host";
    this.utterances = adapter.capabilities?.transcripts === "continuous";
  }

  /** True while output is being resumed: the `interrupted` this emits is not a new interruption. */
  get isResuming(): boolean {
    return this.resuming;
  }

  /** Start listening. Call it before `connect()`, so nothing said at once is missed. */
  start(): void {
    if (this.timer) return;
    if (!this.playback && !this.utterances && this.silenceAfterMs === false) return;
    if (this.playback) {
      this.listen("audio", (pcm, format) => this.onAudio(pcm, format));
      this.listen("audio_muted", (pcm, format) => this.onMuted(pcm, format));
    }
    if (this.utterances) this.listen("transcript", (fragment) => this.onFragment(fragment));
    this.listen("interrupted", () => this.onInterrupted());
    this.listen("disconnected", () => {
      this.finishBoth();
      this.setSpeaking(false);
      this.reset();
    });
    this.timer = setInterval(() => this.tick(), TICK_MS);
    // A call is kept open by its room, never by this clock.
    (this.timer as { unref?: () => void }).unref?.();
  }

  /**
   * The session is closing: from now on only report what was said, which can
   * still be arriving. Call `stop()` when it has closed.
   */
  drain(): void {
    this.draining = true;
    this.speaking = false;
    this.bound = this.bound.filter(([event, fn]) => {
      if (event === "transcript" || event === "disconnected") return true;
      this.adapter.off(event, fn as never);
      return false;
    });
  }

  /** Report what was being said, and stop. */
  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.draining = false;
    this.reset();
    for (const [event, fn] of this.bound.splice(0)) this.adapter.off(event, fn as never);
  }

  /**
   * Take what the caller is saying for finished, instead of after a silence:
   * somebody is about to act on it. A line of the agent's that they spoke
   * into, such as the question they answered, is told too, and first.
   */
  finishCaller(): void {
    if (this.agent && this.agent.order < this.callerBegan) this.finishAgent();
    this.finishUser();
  }

  /** Note microphone audio on its way to the adapter. */
  heard(pcm: Int16Array): void {
    this.filling = false;
    const now = Date.now();
    this.heardUntil = Math.max(now, this.heardUntil ?? 0) + (pcm.length / this.adapter.inputFormat.sampleRate) * 1000;
  }

  private listen<E extends keyof S2SEvents>(event: E, fn: (...args: S2SEvents[E]) => void): void {
    this.adapter.on(event, fn as never);
    this.bound.push([event, fn as (...args: never[]) => void]);
  }

  private tick(): void {
    const now = Date.now();
    if (this.cut && !this.draining && (now >= this.cut.quietFrom + this.resumeAfterMs || now >= this.cut.at + this.resumeWithinMs)) {
      this.resume();
    }
    if (this.user && now >= this.user.due) this.finishUser();
    if (this.speaking && now >= this.spokenAt + this.pauseMs) {
      // The line before the pause: whoever acts on the pause sees it said.
      this.finishAgent();
      this.setSpeaking(false);
    } else if (this.agent && !this.speaking && now >= this.agent.due) {
      this.finishAgent();
    }
    if (!this.draining) this.fillSilence(now);
  }

  // ── playback ───────────────────────────────────────────────────────────────

  private onAudio(pcm: Int16Array, format: S2SAudioFormat): void {
    // Output is flowing, whoever resumed it.
    this.cut = undefined;
    this.playedAt = Math.max(Date.now(), this.playedAt) + (pcm.length / format.sampleRate) * 1000;
    if (!audible(pcm)) return;
    this.spokenAt = this.playedAt;
    this.agentSpeaks();
    this.setSpeaking(true);
  }

  private setSpeaking(speaking: boolean): void {
    if (this.speaking === speaking) return;
    this.speaking = speaking;
    if (this.adapter.notifyPlaybackState) this.adapter.notifyPlaybackState(speaking);
    else this.adapter.emit(speaking ? "agent_speech_started" : "agent_speech_stopped");
  }

  private onInterrupted(): void {
    if (this.resuming) return;
    this.finishAgent();
    // The host's queue is flushed, so nothing more of it will be heard. An
    // adapter that is told about playback reports the end itself, after this
    // event; for the rest the next tick does.
    this.playedAt = 0;
    this.spokenAt = 0;
    if (this.adapter.notifyPlaybackState) this.speaking = false;
    if (this.playback && this.adapter.resumeOutput) {
      const now = Date.now();
      this.cut = { at: now, quietFrom: now };
    }
  }

  /** The sentence that was cut off is still arriving. */
  private onMuted(pcm: Int16Array, format: S2SAudioFormat): void {
    if (this.cut && audible(pcm)) this.cut.quietFrom = Date.now() + (pcm.length / format.sampleRate) * 1000;
  }

  private resume(): void {
    this.cut = undefined;
    this.resuming = true;
    try {
      this.adapter.resumeOutput?.();
    } finally {
      this.resuming = false;
    }
  }

  // ── utterances ─────────────────────────────────────────────────────────────

  private onFragment({ role, delta }: S2STranscriptFragment): void {
    const due = Date.now() + this.utteranceGapMs;
    if (role === "user") {
      if (!this.user) {
        this.user = { text: "", due };
        this.callerBegan = ++this.begun;
        if (this.playback) this.adapter.emit("user_speech_started");
      }
      this.user.text += delta;
      this.user.due = due;
      this.user.answered = false;
      return;
    }
    // Nobody hears what is said while output is muted.
    if (this.cut) return;
    this.agentSpeaks();
    this.agent ??= { text: "", order: ++this.begun, due };
    this.agent.text += delta;
    this.agent.due = due;
  }

  /**
   * The agent begins to speak: most likely an answer, so the caller has
   * finished. A caller who hasn't (the agent only said "mm-hm") goes on, and
   * their next word puts the end off again.
   */
  private agentSpeaks(): void {
    if (this.user && !this.agent && !this.speaking) {
      this.user.due = Math.min(this.user.due, Date.now() + ANSWERED_MS);
      this.user.answered = true;
    }
  }

  private finishUser(): void {
    const text = this.user?.text.trim();
    if (!this.user) return;
    this.user = undefined;
    if (text) this.adapter.emit("user_transcript", text, true);
    if (this.playback) this.adapter.emit("user_speech_stopped");
  }

  private finishAgent(): void {
    // The question goes before its answer.
    if (this.user?.answered) this.finishUser();
    const text = this.agent?.text.trim();
    this.agent = undefined;
    if (text) this.adapter.emit("agent_transcript_done", text);
  }

  /** Nothing more will be said, by either: tell it in the order it was begun. */
  private finishBoth(): void {
    this.finishCaller();
    this.finishAgent();
  }

  // ── silence ────────────────────────────────────────────────────────────────

  private fillSilence(now: number): void {
    if (this.silenceAfterMs === false || !this.adapter.isConnected) return;
    this.heardUntil ??= now;
    if (!this.filling) {
      if (now < this.heardUntil + this.silenceAfterMs) return;
      this.filling = true;
      this.heardUntil = now - SILENCE_FRAME_MS;
    }
    this.heardUntil = Math.max(this.heardUntil, now - MAX_SILENCE_BURST_MS);
    this.silence ??= new Int16Array(Math.round((this.adapter.inputFormat.sampleRate * SILENCE_FRAME_MS) / 1000));
    while (this.heardUntil + SILENCE_FRAME_MS <= now) {
      this.heardUntil += SILENCE_FRAME_MS;
      try {
        this.adapter.sendAudio(this.silence);
      } catch {
        // The socket is closing. The adapter reports that; a timer must not throw.
        return;
      }
    }
  }

  /** The session is over: what was being said is all there will be. */
  private reset(): void {
    this.finishBoth();
    this.cut = undefined;
    this.playedAt = 0;
    this.spokenAt = 0;
    this.speaking = false;
    this.heardUntil = undefined;
    this.filling = false;
  }
}
