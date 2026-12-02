import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import {
  DisplayManager,
  Glove,
  MemoryStore,
  type IGloveRunnable,
  type ModelAdapter,
  type Tool,
} from "glove-core";
import { InMemoryFactAdapter } from "glove-facts";
import { MemorySchema } from "glove-memory/core";
import { InMemoryEntityAdapter } from "glove-memory/in-memory";
import { compileAgentDefinition } from "../src/agent-runtime.js";
import {
  defineAgentApplication,
  defineMcp,
  defineMemory,
  installRegistry,
  installedMcpGroup,
  mountAgentDefinitionMemory,
} from "../src/capabilities.js";
import { FOUNDRY_EXECUTION_MARKER, defineAgent, type DefineAgentOptions } from "../src/definition.js";
import { defineFacts } from "../src/guidance.js";
import { FoundryEchoModel } from "./fixtures/echo-model.js";

const here = dirname(fileURLToPath(import.meta.url));

function runnable() {
  return new Glove({
    model: new FoundryEchoModel(),
    store: new MemoryStore("foundry-surface-selection"),
    displayManager: new DisplayManager(),
    serverMode: true,
    systemPrompt: "Test",
    compaction_config: { compaction_instructions: "Test" },
  }).build();
}

/** What one model request would be offered right now. */
async function offered(glove: IGloveRunnable): Promise<string[]> {
  const tools = [...glove.tools];
  return (await glove.selectTools!(tools, { messages: [], tools })).map((tool) => tool.name);
}

const message = { sender: "user" as const, text: "hello" };
function surfaceContext(glove: IGloveRunnable) {
  return {
    definitionId: "assistant",
    agentId: "agent-1",
    conversationId: "conversation-1",
    workspaceId: "test",
    runId: "surface-run",
    input: {},
    request: { agentId: "agent-1", conversationId: "conversation-1", workspaceId: "test", message: "hello" },
    message,
    messageInput: "hello",
    messageText: "hello",
    history: [],
    messages: [message],
    glove,
    store: glove.store,
    emit: () => undefined,
  };
}

function envelope() {
  const stamp = "2026-01-01T00:00:00.000Z";
  return {
    [FOUNDRY_EXECUTION_MARKER]: true as const,
    request: {
      agentId: "agent-surface", conversationId: "conversation-surface", workspaceId: "surface-test",
      message: "hello", source: { kind: "direct" as const },
    },
    agent: {
      id: "agent-surface", definitionId: "surface", workspaceId: "surface-test",
      context: {}, installations: [], playbooks: [], createdAt: stamp, updatedAt: stamp,
    },
    conversation: {
      id: "conversation-surface", agentId: "agent-surface", workspaceId: "surface-test",
      context: {}, createdAt: stamp, updatedAt: stamp,
    },
  };
}

/** Run a definition once and return the tool names its single model request was offered. */
async function firstRequest(options: Omit<DefineAgentOptions, "description" | "model" | "systemPrompt">): Promise<string[]> {
  let names: string[] = [];
  const model: ModelAdapter = {
    name: "recording",
    setSystemPrompt: () => undefined,
    async prompt(request) {
      names = (request.tools ?? []).map((tool) => tool.name);
      return { messages: [{ sender: "agent", text: "done" }], tokens_in: 1, tokens_out: 1 };
    },
  };
  const definition = defineAgent({ description: "Surface fixture", model, systemPrompt: "Fixture", ...options });
  await compileAgentDefinition(definition, "surface").handler!(envelope());
  return names;
}

test("memory surfaces choose their tools per request with include and filter", async () => {
  const glove = runnable();
  const before = new Set(glove.tools.map((tool) => tool.name));
  let recalling = false;
  const profile = defineMemory({
    id: "selective-memory",
    description: "Entity memory, offered only while recalling",
    entity: {
      adapter: () => Effect.succeed(new InMemoryEntityAdapter({ schema: new MemorySchema() })),
      include: () => recalling,
    },
  });
  await Effect.runPromise(mountAgentDefinitionMemory({
    registry: { tools: [], applications: [], mcp: [], memory: [profile] },
    memory: [profile],
    context: surfaceContext(glove),
  }));
  const memoryTools = glove.tools.map((tool) => tool.name).filter((name) => !before.has(name));
  assert.ok(memoryTools.length > 0, "the entity surface mounted tools");

  const quiet = await offered(glove);
  assert.ok(memoryTools.every((name) => !quiet.includes(name)));
  recalling = true;
  const open = await offered(glove);
  assert.ok(memoryTools.every((name) => open.includes(name)));
});

test("an app's MCP tools take a per-request include beside the app's tool policy", async () => {
  const glove = runnable();
  let drafting = false;
  const mail = defineAgentApplication({
    id: "mail",
    description: "Mail, with sending offered only while drafting",
    mcp: {
      entry: {
        name: "Mail",
        description: "The person's mailbox",
        transport: {
          kind: "stdio" as const,
          command: process.execPath,
          args: ["--import", "tsx", resolve(here, "fixtures/mail-mcp-server.ts")],
          cwd: resolve(here, ".."),
        },
        connectTimeoutMs: 15_000,
      },
      tools: (tool) => (tool.destructive ? "hide" : "allow"),
      include: (tool) => drafting || !tool.name.endsWith("__send_mail"),
    },
  });
  const cleanups: Array<() => Promise<void>> = [];
  await Effect.runPromise(installRegistry({
    registry: { tools: [], applications: [mail], mcp: [], memory: [] },
    installations: [{ kind: "application", id: "mail" }],
    context: surfaceContext(glove),
    onCleanup: (cleanup) => { cleanups.push(cleanup); },
  }));
  try {
    const reading = await offered(glove);
    assert.ok(reading.includes("mail__search_mail"));
    assert.ok(!reading.includes("mail__send_mail"));
    drafting = true;
    assert.ok((await offered(glove)).includes("mail__send_mail"));
  } finally {
    for (const cleanup of cleanups) await cleanup();
  }
});

test("installed MCP servers each keep their own include and filter", async () => {
  const tool = (name: string) => ({ name }) as unknown as Tool<unknown>;
  const github = defineMcp({
    id: "github",
    entry: { name: "GitHub", description: "Code", url: "https://example.invalid/github" },
    filter: (tools) => tools.filter((candidate) => candidate.name === "github__list_pull_requests"),
  });
  const sentry = defineMcp({
    id: "sentry",
    entry: { name: "Sentry", description: "Errors", url: "https://example.invalid/sentry" },
    include: (candidate) => candidate.name !== "sentry__resolve_issue",
  });
  const plain = defineMcp({
    id: "plain",
    entry: { name: "Plain", description: "No selection", url: "https://example.invalid/plain" },
  });
  assert.equal(installedMcpGroup([plain]), undefined, "no group when no server selects");

  const group = installedMcpGroup([github, sentry, plain])!;
  const context = { messages: [], tools: [] };
  const names = [
    "github__list_pull_requests", "github__create_issue",
    "sentry__list_issues", "sentry__resolve_issue",
    "plain__anything", "find_capability",
  ];
  const included: string[] = [];
  for (const name of names) {
    if (await group.include!({ name } as never, context)) included.push(name);
  }
  assert.deepEqual(included, names.filter((name) => name !== "sentry__resolve_issue"));
  const kept = (await group.filter!(included.map(tool), context)).map((candidate) => candidate.name);
  assert.deepEqual(kept, ["github__list_pull_requests", "sentry__list_issues", "plain__anything", "find_capability"]);
});

test("facts take include, so the fact tool can sit out a request", async () => {
  const withFacts = await firstRequest({ facts: () => defineFacts({ adapter: new InMemoryFactAdapter() }) });
  assert.ok(withFacts.includes("record_fact"));
  const without = await firstRequest({
    facts: () => defineFacts({ adapter: new InMemoryFactAdapter(), include: () => false }),
  });
  assert.ok(!without.includes("record_fact"));
});

test("the hosted mesh takes a filter over its tools, decided per request", async () => {
  const all = (await firstRequest({ mesh: true })).filter((name) => name.startsWith("glove_mesh_"));
  assert.ok(all.length > 1, "the mesh mounts several tools");
  const narrowed = (await firstRequest({
    mesh: { filter: (tools) => tools.filter((candidate) => candidate.name === "glove_mesh_list_agents") },
  })).filter((name) => name.startsWith("glove_mesh_"));
  assert.deepEqual(narrowed, ["glove_mesh_list_agents"]);
});
