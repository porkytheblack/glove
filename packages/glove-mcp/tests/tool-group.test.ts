import assert from "node:assert/strict";
import { test } from "node:test";
import { Glove } from "glove-core/glove";
import type { ToolGroup } from "glove-core/glove";
import type { ModelAdapter } from "glove-core/core";
import type { McpCatalogueEntry } from "../src/adapter.js";
import type { McpServerConnection, McpToolDef } from "../src/connect.js";
import { mountMcpToolSet } from "../src/mounted-tools.js";

function recordingGlove() {
  const offered: string[][] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(request) {
      offered.push((request.tools ?? []).map((tool) => tool.name).filter((name) => !name.startsWith("glove_")));
      return { messages: [{ sender: "agent", text: "Done" }], tokens_in: 0, tokens_out: 0 };
    },
  };
  const glove = new Glove({ model, systemPrompt: "Help", serverMode: true, compaction_config: { compaction_instructions: "Summarize" } }).build();
  return { glove, offered };
}

function server(namespace: string, initial: McpToolDef[]) {
  let tools = initial;
  const handlers = new Set<() => void | Promise<void>>();
  const connection: McpServerConnection = {
    namespace,
    capabilities: { resources: false, prompts: false, toolsListChanged: true },
    async listTools() { return tools; },
    async callTool() { return { content: [] }; },
    onToolsChanged(handler) { handlers.add(handler); return () => handlers.delete(handler); },
    async close() {},
    raw: {} as never,
  };
  return {
    connection,
    change: async (next: McpToolDef[]) => { tools = next; await Promise.all([...handlers].map((handler) => handler())); },
  };
}

const entry = (id: string): McpCatalogueEntry => ({ id, name: id, description: id, url: `https://${id}.invalid/mcp` });
const definition = (name: string): McpToolDef => ({ name, inputSchema: { type: "object" } });

test("servers mounted with one group are filtered as one surface, per request", async () => {
  const { glove, offered } = recordingGlove();
  const seen: string[][] = [];
  const group: ToolGroup = {
    filter(tools) {
      seen.push(tools.map((tool) => tool.name));
      return tools.filter((tool) => !tool.name.endsWith("__delete"));
    },
  };
  const alpha = server("alpha", [definition("read"), definition("delete")]);
  const beta = server("beta", [definition("search")]);
  await mountMcpToolSet({ glove, connection: alpha.connection, entry: entry("alpha"), group });
  await mountMcpToolSet({ glove, connection: beta.connection, entry: entry("beta"), group });

  await glove.processRequest("Hi");
  assert.deepEqual(seen, [["alpha__read", "alpha__delete", "beta__search"]]);
  assert.deepEqual(offered[0], ["alpha__read", "beta__search"]);
});

test("a refreshed tool set keeps its group", async () => {
  const { glove, offered } = recordingGlove();
  const group: ToolGroup = { include: (tool) => tool.name !== "alpha__hidden" };
  const alpha = server("alpha", [definition("read")]);
  await mountMcpToolSet({ glove, connection: alpha.connection, entry: entry("alpha"), group });
  await alpha.change([definition("read"), definition("hidden")]);

  await glove.processRequest("Hi");
  assert.deepEqual(offered[0], ["alpha__read"]);
});

test("without a group every tool is offered", async () => {
  const { glove, offered } = recordingGlove();
  const alpha = server("alpha", [definition("read"), definition("delete")]);
  await mountMcpToolSet({ glove, connection: alpha.connection, entry: entry("alpha") });

  await glove.processRequest("Hi");
  assert.deepEqual(offered[0], ["alpha__read", "alpha__delete"]);
});
