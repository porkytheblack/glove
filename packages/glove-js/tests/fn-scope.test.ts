/** mountJs's include / filter decide, per model request, which registered
 *  functions are in the REPL's scope — not which tools are offered. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { Glove } from "glove-core/glove";
import type { Message, ModelAdapter, ToolCall } from "glove-core/core";
import { defineFn, type ToolFn } from "glove-scratchpad/fns";
import { JsSession } from "../src/session";
import { mountJs } from "../src/mount";

function session(): JsSession {
  const s = JsSession.create();
  const fn = (name: string) =>
    defineFn({ name, description: `${name} desc`, input: z.object({}), readOnlyHint: true, handler: () => name });
  s.registerAll([fn("github__list_pull_requests"), fn("github__create_issue"), fn("sentry__list_issues")]);
  return s;
}

/** A model that answers each request with the next step's tool calls, then "Done". */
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

const run = (id: string, code: string): ToolCall => ({ id, tool_name: "execute_js", input_args: { code } });

async function results(glove: ReturnType<typeof scripted>["glove"]) {
  const messages: Message[] = await glove.store.getMessages();
  return messages.flatMap((m) => m.tool_results ?? []).map((r) => r.result);
}

const notCreate = (fn: ToolFn) => !fn.name.endsWith("create_issue");

test("without include or filter every registered function is in scope", async () => {
  const { glove } = scripted([[run("1", "github__create_issue()")]]);
  mountJs(glove, { session: session() });
  await glove.processRequest("Hi");
  const [result] = await results(glove);
  assert.equal(result.status, "success");
  assert.equal((result.data as { value: unknown }).value, "github__create_issue");
});

test("the tools stay offered; only the REPL scope narrows", async () => {
  const { glove, offered } = scripted([]);
  mountJs(glove, { session: session(), include: () => false });
  await glove.processRequest("Hi");
  assert.deepEqual(offered[0].sort(), ["describe_function", "execute_js", "list_functions", "list_servers", "search_functions"]);
});

test("include decides per function what a program can call", async () => {
  const { glove } = scripted([[run("1", "github__list_pull_requests()"), run("2", "github.create_issue()")]]);
  mountJs(glove, { session: session(), include: notCreate });
  await glove.processRequest("Hi");
  const [allowed, refused] = await results(glove);
  assert.equal(allowed.status, "success");
  assert.equal(refused.status, "error");
  assert.match(refused.message ?? "", /github__create_issue is not available in this request/);
});

test("discovery inside the program lists only what is in scope", async () => {
  const { glove } = scripted([[run("1", `({
    all: fns().map(f => f.name),
    github: fns("github").map(f => f.name),
    servers: servers().map(s => s.name),
    search: search("issue").map(f => f.name),
  })`), run("2", 'describe("github__create_issue")')]]);
  mountJs(glove, { session: session(), include: (fn) => fn.name !== "github__create_issue" && fn.name !== "sentry__list_issues" });
  await glove.processRequest("Hi");
  const [listing, described] = await results(glove);
  assert.deepEqual((listing.data as { value: unknown }).value, {
    all: ["github__list_pull_requests"],
    github: ["github__list_pull_requests"],
    servers: ["github"],
    search: [],
  });
  assert.equal(described.status, "error");
  assert.match(described.message ?? "", /no function named 'github__create_issue'/);
});

test("the native discovery tools follow the same scope", async () => {
  const { glove } = scripted([[
    { id: "1", tool_name: "list_servers", input_args: {} },
    { id: "2", tool_name: "list_functions", input_args: { server: "github" } },
    { id: "3", tool_name: "search_functions", input_args: { query: "issue" } },
    { id: "4", tool_name: "describe_function", input_args: { name: "github__create_issue" } },
  ]]);
  mountJs(glove, { session: session(), include: notCreate });
  await glove.processRequest("Hi");
  const [servers, github, search, describe] = await results(glove);
  assert.deepEqual((servers.data as Array<{ name: string; functionCount: number }>).map((s) => [s.name, s.functionCount]).sort(), [["github", 1], ["sentry", 1]]);
  assert.deepEqual((github.data as Array<{ name: string }>).map((f) => f.name), ["github__list_pull_requests"]);
  assert.deepEqual((search.data as Array<{ name: string }>).map((f) => f.name), ["sentry__list_issues"]);
  assert.equal(describe.status, "error");
});

test("filter sees the functions that passed include and the request's messages", async () => {
  const { glove } = scripted([[run("1", "fns().map(f => f.name)")]]);
  let candidates: string[] = [];
  let asked: string | undefined;
  mountJs(glove, {
    session: session(),
    include: notCreate,
    filter(fns, context) {
      candidates = fns.map((fn) => fn.name);
      asked = context.messages.find((m) => m.sender === "user")?.text;
      return fns.filter((fn) => fn.name.startsWith("sentry"));
    },
  });
  await glove.processRequest("Only sentry");
  const [listing] = await results(glove);
  assert.deepEqual(candidates, ["github__list_pull_requests", "sentry__list_issues"]);
  assert.equal(asked, "Only sentry");
  assert.deepEqual((listing.data as { value: unknown }).value, ["sentry__list_issues"]);
});

test("scope is worked out once per model request, shared by every call in its response", async () => {
  const { glove } = scripted([
    [run("1", "fns().length"), { id: "2", tool_name: "list_servers", input_args: {} }, run("3", "fns().length")],
    [run("4", "fns().length")],
  ]);
  let asked = 0;
  mountJs(glove, { session: session(), filter(fns) { asked++; return fns; } });
  await glove.processRequest("Hi");
  assert.equal(asked, 2);
});

test("a function kept from an earlier program is refused once it leaves scope", async () => {
  let allowCreate = true;
  const { glove } = scripted([
    [run("1", "const create = github.create_issue; create()")],
    [run("2", "create()")],
  ]);
  mountJs(glove, {
    session: session(),
    include: (fn) => allowCreate || notCreate(fn),
  });
  glove.fold({
    name: "lock",
    description: "Lock",
    jsonSchema: { type: "object" },
    async do() { return { status: "success", data: null }; },
  });
  // The second request's scope comes from the conversation after the first call.
  const subscriber = { async record(type: string) { if (type === "tool_use_result") allowCreate = false; } };
  glove.addSubscriber(subscriber);
  await glove.processRequest("Hi");
  const [first, second] = await results(glove);
  assert.equal(first.status, "success");
  assert.equal(second.status, "error");
  assert.match(second.message ?? "", /not available in this request/);
});

test("the preamble lists no functions when the scope can change", () => {
  const { glove } = scripted([]);
  mountJs(glove, { session: session(), include: notCreate });
  const prompt = glove.getSystemPrompt();
  assert.doesNotMatch(prompt, /github__create_issue/);
  assert.doesNotMatch(prompt, /You have 3 functions/);
  assert.match(prompt, /can change from one request to the next/);
});

test('discovery "full" cannot follow a per-request scope', () => {
  const { glove } = scripted([]);
  assert.throws(() => mountJs(glove, { session: session(), include: notCreate, discovery: "full" }), /cannot follow include\/filter/);
  const { glove: auto } = scripted([]);
  mountJs(auto, { session: session(), include: notCreate, discovery: "auto" });
  assert.doesNotMatch(auto.getSystemPrompt(), /github__create_issue/);
});
