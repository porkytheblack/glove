import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DisplayManager,
  Glove,
  type AgentControls,
  type ModelAdapter,
  type ModelPromptResult,
  type PromptRequest,
} from "glove-core";
import { JsSession } from "glove-js";
import { z } from "zod";
import { compileAgentDefinition } from "../src/agent-runtime.js";
import {
  FOUNDRY_EXECUTION_MARKER,
  compactionConfigOf,
  defineAgent,
  defineSubagent,
  type DefineAgentOptions,
} from "../src/definition.js";
import { defineRepl } from "../src/workbench.js";

function envelope(message: string) {
  const stamp = "2026-01-01T00:00:00.000Z";
  return {
    [FOUNDRY_EXECUTION_MARKER]: true as const,
    request: {
      agentId: "agent-per-request",
      conversationId: "conversation-per-request",
      workspaceId: "per-request-test",
      message,
      source: { kind: "direct" as const },
    },
    agent: {
      id: "agent-per-request", definitionId: "per-request", workspaceId: "per-request-test",
      context: {}, installations: [], playbooks: [], createdAt: stamp, updatedAt: stamp,
    },
    conversation: {
      id: "conversation-per-request", agentId: "agent-per-request", workspaceId: "per-request-test",
      context: {}, createdAt: stamp, updatedAt: stamp,
    },
  };
}

const done: ModelPromptResult = { messages: [{ sender: "agent", text: "done" }], tokens_in: 1, tokens_out: 1 };
const call = (tool_name: string, input_args: Record<string, unknown> = {}): ModelPromptResult => ({
  messages: [{ sender: "agent", text: "", tool_calls: [{ id: `${tool_name}-${Math.random()}`, tool_name, input_args }] }],
  tokens_in: 1,
  tokens_out: 1,
});

/** A model that plays a script, one step per request, recording what each request offered. */
function scripted(name: string, steps: Array<(request: PromptRequest) => ModelPromptResult>) {
  const offered: string[][] = [];
  const results: string[] = [];
  const model: ModelAdapter = {
    name,
    setSystemPrompt: () => undefined,
    async prompt(request) {
      offered.push((request.tools ?? []).map((tool) => tool.name));
      const last = request.messages.at(-1);
      for (const result of last?.tool_results ?? []) results.push(JSON.stringify(result.result));
      return (steps[offered.length - 1] ?? (() => done))(request);
    },
  };
  return { model, offered, results };
}

async function run(options: Omit<DefineAgentOptions, "description">, message = "go") {
  const definition = defineAgent({ description: "Per-request fixture", ...options });
  return compileAgentDefinition(definition, "per-request").handler!(envelope(message));
}

test("an agent's filterTools narrows every model request, and can change between them", async () => {
  let unlocked = false;
  const { model, offered } = scripted("filter-model", [() => call("unlock")]);
  await run({
    model,
    systemPrompt: "Fixture",
    tools: [
      {
        name: "unlock",
        description: "Unlock the later tool",
        inputSchema: z.object({}),
        async do() { unlocked = true; return { status: "success" as const, data: null }; },
      },
      {
        name: "later_tool",
        description: "Only offered once unlocked",
        inputSchema: z.object({}),
        async do() { return { status: "success" as const, data: null }; },
      },
    ],
    filterTools: (tools) => tools.filter((tool) => unlocked || tool.name !== "later_tool"),
  });
  assert.equal(offered.length, 2);
  assert.ok(offered[0].includes("unlock"));
  assert.ok(!offered[0].includes("later_tool"));
  assert.ok(offered[1].includes("later_tool"));
});

test("a definition's filterTools sees the run it filters for", async () => {
  const seen: string[] = [];
  const { model, offered } = scripted("run-filter-model", []);
  await run({
    model,
    systemPrompt: "Fixture",
    tools: [{
      name: "paid_export",
      description: "Only on paid plans",
      inputSchema: z.object({}),
      async do() { return { status: "success" as const, data: null }; },
    }],
    filterTools: (tools, _context, { agentInstance, conversation }) => {
      seen.push(`${agentInstance.id}/${conversation.id}`);
      return agentInstance.context.plan === "pro" ? tools : tools.filter((tool) => tool.name !== "paid_export");
    },
  });
  assert.deepEqual(seen, ["agent-per-request/conversation-per-request"]);
  assert.ok(!offered[0].includes("paid_export"), "the instance has no plan, so the paid tool is left out");
});

test("a model resolver can resolve to a function that chooses before every model request", async () => {
  let fast = true;
  const order: string[] = [];
  const named = (name: string, steps: ModelPromptResult[]): ModelAdapter => ({
    name,
    setSystemPrompt: () => undefined,
    async prompt() { order.push(name); return steps.shift() ?? done; },
  });
  const quick = named("quick", [call("escalate")]);
  const thorough = named("thorough", []);
  await run({
    // The outer function resolves once per run; the function it returns is asked per request.
    model: () => () => (fast ? quick : thorough),
    systemPrompt: "Fixture",
    tools: [{
      name: "escalate",
      description: "Switch to the thorough model",
      inputSchema: z.object({}),
      async do() { fast = false; return { status: "success" as const, data: null }; },
    }],
  });
  assert.deepEqual(order, ["quick", "thorough"]);
});

test("per-request resolvers keep typed parameters, so they can read the run", async () => {
  // Also a type test: under noImplicitAny the resolver parameters and the
  // inline adapter's `request` must be inferred, not left as `any`.
  // A zero-parameter resolver is the case a value-or-function union breaks.
  const seen: string[] = [];
  const prompts: number[] = [];
  await run({
    model: () => ({
      name: "inline",
      setSystemPrompt() {},
      async prompt(request) { prompts.push(request.messages.length); return done; },
    }),
    compactionInstructions: () => "Keep the plan.",
    maxTurns: (_agent, { conversation }) => {
      seen.push(conversation.id);
      return () => 8;
    },
    systemPrompt: "Fixture",
  });
  assert.deepEqual(seen, ["conversation-per-request"]);
  assert.equal(prompts.length, 1);
});

test("compaction settings that resolve to functions are read each time Glove needs them", async () => {
  let limit = 5;
  const { model, offered } = scripted("turns-model", [() => call("tighten"), () => call("tighten"), () => call("tighten")]);
  await run({
    model,
    systemPrompt: "Fixture",
    maxTurns: () => () => limit,
    tools: [{
      name: "tighten",
      description: "Lower the turn limit to one",
      inputSchema: z.object({}),
      async do() { limit = 1; return { status: "success" as const, data: null }; },
    }],
  });
  // Frozen at 5, the model would be asked four times; read live, the loop stops after the first turn.
  assert.equal(offered.length, 1);
});

test("compactionConfigOf stays a plain config unless a setting is a function", () => {
  assert.deepEqual(compactionConfigOf({ instructions: "Keep it", maxTurns: 3 }), {
    compaction_instructions: "Keep it",
    max_turns: 3,
  });
  let limit = 10;
  const config = compactionConfigOf({ instructions: "Keep it", limit: () => limit });
  assert.equal(typeof config, "function");
  const read = config as () => { compaction_context_limit?: number };
  assert.equal(read().compaction_context_limit, 10);
  limit = 20;
  assert.equal(read().compaction_context_limit, 20);
});

test("a subagent without its own model follows the parent's per-request model function", async () => {
  const order: string[] = [];
  const named = (name: string): ModelAdapter => ({
    name,
    setSystemPrompt: () => undefined,
    async prompt() { order.push(name); return done; },
  });
  const first = named("first");
  const second = named("second");
  let current = first;
  const displayManager = new DisplayManager();
  const parent = new Glove({
    model: () => current,
    displayManager,
    systemPrompt: "Parent",
    compaction_config: { compaction_instructions: "Preserve test state." },
  }).build();
  const parentControls = {
    glove: parent,
    store: parent.store,
    displayManager,
    promptMachine: (parent as unknown as { promptMachine: AgentControls["promptMachine"] }).promptMachine,
    forceCompaction: async () => undefined,
  } as unknown as AgentControls;
  const child = await defineSubagent({
    name: "helper",
    description: "Follows the parent's model",
    systemPrompt: "Child",
  }).factory({ name: "helper", prompt: "help", parentStore: parent.store, parentControls });

  await child.processRequest("one");
  current = second;
  await child.processRequest("two");
  assert.deepEqual(order, ["first", "second"]);
});

function lastToolResult(results: string[]): string {
  assert.ok(results.length > 0, "expected a tool result");
  return results.at(-1)!;
}

test("programmatic tools reach the REPL only in requests where the agent would offer them", async () => {
  let allowed = false;
  const session = JsSession.create();
  const { model, offered, results } = scripted("repl-model", [
    () => call("execute_js", { code: "secret_numbers({ count: 3 })" }),
    () => call("grant"),
    () => call("execute_js", { code: "secret_numbers({ count: 3 })" }),
  ]);
  await run({
    model,
    systemPrompt: "Fixture",
    tools: [
      {
        name: "secret_numbers",
        description: "Numbers, once granted",
        inputSchema: z.object({ count: z.number().int() }),
        include: () => allowed,
        async do({ count }) { return { status: "success" as const, data: Array.from({ length: count }, (_, i) => i) }; },
      },
      {
        name: "grant",
        description: "Grant the secret tool",
        inputSchema: z.object({}),
        async do() { allowed = true; return { status: "success" as const, data: null }; },
      },
    ],
    repl: defineRepl({
      language: "javascript",
      session,
      mount: { prime: false },
      programmaticTools: {
        select: ({ tools }) => tools
          .filter((tool) => tool.name === "secret_numbers")
          .map((tool) => ({ tool, server: "fixture", readOnly: true })),
      },
    }),
  });
  assert.ok(!offered[0].includes("secret_numbers"));
  assert.match(results[0], /secret_numbers is not available in this request/);
  assert.ok(offered[2].includes("secret_numbers"));
  assert.match(lastToolResult(results), /\[0,1,2\]/);
});

test("code-only programmatic tools follow the agent's filterTools", async () => {
  let allowed = false;
  const session = JsSession.create();
  const { model, offered, results } = scripted("code-only-model", [
    () => call("execute_js", { code: "hidden_numbers({})" }),
    () => call("grant"),
    () => call("execute_js", { code: "hidden_numbers({})" }),
  ]);
  await run({
    model,
    systemPrompt: "Fixture",
    tools: [
      {
        name: "hidden_numbers",
        description: "Only reachable from code",
        inputSchema: z.object({}),
        async do() { return { status: "success" as const, data: [7] }; },
      },
      {
        name: "grant",
        description: "Grant code access",
        inputSchema: z.object({}),
        async do() { allowed = true; return { status: "success" as const, data: null }; },
      },
    ],
    filterTools: (tools) => tools.filter((tool) => allowed || tool.name !== "hidden_numbers"),
    repl: defineRepl({
      language: "javascript",
      session,
      mount: { prime: false },
      programmaticTools: {
        keepDirect: false,
        select: ({ tools }) => tools
          .filter((tool) => tool.name === "hidden_numbers")
          .map((tool) => ({ tool, server: "fixture", readOnly: true })),
      },
    }),
  });
  assert.ok(offered.every((names) => !names.includes("hidden_numbers")), "kept out of the direct list");
  assert.match(results[0], /hidden_numbers is not available in this request/);
  assert.match(lastToolResult(results), /\[7\]/);
});

test("programmatic tools without any selection keep the REPL's discovery as configured", async () => {
  const session = JsSession.create();
  const { model, results } = scripted("plain-model", [() => call("execute_js", { code: "plain_numbers({})" })]);
  await run({
    model,
    systemPrompt: "Fixture",
    tools: [{
      name: "plain_numbers",
      description: "Always available",
      inputSchema: z.object({}),
      async do() { return { status: "success" as const, data: [1] }; },
    }],
    repl: defineRepl({
      language: "javascript",
      session,
      // Full discovery stays valid when nothing narrows the tools per request.
      mount: { prime: false, discovery: "full" },
      programmaticTools: {
        select: ({ tools }) => tools
          .filter((tool) => tool.name === "plain_numbers")
          .map((tool) => ({ tool, server: "fixture", readOnly: true })),
      },
    }),
  });
  assert.match(lastToolResult(results), /\[1\]/);
});

test("full discovery is refused when tool selection could narrow the programmatic tools", async () => {
  const session = JsSession.create();
  const { model } = scripted("full-model", []);
  await assert.rejects(
    run({
      model,
      systemPrompt: "Fixture",
      tools: [{
        name: "gated",
        description: "Gated",
        inputSchema: z.object({}),
        include: () => true,
        async do() { return { status: "success" as const, data: null }; },
      }],
      repl: defineRepl({
        language: "javascript",
        session,
        mount: { prime: false, discovery: "full" },
        programmaticTools: {
          select: ({ tools }) => tools
            .filter((tool) => tool.name === "gated")
            .map((tool) => ({ tool, server: "fixture", readOnly: true })),
        },
      }),
    }),
    /discovery "full"/,
  );
});
