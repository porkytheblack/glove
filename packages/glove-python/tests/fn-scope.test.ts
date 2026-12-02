/** mountPy's include / filter decide, per model request, which registered
 *  functions are in the REPL's scope — not which tools are offered. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { Glove } from "glove-core/glove";
import type { Message, ModelAdapter, ToolCall } from "glove-core/core";
import { defineFn, type ToolFn } from "glove-scratchpad/fns";
import { PySession } from "../src/session";
import { mountPy } from "../src/mount";

function session(): PySession {
  const s = PySession.create();
  const fn = (name: string) =>
    defineFn({ name, description: `${name} desc`, input: z.object({}), readOnlyHint: true, handler: () => name });
  s.registerAll([fn("github__list_pull_requests"), fn("github__create_issue"), fn("sentry__list_issues")]);
  return s;
}

function scripted(steps: ToolCall[][]) {
  const offered: string[][] = [];
  let request = 0;
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(req) {
      offered.push((req.tools ?? []).map((tool) => tool.name).filter((name) => !name.startsWith("glove_")));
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

const run = (id: string, code: string): ToolCall => ({ id, tool_name: "execute_python", input_args: { code } });

async function results(glove: ReturnType<typeof scripted>["glove"]) {
  const messages: Message[] = await glove.store.getMessages();
  return messages.flatMap((m) => m.tool_results ?? []).map((r) => r.result);
}

const notCreate = (fn: ToolFn) => fn.name !== "github__create_issue";

test("the tools stay offered; only the REPL scope narrows", async () => {
  const { glove, offered } = scripted([]);
  mountPy(glove, { session: session(), include: () => false });
  await glove.processRequest("Hi");
  assert.deepEqual(offered[0].sort(), ["describe_function", "execute_python", "list_functions", "list_servers", "search_functions"]);
});

test("include decides what a program can call and what discovery lists", async () => {
  const { glove } = scripted([[
    run("1", "github__list_pull_requests()"),
    run("2", "github__create_issue()"),
    run("3", "[f['name'] for f in fns()]"),
    { id: "4", tool_name: "list_functions", input_args: { server: "github" } },
  ]]);
  mountPy(glove, { session: session(), include: notCreate });
  await glove.processRequest("Hi");
  const [allowed, refused, listing, native] = await results(glove);
  assert.equal(allowed.status, "success");
  assert.equal(refused.status, "error");
  assert.match(refused.message ?? "", /github__create_issue is not available in this request/);
  assert.deepEqual((listing.data as { value: unknown }).value, ["github__list_pull_requests", "sentry__list_issues"]);
  assert.deepEqual((native.data as Array<{ name: string }>).map((f) => f.name), ["github__list_pull_requests"]);
});

test("filter narrows over the catalog, and a held reference is refused once out of scope", async () => {
  let sentryOnly = false;
  const { glove } = scripted([
    [run("1", "create = github__create_issue\ncreate()")],
    [run("2", "create()")],
  ]);
  mountPy(glove, {
    session: session(),
    filter: (fns) => (sentryOnly ? fns.filter((fn) => fn.name.startsWith("sentry")) : fns),
  });
  glove.addSubscriber({ async record(type) { if (type === "tool_use_result") sentryOnly = true; } });
  await glove.processRequest("Hi");
  const [first, second] = await results(glove);
  assert.equal(first.status, "success");
  assert.equal(second.status, "error");
  assert.match(second.message ?? "", /not available in this request/);
});

test('discovery "full" cannot follow a per-request scope', () => {
  const { glove } = scripted([]);
  assert.throws(() => mountPy(glove, { session: session(), include: notCreate, discovery: "full" }), /cannot follow include\/filter/);
});
