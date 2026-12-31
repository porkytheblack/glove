// ─────────────────────────────────────────────────────────────────────────────
// Gemini Live — transport-mode S2S adapter.
//
// A plain WebSocket carrying JSON, which is why this one works in Node and the
// browser alike: it never touches WebRTC, a microphone, or an audio element.
// That is the mode a server-hosted room needs, since there is no microphone in
// the process to open.
//
// The protocol's asymmetric audio rates are a real trap and worth stating
// plainly: input is 16 kHz, output is 24 kHz. Feed 24 kHz in and Gemini hears
// a chipmunk; play 16 kHz out and the agent sounds drunk. Both formats are
// declared on the adapter so a host resamples rather than guesses.
// ─────────────────────────────────────────────────────────────────────────────

import { EventEmitter } from "eventemitter3";
import type { S2SAdapter, S2SAudioFormat, S2SEvents, S2SSessionConfig } from "./types";
import { base64ToInt16, int16ToBase64 } from "./pcm";

// ── turn-taking types ────────────────────────────────────────────────────────
// Gemini's realtimeInputConfig, typed — static schema, so a typo'd field or
// invalid enum fails at compile time instead of being silently ignored by
// the provider.

export type GeminiStartSensitivity =
  | "START_SENSITIVITY_UNSPECIFIED"
  | "START_SENSITIVITY_HIGH"
  | "START_SENSITIVITY_LOW";

export type GeminiEndSensitivity =
  | "END_SENSITIVITY_UNSPECIFIED"
  | "END_SENSITIVITY_HIGH"
  | "END_SENSITIVITY_LOW";

export interface GeminiAutomaticActivityDetection {
  /** `true` disables provider VAD entirely — manual activityStart /
   *  activityEnd signalling (push-to-talk). */
  disabled?: boolean;
  /** How readily speech START is detected. HIGH triggers on shorter speech
   *  (more false positives); LOW needs more before committing. */
  startOfSpeechSensitivity?: GeminiStartSensitivity;
  /** How readily speech END is called. LOW waits longer before ending your
   *  turn — the patience knob for slow talkers. */
  endOfSpeechSensitivity?: GeminiEndSensitivity;
  /** Audio kept from BEFORE speech was detected, so first syllables aren't
   *  clipped. */
  prefixPaddingMs?: number;
  /** Trailing silence before end-of-speech commits. */
  silenceDurationMs?: number;
}

export interface GeminiRealtimeInputConfig {
  automaticActivityDetection?: GeminiAutomaticActivityDetection;
  /** Default `START_OF_ACTIVITY_INTERRUPTS` (barge-in). `NO_INTERRUPTION`
   *  means the agent always finishes its sentence. */
  activityHandling?: "ACTIVITY_HANDLING_UNSPECIFIED" | "START_OF_ACTIVITY_INTERRUPTS" | "NO_INTERRUPTION";
  /** Whether the model's turn sees only detected speech (default) or ALL
   *  input audio, background included. */
  turnCoverage?: "TURN_COVERAGE_UNSPECIFIED" | "TURN_INCLUDES_ONLY_ACTIVITY" | "TURN_INCLUDES_ALL_INPUT";
}

export interface GeminiLiveConfig {
  /** Called to fetch an ephemeral token or API key from YOUR server. */
  getToken: () => Promise<string> | string;
  /** Default: "models/gemini-live-1". */
  model?: string;
  /** Default prebuilt voice, used when the session config doesn't name one.
   *  Gemini takes the voice in the first frame only — per-session, not
   *  mid-call. */
  voice?: string;
  /** Turn-taking knobs, sent as the setup frame's `realtimeInputConfig`. */
  realtimeInput?: GeminiRealtimeInputConfig;
  /**
   * Server-side context management. ON by default (`{ slidingWindow: {} }`):
   * without it an audio session hard-caps at ~15 MINUTES and then dies —
   * with it, Gemini discards the oldest turns (keeping the system
   * instruction) and the session runs indefinitely. Pass `triggerTokens` to
   * tune when compression kicks in, or `false` to accept the 15-minute cap.
   */
  contextWindowCompression?: false | { triggerTokens?: number };
  /**
   * The API version the Live endpoint is served from. Default "v1beta".
   *
   * This is model-dependent and NOT cosmetic: a model served only from
   * another version is reported as "<model> is not found for API version
   * v1beta, or is not supported for bidiGenerateContent" and the session
   * closes (1008). Newer preview models commonly land on "v1alpha" first.
   * `listGeminiLiveModels()` answers which versions serve which models for
   * your own key.
   */
  apiVersion?: "v1beta" | "v1alpha" | (string & {});
  /** Override the endpoint entirely (regional deployments, Vertex). Wins
   *  over `apiVersion`. */
  url?: string;
  /** How long to wait for the session to be set up. Default 15000 ms. */
  connectTimeoutMs?: number;
  /**
   * Inject the socket. Node has a global `WebSocket` from 22, but a host that
   * needs proxying or custom TLS supplies its own — and tests supply a fake.
   */
  socketFactory?: (url: string) => WebSocketLike;
}

/** The slice of the WebSocket API this adapter uses. */
export interface WebSocketLike {
  send(data: string | ArrayBufferLike): void;
  close(): void;
  addEventListener(type: "open" | "message" | "close" | "error", fn: (ev: any) => void): void;
  readyState: number;
}

const GEMINI_INPUT: S2SAudioFormat = { sampleRate: 16_000, channels: 1, encoding: "pcm_s16le" };
const GEMINI_OUTPUT: S2SAudioFormat = { sampleRate: 24_000, channels: 1, encoding: "pcm_s16le" };

const DEFAULT_MODEL = "models/gemini-live-1";
/** Models that only ever wait for a function: they have no `behavior` to set. */
const ALWAYS_BLOCKS = /\bgemini-(2|3\.1)/;
/** A caller who has said nothing for this long has finished. */
const UTTERANCE_GAP_MS = 1_000;
/** Once the model answers, the caller's last words may still be on their way. */
const ANSWERED_MS = 400;

/**
 * Every field Gemini's `Schema` accepts — an OpenAPI 3.0 subset, NOT JSON
 * Schema. An allowlist rather than a blocklist on purpose: the input comes
 * from `z.toJSONSchema()`, and a Zod release that starts emitting one more
 * keyword must not be able to take the voice down again.
 */
const GEMINI_SCHEMA_KEYS = new Set([
  "type", "format", "title", "description", "nullable", "enum", "items",
  "properties", "required", "minItems", "maxItems", "minProperties",
  "maxProperties", "minLength", "maxLength", "pattern", "minimum", "maximum",
  "default", "anyOf", "example", "propertyOrdering",
]);

/**
 * Project a JSON Schema onto Gemini's Schema.
 *
 * This is load-bearing, not hygiene. Gemini validates the setup frame
 * strictly and rejects the ENTIRE session over a single unknown key —
 * `$schema` and `additionalProperties`, both of which `z.toJSONSchema()`
 * emits by default, are each enough. The socket then closes and the call is
 * silent end to end: mic streaming up, nothing ever coming back. (OpenAI
 * Realtime accepts full JSON Schema, which is why only this adapter needs it.)
 */
export function geminiSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== "object") return { type: "object", properties: {} };
  const src = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(src)) {
    if (!GEMINI_SCHEMA_KEYS.has(key)) continue;
    if (key === "properties" && value && typeof value === "object") {
      const props: Record<string, unknown> = {};
      for (const [name, sub] of Object.entries(value as Record<string, unknown>)) {
        props[name] = geminiSchema(sub);
      }
      out.properties = props;
    } else if (key === "items") {
      out.items = geminiSchema(value);
    } else if (key === "anyOf" && Array.isArray(value)) {
      // Zod writes `.nullable()` as anyOf [T, {type: "null"}]. Gemini has no
      // null type; its way to say it is `nullable` on T.
      const isNull = (s: unknown) => (s as { type?: unknown } | null)?.type === "null";
      const rest = value.filter((s) => !isNull(s));
      if (rest.length !== value.length) out.nullable = true;
      if (rest.length === 1) Object.assign(out, geminiSchema(rest[0]), out.nullable ? { nullable: true } : {});
      else out.anyOf = rest.map((s) => geminiSchema(s));
    } else if (key === "type" && Array.isArray(value)) {
      // JSON Schema's `["string", "null"]` union is Gemini's `nullable`.
      const types = value.filter((t) => t !== "null");
      out.type = types[0] ?? "string";
      if (types.length !== value.length) out.nullable = true;
    } else {
      out[key] = value;
    }
  }

  // `const` has no Gemini equivalent, but a single-value enum says the same
  // thing — and dropping it silently would widen the contract instead.
  if ("const" in src && !("enum" in out)) out.enum = [src.const];
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

/**
 * Ask Google which models THIS key can actually open a Live session with.
 *
 * "<model> is not found for API version v1beta, or is not supported for
 * bidiGenerateContent" is the single most common Gemini Live failure, and it
 * has three different causes (wrong id, wrong API version, no access on this
 * key) that the message doesn't distinguish. ListModels does: it reports each
 * model's `supportedGenerationMethods`, per version, for the caller's own
 * project — so this replaces guesswork with an answer.
 */
export async function listGeminiLiveModels(opts: {
  apiKey: string;
  /** Versions to probe. Default: both — which one serves a model is exactly
   *  the thing in question. */
  apiVersions?: string[];
  fetchFn?: typeof fetch;
}): Promise<Array<{ name: string; apiVersion: string; displayName?: string }>> {
  const doFetch = opts.fetchFn ?? fetch;
  const out: Array<{ name: string; apiVersion: string; displayName?: string }> = [];
  for (const version of opts.apiVersions ?? ["v1beta", "v1alpha"]) {
    try {
      const res = await doFetch(
        `https://generativelanguage.googleapis.com/${version}/models?key=${encodeURIComponent(opts.apiKey)}&pageSize=200`,
      );
      if (!res.ok) continue;
      const body = (await res.json()) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
      };
      for (const m of body.models ?? []) {
        if (!m.name) continue;
        if (!m.supportedGenerationMethods?.includes("bidiGenerateContent")) continue;
        out.push({
          name: m.name.replace(/^models\//, ""),
          apiVersion: version,
          ...(m.displayName ? { displayName: m.displayName } : {}),
        });
      }
    } catch {
      /* one version being unreachable must not hide the other */
    }
  }
  return out;
}

export class GeminiLiveAdapter extends EventEmitter<S2SEvents> implements S2SAdapter {
  readonly mode = "transport" as const;
  /** Gemini ends a session that has had no audio for two minutes. */
  readonly capabilities = { transcripts: "turns", speechLifecycle: "provider", audioInput: "continuous" } as const;
  readonly inputFormat = GEMINI_INPUT;

  private ws: WebSocketLike | null = null;
  private connected = false;
  private connecting: Promise<void> | null = null;
  private refuseSetup: ((error: Error) => void) | undefined;
  /** Counts connections, so one cancelled while its token was fetched never opens. */
  private generation = 0;
  private agentTranscript = "";
  private speaking = false;
  /** The model's turn has begun: it is speaking, or calling a tool. */
  private responding = false;
  /** What the caller is saying, as far as it has been transcribed. */
  private userTranscript = "";
  private userAnswered = false;
  /** What the model answers next is known: words of the caller, or a text of the app's. */
  private asked = false;
  /** The caller's words began to arrive when the model was already answering them. */
  private userLate = false;
  private userTimer: ReturnType<typeof setTimeout> | undefined;
  /** callId → function name. Gemini's functionResponse requires the NAME of
   *  the function alongside the id; the S2S contract only threads the id, so
   *  remember the pairing from the inbound call. */
  private readonly callNames = new Map<string, string>();

  constructor(private readonly cfg: GeminiLiveConfig) {
    super();
  }

  get isConnected(): boolean {
    return this.connected;
  }

  /**
   * Resolves once Gemini has accepted the setup, and rejects with its reason
   * when it doesn't: a wrong key or model opens the socket all the same, and
   * anything sent before `setupComplete` may be refused.
   */
  connect(config?: S2SSessionConfig): Promise<void> {
    if (this.connecting) return this.connecting;
    if (this.connected) return Promise.resolve();
    const connection = this.open(config, ++this.generation).finally(() => {
      if (this.connecting === connection) this.connecting = null;
    });
    this.connecting = connection;
    return connection;
  }

  private async open(config: S2SSessionConfig | undefined, generation: number): Promise<void> {
    const token = await this.cfg.getToken();
    if (generation !== this.generation) throw new Error("Gemini Live connection cancelled");
    const version = this.cfg.apiVersion ?? "v1beta";
    const base =
      this.cfg.url ??
      `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.${version}.GenerativeService.BidiGenerateContent`;
    const url = `${base}?key=${encodeURIComponent(token)}`;

    const ws = this.cfg.socketFactory
      ? this.cfg.socketFactory(url)
      : (new WebSocket(url) as unknown as WebSocketLike);
    this.ws = ws;
    this.resetTurn();
    // Gemini delivers its JSON over BINARY frames. Ask for ArrayBuffer so we
    // decode synchronously; without this, browsers (and undici) hand back a
    // Blob. Best-effort — fakes and exotic sockets may not have the property.
    try {
      (ws as { binaryType?: string }).binaryType = "arraybuffer";
    } catch {
      /* fake sockets */
    }

    await new Promise<void>((resolve, reject) => {
      const settle = () => {
        clearTimeout(timer);
        this.refuseSetup = undefined;
      };
      const refuse = (error: Error) => {
        settle();
        if (this.ws === ws) this.ws = null;
        ws.close();
        reject(error);
      };
      const timer = setTimeout(
        () => refuse(new Error("Gemini Live connect timed out")),
        this.cfg.connectTimeoutMs ?? 15_000,
      );
      this.refuseSetup = refuse;

      ws.addEventListener("open", () => {
        // Setup MUST be the first frame; Gemini rejects anything else.
        if (this.ws === ws) ws.send(JSON.stringify({ setup: this.buildSetup(config) }));
      });
      ws.addEventListener("message", (ev: { data: unknown }) => {
        this.decode(ev.data, (message) => {
          if (this.ws !== ws) return;
          if (!this.connected) {
            if (message.setupComplete === undefined) return;
            settle();
            this.connected = true;
            this.emit("connected");
            resolve();
            return;
          }
          this.handleMessage(message);
        });
      });
      ws.addEventListener("error", (ev: { message?: string; error?: { message?: string } }) => {
        if (this.ws !== ws) return;
        const detail = ev?.error?.message ?? ev?.message;
        if (this.connected) this.emit("error", new Error(`Gemini Live socket error: ${detail ?? "unknown"}`));
        else refuse(new Error(`Gemini Live connect failed${detail ? `: ${detail}` : ""}`));
      });
      ws.addEventListener("close", (ev: { code?: number; reason?: string }) => {
        if (this.ws !== ws) return;
        // Gemini reports a REJECTED SETUP by closing with a descriptive reason
        // ("Unknown name \"$schema\" at 'setup.tools[0]…'"). Swallowing it turns
        // every configuration mistake into an unexplained silent call.
        const code = ev?.code;
        const reason = `Gemini Live closed (${code ?? "no code"})${ev?.reason ? `: ${ev.reason}` : ""}`;
        if (!this.connected) {
          refuse(new Error(`${reason} — the session never started; check the key, the model and the setup frame`));
          return;
        }
        this.release();
        if (code !== undefined && code !== 1000 && code !== 1005) this.emit("error", new Error(reason));
        this.emit("disconnected");
      });
    });
  }

  /** Forget the session, after telling what its caller was still saying. */
  private release(): void {
    this.finishUserTranscript();
    this.ws = null;
    this.connected = false;
    this.resetTurn();
  }

  private resetTurn(): void {
    clearTimeout(this.userTimer);
    this.userTranscript = "";
    this.userAnswered = false;
    this.userLate = false;
    this.asked = false;
    this.agentTranscript = "";
    this.speaking = false;
    this.responding = false;
  }

  private buildSetup(config?: S2SSessionConfig): Record<string, unknown> {
    const voice = config?.voice ?? this.cfg.voice;
    const model = this.cfg.model ?? DEFAULT_MODEL;
    const setup: Record<string, unknown> = {
      model,
      generationConfig: {
        responseModalities: ["AUDIO"],
        ...(voice
          ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } }
          : {}),
      },
      // Both transcriptions on: without them the host has no record of the
      // conversation at all, since the audio never becomes text anywhere else.
      inputAudioTranscription: {},
      outputAudioTranscription: {},
    };
    if (this.cfg.realtimeInput) {
      setup.realtimeInputConfig = this.cfg.realtimeInput;
    }
    // Context compression defaults ON — see the config doc: without it the
    // provider ends audio sessions at ~15 minutes.
    if (this.cfg.contextWindowCompression !== false) {
      const cwc = this.cfg.contextWindowCompression;
      setup.contextWindowCompression = {
        slidingWindow: {},
        ...(cwc?.triggerTokens ? { triggerTokens: String(cwc.triggerTokens) } : {}),
      };
    }
    if (config?.instructions) {
      setup.systemInstruction = { parts: [{ text: config.instructions }] };
    }
    if (config?.tools?.length) {
      setup.tools = [
        {
          functionDeclarations: config.tools.map((t) => ({
            name: t.name,
            description: t.description,
            // MUST be sanitized: Gemini's Schema is an OpenAPI 3.0 subset and
            // REJECTS THE WHOLE SETUP over one unknown key. See geminiSchema.
            parameters: geminiSchema(t.parameters),
            // From gemini-live-1 on, the model talks on while a function runs
            // unless told to wait, and fills the gap with what it expects the
            // answer to be.
            ...(ALWAYS_BLOCKS.test(model) ? {} : { behavior: "BLOCKING" }),
          })),
        },
      ];
    }
    return setup;
  }

  sendAudio(pcm: Int16Array): void {
    if (!this.connected || !this.ws) return;
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: { mimeType: "audio/pcm;rate=16000", data: int16ToBase64(pcm) },
        },
      }),
    );
  }

  injectText(text: string, opts?: { respond?: boolean; role?: "user" | "system" }): void {
    if (!this.connected || !this.ws) return;
    // Gemini Live has no system role for mid-session text: mark it instead,
    // as session instruction patches already do.
    if (opts?.role === "system") text = `[system] ${text}`;
    if (opts?.respond !== false) {
      // Gemini 3.1 Live accepted clientContent only for INITIAL history
      // seeding. Runtime text turns use realtimeInput.text; sending them as
      // clientContent is accepted by the socket but silently produces no
      // model turn. See the current Live API capabilities guide.
      this.ws.send(JSON.stringify({ realtimeInput: { text } }));
      this.asked = true;
      return;
    }
    // Silent context remains client content with an incomplete turn. This is
    // primarily useful while seeding a just-opened session; Gemini does not
    // offer a mid-session silent realtime-text primitive.
    this.ws.send(JSON.stringify({
      clientContent: {
        turns: [{ role: "user", parts: [{ text }] }],
        turnComplete: false,
      },
    }));
  }

  sendToolResult(callId: string, output: unknown): void {
    if (!this.connected || !this.ws) return;
    const name = this.callNames.get(callId) ?? callId;
    this.callNames.delete(callId);
    this.ws.send(
      JSON.stringify({
        toolResponse: {
          functionResponses: [{ id: callId, name, response: { output } }],
        },
      }),
    );
  }

  updateSession(patch: Partial<S2SSessionConfig>): void {
    // Gemini has no mid-session setup patch: setup is first-frame-only. Text
    // is the only channel left, so instruction changes go in as context rather
    // than silently doing nothing.
    if (patch.instructions) {
      this.injectText(`[system] ${patch.instructions}`, { respond: false });
    }
  }

  interrupt(): void {
    // Gemini interrupts natively when the user speaks; an explicit barge-in is
    // expressed as an empty turn, which cancels the in-flight response. The
    // host's playback queue is local and often still holds audio after the
    // turn finished GENERATING, so always report the interruption locally
    // rather than waiting for the provider to echo one back.
    if (this.connected && this.ws) {
      this.ws.send(JSON.stringify({ clientContent: { turns: [], turnComplete: true } }));
    }
    this.cutOff();
  }

  /** The agent was interrupted: what it had said by then is all it said. */
  private cutOff(): void {
    const wasSpeaking = this.speaking;
    this.speaking = false;
    this.finishAgentTranscript();
    // What the caller says into an answer isn't what it answers.
    this.userLate = false;
    this.asked = true;
    this.emit("interrupted");
    if (wasSpeaking) this.emit("agent_speech_stopped");
  }

  async disconnect(): Promise<void> {
    ++this.generation;
    this.connecting = null;
    this.refuseSetup?.(new Error("Gemini Live connection cancelled"));
    const ws = this.ws;
    if (!ws) return;
    this.release();
    ws.close();
    this.emit("disconnected");
  }

  // ── inbound ────────────────────────────────────────────────────────────────

  private decode(raw: unknown, handle: (message: any) => void): void {
    const parse = (text: string) => {
      let message: any;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (message && typeof message === "object") handle(message);
    };
    // THE trap of this protocol: Gemini sends its JSON over BINARY WebSocket
    // frames, not text. `String(blob)` is "[object Blob]", so a naive parse
    // silently drops every inbound message — the session connects, the mic
    // streams up, and nothing ever comes back. Decode by frame type instead.
    if (typeof Blob !== "undefined" && raw instanceof Blob) {
      void raw.text().then(parse, () => {});
    } else if (raw instanceof ArrayBuffer) {
      parse(new TextDecoder().decode(raw));
    } else if (ArrayBuffer.isView(raw)) {
      // Node Buffer (ws package) lands here.
      parse(new TextDecoder().decode(raw as Uint8Array));
    } else {
      parse(String(raw));
    }
  }

  private handleMessage(msg: any): void {
    if (msg.toolCall?.functionCalls) {
      this.startResponse();
      for (const fc of msg.toolCall.functionCalls) {
        const callId = String(fc.id ?? fc.name);
        this.callNames.set(callId, String(fc.name));
        this.emit("tool_call", {
          callId,
          name: String(fc.name),
          arguments: JSON.stringify(fc.args ?? {}),
        });
      }
    }

    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.inputTranscription?.text) {
      const text = String(sc.inputTranscription.text);
      if (!this.userTranscript && this.responding && !this.asked) this.userLate = true;
      this.userTranscript += text;
      this.emit("user_transcript", text, false);
      this.endUserTranscriptIn(this.userAnswered ? ANSWERED_MS : UTTERANCE_GAP_MS);
    }
    if (sc.inputTranscription?.finished) this.finishUserTranscript();

    if (sc.outputTranscription?.text) {
      this.startResponse();
      const text = String(sc.outputTranscription.text);
      this.agentTranscript += text;
      this.emit("agent_transcript_delta", text);
    }

    for (const part of sc.modelTurn?.parts ?? []) {
      const data = part.inlineData?.data;
      if (!data) continue;
      this.startResponse();
      if (!this.speaking) {
        this.speaking = true;
        this.emit("agent_speech_started");
      }
      this.emit("audio", base64ToInt16(String(data)), GEMINI_OUTPUT);
    }

    if (sc.interrupted) {
      this.responding = false;
      this.cutOff();
      this.asked = false;
    }
    if (sc.turnComplete) {
      this.responding = false;
      // Nobody spoke into the answer, so those words were the question.
      if (this.userLate) this.finishUserTranscript();
      // The line before the pause: whoever acts on the pause sees it said.
      this.finishAgentTranscript();
      this.asked = false;
      if (this.speaking) {
        this.speaking = false;
        this.emit("agent_speech_stopped");
      }
    }
  }

  // Input is transcribed in fragments, on its own and in no guaranteed order
  // with the model's turn, and nothing marks the last one. So the caller's
  // words end when the model has answered them or no more of them come.

  /** The model's turn begins: it has heard the caller out. */
  private startResponse(): void {
    if (this.responding) return;
    this.responding = true;
    if (!this.userTranscript) return;
    this.asked = true;
    this.userAnswered = true;
    this.endUserTranscriptIn(ANSWERED_MS);
  }

  private endUserTranscriptIn(ms: number): void {
    clearTimeout(this.userTimer);
    this.userTimer = setTimeout(() => this.finishUserTranscript(), ms);
  }

  private finishUserTranscript(): void {
    clearTimeout(this.userTimer);
    const text = this.userTranscript.trim();
    this.userTranscript = "";
    this.userAnswered = false;
    this.userLate = false;
    this.asked ||= text !== "";
    if (text) this.emit("user_transcript", text, true);
  }

  private finishAgentTranscript(): void {
    // The question goes before its answer.
    if (this.userAnswered) this.finishUserTranscript();
    const text = this.agentTranscript;
    this.agentTranscript = "";
    if (text) this.emit("agent_transcript_done", text);
  }
}
