import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { Glove, MemoryStore, DisplayManager, type ModelAdapter, type ToolResult } from "../src/index";

function run(gate: (input: { path: string }) => boolean | Promise<boolean>) {
  const results: ToolResult[] = [];
  let calls = 0; let ran = 0;
  const model: ModelAdapter = { name: "test", setSystemPrompt() {}, async prompt(request) {
    if (calls++ === 0) return { messages: [{ sender: "agent", text: "", tool_calls: [{ id: "w", tool_name: "write", input_args: { path: "/etc/hosts" } }] }], tokens_in: 1, tokens_out: 1 };
    results.push(...(request.messages.at(-1)!.tool_results ?? []));
    return { messages: [{ sender: "agent", text: "done" }], tokens_in: 1, tokens_out: 1 };
  } };
  const store = new MemoryStore("gate");
  const builder = new Glove({ model, store, displayManager: new DisplayManager(), systemPrompt: "s", compaction_config: { compaction_instructions: "c" } });
  builder.fold({ name: "write", description: "Write", inputSchema: z.object({ path: z.string() }), requiresPermission: gate,
    do: async () => { ran++; return { status: "success", data: "written" }; } });
  return { agent: builder.build(), store, results, ran: () => ran };
}

test("an async requiresPermission predicate is awaited", async () => {
  // Resolves false: no permission check, the tool runs.
  const open = run(async () => { await new Promise((r) => setTimeout(r, 1)); return false; });
  await open.agent.processRequest("go");
  assert.equal(open.ran(), 1);

  // Resolves true: the stored denial applies. A pending Promise must not be
  // mistaken for a truthy gate that skips the lookup, nor for "no gate".
  const gated = run(async ({ path }) => path.startsWith("/etc"));
  await gated.store.setPermission!("write", "denied", { path: "/etc/hosts" });
  await gated.agent.processRequest("go");
  assert.equal(gated.ran(), 0);
  assert.match(gated.results[0].result.message!, /Permission denied/);
});

test("a synchronous predicate still works", async () => {
  const gated = run(({ path }) => path.startsWith("/etc"));
  await gated.store.setPermission!("write", "denied", { path: "/etc/hosts" });
  await gated.agent.processRequest("go");
  assert.equal(gated.ran(), 0);
});

/** An agent that makes the same payment in each of three requests, and a person who answers in turn. */
async function paying(rememberPermission: boolean | undefined, answers: boolean[]) {
  let step = 0; let paid = 0; const asked: unknown[] = [];
  const model: ModelAdapter = { name: "test", setSystemPrompt() {}, async prompt() {
    const calls = step++ % 2 === 0;
    return { messages: [{ sender: "agent", text: calls ? "" : "done", ...(calls ? { tool_calls: [{ id: `c${step}`, tool_name: "pay", input_args: { amount: 5 } }] } : {}) }], tokens_in: 1, tokens_out: 1 };
  } };
  class Person extends DisplayManager {
    override async pushAndWait<I, O>(slot: { input: I }): Promise<O> { asked.push(slot.input); return answers.shift() as O; }
  }
  const agent = new Glove({ model, store: new MemoryStore("pay"), displayManager: new Person(), systemPrompt: "s", compaction_config: { compaction_instructions: "c" } })
    .fold({ name: "pay", description: "Pay", inputSchema: z.object({ amount: z.number() }), requiresPermission: true, ...(rememberPermission === undefined ? {} : { rememberPermission }),
      do: async () => { paid++; return { status: "success", data: "paid" }; } })
    .build();
  for (let turn = 0; turn < 3; turn++) await agent.processRequest("go");
  return { asked: asked.length, paid };
}

test("a yes holds for the same call made again, unless the tool asks every time", async () => {
  assert.deepEqual(await paying(undefined, [true]), { asked: 1, paid: 3 });
  assert.deepEqual(await paying(true, [false]), { asked: 1, paid: 0 });
  // Each answer is about one call: neither a yes nor a no goes on to the next.
  assert.deepEqual(await paying(false, [true, false, true]), { asked: 3, paid: 2 });
});
