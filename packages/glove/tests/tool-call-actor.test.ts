import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  Glove,
  MemoryStore,
  DisplayManager,
  MemoryRecordOwnerStore,
  MemoryToolCallLedger,
  recordOwnershipOf,
  ToolCallRefused,
  accessGrant,
  canRead,
  canWrite,
  narrowAccess,
  recordOwnership,
  recordStamp,
  toolCallLedgerSubscriber,
  type GloveFoldArgs,
  type ModelAdapter,
  type ToolCall,
  type ToolCallActorSource,
  type ToolCallContext,
  type ToolResult,
} from "../src/index";

type Seen = { type: string; data: Record<string, unknown> };

function harness(options: {
  calls: ReadonlyArray<Omit<ToolCall, "uid">>;
  tools: ReadonlyArray<GloveFoldArgs<any>>;
  actor?: ToolCallActorSource;
  filter?: (name: string) => boolean;
  recordOwners?: MemoryRecordOwnerStore;
}) {
  const results: ToolResult[] = [];
  const events: Seen[] = [];
  let step = 0;
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(request) {
      if (step++ === 0) return { messages: [{ sender: "agent", text: "", tool_calls: options.calls.map((call) => ({ ...call })) }], tokens_in: 1, tokens_out: 1 };
      results.push(...(request.messages.at(-1)!.tool_results ?? []));
      return { messages: [{ sender: "agent", text: "done" }], tokens_in: 1, tokens_out: 1 };
    },
  };
  const store = new MemoryStore("actor");
  const builder = new Glove({
    model, store, displayManager: new DisplayManager(), systemPrompt: "s",
    compaction_config: { compaction_instructions: "c" },
    ...(options.actor ? { actor: options.actor } : {}),
    ...(options.recordOwners ? { recordOwners: options.recordOwners } : {}),
  });
  for (const tool of options.tools) builder.fold(tool);
  if (options.filter) builder.filterTools((tools) => tools.filter((tool) => options.filter!(tool.name)));
  const agent = builder.build();
  agent.addSubscriber({ async record(type, data) { events.push({ type, data: data as Record<string, unknown> }); } });
  return { agent, store, results, events };
}

const calendar = [
  { id: "e1", title: "Board prep", stamp: undefined as string | undefined },
  { id: "e2", title: "Coffee with Sam", stamp: "maya.sam" },
  { id: "e3", title: "Dentist", stamp: "maya" },
];

test("access dials: shorthand, write never wider than read, and narrowing", () => {
  assert.deepEqual(accessGrant("mine"), { read: "mine", write: "mine" });
  assert.deepEqual(accessGrant({ read: "all" }), { read: "all", write: "none" });
  assert.throws(() => accessGrant({ read: "mine", write: "all" }), /cannot be wider/);
  assert.throws(() => accessGrant("some" as never), /none", "mine" or "all/);
  assert.deepEqual(narrowAccess(accessGrant("all"), accessGrant({ read: "mine", write: "mine" })), { read: "mine", write: "mine" });
});

test("record ownership: mine, others and undetermined", () => {
  const actor = { instanceId: "maya.sam" };
  assert.equal(recordOwnership(actor, "maya.sam"), "mine");
  assert.equal(recordOwnership(actor, { instance: "maya" }), "others");
  assert.equal(recordOwnership(actor, undefined), "undetermined");
  assert.equal(recordOwnership(undefined, undefined), "mine");
  const readMine = accessGrant({ read: "mine", write: "mine" });
  assert.equal(canRead(readMine, "mine"), true);
  assert.equal(canRead(readMine, "undetermined"), false);
  assert.equal(canRead(accessGrant({ read: "all" }), "undetermined"), true);
  assert.equal(canWrite(accessGrant({ read: "all", write: "mine" }), "others"), false);
  assert.equal(canWrite(undefined, "others"), true);
});

test("tools are told who the call runs for, and can stamp what they create", async () => {
  const seen: ToolCallContext[] = [];
  const run = harness({
    actor: (call) => ({ instanceId: "maya.sam", parents: ["maya"], authority: { kind: "instance", id: "sam-agent", via: "mesh", outside: true }, thread: `t-${call.tool_name}` }),
    calls: [{ id: "c", tool_name: "create_event", input_args: { title: "Coffee" } }],
    tools: [{
      name: "create_event", description: "Create", inputSchema: z.object({ title: z.string() }), access: "write",
      async do(_input, _display, _glove, _signal, _selection, call) {
        seen.push(call!);
        return { status: "success", data: { stamp: recordStamp(call) }, records: [{ app: "calendar", id: "evt_1", action: "created" }] };
      },
    }],
  });
  await run.agent.processRequest("go");
  assert.equal(seen[0]!.actor!.instanceId, "maya.sam");
  assert.deepEqual(seen[0]!.actor!.parents, ["maya"]);
  assert.equal(seen[0]!.actor!.thread, "t-create_event");
  const stamp = (run.results[0]!.result.data as { stamp: { instance: string; call: string } }).stamp;
  assert.equal(stamp.instance, "maya.sam");
  assert.equal(stamp.call, seen[0]!.uid);
  const start = run.events.find((event) => event.type === "tool_use_start")!;
  const result = run.events.find((event) => event.type === "tool_use_result")!;
  assert.equal((start.data.actor as { instanceId: string }).instanceId, "maya.sam");
  assert.equal((result.data.actor as { instanceId: string }).instanceId, "maya.sam");
});

test("redact filters what the model sees: show, redact or omit", async () => {
  const run = harness({
    actor: { instanceId: "maya.sam", access: accessGrant({ read: "mine", write: "mine" }) },
    calls: [{ id: "c", tool_name: "list_events", input_args: {} }],
    tools: [{
      name: "list_events", description: "List", inputSchema: z.object({}), access: "read",
      async do() { return { status: "success", data: calendar }; },
      redact(result, { call }) {
        const events = (result.data as typeof calendar).map((event) => {
          const ownership = recordOwnership(call.actor, event.stamp);
          if (canRead(call.actor?.access, ownership)) return { id: event.id, title: event.title };
          return { id: event.id, busy: true };
        });
        return { ...result, data: events, message: `${events.length} events, ${events.filter((event) => "busy" in event).length} redacted` };
      },
    }],
  });
  await run.agent.processRequest("go");
  assert.deepEqual(run.results[0]!.result.data, [
    { id: "e1", busy: true },
    { id: "e2", title: "Coffee with Sam" },
    { id: "e3", busy: true },
  ]);
  const event = run.events.find((entry) => entry.type === "tool_use_result")!;
  assert.equal(event.data.redacted, true);
});

test("a redaction that throws withholds the result", async () => {
  const run = harness({
    calls: [{ id: "c", tool_name: "secret", input_args: {} }],
    tools: [{
      name: "secret", description: "S", inputSchema: z.object({}),
      async do() { return { status: "success", data: "the board deck" }; },
      redact() { throw new Error("no rule"); },
    }],
  });
  await run.agent.processRequest("go");
  assert.equal(run.results[0]!.result.status, "error");
  assert.equal(run.results[0]!.result.data, null);
  assert.match(run.results[0]!.result.message!, /withheld/);
});

test("access dials refuse writes and every call with no read access, before the permission gate", async () => {
  let ran = 0;
  const tools: GloveFoldArgs<any>[] = [
    { name: "edit_event", description: "E", inputSchema: z.object({}), access: "write", requiresPermission: true, async do() { ran++; return { status: "success", data: "ok" }; } },
    { name: "read_event", description: "R", inputSchema: z.object({}), access: () => "read", async do() { ran++; return { status: "success", data: "ok" }; } },
    { name: "drive", description: "D", inputSchema: z.object({}), async do() { ran++; return { status: "success", data: "ok" }; } },
  ];
  const run = harness({
    actor: (call) => ({
      instanceId: "child",
      access: call.tool_name === "drive" ? accessGrant("none") : accessGrant({ read: "all" }),
    }),
    calls: [
      { id: "1", tool_name: "edit_event", input_args: {} },
      { id: "2", tool_name: "read_event", input_args: {} },
      { id: "3", tool_name: "drive", input_args: {} },
    ],
    tools,
  });
  await run.agent.processRequest("go");
  assert.equal(ran, 1);
  assert.match(run.results[0]!.result.message!, /not change anything/);
  assert.equal(run.results[1]!.result.status, "success");
  assert.match(run.results[2]!.result.message!, /no access/);
  const refused = run.events.filter((event) => event.type === "tool_use_refused");
  assert.deepEqual(refused.map((event) => [event.data.name, event.data.reason]), [["edit_event", "access"], ["drive", "access"]]);
  assert.equal((refused[0]!.data.actor as { instanceId: string }).instanceId, "child");
});

test("a tool can refuse a call: no retry, the model is told, and a refusal is reported", async () => {
  let attempts = 0;
  const run = harness({
    calls: [{ id: "c", tool_name: "edit_event", input_args: { id: "e1" } }],
    tools: [{
      name: "edit_event", description: "E", inputSchema: z.object({ id: z.string() }),
      async do(input) { attempts++; throw new ToolCallRefused(`Event ${input.id} is not yours to edit.`); },
    }],
  });
  await run.agent.processRequest("go");
  assert.equal(attempts, 1);
  assert.equal(run.results[0]!.result.message, "Event e1 is not yours to edit.");
  const refused = run.events.find((event) => event.type === "tool_use_refused")!;
  assert.equal(refused.data.reason, "tool");
  assert.deepEqual(refused.data.input, { id: "e1" });
});

test("permission denials and hidden tools are reported as refusals", async () => {
  const run = harness({
    calls: [
      { id: "1", tool_name: "send_deck", input_args: {} },
      { id: "2", tool_name: "book", input_args: {} },
    ],
    filter: (name) => name !== "send_deck",
    tools: [
      { name: "send_deck", description: "S", inputSchema: z.object({}), async do() { return { status: "success", data: "sent" }; } },
      { name: "book", description: "B", inputSchema: z.object({}), requiresPermission: true, async do() { return { status: "success", data: "booked" }; } },
    ],
  });
  await run.store.setPermission!("book", "denied", {});
  await run.agent.processRequest("go");
  assert.match(run.results[0]!.result.message!, /No tool called send_deck exists/);
  assert.doesNotMatch(run.results[0]!.result.message!, /Available tools:.*send_deck/);
  const refused = run.events.filter((event) => event.type === "tool_use_refused");
  assert.deepEqual(refused.map((event) => [event.data.name, event.data.reason]), [["send_deck", "unavailable"], ["book", "permission"]]);
});

test("the ledger keeps one row per call: who acted, for whom, what it touched", async () => {
  const ledger = new MemoryToolCallLedger();
  const run = harness({
    actor: { instanceId: "maya.sam", authority: { kind: "instance", id: "sam-agent", via: "mesh", outside: true } },
    calls: [
      { id: "1", tool_name: "create_event", input_args: { day: "2026-12-22" } },
      { id: "2", tool_name: "send_deck", input_args: {} },
    ],
    filter: (name) => name !== "send_deck",
    tools: [
      { name: "create_event", description: "C", inputSchema: z.object({ day: z.string() }), async do() { return { status: "success", data: "made", records: [{ app: "google-calendar", id: "evt_8k2q", action: "created" }] }; } },
      { name: "send_deck", description: "S", inputSchema: z.object({}), async do() { return { status: "success", data: "sent" }; } },
    ],
  });
  run.agent.addSubscriber(toolCallLedgerSubscriber(ledger, { app: (tool) => tool === "create_event" ? "google-calendar" : undefined }));
  await run.agent.processRequest("go");
  const rows = await ledger.list();
  assert.equal(rows.length, 2);
  const created = rows.find((row) => row.tool === "create_event")!;
  assert.equal(created.status, "success");
  assert.equal(created.app, "google-calendar");
  assert.equal(created.actor!.instanceId, "maya.sam");
  assert.deepEqual(created.input, { day: "2026-12-22" });
  assert.deepEqual(created.records, [{ app: "google-calendar", id: "evt_8k2q", action: "created" }]);
  const refused = rows.find((row) => row.tool === "send_deck")!;
  assert.equal(refused.status, "refused");
  assert.equal(refused.refusal, "unavailable");
  assert.equal((await ledger.list({ instanceId: "nobody" })).length, 0);
  assert.equal((await ledger.list({ uid: created.uid })).length, 1);
});

test("the ledger has a row, with its actor, for a call cut off at the output limit, and none for calls a retry discarded", async () => {
  const ledger = new MemoryToolCallLedger();
  let attempt = 0;
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(_request, notify) {
      attempt++;
      if (attempt === 1) {
        await notify("tool_use", { id: "1", name: "create_event", input: { day: "discarded" } });
        throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      }
      if (attempt === 2) {
        const calls = [
          { id: "1", tool_name: "create_event", input_args: { day: "2026-12-22" } },
          { id: "2", tool_name: "create_event", input_args: { day: "2026-" } },
        ];
        for (const call of calls) await notify("tool_use", { id: call.id, name: call.tool_name, input: call.input_args });
        return { messages: [{ sender: "agent", text: "", tool_calls: calls }], tokens_in: 1, tokens_out: 1, stop_reason: "length" };
      }
      return { messages: [{ sender: "agent", text: "done" }], tokens_in: 1, tokens_out: 1 };
    },
  };
  const asked: string[] = [];
  const agent = new Glove({
    model, store: new MemoryStore("ledger"), displayManager: new DisplayManager(), systemPrompt: "s",
    compaction_config: { compaction_instructions: "c" },
    modelRetries: { delayMs: 0 },
    actor: (call) => { asked.push(call.uid); return { instanceId: "maya.sam" }; },
  }).fold({ name: "create_event", description: "C", inputSchema: z.object({ day: z.string() }), async do() { return { status: "success", data: "made" }; } }).build();
  const subscriber = toolCallLedgerSubscriber(ledger);
  agent.addSubscriber(subscriber);
  await agent.processRequest("go");

  const rows = await ledger.list({ instanceId: "maya.sam" });
  assert.deepEqual(rows.map((row) => [row.input, row.status]).reverse(), [
    // The cut-off call is answered first, and never runs.
    [{ day: "2026-" }, "error"],
    [{ day: "2026-12-22" }, "success"],
  ]);
  assert.match(rows.find((row) => row.status === "error")!.message ?? "", /cut off at the output token limit/);
  assert.equal(ledger.entries.length, 2, "the failed attempt's call never ran and has no row");
  assert.equal(new Set(asked).size, asked.length, "the actor is asked for once per call");

  // The subscriber keeps nothing of a discarded call.
  await subscriber.record("tool_use", { id: "3", uid: "u3", name: "create_event", input: { day: "discarded" } });
  await subscriber.record("model_request_retry", { request_id: "r", attempt: 1, max_retries: 2, delay_ms: 0, error: "x", discarded_text: "", discarded_tool_calls: [{ id: "3", uid: "u3", name: "create_event" }] });
  await subscriber.record("tool_use_result", { uid: "u3", tool_name: "create_event", result: { status: "success", data: null } });
  assert.equal((await ledger.list({ uid: "u3" }))[0]!.input, undefined);
});

test("without an actor, nothing changes", async () => {
  const seen: ToolCallContext[] = [];
  const run = harness({
    calls: [{ id: "c", tool_name: "t", input_args: {} }],
    tools: [{ name: "t", description: "T", inputSchema: z.object({}), access: "write", async do(_i, _d, _g, _s, _sel, call) { seen.push(call!); return { status: "success", data: "ok" }; } }],
  });
  await run.agent.processRequest("go");
  assert.equal(seen[0]!.actor, undefined);
  assert.equal(run.results[0]!.result.status, "success");
  assert.equal(run.events.some((event) => event.type === "tool_use_refused"), false);
});

test("records a call reports as created are kept as the acting instance's, with no stamp written by the tool", async () => {
  const owners = new MemoryRecordOwnerStore();
  const events = new Map<string, { title: string }>([["e1", { title: "Board prep" }]]);
  let next = 2;
  const tools: GloveFoldArgs<any>[] = [
    {
      name: "create_event", description: "c", inputSchema: z.object({ title: z.string() }), access: "write",
      async do(input: { title: string }) {
        const id = `e${next++}`;
        events.set(id, { title: input.title });
        return { status: "success", data: id, records: [{ app: "calendar", id, action: "created" }] };
      },
    },
    {
      name: "list_events", description: "l", inputSchema: z.object({}), access: "read",
      async do() { return { status: "success", data: [...events].map(([id, event]) => ({ id, ...event })) }; },
      async redact(result, { call }) {
        const rows = result.data as Array<{ id: string; title: string }>;
        const owned = await recordOwnershipOf(call, rows.map((row) => ({ app: "calendar", id: row.id })));
        return { ...result, data: rows.map((row, index) => canRead(call.actor?.access, owned[index]!) ? row : { id: row.id, busy: true }) };
      },
    },
  ];
  const sam = { instanceId: "maya.sam", parents: ["maya"], access: accessGrant("mine") };

  const made = harness({ calls: [{ tool_name: "create_event", input_args: { title: "Coffee" }, id: "c1" }], tools, actor: sam, recordOwners: owners });
  await made.agent.processRequest("book");
  assert.deepEqual(owners.owners([{ app: "calendar", id: "e2" }])[0]?.instance, "maya.sam");

  const listed = harness({ calls: [{ tool_name: "list_events", input_args: {}, id: "c2" }], tools, actor: sam, recordOwners: owners });
  await listed.agent.processRequest("list");
  assert.deepEqual(listed.results[0]!.result.data, [{ id: "e1", busy: true }, { id: "e2", title: "Coffee" }]);

  // Another instance sees Sam's event as someone else's.
  const lee = harness({ calls: [{ tool_name: "list_events", input_args: {}, id: "c3" }], tools, actor: { instanceId: "lee", access: accessGrant("mine") }, recordOwners: owners });
  await lee.agent.processRequest("list");
  assert.deepEqual(lee.results[0]!.result.data, [{ id: "e1", busy: true }, { id: "e2", busy: true }]);

  // The first claim wins: a later "created" report cannot take a record over.
  owners.claim([{ app: "calendar", id: "e2", stamp: { instance: "lee" } }]);
  assert.equal(owners.owners([{ app: "calendar", id: "e2" }])[0]?.instance, "maya.sam");

  // Single player: everything is the caller's own; no store: only stamps tell.
  assert.deepEqual(await recordOwnershipOf(undefined, [{ id: "e1" }]), ["mine"]);
  assert.deepEqual(await recordOwnershipOf({ actor: sam }, [{ id: "e1" }, { id: "e2" }], [undefined, "maya.sam"]), ["undetermined", "mine"]);
});
