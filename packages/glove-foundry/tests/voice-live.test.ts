// A call on GPT-Live, which has no turns: the real adapter behind voiceCall
// and the WebSocket room, with only the provider's socket faked.
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { afterEach, test } from "node:test";
import { Effect } from "effect";
import { Glove, MemoryStore, type IGloveRunnable, type Message, type ModelAdapter, type PromptRequest } from "glove-core";
import { InMemoryGoalAdapter, useGoalRunner } from "glove-memory";
import { OpenAILiveAdapter, s2sDrivenModel, type OpenAILiveConfig } from "glove-voice-s2s";
import { WebSocket } from "ws";
import { z } from "zod";
import type { AgentHandlerContext } from "../src/definition.js";
import { createDelegatorTools, type FoundryDelegationUpdate } from "../src/delegation.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";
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
  /** It hands over what the caller asked for. */
  handsOver(id: string) { this.receive({ type: "session.delegation.created", delegation: { id, type: "delegation", target: "client" } }); }
  get audioIn() { return this.sent.filter((event) => event.type === "session.input_audio.append").length; }
}

/** Ends the calls of a test, also when it has failed: an open one keeps the process alive. */
const calls: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const end of calls.splice(0)) await end(); });

async function liveCall(
  realtime: Partial<NonNullable<VoiceCallOptions["realtime"]>> = {},
  thinking: { agent?: IGloveRunnable; live?: Partial<OpenAILiveConfig>; call?: Partial<VoiceCallOptions>; context?: Record<string, unknown> } = {},
) {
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
  const trace: Array<{ type: string; data?: any }> = [];
  const context = {
    runId: "run_live", agentId: "nova", workspaceId: "shop", request: { source: { kind: "direct" } }, conversationId: "live-conversation", messageText: "", signal: controller.signal,
    emit: (event: { type: string }) => { trace.push(event); if (event.type === "foundry.voice.room.ready") ready(); },
    onDelegationUpdate: (handler: typeof deliver) => { deliver = handler; return async () => {}; },
    onMeshMessage: nothing, onTerminal: nothing, onVault: nothing, ...thinking.context,
  } as unknown as AgentHandlerContext;
  const agent = thinking.agent ?? {
    addSubscriber() {}, removeSubscriber() {}, tools: [], getSystemPrompt: () => "You are Nova.",
    store: { appendMessages: async (messages: Message[]) => { saved.push(...messages); } },
  } as unknown as IGloveRunnable;

  const running = voiceCall({
    room: webSocketRoom({ port, token: "t" }),
    realtime: {
      adapter: new OpenAILiveAdapter({ getToken: () => "key", socketFactory: () => live as never, ...thinking.live }),
      // The same behaviour as by default, with shorter pauses.
      host: { pauseMs: 100, utteranceGapMs: 200, resumeAfterMs: 100, silenceAfterMs: 100 },
      ...realtime,
    },
    ...thinking.call,
  })(agent, context) as Promise<VoiceCallResult>;
  calls.push(() => { controller.abort(); return Promise.race([running.catch(() => {}), wait(2_000)]); });
  await Promise.race([opened, running]);

  const page = new WebSocket(`ws://127.0.0.1:${port}/call?token=t`);
  calls.unshift(async () => page.terminate());
  const shown: Array<Record<string, unknown>> = [];
  const heard = { ms: 0 };
  page.on("message", (data, isBinary) => {
    if (isBinary) heard.ms += ((data as Buffer).byteLength / 2 / 16_000) * 1000;
    else shown.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  await new Promise<void>((resolve) => page.on("open", () => resolve()));
  await wait(50);
  return {
    live, saved, page, shown, heard, trace, running, cancel: () => controller.abort(), deliver: (update: FoundryDelegationUpdate) => deliver([update]),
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

// ── GPT-Live only talks, and the agent's own loop does the thinking ──────────

/** An agent whose text model plays a script, with a tool that takes its time and one that needs an approval. */
function thinkingAgent(...script: Array<Partial<Message>>) {
  const requests: Array<{ messages: Message[]; tools: string[] }> = [];
  const textModel: ModelAdapter = {
    name: "thinker",
    setSystemPrompt() {},
    async prompt(request: PromptRequest) {
      requests.push({ messages: [...request.messages], tools: (request.tools ?? []).map((tool) => tool.name) });
      return { messages: [{ sender: "agent", text: "", ...(script.shift() ?? { text: "Nothing more." }) }], tokens_in: 1, tokens_out: 1 };
    },
  };
  let finish!: () => void;
  const slow = new Promise<void>((resolve) => { finish = resolve; });
  const store = new MemoryStore("call");
  const agent = new Glove({
    store, systemPrompt: "You run the front desk.", compaction_config: { compaction_instructions: "Summarize." },
    model: s2sDrivenModel({ provider: "openai-live", delegation: "client", textModel }),
  })
    .fold({ name: "book", description: "Book an appointment.", inputSchema: z.object({ day: z.string() }), async do({ day }) { await slow; return { status: "success", data: `booked ${day}` }; } })
    .fold({ name: "refund", description: "Give money back.", inputSchema: z.object({}), requiresPermission: true, async do() { return { status: "success", data: null }; } })
    .fold({ name: "glove_foundry_sleep", description: "Sleep.", inputSchema: z.object({}), async do() { return { status: "success", data: null }; } })
    .build();
  const said = async () => (await store.getMessages()).map((message) =>
    message.tool_calls?.length ? "calls" : message.tool_results?.length ? "result" : message.framework_context === "host" ? "(request)"
      : message.framework_context ? `(${message.framework_context})` : `${message.sender}: ${message.text}`);
  return { agent, requests, finish, said };
}
const client = { delegation: "client" } as const;
const books = { tool_calls: [{ tool_name: "book", input_args: { day: "Friday" }, id: "call_1" }] };

test("the agent's own loop works on what GPT-Live hands over, and nothing lands in the middle of its turn", async () => {
  const { agent, requests, finish, said } = thinkingAgent(books, { text: "Booked for Friday." });
  const call = await liveCall({}, { agent, live: client });
  assert.deepEqual(call.live.sent[0].session.delegation, { type: "client" });
  call.live.words("input", "Book me in for Friday.");
  call.live.handsOver("item_1");
  await wait(600);
  assert.ok(requests[0]!.tools.includes("book"));
  assert.ok(!requests[0]!.tools.some((name) => name === "refund" || name === "glove_foundry_sleep"), "an approval or a sleep in the middle of a call");

  // Everything else goes on meanwhile: talk, news, and the caller typing.
  call.live.words("output", "One moment.");
  call.live.says(100);
  await wait(300);
  call.live.words("input", "Thanks.");
  call.page.send(JSON.stringify({ t: "say", text: "My number is A0042." }));
  await wait(400);
  call.deliver({ kind: "question", delegationId: "dlg_1", agent: "research", task: "find the invoice", question: "Which year?" } as FoundryDelegationUpdate);
  await wait(100);
  const question = call.live.told.at(-1)!;
  assert.match(question, /Which year\?/);
  assert.match(question, /backend/);
  assert.doesNotMatch(question, /glove_foundry_reply/, "the voice model was told to call a tool it doesn't have");
  assert.deepEqual(await said(), ["user: Book me in for Friday.", "(request)", "calls"]);

  finish();
  await wait(100);
  assert.deepEqual(call.live.sent.filter((event) => event.delegation_id).map((event) => [event.type, event.delegation_id, event.content]), [
    ["session.commentary.append", "item_1", "Booked for Friday."],
  ]);
  const saved = await said();
  assert.deepEqual(saved.slice(0, 5), ["user: Book me in for Friday.", "(request)", "calls", "result", "agent: Booked for Friday."]);
  assert.deepEqual(saved.slice(5).sort(), ["(event)", "agent: One moment.", "user: My number is A0042.", "user: Thanks."].sort());
  assert.deepEqual(call.shown.filter((message) => message.t === "tool").map((message) => message.phase).at(-1), "done");
  assert.deepEqual(call.trace.filter((event) => event.type.startsWith("foundry.voice.request")).map((event) => [event.type, event.data]), [
    ["foundry.voice.request.started", { ids: ["item_1"] }],
    ["foundry.voice.request.finished", { ids: ["item_1"] }],
  ]);
  await call.hangUp();
});

for (const cancelled of [false, true]) {
  test(`a turn that is running when the call ends is ${cancelled ? "given up when the run is cancelled" : "finished first"}`, async () => {
    const { agent, finish, said } = thinkingAgent(books, { text: "Booked for Friday." });
    const call = await liveCall({}, { agent, live: client, call: { idleMs: 50 } });
    call.live.words("input", "Book Friday, bye.");
    call.live.handsOver("item_1");
    await wait(600);
    let over = false;
    void call.running.then(() => { over = true; });
    call.page.close();
    await wait(200);
    assert.ok(call.trace.some((event) => event.type === "foundry.voice.call.ended"));
    assert.equal(over, false, "the run ended with the booking half done");
    if (cancelled) call.cancel();
    else finish();
    const result = await call.running;
    finish();
    assert.equal(result.endedBecause, "idle");
    assert.equal((await said()).includes("agent: Booked for Friday."), !cancelled);
  });
}

test("a call that keeps no transcript can't leave the thinking to a model that reads it", async () => {
  const { agent } = thinkingAgent();
  await assert.rejects(liveCall({}, { agent, live: client, call: { transcript: false } }), /transcript/);
});

test("events are told while the agent's loop is at work, and hanging up doesn't wait for it", async () => {
  const { agent, finish, said } = thinkingAgent(books, { text: "Booked for Friday." });
  let handle!: (handled: any) => unknown;
  const call = await liveCall({}, {
    agent, live: client,
    call: { idleMs: 50, events: { accept: () => true } },
    context: { data: new MemoryFoundryDataAdapter(), onEvent(handler: typeof handle) { handle = handler; return async () => {}; } },
  });
  const acknowledged: string[] = [];
  // Events go to the model with the system role, which GPT-Live takes as instructions.
  const told = () => call.live.sent.filter((sent) => sent.type === "session.instructions.append").map((sent) => sent.content as string).at(-1) ?? "";
  const event = (id: string, content: string) =>
    void handle({ id, event: { id, source: "shop", content }, ack: () => { acknowledged.push(id); } });
  call.live.words("input", "Book Friday.");
  call.live.handsOver("item_1");
  await wait(700);

  event("evt_1", "The parcel has shipped.");
  await wait(100);
  assert.match(told(), /parcel/);
  call.live.says(100);
  await wait(300);
  event("evt_2", "The invoice is paid.");
  await wait(800);
  assert.match(told(), /invoice/, "one line that waits held up the next event");
  assert.deepEqual(acknowledged, [], "acknowledged before it was saved");
  // Delivered again, because nobody has acknowledged it.
  event("evt_1", "The parcel has shipped.");

  call.page.close();
  await wait(300);
  assert.ok(call.live.sent.some((sent) => sent.type === "session.close"), "the session stayed open for the length of the turn");
  finish();
  const result = await call.running;
  assert.equal(result.eventsTold, 2);
  assert.deepEqual([...new Set(acknowledged)].sort(), ["evt_1", "evt_2"]);
  assert.deepEqual((await said()).slice(-3), ["agent: Booked for Friday.", "(event)", "(event)"]);
});

test("news told during a turn is there for the next one, however slowly it is noted down", async () => {
  const { agent, requests, finish } = thinkingAgent(books, { text: "Booked for Friday." }, { text: "It has shipped, and it's paid." });
  const data = new MemoryFoundryDataAdapter();
  const put = data.putEventReceipt.bind(data);
  data.putEventReceipt = (receipt) => receipt.transcriptMessageId ? Effect.delay(put(receipt), 1_500) : put(receipt);
  let handle!: (handled: any) => unknown;
  const call = await liveCall({}, {
    agent, live: client, call: { events: { accept: () => true } },
    context: { data, onEvent(handler: typeof handle) { handle = handler; return async () => {}; } },
  });
  const event = (id: string, content: string) => void handle({ id, event: { id, source: "shop", content }, ack: () => {} });
  call.live.words("input", "Book Friday.");
  call.live.handsOver("item_1");
  await wait(700);
  event("evt_1", "The parcel has shipped.");
  await wait(100);
  call.live.says(100);
  await wait(300);
  event("evt_2", "The invoice is paid.");
  await wait(100);

  call.live.words("input", "Any news?");
  call.live.handsOver("item_2");
  finish();
  await wait(1_000);
  const next = requests.at(-1)!.messages.map((message) => message.text).join("\n");
  assert.match(next, /Any news\?/);
  assert.match(next, /parcel has shipped[\s\S]*invoice is paid/);
  await call.hangUp();
});

test("goals move on a call, and GPT-Live knows what to hand over and whom the agent can ask", async () => {
  const { agent } = thinkingAgent(
    { tool_calls: [{ tool_name: "glove_goal_update", input_args: { goalKey: "who", completed: ["name"], reason: "The caller said it.", ifVersion: 1 }, id: "call_1" }] },
    { text: "Thanks, Ada. What is it about?" },
  );
  for (const tool of createDelegatorTools({ emit() {} } as never, [{ agent: "researcher", description: "Finds out about companies." }] as never, () => {})) agent.fold(tool);
  const { runner } = useGoalRunner(agent, new InMemoryGoalAdapter(), { scope: { subject: "caller", key: "intake" } });
  await runner.start({ key: "intake", goals: [
    { key: "who", title: "Who is calling", objective: "Know the caller", items: [{ key: "name", label: "Name" }] },
    { key: "why", title: "Why they call", objective: "Know the reason", items: [{ key: "reason", label: "Reason" }] },
  ] }, "A new call");

  const call = await liveCall({}, { agent, live: client });
  const told = call.live.sent[0].session.instructions as string;
  assert.equal(told.slice(told.indexOf("The backend can:")).split("Delegate each answer")[0], [
    "The backend can:",
    "- Book an appointment.",
    "It has helpers for longer or specialist work:",
    "- researcher: Finds out about companies.",
    "The backend also records what the caller tells you, and can only do that when you delegate. ",
  ].join("\n"));

  call.live.words("input", "I'm Ada.");
  call.live.handsOver("item_1");
  await wait(700);
  assert.equal((await runner.status())!.activeGoal, "why");
  const sent = call.live.sent.slice(1).filter((event) => event.type !== "session.input_audio.append");
  const goals = sent.findIndex((event) => /active_goal=.why/.test(event.content ?? ""));
  assert.ok(goals >= 0 && goals < sent.findIndex((event) => event.delegation_id === "item_1"), "the answer came before the goal it leads to");
  await call.hangUp();
});
