/** include / filter decide which operations each model request can use:
 *  the functions in a script's scope, or the operation tools offered. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { Glove, type Message, type ModelAdapter, type ToolCall } from "glove-core";
import { mountSandbox, type SandboxAdapter } from "../src/index";

function adapter(): SandboxAdapter {
  const operation = (name: string) => ({
    name,
    description: `${name} a sandbox`,
    inputSchema: { type: "object", properties: {} },
    async execute() { return { status: "success" as const, data: name }; },
  });
  return {
    name: "fake",
    operations: [operation("list"), operation("exec"), operation("delete")],
    resourceIds: () => [],
    uncertainCreations: () => 0,
    async close() {},
  };
}

function scripted(steps: ToolCall[][]) {
  const offered: string[][] = [];
  let request = 0;
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(req) {
      offered.push((req.tools ?? []).map((tool) => tool.name).filter((name) => name.includes("sandbox")));
      const calls = steps[request++] ?? [];
      return {
        messages: [{ sender: "agent", text: calls.length ? "" : "Done", ...(calls.length ? { tool_calls: calls } : {}) }],
        tokens_in: 0,
        tokens_out: 0,
      };
    },
  };
  const glove = new Glove({ model, systemPrompt: "Help", compaction_config: { compaction_instructions: "Summarize" } }).build();
  return { glove, offered };
}

async function results(glove: ReturnType<typeof scripted>["glove"]) {
  const messages: Message[] = await glove.store.getMessages();
  return messages.flatMap((m) => m.tool_results ?? []).map((r) => r.result);
}

const script = (id: string, code: string): ToolCall => ({ id, tool_name: "execute_sandbox", input_args: { code } });

test("script surface: include scopes what a script can see and call", async () => {
  const { glove, offered } = scripted([[
    script("1", "sandbox.list()"),
    script("2", "sandbox.delete()"),
    script("3", "fns().map(f => f.name)"),
  ]]);
  mountSandbox(glove, { adapter: adapter(), include: (fn) => fn.name !== "sandbox__delete" });
  await glove.processRequest("Hi");
  assert.deepEqual(offered[0], ["execute_sandbox"]);
  const [listed, deleted, names] = await results(glove);
  assert.equal(listed.status, "success");
  assert.equal(deleted.status, "error");
  assert.match(deleted.message ?? "", /sandbox__delete is not available in this request/);
  assert.deepEqual((names.data as { value: unknown }).value, ["sandbox__list", "sandbox__exec"]);
});

test("script surface: a scoped mount primes discovery instead of the catalog", () => {
  const { glove: full } = scripted([]);
  mountSandbox(full, { adapter: adapter() });
  assert.match(full.getSystemPrompt(), /sandbox__delete/);
  const { glove: scopedGlove } = scripted([]);
  mountSandbox(scopedGlove, { adapter: adapter(), filter: (fns) => fns });
  assert.doesNotMatch(scopedGlove.getSystemPrompt(), /sandbox__delete/);
  assert.match(scopedGlove.getSystemPrompt(), /fns\(\) lists the ones you have now/);
});

test("tools surface: include and filter choose the operation tools offered, asked with the functions", async () => {
  const { glove, offered } = scripted([[{ id: "1", tool_name: "glove_sandbox_delete", input_args: {} }]]);
  const asked: string[] = [];
  let candidates: string[] = [];
  mountSandbox(glove, {
    adapter: adapter(),
    surface: "tools",
    include(fn) { asked.push(fn.name); return fn.name !== "sandbox__exec"; },
    filter(fns) { candidates = fns.map((fn) => fn.name); return fns.filter((fn) => fn.name !== "sandbox__delete"); },
  });
  await glove.processRequest("Hi");
  assert.deepEqual(asked.slice(0, 3), ["sandbox__list", "sandbox__exec", "sandbox__delete"]);
  assert.deepEqual(candidates, ["sandbox__list", "sandbox__delete"]);
  assert.deepEqual(offered[0], ["glove_sandbox_list"]);
  const [refused] = await results(glove);
  assert.match(refused.message ?? "", /No tool called glove_sandbox_delete exists/);
});
