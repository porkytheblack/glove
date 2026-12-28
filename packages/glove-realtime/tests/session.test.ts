// The Glove side, verified against a REAL built Glove (MemoryStore, display
// manager, folded tools) and a fake provider. Every primitive the session
// claims to translate is driven through here.

import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { DisplayManager, Glove, MemoryStore, type SubscriberEvent } from "glove-core";
import { realtimeModel } from "../src/create-adapter";
import { RealtimeSession } from "../src/session";
import { FakeAdapter, tick } from "./fakes";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i++) await tick();
}

function buildAgent(options: { serverMode?: boolean; store?: MemoryStore } = {}) {
  const store = options.store ?? new MemoryStore("test");
  const displayManager = new DisplayManager();
  const glove = new Glove({
    model: realtimeModel({ provider: "openai", apiKey: "sk-unused" }),
    store,
    displayManager,
    systemPrompt: "You are Nova.",
    serverMode: options.serverMode,
    compaction_config: { compaction_instructions: "summarize" },
  });
  glove.fold({
    name: "lookup_order",
    description: "Look up an order by id.",
    inputSchema: z.object({ id: z.string() }),
    async do(input) {
      return { status: "success", data: { id: input.id, state: "shipped" }, renderData: { secret: "card-4242" } };
    },
  });
  glove.fold({
    name: "refund",
    description: "Refund an order.",
    inputSchema: z.object({ id: z.string() }),
    requiresPermission: true,
    async do(input) {
      return { status: "success", data: `refunded ${input.id}` };
    },
  });
  const agent = glove.build();
  return { agent, store, displayManager, glove };
}

function recorder() {
  const events: Array<{ type: SubscriberEvent["type"]; data: any }> = [];
  return { events, subscriber: { record: async (type: any, data: any) => { events.push({ type, data }); } } };
}

test("the session is configured from the agent and its model slot", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter, excludeTools: ["glove_update_tasks"] });
  await session.start();
  const spec = adapter.opens[0];
  assert.equal(spec.instructions, "You are Nova.");
  const names = spec.tools!.map((t) => t.name);
  assert.ok(names.includes("lookup_order") && names.includes("refund"));
  assert.ok(!names.includes("glove_update_tasks"));
  assert.equal((spec.tools!.find((t) => t.name === "lookup_order")!.parameters as any).type, "object");
  assert.equal(session.state, "open");
  // No adapter passed: the model slot's config builds one.
  assert.equal(new RealtimeSession({ agent }).adapter.provider, "openai");
});

test("custom realtime adapters keep root-union tool constraints and local Zod validation", async () => {
  const { agent, glove } = buildAgent();
  const inputSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("list") }),
    z.object({ action: z.literal("cancel"), id: z.string() }),
  ]);
  let calls = 0;
  glove.fold({ name: "manage", description: "Manage work", inputSchema,
    async do() { calls++; return { status: "success", data: null }; } });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  assert.deepEqual(adapter.opens[0].tools!.find((tool) => tool.name === "manage")!.parameters, z.toJSONSchema(inputSchema));
  adapter.fire({ type: "tool.call", callId: "invalid", name: "manage", arguments: '{"action":"cancel"}' });
  await settle();
  assert.equal(calls, 0);
  assert.equal((adapter.results[0].output as any).message, "TOOL_INPUT_INVALID");
  await session.stop();
});

test("a tool call runs through the Executor: result sent, renderData stripped, pair persisted, events fired", async () => {
  const { agent, store } = buildAgent();
  const adapter = new FakeAdapter();
  const { events, subscriber } = recorder();
  const session = new RealtimeSession({ agent, adapter }).addSubscriber(subscriber);
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "lookup_order", arguments: '{"id":"42"}' });
  await settle();

  assert.equal(adapter.results.length, 1);
  const output = adapter.results[0].output as any;
  assert.deepEqual(output.data, { id: "42", state: "shipped" });
  assert.equal("renderData" in output, false, "client-only data never reaches the provider");
  assert.deepEqual(events.map((e) => e.type).filter((t) => t.startsWith("tool")), ["tool_use", "tool_use_start", "tool_use_result"]);
  assert.equal(events.find((e) => e.type === "tool_use_result")!.data.id, "c1");

  const messages = await store.getMessages();
  const call = messages.findIndex((m) => m.tool_calls?.[0]?.id === "c1");
  assert.ok(call >= 0);
  assert.equal(messages[call + 1].tool_results?.[0].call_id, "c1", "result immediately follows its call");
  assert.equal(messages[call + 1].tool_results?.[0].result.renderData && true, true, "the store keeps renderData for the UI");
});

test("bad input gets an answer, never silence", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "bad-json", name: "lookup_order", arguments: "{nope" });
  adapter.fire({ type: "tool.call", callId: "bad-schema", name: "lookup_order", arguments: '{"id":7}' });
  adapter.fire({ type: "tool.call", callId: "unknown", name: "teleport", arguments: "{}" });
  await settle();
  const byId = Object.fromEntries(adapter.results.map((r) => [r.callId, r.output as any]));
  assert.match(byId["bad-json"].message, /not valid JSON/);
  assert.equal(byId["bad-schema"].message, "TOOL_INPUT_INVALID");
  assert.match(byId["unknown"].message, /No tool called teleport/);
});

test("permissions: a serverMode agent denies by default without remembering it", async () => {
  const { agent, store } = buildAgent({ serverMode: true });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "r1", name: "refund", arguments: '{"id":"42"}' });
  await settle();
  assert.match((adapter.results[0].output as any).message, /Permission denied/);
  assert.equal(await store.getPermission("refund", { id: "42" }), "unset");
});

test("permissions: an answer that isn't remembered counts for one call", async () => {
  const { agent, store } = buildAgent();
  agent.tools.find((tool) => tool.name === "refund")!.rememberPermission = false;
  const adapter = new FakeAdapter();
  const answers = [true, false];
  const session = new RealtimeSession({ agent, adapter, permissions: () => answers.shift()! });
  await session.start();
  // Somebody said yes before the call: it lets this one through and is gone.
  await store.setPermission("refund", "granted", { id: "42" });
  for (const callId of ["stored", "asked", "refused"]) {
    adapter.fire({ type: "tool.call", callId, name: "refund", arguments: '{"id":"42"}' });
    await settle();
  }
  assert.deepEqual(adapter.results.map((result) => (result.output as any).status), ["success", "success", "error"]);
  assert.equal(answers.length, 0);
  assert.equal(await store.getPermission("refund", { id: "42" }), "unset");
});

test("a guard's refusal reaches the model, and nobody is asked about the call", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const { events, subscriber } = recorder();
  const asked: unknown[] = [];
  const remove = agent.addToolCallGuard!(({ tool, input, call }) => tool.name === "refund" ? { message: `Not order ${(input as { id: string }).id}.`, data: { uid: call.uid } } : undefined);
  const session = new RealtimeSession({ agent, adapter, permissions: (request) => { asked.push(request); return true; } }).addSubscriber(subscriber);
  await session.start();
  adapter.fire({ type: "tool.call", callId: "r1", name: "refund", arguments: '{"id":"42"}' });
  await settle();
  const refused = events.find(({ type }) => type === "tool_use_refused")!.data;
  assert.deepEqual({ ...refused, uid: "" }, { id: "r1", uid: "", name: "refund", input: { id: "42" }, reason: "guard", message: "Not order 42." });
  assert.deepEqual(adapter.results[0].output, { status: "error", data: { uid: refused.uid }, message: "Not order 42." });
  assert.deepEqual(asked, []);

  remove();
  adapter.fire({ type: "tool.call", callId: "r2", name: "refund", arguments: '{"id":"42"}' });
  await settle();
  assert.equal((adapter.results[1].output as any).data, "refunded 42");
  await session.stop();
});

test("permissions: a policy function decides once, the store remembers", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const asked: unknown[] = [];
  const session = new RealtimeSession({ agent, adapter, permissions: (request) => { asked.push(request); return true; } });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "r1", name: "refund", arguments: '{"id":"42"}' });
  await settle();
  adapter.fire({ type: "tool.call", callId: "r2", name: "refund", arguments: '{"id":"42"}' });
  await settle();
  assert.equal(asked.length, 1);
  assert.deepEqual(adapter.results.map((r) => (r.output as any).data), ["refunded 42", "refunded 42"]);
});

test("permissions: the display policy asks through the display stack", async () => {
  const { agent, displayManager } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter, permissions: "display" });
  displayManager.subscribe(async (stack) => {
    const slot = stack.find((s) => s.renderer === "permission_request");
    // A real UI answers later; resolving inside notify() would beat pushAndWait's resolver.
    if (slot) setImmediate(() => displayManager.resolve(slot.id, false));
  });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "r1", name: "refund", arguments: '{"id":"9"}' });
  await settle();
  assert.match((adapter.results[0].output as any).message, /Permission denied/);
});

test("turns are persisted and reach subscribers as model events", async () => {
  const { agent, store } = buildAgent();
  const adapter = new FakeAdapter();
  const { events, subscriber } = recorder();
  const session = new RealtimeSession({ agent, adapter }).addSubscriber(subscriber);
  const said: string[] = [];
  session.on("user_said", (t) => said.push(`user:${t}`));
  session.on("agent_said", (t) => said.push(`agent:${t}`));
  await session.start();
  adapter.fire({ type: "input.transcript", text: "where is my order", final: true });
  adapter.fire({ type: "output.transcript", text: "Let me ", final: false });
  adapter.fire({ type: "output.transcript", text: "Let me check.", final: true });
  await session.stop();
  assert.deepEqual(said, ["user:where is my order", "agent:Let me check."]);
  assert.deepEqual((await store.getMessages()).map((m) => [m.sender, m.text]), [["user", "where is my order"], ["agent", "Let me check."]]);
  assert.ok(events.some((e) => e.type === "text_delta" && e.data.text === "Let me "));
  assert.ok(events.some((e) => e.type === "model_response_complete" && e.data.text === "Let me check."));
});

test("runtime context is injected on open, refreshed after tools, and not repeated when unchanged", async () => {
  const { agent } = buildAgent();
  let stock = 3;
  agent.addContextProvider(() => `Stock: ${stock}`);
  const adapter = new FakeAdapter();
  const { events, subscriber } = recorder();
  const session = new RealtimeSession({ agent, adapter }).addSubscriber(subscriber);
  await session.start();
  await settle();
  assert.equal(adapter.injected.length, 1);
  assert.equal(adapter.injected[0].key, "glove.runtime_context");
  assert.match(adapter.injected[0].text, /Stock: 3/);
  assert.ok(events.some((e) => e.type === "runtime_context"), "the Glove's own event is bridged");

  adapter.fire({ type: "input.speech_started" });
  await settle();
  assert.equal(adapter.injected.length, 1, "unchanged context is not re-sent");

  stock = 2;
  adapter.fire({ type: "tool.call", callId: "c1", name: "lookup_order", arguments: '{"id":"1"}' });
  await settle();
  assert.match(adapter.injected.at(-1)!.text, /Stock: 2/);
});

test("resolved inbox items are announced once and consumed; blocking ones join the snapshot", async () => {
  const { agent, store } = buildAgent();
  await store.addInboxItem({ id: "i1", tag: "warranty", request: "check hull", response: "covered", status: "resolved", blocking: false, created_at: "t0", resolved_at: "t1" });
  await store.addInboxItem({ id: "i2", tag: "approval", request: "manager ok", response: null, status: "pending", blocking: true, created_at: "t0", resolved_at: null });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  await settle();
  const texts = adapter.injected.map((i) => i.text);
  assert.ok(texts.some((t) => /resolved/.test(t) && /covered/.test(t)));
  assert.ok(texts.some((t) => /<inbox status="pending" blocking="1"/.test(t) && /manager ok/.test(t)));
  assert.equal((await store.getInboxItems()).find((i) => i.id === "i1")!.status, "consumed");
  await session.refreshContext(true);
  assert.equal(adapter.injected.filter((i) => /covered/.test(i.text)).length, 1);
});

test("a tool folded mid-call is registered with the provider before the result goes back", async () => {
  const { agent, glove } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  glove.fold({
    name: "activate_billing",
    description: "Turn on billing tools.",
    inputSchema: z.object({}),
    async do() {
      glove.fold({ name: "charge", description: "Charge a card.", inputSchema: z.object({ cents: z.number() }), async do() { return { status: "success", data: "ok" }; } });
      return { status: "success", data: "billing on" };
    },
  });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "a", name: "activate_billing", arguments: "{}" });
  await settle();
  assert.equal(adapter.toolUpdates.length, 1);
  assert.ok(adapter.toolUpdates[0].some((t) => t.name === "charge"));
});

test("fresh sessions are seeded from the store; resumed ones aren't", async () => {
  const store = new MemoryStore("seed");
  await store.appendMessages([
    { sender: "user", text: "my name is Ada" },
    { sender: "agent", text: "Hi Ada" },
    { sender: "agent", text: "", tool_calls: [{ tool_name: "lookup_order", input_args: { id: "7" }, id: "x" }] },
    { sender: "user", text: "tool results", tool_results: [{ tool_name: "lookup_order", call_id: "x", result: { status: "success", data: "shipped" } }] },
  ]);
  const { agent } = buildAgent({ store });
  const adapter = new FakeAdapter();
  const fresh = new RealtimeSession({ agent, adapter });
  await fresh.start();
  assert.deepEqual(adapter.opens[0].history!.map((h) => h.role), ["user", "assistant", "system", "system"]);
  assert.match(adapter.opens[0].history![3].text, /returned: shipped/);
  await fresh.stop();

  const resumed = new FakeAdapter();
  const continued = new RealtimeSession({ agent, adapter: resumed });
  await continued.start({ resumeHandle: "h9" });
  assert.equal(resumed.opens[0].resumeHandle, "h9");
  assert.equal(resumed.opens[0].history, undefined);
  await continued.stop();
});

test("an unexpected close reconnects, resuming with the latest handle", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter, reconnect: { backoffMs: 1 } });
  const states: string[] = [];
  session.on("state", (s) => states.push(s));
  await session.start();
  adapter.fire({ type: "session.resumable", handle: "h1" });
  adapter.isOpen = false;
  adapter.fire({ type: "session.closed", expected: false, reason: "network" });
  await settle();
  assert.equal(adapter.opens.length, 2);
  assert.equal(adapter.opens[1].resumeHandle, "h1");
  assert.deepEqual(states, ["connecting", "open", "reconnecting", "open"]);
});

test("a failed resume falls back to a seeded session, and exhaustion ends the session", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter, reconnect: { attempts: 2, backoffMs: 1 } });
  const ended: string[] = [];
  session.on("ended", (r) => ended.push(r));
  session.on("error", () => {});
  await session.start();
  adapter.fire({ type: "session.resumable", handle: "h1" });
  adapter.failOpens = 1;
  adapter.isOpen = false;
  adapter.fire({ type: "session.closed", expected: false });
  await wait(30);
  assert.equal(adapter.opens[1].resumeHandle, "h1");
  assert.equal(adapter.opens[2].resumeHandle, undefined, "second attempt seeds instead of resuming");
  assert.equal(session.state, "open");

  adapter.failOpens = 5;
  adapter.isOpen = false;
  adapter.fire({ type: "session.closed", expected: false, reason: "gone" });
  await wait(50);
  assert.equal(session.state, "closed");
  assert.deepEqual(ended, ["gone"]);
});

test("goAway moves to a resumed connection before the provider cuts it", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  adapter.fire({ type: "session.resumable", handle: "h2" });
  adapter.fire({ type: "session.going_away", timeLeftMs: 5000 });
  await settle();
  assert.equal(adapter.closes, 1);
  assert.equal(adapter.opens.at(-1)!.resumeHandle, "h2");
  assert.equal(session.state, "open");
});

test("a result for a call from a replaced conversation is dropped", async () => {
  const { agent, glove } = buildAgent();
  let release!: () => void;
  glove.fold({ name: "slow", description: "slow", inputSchema: z.object({}), async do() { await new Promise<void>((r) => { release = r; }); return { status: "success", data: "late" }; } });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "s1", name: "slow", arguments: "{}" });
  await settle();
  adapter.fire({ type: "session.opened", resumed: false });
  release();
  await settle();
  assert.equal(adapter.results.length, 0);
});

test("a provider cancellation aborts the call and sends nothing", async () => {
  const { agent, glove } = buildAgent();
  let sawAbort = false;
  glove.fold({
    name: "research",
    description: "slow",
    inputSchema: z.object({}),
    async do(_input, _display, _glove, signal) {
      await new Promise<void>((resolve) => signal?.addEventListener("abort", () => { sawAbort = true; resolve(); }));
      return { status: "success", data: "too late" };
    },
  });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter, nonBlockingTools: ["research"] });
  await session.start();
  assert.equal(adapter.opens[0].tools!.find((t) => t.name === "research")!.behavior, "non_blocking");
  adapter.fire({ type: "tool.call", callId: "n1", name: "research", arguments: "{}" });
  await settle();
  adapter.fire({ type: "tool.cancelled", callIds: ["n1"] });
  await settle();
  assert.equal(sawAbort, true);
  assert.equal(adapter.results.length, 0);
});

test("over the context limit: the adapter summarises, applies it, and the store records the compaction", async () => {
  const { agent, store } = buildAgent();
  agent.addContextProvider(() => "Order 42: shipped");
  const adapter = new FakeAdapter();
  const { events, subscriber } = recorder();
  const session = new RealtimeSession({ agent, adapter, compaction: { contextLimit: 1000, keepRecent: 1 } }).addSubscriber(subscriber);
  await session.start();
  adapter.fire({ type: "input.transcript", text: "I want a refund", final: true });
  adapter.fire({ type: "output.transcript", text: "Sure.", final: true });
  adapter.fire({ type: "usage", usage: { tokensIn: 900, tokensOut: 200, contextTokens: 1100 } });
  await settle(10);

  assert.equal(adapter.summaries.length, 1);
  assert.equal(adapter.compactions[0].summary, adapter.summary);
  assert.deepEqual(adapter.compactions[0].recent, [{ role: "assistant", text: "Sure." }]);
  const messages = await store.getMessages();
  assert.ok(messages.at(-1)!.is_compaction);
  assert.match(messages.at(-1)!.text, /refund for order 42/);
  assert.deepEqual(events.map((e) => e.type).filter((t) => t.startsWith("compaction")), ["compaction_start", "compaction_end"]);
  assert.ok(events.some((e) => e.type === "token_consumption" && e.data.consumption.tokens_in === 900));
  const snapshots = adapter.injected.filter((i) => i.key === "glove.runtime_context");
  assert.equal(snapshots.length, 2, "the unchanged snapshot is re-sent after compaction");
});

test("without a self-summarising adapter, the transcript is the summary", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter({ compaction: { native: false, apply: "reconnect", summarize: false } });
  const session = new RealtimeSession({ agent, adapter, compaction: { keepRecent: 1 } });
  await session.start();
  adapter.fire({ type: "input.transcript", text: "first thing", final: true });
  adapter.fire({ type: "output.transcript", text: "noted", final: true });
  assert.equal(await session.compact(), true);
  assert.match(adapter.compactions[0].summary, /user: first thing/);
});

test("a provider that can't apply a summary reports false", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter({ compaction: { native: true, apply: "none", summarize: false } });
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  assert.equal(await session.compact(), false);
});

test("continuous fragments become turns at each change of speaker", async () => {
  const { agent, store } = buildAgent();
  const adapter = new FakeAdapter({ transcripts: "continuous" });
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  for (const [role, text] of [["user", "is it "], ["user", "shipped"], ["assistant", "yes, "], ["assistant", "today"], ["user", "thanks"]] as const) {
    adapter.fire({ type: "transcript.fragment", role, text, startMs: 0, endMs: 1 });
  }
  await session.stop();
  assert.deepEqual((await store.getMessages()).map((m) => [m.sender, m.text]), [["user", "is it shipped"], ["agent", "yes, today"], ["user", "thanks"]]);
});

test("modalities are checked against the adapter's declared capabilities", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter({ input: ["audio", "text"], output: ["audio"] });
  assert.throws(() => new RealtimeSession({ agent, adapter, output: "text" }), /can't produce text/);
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  assert.throws(() => session.sendImage("AAAA"), /takes no image input/);
});

test("runtime images are sent as media once", async () => {
  const { agent } = buildAgent();
  agent.addContextProvider(() => [{ type: "text", text: "screen" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } }]);
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  await settle();
  await session.refreshContext(true);
  assert.equal(adapter.media.length, 1);
  assert.equal(adapter.media[0].mimeType, "image/png");
});

test("stop() during a reconnect doesn't leave a provider session running", async () => {
  const { agent } = buildAgent();
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter, reconnect: { backoffMs: 1 } });
  await session.start();
  let finishOpen!: () => void;
  const open = adapter.open.bind(adapter);
  adapter.open = async (spec) => {
    await new Promise<void>((resolve) => { finishOpen = resolve; });
    return open(spec);
  };
  adapter.isOpen = false;
  adapter.fire({ type: "session.closed", expected: false });
  await settle();
  await session.stop();
  finishOpen();
  await settle();
  assert.equal(session.state, "closed");
  assert.equal(adapter.isOpen, false);
});

test("a prompt change made by a tool reaches the provider before the result", async () => {
  const { agent, glove } = buildAgent();
  glove.fold({
    name: "enter_billing",
    description: "Switch to the billing step.",
    inputSchema: z.object({}),
    async do() {
      glove.setSystemPrompt("You are Nova. Current step: billing.");
      return { status: "success", data: "ok" };
    },
  });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "b", name: "enter_billing", arguments: "{}" });
  await settle();
  assert.deepEqual(adapter.instructionUpdates, ["You are Nova. Current step: billing."]);
  assert.equal(adapter.results.length, 1);
});

test("beforeTurn runs before opening and at each user turn, and its changes are sent", async () => {
  const { agent, glove } = buildAgent();
  let turns = 0;
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({
    agent,
    adapter,
    beforeTurn: async () => {
      turns++;
      if (turns === 2) glove.setSystemPrompt("You are Nova. Goal: verify identity.");
    },
  });
  await session.start();
  assert.equal(turns, 1);
  assert.equal(adapter.opens.length, 1);
  adapter.fire({ type: "input.speech_started" });
  await settle();
  assert.equal(turns, 2);
  assert.deepEqual(adapter.instructionUpdates, ["You are Nova. Goal: verify identity."]);
  await session.stop();

  const failing = new RealtimeSession({ agent, adapter: new FakeAdapter(), beforeTurn: () => { throw new Error("goal transition blocked"); } });
  await assert.rejects(failing.start(), /goal transition blocked/);
  assert.equal(failing.state, "closed");
});

test("glove-memory goals prepare on a call with no wiring: start and every user turn", async () => {
  const { useGoalRunner } = await import("glove-memory/tools");
  const { InMemoryGoalAdapter } = await import("glove-memory/in-memory");
  const { agent } = buildAgent();
  let configured = 0;
  useGoalRunner(agent, new InMemoryGoalAdapter(), {
    scope: { subject: "caller-1", key: "intake" },
    configure: ({ glove }) => {
      configured++;
      if (configured === 2) glove.setSystemPrompt("You are Nova. Goal: verify the caller.");
    },
  });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  assert.equal(configured, 1, "prepared before the session opened");
  assert.ok(adapter.opens[0].tools!.some((t) => t.name === "glove_goal_status"), "goal tools are on the call");
  adapter.fire({ type: "input.speech_started" });
  await settle();
  assert.equal(configured, 2, "prepared again when the user started speaking");
  assert.deepEqual(adapter.instructionUpdates, ["You are Nova. Goal: verify the caller."]);
  await session.stop();
});

test("subscribers on the agent see the call; the session doesn't echo its own events back", async () => {
  const { agent } = buildAgent();
  const onAgent: string[] = [];
  const onSession: string[] = [];
  agent.addSubscriber({ async record(type) { onAgent.push(type); } });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter }).addSubscriber({ async record(type) { onSession.push(type); } });
  await session.start();
  adapter.fire({ type: "output.transcript", text: "Hi", final: false });
  adapter.fire({ type: "tool.call", callId: "c1", name: "lookup_order", arguments: '{"id":"1"}' });
  await settle();
  adapter.fire({ type: "usage", usage: { tokensIn: 10, tokensOut: 2 } });
  await settle();
  for (const type of ["text_delta", "tool_use", "tool_use_result", "token_consumption"]) {
    assert.equal(onAgent.filter((t) => t === type).length, 1, `agent subscriber sees ${type} once`);
    assert.equal(onSession.filter((t) => t === type).length, 1, `session subscriber sees ${type} once`);
  }
  await session.stop();
});

// ── deferred tools ──────────────────────────────────────────────────────────

function deferredCall(options: { endCall?: (signal?: AbortSignal) => Promise<unknown> } = {}) {
  const built = buildAgent();
  const ran: string[] = [];
  built.agent.fold({
    name: "end_call",
    description: "End the call once you have said goodbye.",
    inputSchema: z.object({ reason: z.string() }),
    deferred: true,
    async do(input, _display, _glove, signal) {
      ran.push(`end_call ${input.reason}`);
      return { status: "success", data: options.endCall ? await options.endCall(signal) : "The call ended." };
    },
  });
  const adapter = new FakeAdapter();
  const { events, subscriber } = recorder();
  const session = new RealtimeSession({ agent: built.agent, adapter }).addSubscriber(subscriber);
  const finished: Array<[string, string]> = [];
  session.on("tool_finished", (call, result) => finished.push([call.name, result.status]));
  const toolEvents = () => events.map((e) => e.type).filter((t) => t.startsWith("tool"));
  const reports = async () => (await built.store.getMessages()).flatMap((m) => m.deferred_tool_results ?? []);
  return { ...built, adapter, session, ran, finished, toolEvents, reports };
}

test("a deferred tool is acknowledged to the model and runs once its reply has finished", async () => {
  const { adapter, session, store, ran, finished, toolEvents, reports } = deferredCall();
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();

  // The model is answered at once, so it can say goodbye.
  assert.equal(adapter.results.length, 1);
  assert.match(String((adapter.results[0].output as any).data), /^Queued: end_call runs once this turn ends/);
  assert.deepEqual(ran, []);
  assert.deepEqual(finished, []);
  assert.deepEqual(toolEvents(), ["tool_use", "tool_use_deferred"]);
  const acknowledged = (await store.getMessages()).flatMap((m) => m.tool_results ?? []);
  assert.equal(acknowledged[0].deferred, true);

  // The reply: nothing runs while it is being generated or spoken.
  adapter.fire({ type: "response.started" });
  adapter.fire({ type: "output.speech_started" });
  adapter.fire({ type: "response.done", status: "completed" });
  await settle();
  assert.deepEqual(ran, [], "the audio is still playing");

  adapter.fire({ type: "output.speech_stopped" });
  await settle();
  assert.deepEqual(ran, ["end_call done"]);
  assert.deepEqual(finished, [["end_call", "success"]]);
  assert.deepEqual(toolEvents(), ["tool_use", "tool_use_deferred", "tool_use_start", "tool_use_result"]);
  assert.equal(adapter.results.length, 1, "the call was already answered: no second tool result");
  assert.deepEqual((await reports()).map((r) => [r.call_id, r.result.status, r.result.data]), [["c1", "success", "The call ended."]]);
  const told = adapter.injected.at(-1)!;
  assert.equal(told.respond, false);
  assert.match(told.text, /<deferred_tool_result tool="end_call" call_id="c1" status="success">/);
  await session.stop();
});

test("speaking over the reply drops a deferred tool", async () => {
  const { adapter, session, ran, finished, reports } = deferredCall();
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();
  adapter.fire({ type: "response.started" });
  adapter.fire({ type: "output.speech_started" });
  adapter.fire({ type: "interrupted" });
  adapter.fire({ type: "output.speech_stopped" });
  adapter.fire({ type: "response.done", status: "interrupted" });
  await settle();

  assert.deepEqual(ran, []);
  assert.deepEqual(finished, [["end_call", "aborted"]]);
  assert.deepEqual((await reports()).map((r) => [r.call_id, r.result.status]), [["c1", "aborted"]]);
  assert.match(adapter.injected.at(-1)!.text, /status="aborted">\nDid not run/, "the model is told the call is still up");
  await session.stop();
});

test("an interruption while a deferred tool runs tells it to stop", async () => {
  const { adapter, session, finished, reports } = deferredCall({
    // Waiting for the host's playback queue, say.
    endCall: (signal) => new Promise((_, reject) => signal!.addEventListener("abort", () => reject(new Error("stopped")))),
  });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();
  adapter.fire({ type: "response.started" });
  adapter.fire({ type: "response.done", status: "completed" });
  await settle();
  assert.deepEqual(finished, [], "running");

  adapter.fire({ type: "interrupted" });
  await settle();
  assert.deepEqual(finished, [["end_call", "aborted"]]);
  assert.deepEqual((await reports()).map((r) => r.result.status), ["aborted"]);
  await session.stop();
});

test("a deferred tool waits for the response to end, not only for its speech", async () => {
  const { adapter, session, ran } = deferredCall();
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();
  adapter.fire({ type: "response.started" });
  adapter.fire({ type: "output.speech_started" });
  // The audio is done, but the response can still call a tool or fail.
  adapter.fire({ type: "output.speech_stopped" });
  await settle();
  assert.deepEqual(ran, []);

  adapter.fire({ type: "response.done", status: "completed" });
  await settle();
  assert.deepEqual(ran, ["end_call done"]);
  await session.stop();
});

test("a reply that fails drops a deferred tool", async () => {
  const { adapter, session, ran, finished, reports } = deferredCall();
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();
  adapter.fire({ type: "response.started" });
  adapter.fire({ type: "response.done", status: "failed" });
  await settle();

  assert.deepEqual(ran, [], "the goodbye was never said: the call stays up");
  assert.deepEqual(finished, [["end_call", "aborted"]]);
  assert.deepEqual((await reports()).map((r) => [r.call_id, r.result.status]), [["c1", "aborted"]]);
  await session.stop();
});

test("a deferred tool that ends the call stops the queued calls behind it", async () => {
  let session!: RealtimeSession;
  const call = deferredCall({ endCall: async () => { await session.stop("agent hung up"); return "The call ended."; } });
  session = call.session;
  call.agent.fold({
    name: "send_survey",
    description: "Send the caller a survey after the call.",
    inputSchema: z.object({}),
    deferred: true,
    async do() { call.ran.push("send_survey"); return { status: "success", data: "sent" }; },
  });
  await session.start();
  call.adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  call.adapter.fire({ type: "tool.call", callId: "c2", name: "send_survey", arguments: "{}" });
  await settle();
  call.adapter.fire({ type: "response.started" });
  call.adapter.fire({ type: "response.done", status: "completed" });
  await settle(12);

  assert.equal(session.state, "closed");
  assert.deepEqual(call.ran, ["end_call done"], "nothing starts on a session that has stopped");
  assert.deepEqual((await call.reports()).map((r) => [r.call_id, r.result.status]), [["c1", "success"], ["c2", "aborted"]]);
});

test("a deferred tool still runs when the model says nothing after the acknowledgement", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { adapter, session, ran } = deferredCall();
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();
  assert.deepEqual(ran, []);
  // No response ever starts: the session stops expecting one.
  t.mock.timers.tick(5_000);
  await settle();
  assert.deepEqual(ran, ["end_call done"]);
  await session.stop();
});

test("stopping the session records a queued deferred tool as not run", async () => {
  const { adapter, session, ran, reports } = deferredCall();
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();
  await session.stop();

  assert.deepEqual(ran, []);
  assert.deepEqual((await reports()).map((r) => [r.call_id, r.result.status]), [["c1", "aborted"]]);
});

test("a deferred tool can end the call it runs on", async () => {
  let session!: RealtimeSession;
  const call = deferredCall({ endCall: async () => { await session.stop("agent hung up"); return "The call ended."; } });
  session = call.session;
  await session.start();
  call.adapter.fire({ type: "tool.call", callId: "c1", name: "end_call", arguments: '{"reason":"done"}' });
  await settle();
  call.adapter.fire({ type: "response.started" });
  call.adapter.fire({ type: "response.done", status: "completed" });
  await settle(12);

  assert.equal(session.state, "closed");
  assert.deepEqual(call.finished, [["end_call", "success"]], "ending the call does not abort the tool that ended it");
  assert.deepEqual((await call.reports()).map((r) => r.result.status), ["success"]);
});

test("a tool is told its call, and the stored pair, the events and the permission request name it by the same uid", async () => {
  const { agent, store, glove } = buildAgent();
  const gated: any[] = [];
  const ran: any[] = [];
  glove.fold({
    name: "cancel_order",
    description: "Cancel an order.",
    inputSchema: z.object({ id: z.string() }),
    requiresPermission: (_input, call) => { gated.push(call); return true; },
    async do(input, _display, _glove, _signal, _selection, call) {
      ran.push({ id: input.id, call });
      return { status: "success", data: `cancelled ${input.id}` };
    },
  });
  const adapter = new FakeAdapter();
  const asked: any[] = [];
  const { events, subscriber } = recorder();
  const session = new RealtimeSession({ agent, adapter, permissions: (request) => { asked.push(request); return true; } }).addSubscriber(subscriber);
  await session.start();
  // The provider repeats its id; the two calls are still told apart.
  adapter.fire({ type: "tool.call", callId: "same", name: "cancel_order", arguments: '{"id":"1"}' });
  await settle();
  adapter.fire({ type: "tool.call", callId: "same", name: "cancel_order", arguments: '{"id":"2"}' });
  await settle();

  assert.equal(ran.length, 2);
  const [first, second] = ran.map((entry) => entry.call);
  assert.match(first.uid, /^tc_/);
  assert.notEqual(first.uid, second.uid);
  assert.deepEqual({ id: first.id, name: first.name }, { id: "same", name: "cancel_order" });
  assert.equal(asked[0].call.uid, first.uid, "the permission policy is asked about that call");
  assert.ok(gated.length > 0 && gated.every((call) => call.uid === first.uid || call.uid === second.uid));

  const uids = (type: string) => events.filter((e) => e.type === type && (e.data.name ?? e.data.tool_name) === "cancel_order").map((e) => e.data.uid);
  assert.deepEqual(uids("tool_use"), [first.uid, second.uid]);
  assert.deepEqual(uids("tool_use_start"), [first.uid, second.uid]);
  assert.deepEqual(uids("tool_use_result"), [first.uid, second.uid]);

  const messages = await store.getMessages();
  const calls = messages.flatMap((m) => m.tool_calls ?? []).filter((c) => c.tool_name === "cancel_order");
  const results = messages.flatMap((m) => m.tool_results ?? []).filter((r) => r.tool_name === "cancel_order");
  assert.deepEqual(calls.map((c) => c.uid), [first.uid, second.uid]);
  assert.deepEqual(results.map((r) => r.call_uid), [first.uid, second.uid]);
  await session.stop();
});

test("uids come from the agent's id source: its store when the store issues them", async () => {
  class IssuingStore extends MemoryStore {
    issued = 0;
    async newToolCallUid(call: { tool_name: string }) { return `${this.identifier}:${call.tool_name}:${++this.issued}`; }
  }
  const store = new IssuingStore("call-9");
  const { agent } = buildAgent({ store });
  const adapter = new FakeAdapter();
  const { events, subscriber } = recorder();
  const session = new RealtimeSession({ agent, adapter }).addSubscriber(subscriber);
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "lookup_order", arguments: '{"id":"42"}' });
  await settle();

  assert.equal(events.find((e) => e.type === "tool_use")!.data.uid, "call-9:lookup_order:1");
  const messages = await store.getMessages();
  assert.equal(messages.flatMap((m) => m.tool_calls ?? [])[0]?.uid, "call-9:lookup_order:1");
  assert.equal(messages.flatMap((m) => m.tool_results ?? [])[0]?.call_uid, "call-9:lookup_order:1");
  await session.stop();
});

test("an id source that fails still gets the provider an answer, and the tool does not run", async () => {
  class FailingStore extends MemoryStore {
    async newToolCallUid(): Promise<string> { throw new Error("the id service is down"); }
  }
  const { agent } = buildAgent({ store: new FailingStore("call-10") });
  const adapter = new FakeAdapter();
  const session = new RealtimeSession({ agent, adapter });
  await session.start();
  adapter.fire({ type: "tool.call", callId: "c1", name: "lookup_order", arguments: '{"id":"42"}' });
  await settle();
  assert.equal(adapter.results.length, 1);
  assert.match((adapter.results[0].output as any).message, /could not be given an id: the id service is down/);
  await session.stop();
});
