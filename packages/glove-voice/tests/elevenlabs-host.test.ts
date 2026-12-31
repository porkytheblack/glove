// Two things a server needs from the ElevenLabs adapters: another host
// (data residency, a proxy), and nothing of what is said in its log.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import EventEmitter from "eventemitter3";
import { Glove, MemoryStore, type ModelAdapter } from "glove-core";
import { createElevenLabsAdapters } from "../src/adapters/eleven-labs";
import { createElevenLabsSTTToken, createElevenLabsTTSToken } from "../src/adapters/eleven-labs/server";
import { GloveVoice } from "../src/voice";
import type { AudioIO } from "../src/adapters/types";

class FakeSocket {
  static OPEN = 1;
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: Record<string, unknown>[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor(readonly url: string) {
    FakeSocket.all.push(this);
    queueMicrotask(() => { this.readyState = 1; this.onopen?.(); });
  }
  send(data: string) {
    const frame = JSON.parse(data);
    this.sent.push(frame);
    // The end of the text: the last audio, and done.
    if (this.url.includes("text-to-speech") && frame.text === "") {
      queueMicrotask(() => { this.receive({ audio: "AAAA" }); this.receive({ isFinal: true }); });
    }
  }
  close() { this.readyState = 3; }
  receive(message: Record<string, unknown>) { this.onmessage?.({ data: JSON.stringify(message) }); }
}

const real = { WebSocket: globalThis.WebSocket, fetch: globalThis.fetch, console: { ...console } };
let logged: string[] = [];
beforeEach(() => {
  FakeSocket.all = [];
  logged = [];
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;
  for (const level of ["log", "debug", "info", "warn", "error"] as const) {
    console[level] = (...args: unknown[]) => { logged.push(args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg) ?? String(arg))).join(" ")); };
  }
});
afterEach(() => {
  globalThis.WebSocket = real.WebSocket;
  globalThis.fetch = real.fetch;
  Object.assign(console, real.console);
});

const adapters = (extra: Partial<Parameters<typeof createElevenLabsAdapters>[0]> = {}) =>
  createElevenLabsAdapters({ getSTTToken: async () => "tok", getTTSToken: async () => "tok", voiceId: "v1", ...extra });

const connect = async ({ stt, createTTS }: ReturnType<typeof adapters>) => {
  await stt.connect();
  const tts = createTTS();
  await tts.open();
  const urls = FakeSocket.all.map((socket) => socket.url.split("?")[0]);
  stt.disconnect();
  tts.destroy();
  return urls;
};

test("both sockets go to ElevenLabs, or to the host they are given", async () => {
  assert.deepEqual(await connect(adapters()), [
    "wss://api.elevenlabs.io/v1/speech-to-text/realtime",
    "wss://api.elevenlabs.io/v1/text-to-speech/v1/stream-input",
  ]);
  FakeSocket.all = [];
  assert.deepEqual(await connect(adapters({ baseUrl: "https://api.eu.residency.elevenlabs.io/" })), [
    "wss://api.eu.residency.elevenlabs.io/v1/speech-to-text/realtime",
    "wss://api.eu.residency.elevenlabs.io/v1/text-to-speech/v1/stream-input",
  ]);
  FakeSocket.all = [];
  // One of them elsewhere, behind a proxy with a path.
  assert.deepEqual(await connect(adapters({ tts: { baseUrl: "http://localhost:8080/voice" } })), [
    "wss://api.elevenlabs.io/v1/speech-to-text/realtime",
    "ws://localhost:8080/voice/v1/text-to-speech/v1/stream-input",
  ]);
});

test("tokens come from the same host", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => { asked.push(url); return Response.json({ token: "t" }); }) as typeof fetch;
  await createElevenLabsSTTToken("key");
  await createElevenLabsSTTToken("key", { baseUrl: "https://api.eu.residency.elevenlabs.io" });
  await createElevenLabsTTSToken("key", { baseUrl: "https://proxy.test/el/" });
  assert.deepEqual(asked, [
    "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe",
    "https://api.eu.residency.elevenlabs.io/v1/single-use-token/realtime_scribe",
    "https://proxy.test/el/v1/single-use-token/tts_websocket",
  ]);
});

test("nothing that is said on a call reaches the console", async () => {
  const model: ModelAdapter = {
    name: "talker",
    setSystemPrompt() {},
    async prompt(_request, notify) {
      const text = "Your marzipan order costs 3.50. Anything else, marzipan friend?";
      for (const word of text.split(/(?<= )/)) await notify("text_delta", { text: word });
      await notify("model_response_complete", { text });
      return { messages: [{ sender: "agent", text }], tokens_in: 1, tokens_out: 1 };
    },
  };
  const audio = {
    createCapture: () => Object.assign(new EventEmitter(), { async init() {}, async destroy() {} }),
    createPlayer: () => ({ async init() {}, enqueue() {}, onDrained(done: () => void) { done(); }, stop() {}, async destroy() {} }),
  } as unknown as AudioIO;
  const agent = new Glove({
    model, store: new MemoryStore("voice-quiet"), systemPrompt: "You take orders.",
    compaction_config: { compaction_instructions: "Summarize" },
  }).build();
  const voice = new GloveVoice(agent, { ...adapters({ stt: { commitStrategy: "turn_prediction" } }), turnMode: "manual", audio });
  await voice.start();
  const scribe = FakeSocket.all[0]!;
  const response = new Promise<string>((resolve) => { voice.on("response", resolve); });

  scribe.receive({ message_type: "partial_transcript", text: "One marzipan please and" });
  scribe.receive({ message_type: "something_new", text: "marzipan" });
  scribe.receive({ message_type: "warning", warning: "marzipan is an odd keyterm" });
  scribe.receive({ message_type: "committed_transcript", text: "One marzipan please" });
  assert.match(await response, /marzipan/);
  await new Promise((resolve) => setTimeout(resolve, 10));
  await voice.stop();

  const sent = FakeSocket.all.slice(1).flatMap((socket) => socket.sent.map((frame) => frame.text));
  assert.ok(sent.some((text) => String(text).includes("marzipan")), "the reply was never spoken, so this proves nothing");
  assert.deepEqual(logged.filter((line) => /marzipan|tok\b/.test(line)), []);
});
