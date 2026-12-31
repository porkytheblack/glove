// GPT-Live only talks, and the agent's own loop does the thinking: the real
// adapter, RealtimeAgent and a real Glove, with only the provider's socket and
// the text model faked. Time is mocked, because how long the caller's last
// words take to arrive is part of it.

import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { Glove, MemoryStore, type GloveFoldArgs, type Message, type ModelAdapter, type PromptRequest } from "glove-core";
import { z } from "zod";
import { OpenAILiveAdapter, type OpenAILiveConfig } from "../src/openai-live";
import { int16ToBase64 } from "../src/pcm";
import { RealtimeAgent, s2sDrivenModel, type RealtimeAgentConfig } from "../src/realtime-agent";

const RATE = 24_000;
const speech = (ms: number) => new Int16Array((RATE * ms) / 1000).fill(4_000);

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

  says(ms: number) { this.receive({ type: "session.output_audio.delta", delta: int16ToBase64(speech(ms)) }); }
  words(role: "input" | "output", delta: string) {
    this.receive({ type: `session.${role}_transcript.delta`, delta, start_ms: 0, end_ms: 1 });
  }
  handsOver(id: string, target = "client") {
    this.receive({ type: "session.delegation.created", event_id: `event_${id}`, offset_ms: 1, delegation: { id, type: "delegation", target } });
  }
  /** What went back about the requests that were handed over. */
  get answers() {
    return this.sent.filter((event) => event.delegation_id).map((event) => [event.type.split(".")[1], event.delegation_id, event.content]);
  }
}

type Reply = Partial<Message> | Error;
/** A text model that plays a script. A step can be a promise, for a turn that takes its time. */
function textModel(...script: Array<Reply | Promise<Reply> | ((request: PromptRequest) => Reply | Promise<Reply>)>) {
  const requests: Array<{ said: string[]; tools: string[]; system: string }> = [];
  let system = "";
  const model: ModelAdapter = {
    name: "thinker",
    setSystemPrompt(prompt) { system = prompt; },
    async prompt(request, notify) {
      requests.push({ said: request.messages.map(line), tools: (request.tools ?? []).map((tool) => tool.name), system });
      const step = script.shift() ?? { text: "Nothing more." };
      const reply = await (typeof step === "function" ? step(request) : step);
      if (reply instanceof Error) throw reply;
      for (const { id, tool_name, input_args } of reply.tool_calls ?? []) await notify("tool_use", { id: id!, name: tool_name, input: input_args });
      return { messages: [{ sender: "agent", text: "", ...reply }], tokens_in: 1, tokens_out: 1 };
    },
  };
  return { model, requests };
}

const uses = (tool_name: string, input_args: unknown = {}, id = `call_${tool_name}`): Partial<Message> => ({ tool_calls: [{ tool_name, input_args, id }] });

/** A message in short: who said what, and which tools were called and answered. */
function line(message: Message): string {
  if (message.tool_calls?.length) return `calls ${message.tool_calls.map((call) => call.tool_name).join(", ")}`;
  if (message.tool_results?.length) return `result ${message.tool_results.map(({ tool_name, result }) => `${tool_name} ${result.status}`).join(", ")}`;
  if (message.framework_context === "host") return message.text.startsWith("[") ? message.text : "(request)";
  if (message.framework_context) return `(${message.framework_context})`;
  return `${message.sender === "agent" ? "agent" : "caller"}: ${message.text}`;
}

const book: GloveFoldArgs<any> = {
  name: "book",
  description: "Book an appointment.\nLong rules that the voice model has no use for.",
  inputSchema: z.object({ day: z.string() }),
  async do({ day }) { return { status: "success", data: `booked ${day}`, renderData: { secret: true } }; },
};

async function call(
  model: ModelAdapter,
  options: {
    tools?: GloveFoldArgs<any>[]; live?: Partial<OpenAILiveConfig>; realtime?: Partial<RealtimeAgentConfig>;
    prepare?: (glove: Glove) => unknown;
  } = {},
) {
  const sockets: LiveSocket[] = [];
  const store = new MemoryStore("call");
  const builder = new Glove({
    store,
    model: s2sDrivenModel({
      provider: "openai-live", delegation: "client", textModel: model,
      apiKey: "key", socketFactory: () => { sockets.push(new LiveSocket()); return sockets.at(-1) as never; }, ...options.live,
    }),
    systemPrompt: "You run the front desk.",
    compaction_config: { compaction_instructions: "Summarize." },
    modelRetries: 0,
  });
  for (const tool of options.tools ?? [book]) builder.fold(tool);
  options.prepare?.(builder);
  const agent = builder.build();
  const realtime = new RealtimeAgent({ agent, ...options.realtime });
  const log: string[] = [];
  const errors: string[] = [];
  realtime.on("delegation_started", (ids) => log.push(`started ${ids.join("+")}`));
  realtime.on("delegation_finished", ({ ids, error }) => log.push(`finished ${ids.join("+")}${error ? ` (${error.name})` : ""}`));
  realtime.on("tool_started", (name) => log.push(`${name} started`));
  realtime.on("tool_finished", (name, result: any) => log.push(`${name} ${result.status}`));
  realtime.on("error", (error) => errors.push(error.message));
  await realtime.start();
  return {
    socket: sockets[0]!, sockets, realtime, agent, log, errors,
    said: async () => (await store.getMessages()).map(line),
  };
}

/** Let everything that is ready run, then move the clock in small steps, doing so after each. */
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
const advance = async (ms: number) => {
  await settle();
  for (let left = ms; left > 0; left -= 50) { mock.timers.tick(Math.min(50, left)); await settle(); }
};
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => mock.timers.enable({ apis: ["setInterval", "setTimeout", "Date"], now: 1_000_000 }));
afterEach(() => mock.timers.reset());

test("the session leaves the thinking to the app, and tells the voice model what can be handed over", async () => {
  const { model } = textModel();
  const { socket, realtime } = await call(model, { live: { instructions: "Speak briefly.", acknowledgementDelayMs: 800 } });
  const { session } = socket.sent[0];
  assert.deepEqual(session.delegation, { type: "client", acknowledgement_delay_ms: 800 }, "a Responses setting in this mode is refused");
  assert.match(session.instructions, /^Speak briefly\.\n\n# Handing requests over/);
  assert.match(session.instructions, /\n- Book an appointment\.(\n|$)/);
  assert.doesNotMatch(session.instructions, /Long rules/);
  assert.equal(realtime.delegates, true);

  // Nothing has changed, so there is nothing to tell.
  socket.sent.length = 0;
  await realtime.refreshSession();
  assert.deepEqual(socket.sent, []);
  await realtime.stop();
});

test("tools that are added on a call are told in words, never as an update the session refuses", async () => {
  const { model } = textModel();
  const { socket, realtime, agent } = await call(model, { live: { instructions: "Speak briefly." } });
  socket.sent.length = 0;
  agent.fold({ ...book, name: "cancel", description: "Cancel an appointment." });
  await realtime.refreshSession();
  assert.ok(socket.sent.length > 0);
  assert.ok(socket.sent.every((event) => event.type === "session.instructions.append"));
  assert.match(socket.sent.map((event) => event.content).join(""), /- Cancel an appointment\./);
  await realtime.stop();
});

test("the voice model is told of subagents and skills by name, and not of Glove's own bookkeeping", async () => {
  const { model } = textModel(uses("book", { day: "Friday" }), { text: "Booked." });
  const child = () => ({}) as never;
  const { socket, realtime } = await call(model, {
    tools: [{
      ...book,
      async do({ day }, _display, glove) {
        glove.fold({ ...book, name: "cancel", description: "Cancel an appointment." });
        return { status: "success", data: `booked ${day}` };
      },
    }],
    prepare: (glove) => glove
      .defineSubAgent({ name: "checker", description: "Checks figures against the books.", factory: child })
      .defineSubAgent({ name: "scout", factory: child })
      .defineSkill({ name: "refund-rules", description: "When money can be given back.", exposeToAgent: true, handler: () => "Never." })
      .defineSkill({ name: "hidden", handler: () => "Only for people." }),
  });
  assert.ok(realtime.exposedTools.some((tool) => tool.name === "glove_update_tasks"), "the store has a task list");
  const told = socket.sent[0].session.instructions as string;
  assert.equal(told.slice(told.indexOf("The backend can:")), [
    "The backend can:",
    "- Book an appointment.",
    "It has helpers for longer or specialist work:",
    "- checker: Checks figures against the books.",
    "- scout",
    "It has instructions of its own on:",
    "- refund-rules: When money can be given back.",
  ].join("\n"));

  // What a turn changed is known before its answer is told, and told once.
  socket.words("input", "Book Friday.");
  socket.handsOver("item_1");
  await advance(600);
  const appended = () => socket.sent.filter((event) => event.type === "session.instructions.append").map((event) => event.content).join("");
  assert.match(appended(), /- Cancel an appointment\./);
  assert.ok(socket.sent.findLastIndex((event) => event.type === "session.instructions.append") < socket.sent.findIndex((event) => event.delegation_id));
  const before = appended();
  socket.words("input", "Thanks. Is that all?");
  socket.handsOver("item_2");
  await advance(1_500);
  assert.equal(socket.answers.length, 2);
  assert.equal(appended(), before);
  await realtime.stop();
});

test("what the caller says is worth handing over when the agent keeps it", async () => {
  const kept = (name: string, description: string): GloveFoldArgs<any> => ({ ...book, name, description });
  const { model } = textModel();
  const plain = await call(model);
  assert.doesNotMatch(plain.socket.sent[0].session.instructions, /records what the caller/);
  const { socket, realtime } = await call(model, {
    tools: [
      kept("glove_goal_status", "Read the goal set."), kept("glove_goal_update", "Record named checklist items."),
      kept("glove_memory_find", "Find nodes by name."), kept("glove_memory_get", "Read one node."),
    ],
  });
  const told = socket.sent[0].session.instructions as string;
  assert.match(told, /The backend can:\n- Look up what it remembers from before\.\nThe backend also records what the caller tells you/);
  assert.match(told, /Delegate each answer the caller gives to a question of yours/);
  assert.doesNotMatch(told, /goal set|checklist|node/);
  await plain.realtime.stop();
  await realtime.stop();
});

test("the adapter answers only requests of this session, aloud or silently, cut between words", async () => {
  let socket!: LiveSocket;
  const adapter = new OpenAILiveAdapter({
    getToken: () => "key", socketFactory: () => (socket = new LiveSocket()) as never, delegation: "client", delegationInstructions: "",
  });
  await adapter.connect({ instructions: "Be kind.", tools: [] });
  assert.equal(socket.sent[0].session.instructions, "Be kind.");
  const ids: string[] = [], errors: string[] = [];
  adapter.on("delegation", ({ id }) => ids.push(id));
  adapter.on("error", (error) => errors.push(error.message));

  socket.handsOver("item_1");
  socket.handsOver("item_1");
  socket.handsOver("resp_1", "responses");
  assert.deepEqual(ids, ["item_1"]);

  socket.sent.length = 0;
  adapter.answerDelegation("item_1", "Looking.", { speak: false });
  adapter.answerDelegation("item_1", "Thursday at two.");
  adapter.answerDelegation("item_9", "Whose is this?");
  assert.deepEqual(socket.answers, [["thinking", "item_1", "Looking."], ["commentary", "item_1", "Thursday at two."]]);
  assert.match(errors[0]!, /item_9/);

  socket.sent.length = 0;
  const long = "The next free appointment is on Thursday. ".repeat(40);
  adapter.answerDelegation("item_1", long);
  const pieces = socket.sent.map((event) => event.content as string);
  assert.equal(pieces.join(""), long);
  assert.ok(pieces.length > 1 && pieces.every((piece) => Buffer.byteLength(piece) <= 500));
  assert.ok(pieces.slice(0, -1).every((piece) => piece.endsWith(" ")), "a word was cut in two");

  await adapter.disconnect();
  await adapter.connect({});
  adapter.answerDelegation("item_1", "Too late.");
  assert.match(errors.at(-1)!, /item_1/);
  await adapter.disconnect();
});

test("a request handed over runs a turn of the agent's own loop, and its reply is told", async () => {
  const { model, requests } = textModel(uses("book", { day: "Friday" }), { text: "Booked for Friday at two." });
  const { socket, realtime, log, said } = await call(model);
  socket.words("output", "Good morning, how can I help?");
  socket.says(500);
  await advance(1_500);
  socket.words("input", "Book me in for");
  // It comes before the sentence has been transcribed to its end.
  socket.handsOver("item_1");
  await advance(200);
  socket.words("input", " Friday.");
  assert.equal(requests.length, 0, "the turn began on half a sentence");
  await advance(500);

  assert.deepEqual(requests[0]!.said, [
    "[The call begins.]",
    "agent: Good morning, how can I help?",
    "caller: Book me in for Friday.",
    "(request)",
  ]);
  assert.equal(requests[0]!.system, "You run the front desk.");
  assert.deepEqual(socket.answers, [["commentary", "item_1", "Booked for Friday at two."]]);
  assert.deepEqual(log, ["started item_1", "book started", "book success", "finished item_1"]);
  assert.deepEqual(await said(), [
    "agent: Good morning, how can I help?",
    "caller: Book me in for Friday.",
    "(request)",
    "calls book",
    "result book success",
    "agent: Booked for Friday at two.",
  ]);
  await realtime.stop();
});

test("the question comes before the yes that answers it", async () => {
  const { model, requests } = textModel({ text: "Done." });
  const { socket, realtime } = await call(model);
  socket.words("input", "Is Friday free?");
  await advance(1_200);
  socket.words("output", "It is. Shall I book it?");
  socket.says(2_000);
  await advance(1_000);
  // Said into the end of the question, which counts as open until a pause.
  socket.words("input", "Yes.");
  socket.handsOver("item_1");
  await advance(500);
  assert.deepEqual(requests[0]!.said.slice(0, 3), ["caller: Is Friday free?", "agent: It is. Shall I book it?", "caller: Yes."]);
  await realtime.stop();
});

test("a question the agent talks on from is there when the request comes late", async () => {
  const { model, requests } = textModel({ text: "Done." });
  const { socket, realtime } = await call(model);
  socket.words("output", "Shall I book it?");
  socket.says(4_000);
  await advance(500);
  socket.words("input", "Yes.");
  await advance(1_500);
  socket.words("output", " Right, one moment.");
  socket.handsOver("item_1");
  await advance(500);
  assert.ok(requests[0]!.said.some((entry) => /Shall I book it\?/.test(entry)), requests[0]!.said.join(" | "));
  await realtime.stop();
});

test("what is said during a turn is saved after it, and requests that came in meanwhile share the next", async () => {
  const thinking = later<Reply>();
  const { model, requests } = textModel(uses("book", { day: "Thursday" }), thinking.promise, { text: "Moved to Friday, and it costs forty euros." });
  const { socket, realtime, log, said } = await call(model);
  socket.words("input", "Book Thursday.");
  socket.handsOver("item_1");
  await advance(500);
  assert.equal(requests.length, 2, "the turn is at its second step");

  socket.words("output", "One moment.");
  await advance(1_100);
  socket.words("input", "No, Friday.");
  socket.handsOver("item_2");
  await advance(1_500);
  socket.words("input", "And what does it cost?");
  socket.handsOver("item_3");
  await advance(1_500);
  assert.equal(requests.length, 2, "two turns at once");
  assert.deepEqual((await said()).at(-1), "result book success", "something landed in the middle of a turn");

  thinking.resolve({ text: "Booked for Thursday." });
  await advance(500);
  assert.deepEqual(requests[2]!.said, [
    "caller: Book Thursday.",
    "(request)",
    "calls book",
    "result book success",
    "agent: Booked for Thursday.",
    "agent: One moment.",
    "caller: No, Friday.",
    "caller: And what does it cost?",
    "(request)",
  ]);
  assert.deepEqual(socket.answers.map(([kind, id]) => [kind, id]), [["commentary", "item_1"], ["thinking", "item_2"], ["commentary", "item_3"]]);
  assert.match(socket.answers.at(-1)![2], /forty euros/);
  assert.deepEqual(log.filter((entry) => /started item|finished/.test(entry)), ["started item_1", "finished item_1", "started item_2+item_3", "finished item_2+item_3"]);
  await realtime.stop();
});

test("tools that don't belong on a call are not offered, and one called all the same is refused before anybody is asked", async () => {
  let ran = 0;
  const pay: GloveFoldArgs<any> = {
    name: "pay", description: "Pay a bill.", inputSchema: z.object({}), requiresPermission: true,
    async do() { ran++; return { status: "success", data: null }; },
  };
  const { model, requests } = textModel(uses("pay"), { text: "I can't pay on a call." }, { text: "Yes?" });
  const { socket, realtime, agent, said } = await call(model, { tools: [book, pay], realtime: { excludeTools: ["pay"] } });
  assert.doesNotMatch(socket.sent[0].session.instructions, /Pay a bill/);
  socket.words("input", "Pay it.");
  socket.handsOver("item_1");
  await advance(600);
  assert.ok(requests[0]!.tools.includes("book") && !requests[0]!.tools.includes("pay"));
  assert.ok((await said()).includes("result pay error"));
  assert.equal(ran, 0);
  assert.deepEqual(socket.answers.at(-1), ["commentary", "item_1", "I can't pay on a call."]);

  // A text turn that no call has started gets everything, on the same model.
  await agent.processRequest("Hello");
  assert.ok(requests.at(-1)!.tools.includes("pay"));
  await realtime.stop();
});

test("an excluded tool is refused by where the call comes from, not by the id a provider gives it", async () => {
  const ran: string[] = [];
  const pay: GloveFoldArgs<any> = {
    name: "pay", description: "Pay a bill.", inputSchema: z.object({ by: z.string() }),
    async do({ by }) { ran.push(by); return { status: "success", data: null }; },
  };
  let agent!: Glove;
  const { model } = textModel(
    { text: "", tool_calls: [{ tool_name: "pay", input_args: { by: "no id" } }] },
    { text: "I can't." },
  );
  // Some models run their own loop within one request, and their calls through the host.
  const own = model.prompt.bind(model);
  model.prompt = async (request, notify, signal) => {
    if (signal) {
      await notify("tool_use", { id: "own_1", uid: "uid_1", name: "pay", input: {} });
      await agent.runToolCall({ name: "pay", input: { by: "own loop" }, uid: "uid_1" }, { inTurn: true });
      // The person presses a button meanwhile.
      await agent.runToolCall({ name: "pay", input: { by: "button" }, uid: "uid_2" });
    }
    return own(request, async (event, data) => { await notify(event, data); }, signal);
  };
  const live = await call(model, { tools: [pay], realtime: { excludeTools: ["pay"] } });
  agent = live.agent as Glove;
  live.socket.words("input", "Pay it.");
  live.socket.handsOver("item_1");
  await advance(600);
  assert.deepEqual(ran, ["button"]);
  assert.deepEqual(live.socket.answers.at(-1), ["commentary", "item_1", "I can't."]);
  await live.realtime.stop();
});

test("a request that waits for a text turn doesn't take that turn's tools away", async () => {
  let paid = 0;
  const pay: GloveFoldArgs<any> = {
    name: "pay", description: "Pay a bill.", inputSchema: z.object({}),
    async do() { paid++; return { status: "success", data: null }; },
  };
  const typing = later<Reply>();
  const { model } = textModel(typing.promise, { text: "Paid." }, { text: "It is paid." });
  const { socket, realtime, agent, log } = await call(model, { tools: [pay], realtime: { excludeTools: ["pay"] } });
  const typed = agent.processRequest("Pay it, please.");
  await settle();
  socket.words("input", "Is it paid?");
  socket.handsOver("item_1");
  await advance(600);
  assert.deepEqual(log, ["started item_1"]);
  typing.resolve(uses("pay"));
  await typed;
  assert.equal(paid, 1);
  await advance(100);
  assert.deepEqual(socket.answers, [["commentary", "item_1", "It is paid."]]);
  await realtime.stop();
});

test("a request that could not be saved is not worked on, and the next one is", async () => {
  const { model, requests } = textModel({ text: "Moved to Friday." });
  const { socket, realtime, agent, errors } = await call(model);
  const append = agent.store.appendMessages.bind(agent.store);
  let broken = true;
  agent.store.appendMessages = async (messages) => { if (broken && messages[0]!.text === "Cancel it.") throw new Error("disk full"); return append(messages); };
  socket.words("input", "Cancel it.");
  socket.handsOver("item_1");
  await advance(600);
  assert.equal(requests.length, 0, "the model worked on a conversation without the request");
  assert.match(socket.answers.at(-1)![2], /may not have been done/);
  assert.match(errors.join(" | "), /disk full \| What the caller said could not be saved/);
  broken = false;
  socket.words("input", "Move it to Friday.");
  socket.handsOver("item_2");
  await advance(600);
  assert.deepEqual(socket.answers.at(-1), ["commentary", "item_2", "Moved to Friday."]);
  await realtime.stop();
});

test("a turn that a subscriber keeps from starting doesn't hold up what is said, or the end of the call", async () => {
  const { model } = textModel({ text: "Yes." });
  const { socket, realtime, agent, said } = await call(model);
  let refuse = true;
  agent.addSubscriber({ async record(type) { if (type === "turn_start" && refuse) { refuse = false; throw new Error("no turns now"); } } });
  socket.words("input", "Are you open?");
  socket.handsOver("item_1");
  await advance(600);
  assert.match(socket.answers.at(-1)![2], /may not have been done/);
  socket.words("input", "Hello?");
  await advance(1_200);
  assert.deepEqual(await said(), ["caller: Are you open?", "caller: Hello?"]);
  await realtime.stop();
  await realtime.settled();
});

test("a deferred tool doesn't run when the caller hangs up before the goodbye could be given", async () => {
  let hungUp = 0;
  const hangUp: GloveFoldArgs<any> = {
    name: "hang_up", description: "End the call.", inputSchema: z.object({}), deferred: true,
    async do() { hungUp++; return { status: "success", data: "ended" }; },
  };
  const reading = later<void>();
  const { model } = textModel(uses("hang_up"), { text: "Goodbye!" });
  const { socket, realtime, agent } = await call(model, { tools: [hangUp] });
  const read = agent.store.getMessages.bind(agent.store);
  agent.store.getMessages = async () => {
    const messages = await read();
    if (messages.at(-1)?.text === "Goodbye!") await reading.promise;
    return messages;
  };
  socket.words("input", "Bye.");
  socket.handsOver("item_1");
  await advance(600);
  const stopped = realtime.stop();
  await advance(100);
  reading.resolve();
  await advance(6_000);
  await stopped;
  await realtime.settled();
  assert.deepEqual([hungUp, socket.answers], [0, []]);
});

test("a request handed over at the very end is worked on with the last words", async () => {
  const { model, requests } = textModel({ text: "Cancelled." });
  const { socket, realtime } = await call(model);
  socket.words("input", "Cancel");
  socket.handsOver("item_1");
  const send = socket.send.bind(socket);
  socket.send = (data) => { if (JSON.parse(String(data)).type !== "session.close") send(data); };
  const stopped = realtime.stop();
  const settled = realtime.settled();
  await advance(600);
  socket.words("input", " Friday, bye.");
  socket.receive({ type: "session.closed", usage: { seconds: 1 } });
  await stopped;
  await settled;
  assert.deepEqual(requests.map(({ said }) => said), [["caller: Cancel Friday, bye.", "(request)"]]);
});

test("a turn that fails is told too, without what went wrong inside, and the next one works", async () => {
  const { model } = textModel(new Error("401 invalid key sk-123"), { text: "It's open until six." });
  const { socket, realtime, errors, log } = await call(model);
  socket.words("input", "When do you close?");
  socket.handsOver("item_1");
  await advance(600);
  assert.equal(socket.answers.length, 1, "dead air");
  assert.doesNotMatch(socket.answers[0]![2], /401|sk-/);
  assert.match(errors[0]!, /401/);

  socket.words("input", "Try again.");
  socket.handsOver("item_2");
  await advance(600);
  assert.deepEqual(socket.answers.at(-1), ["commentary", "item_2", "It's open until six."]);
  assert.deepEqual(log, ["started item_1", "finished item_1 (Error)", "started item_2", "finished item_2"]);
  await realtime.stop();
});

test("hanging up doesn't stop what was begun, and a new call hears nothing of the old one's ids", async () => {
  const thinking = later<Reply>();
  const { model } = textModel(uses("book", { day: "Friday" }), thinking.promise);
  const { socket, sockets, realtime, errors, said } = await call(model);
  socket.words("input", "Book Friday, bye.");
  socket.handsOver("item_1");
  await advance(600);
  await realtime.stop();
  await realtime.start();
  let done = false;
  const settled = realtime.settled().then(() => { done = true; });
  await settle();
  assert.equal(done, false);
  thinking.resolve({ text: "Booked for Friday." });
  await settled;
  assert.deepEqual((await said()).at(-1), "agent: Booked for Friday.");
  assert.equal(sockets.length, 2);
  assert.deepEqual(sockets.flatMap(({ answers }) => answers), []);
  assert.deepEqual(errors, []);
  await realtime.stop();
});

test("cancelling gives up on the running turn and on the requests that wait", async () => {
  const { model, requests } = textModel((_request) => new Promise(() => {}), { text: "Hello." });
  const { socket, realtime, log, errors } = await call(model);
  model.prompt = ((prompt) => (request, notify, signal) => Promise.race([
    prompt(request, notify, signal),
    new Promise<never>((_resolve, reject) => signal?.addEventListener("abort", () => reject(signal.reason))),
  ]))(model.prompt.bind(model));
  socket.words("input", "Look it up.");
  socket.handsOver("item_1");
  await advance(500);
  socket.handsOver("item_2");
  realtime.cancelDelegations();
  await realtime.settled();
  await advance(600);
  assert.equal(requests.length, 1);
  assert.deepEqual(log, ["started item_1", "finished item_1 (AbortError)"]);
  assert.deepEqual([socket.answers, errors], [[], []]);
  await realtime.stop();
});

for (const cutOff of [false, true]) {
  test(`a deferred tool ${cutOff ? "doesn't run when the caller interrupts the goodbye" : "waits until the goodbye has been heard"}`, async () => {
    let hungUp = 0;
    const hangUp: GloveFoldArgs<any> = {
      name: "hang_up", description: "End the call.", inputSchema: z.object({}), deferred: true,
      async do() { hungUp++; return { status: "success", data: "ended" }; },
    };
    const { model } = textModel(uses("hang_up"), { text: "Goodbye!" });
    const { socket, realtime, said } = await call(model, { tools: [hangUp] });
    socket.words("input", "That's all, bye.");
    socket.handsOver("item_1");
    await advance(600);
    assert.deepEqual(socket.answers, [["commentary", "item_1", "Goodbye!"]], "the reply waits for the tool that waits for the reply");
    assert.equal(hungUp, 0);
    socket.says(1_000);
    await advance(500);
    assert.equal(hungUp, 0, "hung up in the middle of the goodbye");
    if (cutOff) realtime.adapter.interrupt();
    await advance(1_500);
    assert.equal(hungUp, cutOff ? 0 : 1);
    assert.equal(socket.answers.length, 1, "the goodbye was given twice");
    const silent = socket.sent.filter((event) => event.type === "session.instructions.append" && /deferred_tool_result/.test(event.content));
    assert.match(silent.map((event) => event.content).join(""), cutOff ? /Did not run/ : /ended/);
    assert.ok((await said()).includes("(deferred_tools)"));
    await realtime.stop();
  });
}

test("an agent with nothing to think with is refused before a call", () => {
  const slot = { provider: "openai-live", delegation: "client", apiKey: "key" } as const;
  for (const model of [s2sDrivenModel(slot), s2sDrivenModel("front")]) {
    assert.throws(
      () => new RealtimeAgent({ agent: { model, tools: [] } as any, adapter: new OpenAILiveAdapter({ getToken: () => "key", delegation: "client" }) }),
      /textModel/,
    );
  }
  // The same slot is fine when the provider does the thinking.
  new RealtimeAgent({ agent: { model: s2sDrivenModel({ ...slot, delegation: "responses" }), tools: [] } as any });
});

test("a call can leave saving to the app, which goes through the same order", async () => {
  const { model, requests } = textModel({ text: "Yes." });
  const { socket, realtime, said } = await call(model, { realtime: { transcript: false } });
  realtime.on("user_said", (text) => void realtime.save([{ sender: "user", text: `${text} (line 1)` }]));
  socket.words("input", "Are you open?");
  socket.handsOver("item_1");
  await advance(600);
  assert.deepEqual(requests[0]!.said, ["caller: Are you open? (line 1)", "(request)"]);
  assert.equal((await said()).filter((entry) => entry.startsWith("caller")).length, 1);
  await realtime.stop();
});

test("nothing of a finished call stays on the agent", async () => {
  const { model } = textModel({ text: "Yes." });
  const { realtime, agent } = await call(model);
  const subscribers = (agent as any).subscribers.length;
  await realtime.stop();
  await settle();
  assert.equal((agent as any).subscribers.length, subscribers - 1);
  assert.equal((agent as any).toolCallGuards.size, 0);
  assert.equal((agent as any).deferredToolGates.size, 0);
});
