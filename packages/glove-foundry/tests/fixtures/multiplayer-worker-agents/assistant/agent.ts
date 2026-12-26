import type { Message, ModelAdapter, ToolCallContext } from "glove-core";
import { z } from "zod";
import { defineAgent } from "../../../../src/index.js";

const tools = [
  {
    name: "whoami",
    description: "Say who this call runs for",
    inputSchema: z.object({}),
    access: "read" as const,
    async do(_input: unknown, _d: unknown, _g: unknown, _s: unknown, _sel: unknown, call?: ToolCallContext) {
      return { status: "success" as const, data: call?.actor };
    },
  },
  {
    name: "publish",
    description: "Publish the notes",
    inputSchema: z.object({}),
    access: "write" as const,
    requiresPermission: true,
    async do() { return { status: "success" as const, data: "published" }; },
  },
];

/** Calls the tool a message names, then answers with its result as JSON. */
const model = (): ModelAdapter => ({
  name: "worker-fixture",
  setSystemPrompt() {},
  async prompt({ messages, tools: offered }) {
    const last = [...messages].reverse().find((message) => !message.framework_context)!;
    const message: Message = last.tool_results?.length
      ? { sender: "agent", text: JSON.stringify(last.tool_results[0]!.result) }
      : last.text === "tools?"
        ? { sender: "agent", text: JSON.stringify((offered ?? []).map((tool) => tool.name)) }
        : { sender: "agent", text: "", tool_calls: [{ id: "call-1", tool_name: last.text, input_args: {} }] };
    return { messages: [message], tokens_in: 1, tokens_out: 1 };
  },
});

/** A worker with the same tools as the agent that owns it. */
const helper = defineAgent({ description: "Helps the assistant", tools, model, systemPrompt: "Fixture helper" });

export default defineAgent({
  description: "Has a worker of its own",
  tools,
  model,
  systemPrompt: "Fixture assistant",
  durableSubagents: { helper: { agent: helper } },
});
