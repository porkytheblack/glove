import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Glove,
  type GloveFoldArgs,
  type Message,
  type ModelAdapter,
  type PromptRequest,
  type ToolCall,
  type ToolCallGuard,
} from "../src/index";

function agent(steps: Array<ToolCall[]>, tools: Array<GloveFoldArgs<unknown>>, guard?: ToolCallGuard) {
  const requests: Message[][] = [];
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(request: PromptRequest) {
      requests.push([...request.messages]);
      const calls = steps[requests.length - 1];
      return {
        messages: [{ sender: "agent", text: calls?.length ? "" : "Done", ...(calls?.length ? { tool_calls: calls } : {}) }],
        tokens_in: 0,
        tokens_out: 0,
      };
    },
  };
  const builder = new Glove({ model, systemPrompt: "Help", compaction_config: { compaction_instructions: "Summarize" } });
  if (guard) builder.addToolCallGuard(guard);
  for (const tool of tools) builder.fold(tool);
  const glove = builder.build();
  glove.addSubscriber({ async record(type, data) { events.push({ type, data: data as Record<string, unknown> }); } });
  const results = () => requests.flatMap((messages) => messages).filter((message) => message.tool_results?.length).at(-1)!.tool_results!;
  return { glove, events, results };
}

const tool = (name: string, ran: string[], overrides: Partial<GloveFoldArgs<unknown>> = {}): GloveFoldArgs<unknown> => ({
  name,
  description: name,
  jsonSchema: { type: "object" },
  async do() { ran.push(name); return { status: "success", data: name }; },
  ...overrides,
});

test("a guard refuses a call to any tool, and says why to the model and to subscribers", async () => {
  const ran: string[] = [];
  const { glove, events, results } = agent(
    [[{ tool_name: "post", input_args: { text: "secret" }, id: "a" }, { tool_name: "read", input_args: {}, id: "b" }]],
    [tool("post", ran), tool("read", ran)],
    ({ tool: called, input }) => called.name === "post" && JSON.stringify(input).includes("secret")
      ? { message: "Refused: that text may not leave.", data: { code: "not_allowed" } }
      : undefined,
  );
  await glove.processRequest("Go");

  assert.deepEqual(ran, ["read"]);
  const [refused, allowed] = results();
  assert.deepEqual(refused!.result, { status: "error", data: { code: "not_allowed" }, message: "Refused: that text may not leave." });
  assert.equal(allowed!.result.status, "success");
  const reported = events.filter((event) => event.type === "tool_use_refused");
  assert.deepEqual(reported.map((event) => [event.data.name, event.data.reason]), [["post", "guard"]]);
});

test("a guard is asked before the permission gate, and one that throws stops the call", async () => {
  const ran: string[] = [];
  const asked: string[] = [];
  const { glove, results } = agent(
    [[{ tool_name: "pay", input_args: {}, id: "a" }]],
    [tool("pay", ran, { requiresPermission: () => { asked.push("permission"); return false; } })],
    () => { throw new Error("the rules could not be read"); },
  );
  await glove.processRequest("Go");

  assert.deepEqual(ran, []);
  assert.deepEqual(asked, []);
  assert.match(results()[0]!.result.message!, /failed: the rules could not be read/);
});

test("a guard added after build applies, and stops applying when it is taken away", async () => {
  const ran: string[] = [];
  const call = (id: string): ToolCall => ({ tool_name: "read", input_args: {}, id });
  const { glove } = agent([[call("a")], [], [call("b")]], [tool("read", ran)]);
  const remove = glove.addToolCallGuard!(() => "Refused.");
  await glove.processRequest("One");
  assert.deepEqual(ran, []);
  remove();
  await glove.processRequest("Two");
  assert.deepEqual(ran, ["read"]);
});

test("a runtime that runs tools itself can ask the guards", async () => {
  const { glove } = agent([], [tool("read", [])], ({ tool: called }) => `No calls to ${called.name}.`);
  const refusal = await glove.guardToolCall!({ tool: glove.tools.find((entry) => entry.name === "read")!, input: {}, call: { uid: "tc_1", name: "read" } });
  assert.deepEqual(refusal, { message: "No calls to read." });
});
