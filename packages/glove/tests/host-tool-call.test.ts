import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { Glove, MemoryStore, type GloveFoldArgs, type ModelAdapter, type ToolCallContext } from "../src/index";

const idle: ModelAdapter = { name: "test", setSystemPrompt() {}, prompt: async () => ({ messages: [], tokens_in: 0, tokens_out: 0 }) };

function agent(tool: Partial<GloveFoldArgs<any>> = {}, options: { actor?: ConstructorParameters<typeof Glove>[0]["actor"] } = {}) {
  const ran: Array<{ input: unknown; call: ToolCallContext }> = [];
  const events: Array<{ type: string; data: Record<string, any> }> = [];
  const asked: unknown[] = [];
  const store = new MemoryStore("host-call");
  const glove = new Glove({ model: idle, store, systemPrompt: "Help", compaction_config: { compaction_instructions: "Summarize" }, ...options })
    .fold({
      name: "book",
      description: "book a seat",
      inputSchema: z.object({ seats: z.number() }),
      async do(input, _display, _glove, _signal, _selection, call) { ran.push({ input, call: call! }); return { status: "success", data: "booked" }; },
      ...tool,
    })
    .build();
  glove.setDisplayManager({ ...glove.displayManager, pushAndWait: async (slot: unknown) => { asked.push(slot); return false; } } as never);
  glove.addSubscriber({ async record(type, data) { events.push({ type, data: data as Record<string, any> }); } });
  return { glove, store, ran, events, asked };
}

test("the host runs a tool with the loop's checks, and nothing is saved to history", async () => {
  const { glove, store, ran, events } = agent();
  assert.deepEqual(await glove.runToolCall!({ name: "book", input: { seats: 2 }, uid: "answer-1" }), { status: "success", data: "booked" });
  assert.deepEqual(ran.map(({ input, call }) => [input, call.uid]), [[{ seats: 2 }, "answer-1"]]);
  assert.deepEqual(events.map((event) => event.type), ["tool_use_start", "tool_use_result"]);
  assert.deepEqual(await store.getMessages(), []);

  assert.equal((await glove.runToolCall!({ name: "book", input: { seats: "two" } })).message, "TOOL_INPUT_INVALID");
  assert.match((await glove.runToolCall!({ name: "cancel", input: {} })).message!, /No tool called cancel exists/);
  glove.addToolCallGuard!(() => "Not today.");
  assert.equal((await glove.runToolCall!({ name: "book", input: { seats: 1 } })).message, "Not today.");
  assert.equal(ran.length, 1);
});

test("an approved call stands in for an unset permission once, and never for a denied one", async () => {
  const { glove, store, ran, asked } = agent({ requiresPermission: true });
  assert.equal((await glove.runToolCall!({ name: "book", input: { seats: 2 } }, { approved: true })).status, "success");
  assert.equal(await store.getPermission("book", { seats: 2 }), "unset");
  assert.equal(asked.length, 0);

  assert.match((await glove.runToolCall!({ name: "book", input: { seats: 2 } })).message!, /Permission denied/);
  assert.equal(asked.length, 1);
  // Asking stored the refusal, and a button can't get past it.
  assert.match((await glove.runToolCall!({ name: "book", input: { seats: 2 } }, { approved: true })).message!, /Permission denied/);
  assert.equal(ran.length, 1);
});

test("the call says who asked for it", async () => {
  const { glove, ran } = agent({}, { actor: { instanceId: "ada", thread: "t1", authority: { kind: "system" } } });
  await glove.runToolCall!({ name: "book", input: { seats: 1 } }, { authority: { kind: "person", id: "sam", outside: true } });
  await glove.runToolCall!({ name: "book", input: { seats: 1 } });
  assert.deepEqual(ran.map(({ call }) => call.actor), [
    { instanceId: "ada", thread: "t1", authority: { kind: "person", id: "sam", outside: true } },
    { instanceId: "ada", thread: "t1", authority: { kind: "system" } },
  ]);
  const plain = agent();
  await plain.glove.runToolCall!({ name: "book", input: { seats: 1 } }, { authority: { kind: "person", outside: true } });
  assert.deepEqual(plain.ran[0]!.call.actor, { instanceId: "host-call", authority: { kind: "person", outside: true } });
});

test("a call that must happen at most once isn't run again when it throws", async () => {
  let tries = 0;
  const { glove } = agent({ async do() { tries++; throw new Error("the line dropped"); } });
  assert.equal((await glove.runToolCall!({ name: "book", input: { seats: 1 } }, { retries: 0 })).status, "error");
  assert.equal(tries, 1);
  await glove.runToolCall!({ name: "book", input: { seats: 1 } });
  assert.equal(tries, 5);
});
