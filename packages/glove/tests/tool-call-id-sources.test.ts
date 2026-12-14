import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  Executor,
  Glove,
  MemoryStore,
  defaultToolCallIds,
  resolveToolCallIds,
  type Message,
  type ModelAdapter,
  type NotifySubscribersFunction,
  type SubscriberAdapter,
  type ToolCall,
  type ToolCallContext,
  type ToolCallIdAdapter,
  type ToolCallSeed,
} from "../src/index";

type Step = { text?: string; calls?: Array<Omit<ToolCall, "uid">> };

/**
 * One response per model call. `wait: false` reports calls and text the way
 * some adapters do: without waiting for one event to be delivered before
 * sending the next.
 */
function scripted(steps: Array<Step>, options: { wait?: boolean; announce?: boolean } = {}): ModelAdapter {
  return {
    name: "scripted",
    setSystemPrompt() {},
    async prompt(_request, notify: NotifySubscribersFunction) {
      const step = steps.shift();
      if (!step) throw new Error("The model was called more times than scripted.");
      const tool_calls = step.calls?.map((call) => ({ ...call }));
      if (options.announce !== false) {
        for (const call of tool_calls ?? []) {
          if (!call.id) continue;
          const sent = notify("tool_use", { id: call.id, name: call.tool_name, input: call.input_args });
          const after = notify("text_delta", { text: `after ${call.id}` });
          if (options.wait !== false) await Promise.all([sent, after]);
          else { void sent.catch(() => undefined); void after.catch(() => undefined); }
        }
      }
      return { messages: [{ sender: "agent", text: step.text ?? "", ...(tool_calls ? { tool_calls } : {}) }], tokens_in: 1, tokens_out: 1 };
    },
  };
}

/** Numbers its ids, keeps what it was asked, and can take its time. */
class Counter implements ToolCallIdAdapter {
  readonly asked: Array<ToolCallSeed> = [];
  constructor(private readonly prefix: string, private readonly delayMs?: number) {}
  newToolCallUid(call: ToolCallSeed): string | Promise<string> {
    this.asked.push(call);
    const uid = `${this.prefix}-${this.asked.length}`;
    if (this.delayMs === undefined) return uid;
    // Later ids arrive sooner, so order has to be kept by Glove, not by luck.
    return new Promise((resolve) => setTimeout(() => resolve(uid), Math.max(0, this.delayMs! - this.asked.length * 5)));
  }
}

/** A store that issues the ids itself, as one backed by a database would. */
class IssuingStore extends MemoryStore {
  readonly issued: Array<string> = [];
  async newToolCallUid(call: ToolCallSeed): Promise<string> {
    const uid = `${this.identifier}:${call.tool_name}:${this.issued.length + 1}`;
    this.issued.push(uid);
    return uid;
  }
}

interface Seen {
  runs: Array<ToolCallContext | undefined>;
  events: Array<{ type: string; id?: string; uid?: string; call_uid?: string; text?: string }>;
}

function build(model: ModelAdapter, config: { store?: MemoryStore; toolCallIds?: ToolCallIdAdapter } = {}) {
  const seen: Seen = { runs: [], events: [] };
  const store = config.store ?? new MemoryStore("ids");
  const glove = new Glove({
    model,
    store,
    ...(config.toolCallIds ? { toolCallIds: config.toolCallIds } : {}),
    systemPrompt: "You help.",
    compaction_config: { compaction_instructions: "Summarize" },
  });
  glove.fold({
    name: "look_up",
    description: "Look something up.",
    inputSchema: z.object({ q: z.string() }),
    async do(input, _display, _glove, _signal, _selection, call) {
      seen.runs.push(call);
      return { status: "success", data: `found ${input.q}` };
    },
  });
  const subscriber: SubscriberAdapter = {
    async record(type, data) {
      if (type === "tool_use" || type === "tool_use_start" || type === "tool_use_result" || type === "text_delta") {
        seen.events.push({ type, ...(data as Record<string, unknown>) } as Seen["events"][number]);
      }
    },
  };
  glove.addSubscriber(subscriber);
  return { agent: glove.build(), store, seen };
}

const calls = (messages: Array<Message>) => messages.flatMap((message) => message.tool_calls ?? []);
const results = (messages: Array<Message>) => messages.flatMap((message) => message.tool_results ?? []);
const twoCalls: Array<Step> = [
  { calls: [{ tool_name: "look_up", input_args: { q: "a" }, id: "p1" }, { tool_name: "look_up", input_args: { q: "b" }, id: "p2" }] },
  { text: "done" },
];

test("with nothing configured, uids come from the default source", async () => {
  const { agent, store, seen } = build(scripted(structuredClone(twoCalls)));
  assert.equal(agent.toolCallIds, defaultToolCallIds);
  await agent.processRequest("go");
  const stored = calls(await store.getMessages());
  assert.equal(stored.length, 2);
  for (const call of stored) assert.match(call.uid ?? "", /^tc_/);
  assert.notEqual(stored[0]!.uid, stored[1]!.uid);
  assert.deepEqual(seen.runs.map((call) => call?.uid), stored.map((call) => call.uid));
});

test("an id source given to Glove names every call, and is told which call it is naming", async () => {
  const ids = new Counter("run-7");
  const { agent, store, seen } = build(scripted(structuredClone(twoCalls)), { toolCallIds: ids });
  assert.equal(agent.toolCallIds, ids);
  await agent.processRequest("go");

  assert.deepEqual(ids.asked, [
    { tool_name: "look_up", input_args: { q: "a" }, id: "p1" },
    { tool_name: "look_up", input_args: { q: "b" }, id: "p2" },
  ], "asked once per call");
  const messages = await store.getMessages();
  assert.deepEqual(calls(messages).map((call) => call.uid), ["run-7-1", "run-7-2"]);
  assert.deepEqual(results(messages).map((result) => result.call_uid), ["run-7-1", "run-7-2"]);
  assert.deepEqual(seen.runs.map((call) => call?.uid), ["run-7-1", "run-7-2"]);
  assert.deepEqual(seen.events.filter((event) => event.type === "tool_use").map((event) => event.uid), ["run-7-1", "run-7-2"]);
  assert.deepEqual(seen.events.filter((event) => event.type === "tool_use_result").map((event) => event.call_uid), ["run-7-1", "run-7-2"]);
});

test("a store that issues ids is the source when none is given", async () => {
  const store = new IssuingStore("conv-1");
  const { agent, seen } = build(scripted(structuredClone(twoCalls)), { store });
  await agent.processRequest("go");
  assert.deepEqual(store.issued, ["conv-1:look_up:1", "conv-1:look_up:2"]);
  assert.deepEqual(calls(await store.getMessages()).map((call) => call.uid), store.issued);
  assert.deepEqual(seen.runs.map((call) => call?.uid), store.issued);
});

test("an id source given to Glove wins over the store's", async () => {
  const store = new IssuingStore("conv-2");
  const ids = new Counter("explicit");
  const { agent } = build(scripted(structuredClone(twoCalls)), { store, toolCallIds: ids });
  await agent.processRequest("go");
  assert.deepEqual(store.issued, []);
  assert.deepEqual(calls(await store.getMessages()).map((call) => call.uid), ["explicit-1", "explicit-2"]);
});

test("the order is: given, then the store, then the default", () => {
  const given = new Counter("given");
  const issuing = new IssuingStore("s");
  assert.equal(resolveToolCallIds(given, issuing), given);
  assert.notEqual(resolveToolCallIds(undefined, issuing), defaultToolCallIds);
  assert.equal(resolveToolCallIds(undefined, new MemoryStore("plain")), defaultToolCallIds);
  assert.equal(resolveToolCallIds(), defaultToolCallIds);
});

test("a store handed over at build brings its own ids; an id source given to Glove stays", async () => {
  const store = new IssuingStore("late");
  const followsStore = new Glove({ model: scripted([]), systemPrompt: "x", compaction_config: { compaction_instructions: "s" } });
  assert.equal(followsStore.toolCallIds, defaultToolCallIds);
  const built = followsStore.build(store);
  assert.equal(await built.toolCallIds!.newToolCallUid({ tool_name: "t", input_args: {} }), "late:t:1");

  const ids = new Counter("kept");
  const keeps = new Glove({ model: scripted([]), toolCallIds: ids, systemPrompt: "x", compaction_config: { compaction_instructions: "s" } });
  assert.equal(keeps.build(new IssuingStore("unused")).toolCallIds, ids);
});

test("a slow id source keeps events in the order the adapter sent them, awaited or not", async () => {
  for (const wait of [true, false]) {
    const ids = new Counter("slow", 30);
    const { agent, store, seen } = build(scripted(structuredClone(twoCalls), { wait }), { toolCallIds: ids });
    await agent.processRequest("go");
    const streamed = seen.events.filter((event) => event.type === "tool_use" || event.type === "text_delta");
    assert.deepEqual(
      streamed.map((event) => (event.type === "tool_use" ? `call ${event.id} ${event.uid}` : event.text)),
      ["call p1 slow-1", "after p1", "call p2 slow-2", "after p2"],
      `wait: ${wait}`,
    );
    assert.deepEqual(calls(await store.getMessages()).map((call) => call.uid), ["slow-1", "slow-2"], "the stored calls match their events");
  }
});

test("calls the adapter never announced are named when its response arrives", async () => {
  const ids = new Counter("late", 5);
  const { agent, store, seen } = build(scripted(structuredClone(twoCalls), { announce: false }), { toolCallIds: ids });
  await agent.processRequest("go");
  assert.deepEqual(calls(await store.getMessages()).map((call) => call.uid), ["late-1", "late-2"]);
  assert.deepEqual(seen.runs.map((call) => call?.uid), ["late-1", "late-2"]);
});

test("an id source that fails fails the request, and no tool runs", async () => {
  for (const wait of [true, false]) {
    const failing: ToolCallIdAdapter = { newToolCallUid: async () => { throw new Error("the id service is down"); } };
    const { agent, store, seen } = build(scripted(structuredClone(twoCalls), { wait }), { toolCallIds: failing });
    await assert.rejects(agent.processRequest("go"), /the id service is down/, `wait: ${wait}`);
    assert.deepEqual(seen.runs, []);
    assert.deepEqual(calls(await store.getMessages()), [], "a call without an id is not saved");
  }
});

test("an id source that returns nothing usable is refused", async () => {
  for (const bad of ["", undefined, 7]) {
    const { agent, seen } = build(scripted(structuredClone(twoCalls)), { toolCallIds: { newToolCallUid: () => bad as unknown as string } });
    await assert.rejects(agent.processRequest("go"), /must return a non-empty string/);
    assert.deepEqual(seen.runs, []);
  }
});

test("an Executor run by hand asks its id source for a call that has no uid", async () => {
  const seen: Array<ToolCallContext | undefined> = [];
  const tool = {
    name: "ping",
    description: "Ping.",
    input_schema: z.object({}),
    run: async (_input: unknown, _handOver: unknown, _signal: unknown, _selection: unknown, call?: ToolCallContext) => {
      seen.push(call);
      return { status: "success" as const, data: "pong" };
    },
  };
  const fromStore = new Executor(0, new IssuingStore("exec"));
  fromStore.tools = [tool];
  fromStore.addToolCallToStack({ tool_name: "ping", input_args: {} });
  fromStore.addToolCallToStack({ tool_name: "ping", input_args: {}, uid: "already" });
  const out = await fromStore.executeToolStack();
  assert.deepEqual(out.map((result) => result.call_uid), ["exec:ping:1", "already"]);
  assert.deepEqual(seen.map((call) => call?.uid), ["exec:ping:1", "already"]);

  const given = new Executor(0, new IssuingStore("ignored"), new Counter("mine"));
  given.tools = [tool];
  given.addToolCallToStack({ tool_name: "ping", input_args: {} });
  assert.deepEqual((await given.executeToolStack()).map((result) => result.call_uid), ["mine-1"]);
});
