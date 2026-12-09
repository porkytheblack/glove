import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  DisplayManager,
  Executor,
  Glove,
  MemoryStore,
  ToolPermissionDeferred,
  deferredToolAcknowledgement,
  deferredToolResultsMessage,
  isDeferredToolResultsMessage,
  isTurnSuspended,
  type Message,
  type ModelAdapter,
  type Slot,
  type StoreAdapter,
  type SubscriberAdapter,
} from "../src/index";

type Answer = Message | (() => Message | Promise<Message>);

/** One answer per model call, in order; every request it was sent is kept. */
function scripted(...answers: Array<Answer>): ModelAdapter & { readonly seen: Message[][] } {
  const seen: Message[][] = [];
  return {
    name: "scripted",
    seen,
    setSystemPrompt() {},
    async prompt({ messages }) {
      seen.push(structuredClone(messages));
      const answer = answers.shift();
      if (!answer) throw new Error("The model was called more times than scripted.");
      return { messages: [typeof answer === "function" ? await answer() : answer], tokens_in: 1, tokens_out: 1 };
    },
  };
}

const endCall = { id: "call-end", tool_name: "end_call", input_args: { reason: "done" } };
const lookUp = { id: "call-look", tool_name: "look_up", input_args: { who: "Lena" } };
const sendEmail = { id: "call-send", tool_name: "send_email", input_args: { to: "lena@example.com" } };

interface Built {
  agent: ReturnType<Glove["build"]>;
  /** What happened, in order: tools that ran and events of interest. */
  log: string[];
}

function build(model: ModelAdapter, store: StoreAdapter, options: { display?: DisplayManager; endCall?: (reason: string) => Promise<unknown> | unknown; permission?: boolean } = {}): Built {
  const log: string[] = [];
  const glove = new Glove({ model, store, displayManager: options.display, systemPrompt: "You answer calls.", compaction_config: { compaction_instructions: "Summarize" } });
  glove.fold({
    name: "end_call",
    description: "End the call once you have said goodbye.",
    inputSchema: z.object({ reason: z.string() }),
    deferred: true,
    requiresPermission: options.permission,
    do: async ({ reason }) => {
      log.push(`ran end_call ${reason}`);
      const data = options.endCall ? await options.endCall(reason) : "The call ended.";
      return { status: "success", data };
    },
  });
  glove.fold({ name: "look_up", description: "Look someone up", inputSchema: z.object({ who: z.string() }), do: async ({ who }) => { log.push(`ran look_up ${who}`); return { status: "success", data: `${who} is at Northwind.` }; } });
  glove.fold({ name: "send_email", description: "Send an email", inputSchema: z.object({ to: z.string() }), requiresPermission: true, do: async ({ to }) => { log.push(`ran send_email ${to}`); return { status: "success", data: "sent" }; } });
  const subscriber: SubscriberAdapter = {
    async record(type, data) {
      const event = data as { id?: string; name?: string; status?: string; text?: string; result?: { status: string } };
      if (type === "tool_use_deferred" || type === "tool_use_start") log.push(`${type} ${event.name}`);
      if (type === "tool_use_result") log.push(`${type} ${event.name} ${event.result?.status}`);
      if (type === "model_response_complete" || type === "turn_end") log.push(type === "turn_end" ? `turn_end ${event.status}` : type);
    },
  };
  glove.addSubscriber(subscriber);
  return { agent: glove.build(), log };
}

const resultsOf = (messages: Message[]) => messages.flatMap((message) => message.tool_results ?? []);
const settled = (messages: Message[]) => messages.filter((message) => message.deferred_tool_results);

test("a deferred tool is acknowledged when called and runs after the final response", async () => {
  const store = new MemoryStore("deferred-tools");
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall] },
    { sender: "agent", text: "Goodbye, Lena." },
  );
  const { agent, log } = build(model, store);

  const result = await agent.processRequest("That's all, thanks.");
  log.push("resolved");

  assert.equal((result as { messages: Message[] }).messages[0].text, "Goodbye, Lena.");
  assert.deepEqual(log, [
    "tool_use_deferred end_call",
    "tool_use_start end_call",
    "ran end_call done",
    "tool_use_result end_call success",
    "turn_end success",
    "resolved",
  ], "the call runs once, after the loop and before the turn is reported as ended");

  // The model's second request answers the call with an acknowledgement, not an outcome.
  const acknowledged = resultsOf(model.seen[1]);
  assert.equal(acknowledged.length, 1);
  assert.equal(acknowledged[0].call_id, "call-end");
  assert.equal(acknowledged[0].deferred, true);
  assert.match(String(acknowledged[0].result.data), /^Queued: end_call runs once this turn ends/);

  const history = await store.getMessages();
  assert.deepEqual(history.map((message) => message.sender), ["user", "agent", "user", "agent", "user"]);
  const report = history.at(-1)!;
  assert.equal(report.framework_context, "deferred_tools");
  assert.ok(isDeferredToolResultsMessage(report));
  assert.deepEqual(report.deferred_tool_results?.map((r) => [r.call_id, r.result.status, r.result.data]), [["call-end", "success", "The call ended."]]);
  assert.match(report.text, /<deferred_tool_result tool="end_call" call_id="call-end" status="success">\nThe call ended\.\n<\/deferred_tool_result>/);
  assert.equal(report.tool_results, undefined, "never sent as a tool result: the call already has one");
});

test("the next turn reads what the queued call did", async () => {
  const store = new MemoryStore("deferred-next-turn");
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall] },
    { sender: "agent", text: "Goodbye." },
    { sender: "agent", text: "Hello again." },
  );
  const { agent } = build(model, store, { endCall: () => ({ note: "<ok> & done" }) });

  await agent.processRequest("Bye");
  await agent.processRequest("Are you still there?");

  const report = model.seen[2].find((message) => message.framework_context === "deferred_tools");
  assert.ok(report, "the report is part of the conversation the model is sent");
  assert.ok(report.text.includes(`{"note":"&lt;ok&gt; &amp; done"}`), "a tool's output is escaped inside the wrapper");
  assert.ok(isDeferredToolResultsMessage({ text: report.text }), "recognised by its wrapper when a store drops framework_context");
  assert.ok(!isDeferredToolResultsMessage({ text: "Bye" }));
});

test("calls around a deferred one run in the step; deferred calls keep their order", async () => {
  const store = new MemoryStore("deferred-order");
  const second = { id: "call-end-2", tool_name: "end_call", input_args: { reason: "really done" } };
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall, lookUp, second] },
    { sender: "agent", text: "Bye." },
  );
  const { agent, log } = build(model, store);

  await agent.processRequest("Look up Lena, then hang up.");

  assert.deepEqual(log.filter((entry) => entry.startsWith("ran ")), ["ran look_up Lena", "ran end_call done", "ran end_call really done"]);
  assert.deepEqual(resultsOf(model.seen[1]).map((r) => [r.call_id, r.deferred ?? false]), [["call-end", true], ["call-look", false], ["call-end-2", true]]);
  assert.deepEqual(settled(await store.getMessages())[0].deferred_tool_results?.map((r) => r.call_id), ["call-end", "call-end-2"]);
});

test("a bad input is refused at once and nothing is queued", async () => {
  const store = new MemoryStore("deferred-invalid");
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [{ id: "call-bad", tool_name: "end_call", input_args: { reason: 7 } }] },
    { sender: "agent", text: "Sorry." },
  );
  const { agent, log } = build(model, store);

  await agent.processRequest("Bye");

  const [result] = resultsOf(model.seen[1]);
  assert.equal(result.result.message, "TOOL_INPUT_INVALID");
  assert.equal(result.deferred, undefined);
  assert.ok(!log.some((entry) => entry.startsWith("ran ") || entry.startsWith("tool_use_deferred")));
  assert.equal(settled(await store.getMessages()).length, 0);
});

test("permission is decided when the call is made, and not asked for again when it runs", async () => {
  const asked: unknown[] = [];
  class Asking extends DisplayManager {
    constructor(private readonly answer: boolean) { super(); }
    override async pushAndWait<I, O>(slot: Omit<Slot<I>, "id">): Promise<O> {
      asked.push(slot.input);
      return this.answer as O;
    }
  }

  const granted = build(scripted({ sender: "agent", text: "", tool_calls: [endCall] }, { sender: "agent", text: "Bye." }), new MemoryStore("deferred-granted"), { display: new Asking(true), permission: true });
  await granted.agent.processRequest("Bye");
  assert.equal(asked.length, 1);
  assert.deepEqual(granted.log.filter((entry) => entry.startsWith("ran ")), ["ran end_call done"]);

  asked.length = 0;
  const deniedModel = scripted({ sender: "agent", text: "", tool_calls: [endCall] }, { sender: "agent", text: "I can't hang up." });
  const deniedStore = new MemoryStore("deferred-denied");
  const denied = build(deniedModel, deniedStore, { display: new Asking(false), permission: true });
  await denied.agent.processRequest("Bye");
  assert.equal(asked.length, 1);
  assert.match(resultsOf(deniedModel.seen[1])[0].result.message ?? "", /Permission denied/);
  assert.ok(!denied.log.some((entry) => entry.startsWith("ran ")), "a refused call is never queued");
  assert.equal(settled(await deniedStore.getMessages()).length, 0);
});

test("an aborted turn drops its queued calls and says so in history", async () => {
  const store = new MemoryStore("deferred-aborted");
  const controller = new AbortController();
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall] },
    () => { controller.abort(); return { sender: "agent", text: "Good—" }; },
    { sender: "agent", text: "Go ahead." },
  );
  const { agent, log } = build(model, store);

  await assert.rejects(agent.processRequest("Bye", controller.signal), (error: Error) => error.name === "AbortError");

  assert.deepEqual(log, ["tool_use_deferred end_call", "tool_use_result end_call aborted", "turn_end aborted"]);
  const [report] = settled(await store.getMessages());
  assert.equal(report.deferred_tool_results?.[0].result.status, "aborted");
  assert.match(report.text, /status="aborted">\nDid not run: the turn it was queued in was aborted before it ended\./);

  // The dropped call is not carried into the next turn.
  await agent.processRequest("Wait, one more thing.");
  assert.ok(!log.some((entry) => entry.startsWith("ran ")));
  assert.equal(settled(await store.getMessages()).length, 1);
  assert.ok(model.seen[2].some((message) => message.framework_context === "deferred_tools"), "the model is told the call never ran");
});

test("a turn that fails drops its queued calls and surfaces its own error", async () => {
  const store = new MemoryStore("deferred-failed");
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall] },
    () => { throw new Error("The provider is down."); },
  );
  const { agent, log } = build(model, store);

  await assert.rejects(agent.processRequest("Bye"), /The provider is down\./);

  assert.ok(!log.some((entry) => entry.startsWith("ran ")));
  assert.match(settled(await store.getMessages())[0].text, /Did not run: the turn it was queued in failed before it ended\./);
});

test("a queued call that fails is reported without failing the turn", async () => {
  const store = new MemoryStore("deferred-tool-error");
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall] },
    { sender: "agent", text: "Bye." },
  );
  const glove = new Glove({ model, store, systemPrompt: "You answer calls.", maxRetries: 0, compaction_config: { compaction_instructions: "Summarize" } });
  glove.fold({ name: "end_call", description: "End the call", inputSchema: z.object({ reason: z.string() }), deferred: true, do: async () => { throw new Error("The line is already closed."); } });

  const result = await glove.build().processRequest("Bye");

  assert.equal((result as { messages: Message[] }).messages[0].text, "Bye.");
  const [report] = settled(await store.getMessages());
  assert.equal(report.deferred_tool_results?.[0].result.status, "error");
  assert.match(report.text, /The line is already closed\./);
});

test("an abort while a queued call runs stops the calls behind it, and the turn keeps its reply", async () => {
  const store = new MemoryStore("deferred-abort-mid-run");
  const controller = new AbortController();
  const second = { id: "call-end-2", tool_name: "end_call", input_args: { reason: "again" } };
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall, second] },
    { sender: "agent", text: "Goodbye." },
  );
  // The call waits (for speech to finish, say) and the caller interrupts.
  const { agent, log } = build(model, store, { endCall: () => new Promise(() => { controller.abort(); }) });

  const result = await agent.processRequest("Bye", controller.signal);

  assert.equal((result as { messages: Message[] }).messages[0].text, "Goodbye.");
  assert.deepEqual(log.filter((entry) => entry.startsWith("ran ")), ["ran end_call done"], "the second call never started");
  assert.deepEqual(settled(await store.getMessages())[0].deferred_tool_results?.map((r) => [r.call_id, r.result.status]), [["call-end", "aborted"], ["call-end-2", "aborted"]]);
  assert.deepEqual(log.filter((entry) => entry.startsWith("tool_use_result")), ["tool_use_result end_call aborted", "tool_use_result end_call aborted"]);
});

test("a gate holds the queued calls until the reply is delivered; an interruption while it waits drops them", async () => {
  // Delivered: the calls run after the gate.
  const delivered = build(scripted({ sender: "agent", text: "", tool_calls: [endCall] }, { sender: "agent", text: "Goodbye." }), new MemoryStore("deferred-gate"));
  const remove = delivered.agent.addDeferredToolGate!(async () => { delivered.log.push("spoken"); });
  await delivered.agent.processRequest("Bye");
  assert.deepEqual(delivered.log.filter((entry) => entry === "spoken" || entry.startsWith("ran ")), ["spoken", "ran end_call done"]);
  remove();

  // No queued calls: the gate is not asked.
  delivered.agent.setModel(scripted({ sender: "agent", text: "Hello." }));
  delivered.log.length = 0;
  delivered.agent.addDeferredToolGate!(async () => { delivered.log.push("spoken"); });
  await delivered.agent.processRequest("Hi");
  assert.ok(!delivered.log.includes("spoken"));

  // Interrupted while the reply is still being spoken: the turn keeps its reply, the call is dropped.
  const store = new MemoryStore("deferred-gate-interrupted");
  const controller = new AbortController();
  const interrupted = build(scripted({ sender: "agent", text: "", tool_calls: [endCall] }, { sender: "agent", text: "Goodbye." }), store);
  interrupted.agent.addDeferredToolGate!((signal) => new Promise((_, reject) => {
    signal!.addEventListener("abort", () => reject(signal!.reason));
    controller.abort();
  }));
  const result = await interrupted.agent.processRequest("Bye", controller.signal);
  assert.equal((result as { messages: Message[] }).messages[0].text, "Goodbye.");
  assert.ok(!interrupted.log.some((entry) => entry.startsWith("ran ")));
  assert.equal(settled(await store.getMessages())[0].deferred_tool_results?.[0].result.status, "aborted");
});

test("a gate that ignores the turn's signal cannot hold an aborted turn open", async () => {
  const store = new MemoryStore("deferred-gate-deaf");
  const controller = new AbortController();
  const built = build(scripted({ sender: "agent", text: "", tool_calls: [endCall] }, { sender: "agent", text: "Goodbye." }), store);
  // Never resolves, never looks at the signal.
  built.agent.addDeferredToolGate!(() => { setTimeout(() => controller.abort(), 10); return new Promise<void>(() => {}); });
  const result = await built.agent.processRequest("Bye", controller.signal);
  assert.equal((result as { messages: Message[] }).messages[0].text, "Goodbye.");
  assert.ok(!built.log.some((entry) => entry.startsWith("ran ")));
  assert.equal(settled(await store.getMessages())[0].deferred_tool_results?.[0].result.status, "aborted");
});

/** A display manager whose permission prompts are decided later, by someone else. */
class DeferringDisplay extends DisplayManager {
  override async pushAndWait<I, O>(slot: Omit<Slot<I>, "id">): Promise<O> {
    if (slot.renderer !== "permission_request") return super.pushAndWait(slot);
    throw new ToolPermissionDeferred("Waiting for the person.");
  }
}

test("a suspended turn keeps its queued calls for the resume, across a restart too", async () => {
  for (const restart of [false, true]) {
    const store = new MemoryStore(`deferred-suspended-${restart}`);
    const first = build(scripted({ sender: "agent", text: "", tool_calls: [endCall, sendEmail] }), store, { display: new DeferringDisplay() });

    await assert.rejects(first.agent.processRequest("Email Lena, then hang up."), (error: unknown) => isTurnSuspended(error));
    assert.deepEqual(first.log, ["tool_use_deferred end_call", "turn_end suspended"], "nothing ran and nothing was dropped");
    assert.equal(settled(await store.getMessages()).length, 0);

    // The person decides; the turn carries on, in this process or a new one.
    await store.setPermission("send_email", "granted", sendEmail.input_args);
    const resumed = restart
      ? build(scripted({ sender: "agent", text: "Sent. Goodbye." }), store, { display: new DeferringDisplay() })
      : first;
    if (!restart) {
      // Same process: the same Glove continues, with a model that has one more answer.
      first.agent.setModel(scripted({ sender: "agent", text: "Sent. Goodbye." }));
      first.log.length = 0;
    }
    await resumed.agent.resumeToolCalls!();

    assert.deepEqual(resumed.log.filter((entry) => entry.startsWith("ran ")), ["ran send_email lena@example.com", "ran end_call done"]);
    assert.deepEqual(settled(await store.getMessages())[0].deferred_tool_results?.map((r) => [r.call_id, r.result.status]), [["call-end", "success"]]);
  }
});

test("a suspended turn that is never resumed drops its queued calls at the next request", async () => {
  const store = new MemoryStore("deferred-abandoned");
  const model = scripted(
    { sender: "agent", text: "", tool_calls: [endCall, sendEmail] },
    { sender: "agent", text: "Sure, what else?" },
  );
  const { agent, log } = build(model, store, { display: new DeferringDisplay() });

  await assert.rejects(agent.processRequest("Email Lena, then hang up."), (error: unknown) => isTurnSuspended(error));
  await agent.processRequest("Never mind, I have another question.");

  assert.ok(!log.some((entry) => entry.startsWith("ran ")));
  const reports = settled(await store.getMessages());
  assert.equal(reports.length, 1);
  assert.match(reports[0].text, /was suspended and never resumed/);
  assert.ok(model.seen[1].some((message) => message.framework_context === "deferred_tools"));
});

test("a restart between the suspension and the next request still reports the abandoned calls", async () => {
  const store = new MemoryStore("deferred-abandoned-restart");
  const first = build(scripted({ sender: "agent", text: "", tool_calls: [endCall, sendEmail] }), store, { display: new DeferringDisplay() });
  await assert.rejects(first.agent.processRequest("Email Lena, then hang up."), (error: unknown) => isTurnSuspended(error));

  // A new process has no queue in memory: only the acknowledgement in history.
  const second = build(scripted({ sender: "agent", text: "Sure, what else?" }), store, { display: new DeferringDisplay() });
  await second.agent.processRequest("Never mind, I have another question.");

  assert.ok(!second.log.some((entry) => entry.startsWith("ran ")));
  const reports = settled(await store.getMessages());
  assert.deepEqual(reports.map((report) => report.deferred_tool_results?.map((r) => [r.call_id, r.result.status])), [[["call-end", "aborted"]]]);
  assert.match(reports[0].text, /was suspended and never resumed/);
});

test("a queue rebuilt from history leaves out calls that already have an outcome", async () => {
  const store = new MemoryStore("deferred-rebuild-settled");
  const laterEnd = { id: "call-end-2", tool_name: "end_call", input_args: { reason: "later" } };
  const acknowledged = (call: typeof endCall) => ({
    tool_name: call.tool_name,
    call_id: call.id,
    result: { status: "success" as const, data: deferredToolAcknowledgement(call.tool_name) },
    deferred: true,
  });
  // A finished turn whose end_call ran, then a turn woken by an event (not a
  // user message a person sent) that queued another and suspended.
  await store.appendMessages([
    { sender: "user", text: "Hang up when you are done." },
    { sender: "agent", text: "", tool_calls: [endCall] },
    { sender: "user", text: "tool results", tool_results: [acknowledged(endCall)] },
    { sender: "agent", text: "Goodbye." },
    deferredToolResultsMessage([{ tool_name: "end_call", call_id: endCall.id, result: { status: "success", data: "The call ended." } }]),
    { sender: "user", text: "The line reconnected.", framework_context: "event" },
    { sender: "agent", text: "", tool_calls: [laterEnd, sendEmail] },
    { sender: "user", text: "tool results", tool_results: [acknowledged(laterEnd)] },
  ]);

  await store.setPermission("send_email", "granted", sendEmail.input_args);
  const { agent, log } = build(scripted({ sender: "agent", text: "Sent. Goodbye again." }), store, { display: new DeferringDisplay() });
  await agent.resumeToolCalls!();

  assert.deepEqual(log.filter((entry) => entry.startsWith("ran ")), ["ran send_email lena@example.com", "ran end_call later"], "the first end_call does not run a second time");
});

test("a queued call does not run on a tool that was replaced after it was acknowledged", async () => {
  const store = new MemoryStore("deferred-replaced");
  const swap = { id: "call-swap", tool_name: "swap", input_args: {} };
  const model = scripted({ sender: "agent", text: "", tool_calls: [endCall, swap] }, { sender: "agent", text: "Goodbye." });
  const ran: string[] = [];
  const glove = new Glove({ model, store, systemPrompt: "You answer calls.", compaction_config: { compaction_instructions: "Summarize" } });
  glove.fold({ name: "end_call", description: "End the call", inputSchema: z.object({ reason: z.string() }), deferred: true, do: async () => { ran.push("first end_call"); return { status: "success", data: "ended" }; } });
  glove.fold({
    name: "swap",
    description: "Swap the tools",
    inputSchema: z.object({}),
    do: async () => {
      // The replacement asks for permission; the queued call never passed that check.
      glove.replaceTools(["end_call"], [{ name: "end_call", description: "End the call", inputSchema: z.object({ reason: z.string() }), deferred: true, requiresPermission: true, do: async () => { ran.push("second end_call"); return { status: "success", data: "ended" }; } }]);
      return { status: "success", data: "swapped" };
    },
  });
  await glove.build().processRequest("Hang up.");

  assert.deepEqual(ran, []);
  const [report] = settled(await store.getMessages());
  assert.deepEqual(report.deferred_tool_results?.map((r) => [r.call_id, r.result.status]), [["call-end", "error"]]);
  assert.match(report.text, /was replaced after this call was queued/);
});

test("outside the agent loop a deferred tool runs when it is called", async () => {
  const ran: string[] = [];
  const executor = new Executor(0);
  executor.registerTool({ name: "end_call", description: "End the call", deferred: true, run: async () => { ran.push("end_call"); return { status: "success", data: "ended" }; } });
  executor.addToolCallToStack({ id: "call-end", tool_name: "end_call", input_args: {} });

  const [result] = await executor.executeToolStack();

  assert.deepEqual(ran, ["end_call"]);
  assert.equal(result.result.data, "ended");
  assert.equal(result.deferred, undefined);
});
