import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  DisplayManager,
  Executor,
  Glove,
  MemoryStore,
  ToolPermissionDeferred,
  isTurnSuspended,
  toolResultAnswers,
  type Message,
  type ModelAdapter,
  type NotifySubscribersFunction,
  type Slot,
  type SubscriberAdapter,
  type ToolCall,
  type ToolCallContext,
} from "../src/index";

/** Reads and writes copies, as a store on disk or in a database does. */
class SerializingStore extends MemoryStore {
  override async getMessages() {
    return structuredClone(await super.getMessages());
  }
  override async appendMessages(messages: Array<Message>) {
    await super.appendMessages(structuredClone(messages));
  }
}

type Step = { text?: string; calls?: Array<Omit<ToolCall, "uid">> };

/** One response per model call. Calls are built fresh each time, and reported as `tool_use` when they have an id. */
function scripted(...steps: Array<Step>): ModelAdapter {
  return {
    name: "scripted",
    setSystemPrompt() {},
    async prompt(_request, notify: NotifySubscribersFunction) {
      const step = steps.shift();
      if (!step) throw new Error("The model was called more times than scripted.");
      const tool_calls = step.calls?.map((call) => ({ ...call }));
      for (const call of tool_calls ?? []) {
        if (call.id) await notify("tool_use", { id: call.id, name: call.tool_name, input: call.input_args });
      }
      return { messages: [{ sender: "agent", text: step.text ?? "", ...(tool_calls ? { tool_calls } : {}) }], tokens_in: 1, tokens_out: 1 };
    },
  };
}

/** A display manager whose permission prompts are decided later, by someone else. */
class DeferringDisplay extends DisplayManager {
  readonly asked: Array<Record<string, unknown>> = [];
  override async pushAndWait<I, O>(slot: Omit<Slot<I>, "id">): Promise<O> {
    if (slot.renderer !== "permission_request") return super.pushAndWait(slot);
    this.asked.push(slot.input as Record<string, unknown>);
    throw new ToolPermissionDeferred("Waiting for the person.");
  }
}

/** A display manager that approves every permission prompt and keeps what it was asked. */
class ApprovingDisplay extends DisplayManager {
  readonly asked: Array<Record<string, unknown>> = [];
  override async pushAndWait<I, O>(slot: Omit<Slot<I>, "id">): Promise<O> {
    if (slot.renderer !== "permission_request") return super.pushAndWait(slot);
    this.asked.push(slot.input as Record<string, unknown>);
    return true as O;
  }
}

interface Seen {
  /** The `call` each tool run was given, in order. */
  runs: Array<ToolCallContext | undefined>;
  /** The `call` each permission check was given, in order. */
  checks: Array<ToolCallContext | undefined>;
  /** Tool events, in order. */
  events: Array<{ type: string; id?: string; uid?: string; call_uid?: string }>;
}

function build(model: ModelAdapter, store: MemoryStore, display?: DisplayManager, seen: Seen = { runs: [], checks: [], events: [] }) {
  const glove = new Glove({ model, store, displayManager: display, systemPrompt: "You help.", compaction_config: { compaction_instructions: "Summarize" } });
  glove.fold({
    name: "look_up",
    description: "Look someone up",
    inputSchema: z.object({ who: z.string() }),
    do: async ({ who }, _display, _glove, _signal, _selection, call) => { seen.runs.push(call); return { status: "success", data: `${who} is at Northwind.` }; },
  });
  glove.fold({
    name: "send_email",
    description: "Send an email",
    inputSchema: z.object({ to: z.string() }),
    requiresPermission: (_input, call) => { seen.checks.push(call); return true; },
    do: async (_input, _display, _glove, _signal, _selection, call) => { seen.runs.push(call); return { status: "success", data: "sent" }; },
  });
  glove.fold({
    name: "end_call",
    description: "End the call",
    inputSchema: z.object({}),
    deferred: true,
    do: async (_input, _display, _glove, _signal, selection, call) => {
      assert.equal(selection, undefined, "a deferred tool still gets no selection");
      seen.runs.push(call);
      return { status: "success", data: "ended" };
    },
  });
  const subscriber: SubscriberAdapter = {
    async record(type, data) {
      if (!type.startsWith("tool_use")) return;
      const event = data as { id?: string; uid?: string; call_uid?: string };
      seen.events.push({ type, ...(event.id ? { id: event.id } : {}), ...(event.uid ? { uid: event.uid } : {}), ...(event.call_uid ? { call_uid: event.call_uid } : {}) });
    },
  };
  glove.addSubscriber(subscriber);
  return { agent: glove.build(), seen };
}

const callsOf = (messages: Message[]) => messages.flatMap((message) => message.tool_calls ?? []);
const resultsOf = (messages: Message[]) => messages.flatMap((message) => message.tool_results ?? []);

test("a tool is told which call it runs under, and the same id is on the call, its result and its events", async () => {
  const store = new SerializingStore("identity");
  const { agent, seen } = build(scripted({ calls: [{ id: "call-1", tool_name: "look_up", input_args: { who: "Lena" } }] }, { text: "Done." }), store);
  await agent.processRequest("Who is Lena?");

  const [call] = callsOf(await store.getMessages());
  const [result] = resultsOf(await store.getMessages());
  assert.match(call!.uid!, /^tc_/, "the stored call has Glove's id");
  assert.equal(call!.id, "call-1", "the provider's id is untouched");
  assert.equal(result!.call_uid, call!.uid, "the result names the call by Glove's id");
  assert.equal(result!.call_id, "call-1");
  assert.deepEqual(seen.runs, [{ uid: call!.uid, id: "call-1", name: "look_up" }], "the tool is given the call");
  assert.deepEqual(
    seen.events.map((event) => [event.type, event.id, event.uid]),
    [["tool_use", "call-1", call!.uid], ["tool_use_start", "call-1", call!.uid], ["tool_use_result", "call-1", call!.uid]],
    "every event of the call carries the same uid",
  );
  assert.equal(seen.events.at(-1)?.call_uid, call!.uid, "the result event also spells it as the stored result does");
});

test("a provider that repeats its ids still gets one uid per call", async () => {
  const store = new SerializingStore("repeats");
  const repeated = (who: string) => ({ id: "functions.look_up:0", tool_name: "look_up", input_args: { who } });
  const { agent, seen } = build(scripted({ calls: [repeated("Lena")] }, { calls: [repeated("Omar")] }, { text: "Done." }), store);
  await agent.processRequest("Who are Lena and Omar?");

  const calls = callsOf(await store.getMessages());
  const results = resultsOf(await store.getMessages());
  assert.equal(calls.length, 2);
  assert.notEqual(calls[0]!.uid, calls[1]!.uid, "two calls, two uids, one provider id");
  assert.deepEqual(results.map((result) => result.call_uid), calls.map((call) => call.uid));
  assert.deepEqual(seen.runs.map((call) => call?.uid), calls.map((call) => call.uid));
  // The provider's id alone would say both results answer both calls.
  assert.ok(toolResultAnswers(results[0]!, calls[0]!) && !toolResultAnswers(results[0]!, calls[1]!));
  assert.ok(toolResultAnswers(results[1]!, calls[1]!) && !toolResultAnswers(results[1]!, calls[0]!));
});

test("a call the provider gave no id still has a uid", async () => {
  const store = new SerializingStore("no-id");
  const { agent, seen } = build(scripted({ calls: [{ tool_name: "look_up", input_args: { who: "Lena" } }] }, { text: "Done." }), store);
  await agent.processRequest("Who is Lena?");

  const [call] = callsOf(await store.getMessages());
  const [result] = resultsOf(await store.getMessages());
  assert.ok(call!.uid);
  assert.equal(result!.call_uid, call!.uid);
  assert.equal(result!.call_id, undefined);
  assert.deepEqual(seen.runs, [{ uid: call!.uid, name: "look_up" }]);
});

test("the permission check and its prompt name the call the tool then runs under", async () => {
  const store = new SerializingStore("permission");
  const display = new ApprovingDisplay();
  const { agent, seen } = build(scripted({ calls: [{ id: "call-send", tool_name: "send_email", input_args: { to: "lena@example.com" } }] }, { text: "Sent." }), store, display);
  await agent.processRequest("Tell Lena.");

  const uid = seen.runs[0]?.uid;
  assert.ok(uid);
  assert.equal(seen.checks[0]?.uid, uid, "requiresPermission sees the call");
  assert.equal(display.asked[0]?.toolCallUid, uid, "the prompt carries the uid");
  assert.equal(display.asked[0]?.toolCallId, "call-send", "and still the provider's id");
});

test("a run that is retried after throwing sees the same call", async () => {
  const executor = new Executor(2);
  const attempts: Array<ToolCallContext | undefined> = [];
  executor.registerTool({
    name: "flaky",
    description: "Fails once",
    input_schema: z.object({}),
    async run(_input, _handOver, _signal, _selection, call) {
      attempts.push(call);
      if (attempts.length === 1) throw new Error("try again");
      return { status: "success", data: "ok" };
    },
  });
  const call: ToolCall = { tool_name: "flaky", input_args: {} };
  executor.addToolCallToStack(call);
  const [result] = await executor.executeToolStack();

  assert.equal(result?.result.status, "success");
  assert.equal(attempts.length, 2);
  assert.ok(call.uid, "the executor gave the call a uid");
  assert.deepEqual(attempts.map((attempt) => attempt?.uid), [call.uid, call.uid]);
  assert.equal(result?.call_uid, call.uid);
});

test("a deferred tool is told its call, and its outcome names it", async () => {
  const store = new SerializingStore("deferred");
  const { agent, seen } = build(scripted({ calls: [{ id: "call-end", tool_name: "end_call", input_args: {} }] }, { text: "Goodbye." }), store);
  await agent.processRequest("That's all.");

  const messages = await store.getMessages();
  const [call] = callsOf(messages);
  const [acknowledgement] = resultsOf(messages);
  const outcome = messages.flatMap((message) => message.deferred_tool_results ?? [])[0];
  assert.equal(acknowledgement!.deferred, true);
  assert.equal(acknowledgement!.call_uid, call!.uid);
  assert.equal(outcome!.call_uid, call!.uid);
  assert.deepEqual(seen.runs, [{ uid: call!.uid, id: "call-end", name: "end_call" }]);
  assert.deepEqual(
    seen.events.map((event) => [event.type, event.uid]),
    [["tool_use", call!.uid], ["tool_use_deferred", call!.uid], ["tool_use_start", call!.uid], ["tool_use_result", call!.uid]],
  );
});

test("a call resumed in another process keeps the uid its permission prompt carried", async () => {
  const store = new SerializingStore("resumed");
  const asking = new DeferringDisplay();
  const first = build(scripted({ calls: [{ id: "call-send", tool_name: "send_email", input_args: { to: "lena@example.com" } }] }), store, asking);
  const error = await first.agent.processRequest("Tell Lena.").then(() => undefined, (cause: unknown) => cause);
  assert.ok(isTurnSuspended(error));
  const asked = asking.asked[0]?.toolCallUid;
  assert.ok(asked, "whoever answers the prompt knows which call it is for");
  assert.equal(error.pending[0]?.uid, asked);

  // A new process: a fresh Glove over the same store, with the person's decision stored.
  await store.setPermission("send_email", "granted", { to: "lena@example.com" });
  const second = build(scripted({ text: "Sent." }), store, new DeferringDisplay());
  await second.agent.resumeToolCalls?.();

  assert.equal(second.seen.runs[0]?.uid, asked, "the tool runs under the call that was approved");
  const [result] = resultsOf(await store.getMessages());
  assert.equal(result!.call_uid, asked);
});

test("a step whose calls have no provider ids resumes at the call that is still waiting", async () => {
  const store = new SerializingStore("no-id-resume");
  const calls = [
    { tool_name: "look_up", input_args: { who: "Lena" } },
    { tool_name: "send_email", input_args: { to: "lena@example.com" } },
  ];
  const first = build(scripted({ calls }), store, new DeferringDisplay());
  await first.agent.processRequest("Look Lena up, then tell her.").catch(() => undefined);
  assert.deepEqual(first.seen.runs.map((call) => call?.name), ["look_up"]);

  await store.setPermission("send_email", "granted", { to: "lena@example.com" });
  const second = build(scripted({ text: "Done." }), store, new DeferringDisplay());
  const result = await second.agent.resumeToolCalls?.();

  assert.equal(result?.messages.at(-1)?.text, "Done.", "the turn carried on");
  assert.deepEqual(second.seen.runs.map((call) => call?.name), ["send_email"], "only the waiting call ran");
});

test("after a restart, a queued call is not confused with a later call that reuses its provider id", async () => {
  const store = new SerializingStore("queue-recovery");
  const first = build(
    scripted(
      { calls: [{ id: "call_0", tool_name: "end_call", input_args: {} }] },
      { calls: [{ id: "call_0", tool_name: "send_email", input_args: { to: "lena@example.com" } }] },
    ),
    store,
    new DeferringDisplay(),
  );
  await first.agent.processRequest("Tell Lena, then hang up.").catch(() => undefined);
  assert.deepEqual(first.seen.runs, [], "one call is queued and the other is waiting for a decision");

  await store.setPermission("send_email", "granted", { to: "lena@example.com" });
  const second = build(scripted({ text: "Goodbye." }), store, new DeferringDisplay());
  await second.agent.resumeToolCalls?.();

  assert.deepEqual(second.seen.runs.map((call) => call?.name), ["send_email", "end_call"], "each call ran once, as its own tool");
  const outcomes = (await store.getMessages()).flatMap((message) => message.deferred_tool_results ?? []);
  assert.deepEqual(outcomes.map((outcome) => [outcome.tool_name, outcome.result.status]), [["end_call", "success"]]);
});

test("history stored before calls had a uid is still matched by the provider's id", () => {
  assert.ok(toolResultAnswers({ call_id: "call-1" }, { id: "call-1" }));
  assert.ok(toolResultAnswers({ call_id: "call-1" }, { id: "call-1", uid: "tc_new" }), "a legacy result answers a call that has since been given a uid");
  assert.ok(toolResultAnswers({ call_id: "call-1", call_uid: "tc_new" }, { id: "call-1" }), "and the other way round");
  assert.ok(!toolResultAnswers({ call_id: "call-1", call_uid: "tc_a" }, { id: "call-1", uid: "tc_b" }), "two uids that differ decide it");
  assert.ok(!toolResultAnswers({}, {}), "no ids, no match");
});
