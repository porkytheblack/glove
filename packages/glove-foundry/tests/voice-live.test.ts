// A call on GPT-Live, which has no turns: the real adapter behind voiceCall
// and the WebSocket room, with only the provider's socket faked.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import type { IGloveRunnable, Message } from "glove-core";
import { OpenAILiveAdapter } from "glove-voice-s2s";
import { WebSocket } from "ws";
import type { AgentHandlerContext } from "../src/definition.js";
import type { FoundryDelegationUpdate } from "../src/delegation.js";
import { voiceCall, webSocketRoom, type VoiceCallOptions, type VoiceCallResult } from "../src/voice.js";

const RATE = 24_000;
const speech = (ms: number) => Buffer.from(new Int16Array((RATE * ms) / 1000).fill(4_000).buffer).toString("base64");
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
  says(ms: number) { this.receive({ type: "session.output_audio.delta", delta: speech(ms) }); }
  words(role: "input" | "output", delta: string) {
    this.receive({ type: `session.${role}_transcript.delta`, delta, start_ms: 0, end_ms: 1 });
  }
  /** What the app asked the model to say. */
  get told() { return this.sent.filter((event) => event.type === "session.commentary.append").map((event) => event.content as string); }
  get audioIn() { return this.sent.filter((event) => event.type === "session.input_audio.append").length; }
}

async function liveCall(realtime: Partial<NonNullable<VoiceCallOptions["realtime"]>> = {}) {
  const probe = createServer();
  const port = await new Promise<number>((resolve) => probe.listen(0, "127.0.0.1", () => resolve((probe.address() as { port: number }).port)));
  await new Promise((resolve) => probe.close(resolve));

  const live = new LiveSocket();
  const saved: Message[] = [];
  let deliver!: (updates: ReadonlyArray<FoundryDelegationUpdate>) => void | Promise<void>;
  let ready!: () => void;
  const opened = new Promise<void>((resolve) => { ready = resolve; });
  const controller = new AbortController();
  const nothing = () => async () => {};
  const context = {
    runId: "run_live", request: { source: { kind: "direct" } }, conversationId: "live-conversation", messageText: "", signal: controller.signal,
    emit: (event: { type: string }) => { if (event.type === "foundry.voice.room.ready") ready(); },
    onDelegationUpdate: (handler: typeof deliver) => { deliver = handler; return async () => {}; },
    onMeshMessage: nothing, onTerminal: nothing, onVault: nothing,
  } as unknown as AgentHandlerContext;
  const agent = {
    addSubscriber() {}, removeSubscriber() {}, tools: [], getSystemPrompt: () => "You are Nova.",
    store: { appendMessages: async (messages: Message[]) => { saved.push(...messages); } },
  } as unknown as IGloveRunnable;

  const running = voiceCall({
    room: webSocketRoom({ port, token: "t" }),
    realtime: {
      adapter: new OpenAILiveAdapter({ getToken: () => "key", socketFactory: () => live as never }),
      // The same behaviour as by default, with shorter pauses.
      host: { pauseMs: 100, utteranceGapMs: 200, resumeAfterMs: 100, silenceAfterMs: 100 },
      ...realtime,
    },
  })(agent, context) as Promise<VoiceCallResult>;
  await opened;

  const page = new WebSocket(`ws://127.0.0.1:${port}/call?token=t`);
  const shown: Array<Record<string, unknown>> = [];
  const heard = { ms: 0 };
  page.on("message", (data, isBinary) => {
    if (isBinary) heard.ms += ((data as Buffer).byteLength / 2 / 16_000) * 1000;
    else shown.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  await new Promise<void>((resolve) => page.on("open", () => resolve()));
  await wait(50);
  return {
    live, saved, page, shown, heard, deliver: (update: FoundryDelegationUpdate) => deliver([update]),
    async hangUp() { page.close(); controller.abort(); return running; },
  };
}

test("GPT-Live goes on speaking after a barge-in, and the transcript has both sides", async () => {
  const call = await liveCall();
  call.live.words("input", "Tell me");
  call.live.words("input", " about the engine.");
  call.live.words("output", "Well, first");
  call.live.says(300);
  await wait(50);
  assert.equal(Math.round(call.heard.ms), 300);

  call.page.send(JSON.stringify({ t: "barge_in" }));
  await wait(50);
  call.live.says(50);
  assert.ok(call.shown.some((message) => message.t === "clear"));
  call.live.words("input", "Just the price.");
  await wait(300);
  assert.equal(Math.round(call.heard.ms), 300, "the rest of the cut-off sentence was played");

  call.live.words("output", "Forty euros.");
  call.live.says(200);
  await wait(450);
  assert.equal(Math.round(call.heard.ms), 500, "the caller heard nothing after the barge-in");
  assert.deepEqual(call.shown.filter((message) => message.t === "state").map((message) => message.state).at(-1), "listening");

  call.live.words("input", "Bye.");
  const result = await call.hangUp();
  assert.deepEqual(call.saved.map((message) => [message.sender, message.text]), [
    ["user", "Tell me about the engine."],
    ["agent", "Well, first"],
    ["user", "Just the price."],
    ["agent", "Forty euros."],
    ["user", "Bye."],
  ]);
  assert.equal(result.turns, 2);
});

test("news waits for the end of what GPT-Live is saying", async () => {
  const call = await liveCall();
  call.live.says(500);
  await wait(50);
  call.deliver({ kind: "result", delegationId: "dlg_1", agent: "research", task: "find the invoice", result: "Invoice 42 is paid." } as FoundryDelegationUpdate);
  await wait(300);
  assert.deepEqual(call.live.told, [], "told over the agent");
  await wait(500);
  assert.equal(call.live.told.length, 1);
  assert.match(call.live.told[0]!, /Invoice 42 is paid/);
  await call.hangUp();
});

test("a caller whose microphone stops still has a live line", async () => {
  const call = await liveCall();
  await wait(1_000);
  assert.ok(call.live.audioIn >= 7 && call.live.audioIn <= 11, `${call.live.audioIn} frames of 100 ms in about a second`);
  await call.hangUp();
});

test("a room that knows its own playback turns the host layer off", async () => {
  const call = await liveCall({ host: false });
  call.live.says(100);
  call.live.words("input", "Hello.");
  await wait(500);
  assert.equal(call.live.audioIn, 0);
  assert.equal(call.shown.some((message) => message.t === "state" && message.state === "speaking"), false);
  await call.hangUp();
  assert.deepEqual(call.saved, []);
});
