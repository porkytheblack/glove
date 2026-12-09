import assert from "node:assert/strict";
import { test } from "node:test";
import EventEmitter from "eventemitter3";
import { Glove, MemoryStore, type Message, type ModelAdapter } from "glove-core";
import { GloveVoice } from "../src/voice";
import type { AudioIO, STTAdapter, TTSAdapter } from "../src/adapters/types";

console.debug = () => {};

/** A model that streams each answer the way a real adapter does. */
function streaming(...answers: Array<Message>): ModelAdapter {
  return {
    name: "streaming",
    setSystemPrompt() {},
    async prompt(_request, notify) {
      const answer = answers.shift();
      if (!answer) throw new Error("The model was called more times than scripted.");
      if (answer.text) await notify("text_delta", { text: answer.text });
      await notify("model_response_complete", { text: answer.text, tool_calls: answer.tool_calls });
      return { messages: [answer], tokens_in: 1, tokens_out: 1 };
    },
  };
}

class FakeSTT extends EventEmitter {
  isConnected = true;
  currentPartial = "";
  async connect() {}
  sendAudio() {}
  flushUtterance() {}
  disconnect() {}
}

/** Produces one chunk of audio for whatever it was sent, once flushed. */
class FakeTTS extends EventEmitter {
  isReady = true;
  async open() {}
  sendText() {}
  flush() {
    queueMicrotask(() => {
      this.emit("audio_chunk", new Uint8Array(2));
      this.emit("done");
    });
  }
  destroy() {}
}

/** A speaker the test finishes by hand. */
class FakePlayer {
  playing = false;
  private waiting: Array<() => void> = [];
  async init() {}
  enqueue() { this.playing = true; }
  onDrained(cb: () => void) {
    if (this.playing) this.waiting.push(cb);
    else cb();
  }
  /** The queued audio finished playing. */
  drain() {
    this.playing = false;
    for (const cb of this.waiting.splice(0)) cb();
  }
  stop() {
    this.playing = false;
    this.waiting = [];
  }
  async destroy() {}
}

class FakeCapture extends EventEmitter {
  async init() {}
  async destroy() {}
}

async function until(condition: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500; i++) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** A voice whose synthesis fails before any audio comes out. */
class FailingTTS extends FakeTTS {
  override flush() {
    queueMicrotask(() => this.emit("error", new Error("synthesis failed")));
  }
}

async function call(store: MemoryStore, createTTS: () => FakeTTS = () => new FakeTTS()) {
  const ran: string[] = [];
  const agent = new Glove({
    model: streaming(
      { sender: "agent", text: "", tool_calls: [{ id: "call-end", tool_name: "end_call", input_args: {} }] },
      { sender: "agent", text: "Goodbye, Lena." },
    ),
    store,
    systemPrompt: "You answer calls.",
    compaction_config: { compaction_instructions: "Summarize" },
  })
    .fold({ name: "end_call", description: "End the call", jsonSchema: { type: "object", properties: {} }, deferred: true, do: async () => { ran.push("end_call"); return { status: "success", data: "ended" }; } })
    .build();

  const stt = new FakeSTT();
  const player = new FakePlayer();
  const audio = { createCapture: () => new FakeCapture(), createPlayer: () => player } as unknown as AudioIO;
  const voice = new GloveVoice(agent, {
    stt: stt as unknown as STTAdapter,
    createTTS: () => createTTS() as unknown as TTSAdapter,
    turnMode: "manual",
    audio,
  });
  await voice.start();
  return { voice, stt, player, ran };
}

const reports = async (store: MemoryStore) =>
  (await store.getMessages()).flatMap((message) => message.deferred_tool_results ?? []);

test("a deferred tool waits for the reply to finish playing", async () => {
  const store = new MemoryStore("voice-deferred");
  const { voice, stt, player, ran } = await call(store);

  stt.emit("final", "That's all, thanks.");
  await until(() => player.playing, "the goodbye to start playing");
  await settle();
  assert.deepEqual(ran, [], "the call is still up while the goodbye plays");

  player.drain();
  await until(() => ran.length > 0, "end_call to run");
  assert.deepEqual(ran, ["end_call"]);
  await voice.stop();
});

test("interrupting the reply drops the deferred tool", async () => {
  const store = new MemoryStore("voice-deferred-interrupted");
  const { voice, stt, player, ran } = await call(store);

  stt.emit("final", "That's all, thanks.");
  await until(() => player.playing, "the goodbye to start playing");
  voice.interrupt();
  let dropped: Awaited<ReturnType<typeof reports>> = [];
  for (let i = 0; i < 100 && !dropped.length; i++) {
    await settle();
    dropped = await reports(store);
  }

  assert.deepEqual(ran, [], "the caller spoke over the goodbye: the call stays up");
  assert.deepEqual(dropped.map((result) => [result.tool_name, result.result.status]), [["end_call", "aborted"]]);
  await voice.stop();
});

test("a reply that could not be spoken drops the deferred tool", async () => {
  const store = new MemoryStore("voice-deferred-tts-failed");
  const { voice, stt, ran } = await call(store, () => new FailingTTS());
  voice.on("error", () => {});

  stt.emit("final", "That's all, thanks.");
  let dropped: Awaited<ReturnType<typeof reports>> = [];
  for (let i = 0; i < 100 && !dropped.length; i++) {
    await settle();
    dropped = await reports(store);
  }

  assert.deepEqual(ran, [], "nobody heard the goodbye: the call stays up");
  assert.deepEqual(dropped.map((result) => [result.tool_name, result.result.status]), [["end_call", "aborted"]]);
  await voice.stop();
});

test("an unAbortable deferred tool can stop the voice it runs on and keep its result", async () => {
  const store = new MemoryStore("voice-deferred-stops-itself");
  let voice!: GloveVoice;
  const agent = new Glove({
    model: streaming(
      { sender: "agent", text: "", tool_calls: [{ id: "call-end", tool_name: "end_call", input_args: {} }] },
      { sender: "agent", text: "Goodbye, Lena." },
    ),
    store,
    systemPrompt: "You answer calls.",
    compaction_config: { compaction_instructions: "Summarize" },
  })
    // stop() ends the turn the tool is running in; unAbortable lets it finish.
    .fold({ name: "end_call", description: "End the call", jsonSchema: { type: "object", properties: {} }, deferred: true, unAbortable: true, do: async () => { await voice.stop(); return { status: "success", data: "ended" }; } })
    .build();
  const stt = new FakeSTT();
  const player = new FakePlayer();
  const audio = { createCapture: () => new FakeCapture(), createPlayer: () => player } as unknown as AudioIO;
  voice = new GloveVoice(agent, { stt: stt as unknown as STTAdapter, createTTS: () => new FakeTTS() as unknown as TTSAdapter, turnMode: "manual", audio });
  await voice.start();

  stt.emit("final", "That's all, thanks.");
  await until(() => player.playing, "the goodbye to start playing");
  player.drain();
  let settled: Awaited<ReturnType<typeof reports>> = [];
  for (let i = 0; i < 100 && !settled.length; i++) {
    await settle();
    settled = await reports(store);
  }
  assert.deepEqual(settled.map((result) => [result.tool_name, result.result.status, result.result.data]), [["end_call", "success", "ended"]]);
});
