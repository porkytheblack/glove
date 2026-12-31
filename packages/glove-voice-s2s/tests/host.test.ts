// What S2SHost does for a provider that has no turns, driven through the real
// GPT-Live adapter and RealtimeAgent. Time is mocked: the playback clock and
// the pauses are the thing under test.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import EventEmitter from "eventemitter3";
import type { IGloveRunnable } from "glove-core";
import { S2SHost } from "../src/host";
import { OpenAILiveAdapter } from "../src/openai-live";
import { int16ToBase64 } from "../src/pcm";
import { RealtimeAgent, type RealtimeAgentConfig } from "../src/realtime-agent";
import type { S2SAdapter, S2SCapabilities, S2SEvents } from "../src/types";

const RATE = 24_000;
const speech = (ms: number) => new Int16Array((RATE * ms) / 1000).fill(4_000);
const quiet = (ms: number) => new Int16Array((RATE * ms) / 1000).fill(3);
const microtasks = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

/** Node's mock clock jumps to the end of a tick before it runs the timers in it: go in small steps. */
const advance = (ms: number) => { for (let left = ms; left > 0; left -= 10) mock.timers.tick(Math.min(10, left)); };

class LiveSocket {
  readyState = 1;
  sent: any[] = [];
  private handlers = new Map<string, Array<(event: any) => void>>();
  addEventListener(type: string, fn: (event: any) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
    if (type === "open") queueMicrotask(() => fn({}));
  }
  send(data: string | ArrayBufferLike) {
    const event = JSON.parse(String(data));
    this.sent.push(event);
    if (event.type === "session.start") queueMicrotask(() => this.receive({ type: "session.started" }));
    if (event.type === "session.close") queueMicrotask(() => this.receive({ type: "session.closed", usage: { seconds: 1 } }));
  }
  receive(event: unknown) { for (const fn of this.handlers.get("message") ?? []) fn({ data: JSON.stringify(event) }); }
  close() { this.readyState = 3; }

  says(pcm: Int16Array) { this.receive({ type: "session.output_audio.delta", delta: int16ToBase64(pcm) }); }
  words(role: "input" | "output", delta: string) {
    this.receive({ type: `session.${role}_transcript.delta`, delta, start_ms: 0, end_ms: 1 });
  }
  get audioIn() { return this.sent.filter((event) => event.type === "session.input_audio.append").length; }
}

function agentWith(tools: unknown[] = []): IGloveRunnable {
  return { tools, getSystemPrompt: () => "You are Nova." } as unknown as IGloveRunnable;
}

async function call(config: Partial<RealtimeAgentConfig> = {}) {
  const socket = new LiveSocket();
  const adapter = new OpenAILiveAdapter({ getToken: () => "key", socketFactory: () => socket as never });
  const log: string[] = [];
  const heard = { ms: 0 };
  const realtime = new RealtimeAgent({ agent: agentWith(), adapter, host: true, ...config });
  realtime.on("user_said", (text) => log.push(`user: ${text}`));
  realtime.on("agent_said", (text) => log.push(`agent: ${text}`));
  await realtime.start();
  // A room listens to the adapter once the session has started.
  adapter.on("audio", (pcm) => { heard.ms += (pcm.length / RATE) * 1000; });
  for (const event of ["agent_speech_started", "agent_speech_stopped", "user_speech_started", "user_speech_stopped", "interrupted"] as const) {
    adapter.on(event, () => log.push(event));
  }
  return { socket, adapter, realtime, log, heard };
}

beforeEach(() => mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

test("after a barge-in the caller hears the next answer, and not the rest of the old one", async () => {
  const { socket, adapter, realtime, heard } = await call();
  socket.says(speech(200));
  assert.equal(heard.ms, 200);

  adapter.interrupt();
  // The cut-off sentence keeps arriving for a while.
  for (let i = 0; i < 6; i++) { socket.says(speech(100)); advance(100); }
  assert.equal(heard.ms, 200, "the caller heard the sentence they had cut off");

  advance(500);
  socket.says(speech(300));
  assert.equal(heard.ms, 500, "the call stayed silent after the barge-in");
  await realtime.stop();
});

test("output comes back even when the provider never pauses after a barge-in", async () => {
  const { socket, adapter, realtime, heard } = await call();
  adapter.interrupt();
  for (let i = 0; i < 60; i++) { socket.says(speech(100)); advance(100); }
  assert.ok(heard.ms >= 800 && heard.ms <= 1_100, `heard ${heard.ms} ms of 6000`);
  await realtime.stop();
});

test("without the host layer, recovery stays with the host", async () => {
  const { socket, adapter, realtime, heard, log } = await call({ host: undefined });
  adapter.interrupt();
  advance(10_000);
  socket.says(speech(100));
  socket.words("input", "Hello.");
  advance(10_000);
  assert.equal(heard.ms, 0);
  assert.deepEqual(log, ["interrupted"]);
  assert.equal(socket.audioIn, 0);
  await realtime.stop();
});

test("speech lasts as long as its audio plays, however fast it arrived, and a pause ends it", async () => {
  const { socket, realtime, log } = await call();
  // Three seconds in one burst: generated faster than it plays.
  for (let i = 0; i < 3; i++) socket.says(speech(1_000));
  assert.deepEqual(log, ["agent_speech_started"]);
  advance(3_600);
  assert.deepEqual(log, ["agent_speech_started"]);
  // Near-silence on the output is not speech.
  socket.says(quiet(400));
  advance(200);
  assert.deepEqual(log, ["agent_speech_started", "agent_speech_stopped"]);
  await realtime.stop();
});

test("fragments become whole utterances: the question, then its answer", async () => {
  const { socket, realtime, log } = await call();
  for (const word of ["What's", " the", " weather", " in", " Paris?"]) { socket.words("input", word); advance(150); }
  assert.deepEqual(log, ["user_speech_started"]);
  socket.words("output", "It's");
  socket.says(speech(500));
  socket.words("output", " sunny.");
  advance(2_000);
  assert.deepEqual(log, [
    "user_speech_started",
    "agent_speech_started",
    "user: What's the weather in Paris?",
    "user_speech_stopped",
    "agent: It's sunny.",
    "agent_speech_stopped",
  ]);
  await realtime.stop();
});

test("an agent that only says mm-hm does not cut the caller's sentence in two", async () => {
  const { socket, realtime, log } = await call();
  socket.words("input", "So I was thinking");
  advance(200);
  socket.words("output", "Mm-hm.");
  socket.says(speech(200));
  for (const word of [" that", " we", " could", " move", " it."]) { advance(200); socket.words("input", word); }
  advance(2_000);
  assert.deepEqual(log.filter((line) => line.includes(":")), ["agent: Mm-hm.", "user: So I was thinking that we could move it."]);
  await realtime.stop();
});

test("a caller who interrupts as the answer begins: question, answer, interruption, in that order", async () => {
  const { socket, adapter, realtime, log } = await call();
  socket.words("input", "Tell me about the engine.");
  advance(100);
  socket.words("output", "Well, first");
  socket.says(speech(300));
  advance(50);
  adapter.interrupt();
  socket.words("input", "Just the price.");
  advance(2_000);
  assert.deepEqual(log.filter((line) => line.includes(":")), ["user: Tell me about the engine.", "agent: Well, first", "user: Just the price."]);
  await realtime.stop();
});

test("an interruption keeps what was said and leaves out what nobody heard", async () => {
  const { socket, adapter, realtime, log } = await call();
  const captions: string[] = [];
  realtime.on("agent_delta", (text) => captions.push(text));
  socket.words("output", "The first thing");
  socket.says(speech(500));
  adapter.interrupt();
  socket.words("output", " is that the engine");
  advance(2_000);
  assert.deepEqual(log, ["agent_speech_started", "agent: The first thing", "interrupted", "agent_speech_stopped", "interrupted"]);
  assert.deepEqual(captions, ["The first thing"]);
  await realtime.stop();
});

test("resuming output does not drop a deferred tool, an interruption does", async () => {
  const ran: string[] = [];
  const hangUp = {
    name: "hang_up", description: "End the call", deferred: true, jsonSchema: { type: "object", properties: {} },
    run: async () => { ran.push("hang_up"); return { status: "success", data: null }; },
  };
  const { socket, adapter, realtime } = await call({ agent: agentWith([hangUp]) });
  adapter.interrupt();
  // The model hangs up while output is still off; it comes back a moment later.
  adapter.emit("tool_call", { callId: "c1", name: "hang_up", arguments: "{}" });
  await microtasks();
  advance(500);
  socket.says(speech(300));
  advance(1_500);
  await microtasks();
  assert.deepEqual(ran, ["hang_up"]);

  adapter.emit("tool_call", { callId: "c2", name: "hang_up", arguments: "{}" });
  await microtasks();
  adapter.interrupt();
  advance(10_000);
  await microtasks();
  assert.deepEqual(ran, ["hang_up"]);
  await realtime.stop();
});

test("the last words are told when the call ends in the middle of them", async () => {
  const { socket, realtime, log } = await call();
  socket.words("input", "Thanks,");
  socket.words("input", " bye.");
  await realtime.stop();
  assert.ok(log.includes("user: Thanks, bye."), log.join(" | "));
});

test("the end of a call keeps the order: the question, then the answer that was still being said", async () => {
  for (const end of ["stop", "disconnected"] as const) {
    const { socket, adapter, realtime, log } = await call();
    socket.words("output", "Which day?");
    socket.says(speech(2_000));
    advance(500);
    socket.words("input", "Friday.");
    if (end === "stop") await realtime.stop(); else adapter.emit("disconnected");
    assert.deepEqual(log.filter((entry) => /^(user|agent):/.test(entry)), ["agent: Which day?", "user: Friday."], end);
    await realtime.stop();
  }
});

test("words that arrive while the session closes are kept, and nothing else goes on", async () => {
  const { socket, realtime, log } = await call();
  socket.words("input", "Thanks,");
  const send = socket.send.bind(socket);
  let closing = false;
  socket.send = (data) => { if (JSON.parse(String(data)).type === "session.close") closing = true; else send(data); };
  const stopped = realtime.stop();
  await microtasks();
  assert.ok(closing);
  const before = { audio: socket.audioIn, spoke: log.filter((entry) => entry.startsWith("agent_speech")).length };
  socket.says(speech(100));
  socket.words("input", " bye.");
  socket.words("output", "Goodbye.");
  advance(900);
  assert.deepEqual({ audio: socket.audioIn, spoke: log.filter((entry) => entry.startsWith("agent_speech")).length }, before);
  socket.receive({ type: "session.closed", usage: { seconds: 1 } });
  await stopped;
  assert.deepEqual(log.filter((entry) => /^(user|agent):/.test(entry)), ["user: Thanks, bye.", "agent: Goodbye."]);
});

test("silence fills the holes in the microphone stream, at the pace of real time", async () => {
  const { socket, realtime } = await call();
  const mic = new Int16Array((RATE * 100) / 1000);
  // The microphone is live: nothing is added.
  for (let i = 0; i < 20; i++) { realtime.sendAudio(mic); advance(100); }
  assert.equal(socket.audioIn, 20);
  // Muted for ten seconds.
  advance(10_000);
  const filled = socket.audioIn - 20;
  assert.ok(filled >= 94 && filled <= 96, `${filled} frames of 100 ms in 10 s`);
  // And back.
  realtime.sendAudio(mic);
  advance(300);
  assert.equal(socket.audioIn, 20 + filled + 1);
  await realtime.stop();
  advance(5_000);
  assert.equal(socket.audioIn, 20 + filled + 1);
});

test("a socket that closes under the silence is no crash", async () => {
  const { socket, realtime } = await call();
  socket.readyState = 2;
  advance(5_000);
  assert.equal(socket.audioIn, 0);
  await realtime.stop().catch(() => {});
});

class Turns extends EventEmitter<S2SEvents> {
  readonly mode = "transport" as const;
  readonly isConnected = true;
  audioIn = 0;
  readonly inputFormat = { sampleRate: 16_000, channels: 1 as const, encoding: "pcm_s16le" as const };
  constructor(readonly capabilities?: S2SCapabilities) { super(); }
  sendAudio() { this.audioIn++; }
}

test("an adapter that reports turns itself is left alone, and gets silence only if it asks", () => {
  for (const audioInput of [undefined, "continuous"] as const) {
    const adapter = new Turns({ transcripts: "turns", speechLifecycle: "provider", ...(audioInput ? { audioInput } : {}) });
    const events: string[] = [];
    adapter.on("agent_speech_started", () => events.push("started"));
    adapter.on("agent_transcript_done", () => events.push("done"));
    const host = new S2SHost(adapter as unknown as S2SAdapter);
    host.start();
    adapter.emit("audio", speech(500), { sampleRate: RATE, channels: 1, encoding: "pcm_s16le" });
    advance(5_000);
    assert.deepEqual(events, []);
    assert.equal(adapter.audioIn > 0, audioInput === "continuous");
    host.stop();
    assert.equal(adapter.listenerCount("audio"), 0);
    assert.equal(adapter.listenerCount("interrupted"), 0);
  }
  const bare = new Turns();
  const host = new S2SHost(bare as unknown as S2SAdapter);
  host.start();
  assert.equal(bare.eventNames().length, 0);
  host.stop();
});
