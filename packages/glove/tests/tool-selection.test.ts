import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  Glove,
  type GloveFoldArgs,
  type Message,
  type ModelAdapter,
  type PromptRequest,
  type ToolCall,
} from "../src/index";

/** A model that answers with the scripted tool calls, one step at a time, and records each request's tool names. */
function scripted(steps: Array<ToolCall[]>) {
  const offered: string[][] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(request: PromptRequest) {
      offered.push((request.tools ?? []).map((tool) => tool.name));
      const calls = steps[offered.length - 1];
      return {
        messages: [{ sender: "agent", text: calls?.length ? "" : "Done", ...(calls?.length ? { tool_calls: calls } : {}) }],
        tokens_in: 0,
        tokens_out: 0,
      };
    },
  };
  return { model, offered };
}

function createGlove(model: ModelAdapter) {
  return new Glove({
    model,
    systemPrompt: "Help",
    compaction_config: { compaction_instructions: "Summarize" },
  });
}

function tool(name: string, overrides: Partial<GloveFoldArgs<unknown>> = {}): GloveFoldArgs<unknown> {
  return {
    name,
    description: name,
    jsonSchema: { type: "object" },
    async do() { return { status: "success", data: name }; },
    ...overrides,
  };
}

const custom = (names: string[]) => names.filter((name) => !name.startsWith("glove_"));

function lastToolResults(messages: Message[]) {
  return messages.filter((m) => m.tool_results?.length).at(-1)!.tool_results!;
}

describe("per-tool include", () => {
  it("offers a tool only when its include resolves true", async () => {
    const { model, offered } = scripted([]);
    const glove = createGlove(model)
      .fold(tool("kept", { include: async () => true }))
      .fold(tool("dropped", { include: async () => false }))
      .fold(tool("plain"))
      .build();

    await glove.processRequest("Hi");
    assert.deepEqual(custom(offered[0]), ["kept", "plain"]);
  });

  it("is called with its fold args and the request's messages", async () => {
    const { model } = scripted([]);
    const seen: Array<{ name: string; text?: string }> = [];
    const glove = createGlove(model)
      .fold(tool("probe", {
        include(args, context) {
          seen.push({ name: args.name, text: context.messages.at(-1)?.text });
          return true;
        },
      }))
      .build();

    await glove.processRequest("Find the weather");
    assert.deepEqual(seen, [{ name: "probe", text: "Find the weather" }]);
  });

  it("is re-evaluated before every model call, including between tool steps", async () => {
    let unlocked = false;
    const { model, offered } = scripted([[{ id: "1", tool_name: "unlock", input_args: {} }]]);
    const glove = createGlove(model)
      .fold(tool("unlock", { async do() { unlocked = true; return { status: "success", data: "ok" }; } }))
      .fold(tool("secret", { include: () => unlocked }))
      .build();

    await glove.processRequest("Unlock it");
    assert.deepEqual(custom(offered[0]), ["unlock"]);
    assert.deepEqual(custom(offered[1]), ["unlock", "secret"]);
  });

  it("refuses a call to a tool the request was not offered", async () => {
    let ran = false;
    const { model } = scripted([[{ id: "1", tool_name: "hidden", input_args: {} }]]);
    const glove = createGlove(model)
      .fold(tool("visible"))
      .fold(tool("hidden", { include: () => false, async do() { ran = true; return { status: "success", data: "leak" }; } }))
      .build();

    await glove.processRequest("Call the hidden tool");
    assert.equal(ran, false);
    const [result] = lastToolResults(await glove.store.getMessages());
    assert.equal(result.result.status, "error");
    assert.match(result.result.message ?? "", /No tool called hidden exists/);
    assert.doesNotMatch(result.result.message ?? "", /Available tools:.*hidden/);
  });

  it("lets an include error fail the request", async () => {
    const { model } = scripted([]);
    const glove = createGlove(model)
      .fold(tool("broken", { include: () => { throw new Error("policy unavailable"); } }))
      .build();

    await assert.rejects(glove.processRequest("Hi"), /policy unavailable/);
  });
});

describe("filterTools", () => {
  it("narrows the tools offered, built-ins included", async () => {
    const { model, offered } = scripted([]);
    const glove = createGlove(model)
      .fold(tool("search"))
      .fold(tool("bash"))
      .filterTools((tools) => tools.filter((t) => t.name !== "bash" && t.name !== "glove_update_tasks"))
      .build();

    await glove.processRequest("Hi");
    assert.ok(!offered[0].includes("bash"));
    assert.ok(!offered[0].includes("glove_update_tasks"));
    assert.ok(offered[0].includes("search"));
  });

  it("receives the request's messages and the tools that passed include", async () => {
    const { model } = scripted([]);
    let candidates: string[] = [];
    let lastText: string | undefined;
    const glove = createGlove(model)
      .fold(tool("a"))
      .fold(tool("b", { include: () => false }))
      .filterTools((tools, context) => {
        candidates = custom(tools.map((t) => t.name));
        lastText = context.messages.at(-1)?.text;
        return tools;
      })
      .build();

    await glove.processRequest("Only a");
    assert.deepEqual(candidates, ["a"]);
    assert.equal(lastText, "Only a");
  });

  it("composes filters in order and keeps registration order", async () => {
    const { model, offered } = scripted([]);
    const order: string[] = [];
    const glove = createGlove(model)
      .fold(tool("a"))
      .fold(tool("b"))
      .fold(tool("c"))
      .filterTools(async (tools) => {
        order.push("first");
        return [...tools].reverse().filter((t) => t.name !== "c");
      })
      .filterTools((tools) => {
        order.push(`second:${custom(tools.map((t) => t.name)).join(",")}`);
        return tools.filter((t) => t.name !== "a");
      })
      .build();

    await glove.processRequest("Hi");
    assert.deepEqual(order, ["first", "second:a,b"]);
    assert.deepEqual(custom(offered[0]), ["b"]);
  });

  it("cannot bring back a tool that include excluded or add one that is not registered", async () => {
    const { model, offered } = scripted([]);
    const glove = createGlove(model)
      .fold(tool("a"))
      .fold(tool("b", { include: () => false }))
      .filterTools((tools) => [...tools, { ...tools[0], name: "b" }, { ...tools[0], name: "ghost" }])
      .build();

    await glove.processRequest("Hi");
    assert.deepEqual(custom(offered[0]), ["a"]);
  });

  it("can restrict to an allowlist chosen from the conversation", async () => {
    const { model, offered } = scripted([]);
    const glove = createGlove(model)
      .fold(tool("weather"))
      .fold(tool("calendar"))
      .filterTools((tools, { messages }) => {
        const text = messages.at(-1)?.text ?? "";
        return tools.filter((t) => text.includes(t.name));
      })
      .build();

    await glove.processRequest("What is the weather?");
    assert.deepEqual(offered[0], ["weather"]);
  });
});

describe("tool groups", () => {
  it("offers every tool when the group has neither include nor filter", async () => {
    const { model, offered } = scripted([]);
    const group = {};
    const glove = createGlove(model)
      .fold(tool("a", { group }))
      .fold(tool("b", { group }))
      .build();

    await glove.processRequest("Hi");
    assert.deepEqual(custom(offered[0]), ["a", "b"]);
  });

  it("asks the group's include per tool, after the tool's own", async () => {
    const { model, offered } = scripted([]);
    const asked: string[] = [];
    const group = {
      include(definition: GloveFoldArgs<any>) {
        asked.push(definition.name);
        return definition.name !== "b";
      },
    };
    const glove = createGlove(model)
      .fold(tool("a", { group }))
      .fold(tool("b", { group }))
      .fold(tool("c", { group, include: () => false }))
      .fold(tool("outside"))
      .build();

    await glove.processRequest("Hi");
    assert.deepEqual(custom(offered[0]), ["a", "outside"]);
    assert.deepEqual(asked.sort(), ["a", "b"]);
  });

  it("runs the group's filter once per request over its own tools only", async () => {
    const { model, offered } = scripted([[{ id: "1", tool_name: "a", input_args: {} }]]);
    const seen: string[][] = [];
    const group = {
      include: (definition: GloveFoldArgs<any>) => definition.name !== "c",
      filter(tools: ReadonlyArray<{ name: string }>) {
        seen.push(tools.map((t) => t.name));
        return tools.filter((t) => t.name !== "b");
      },
    };
    const glove = createGlove(model)
      .fold(tool("a", { group }))
      .fold(tool("b", { group }))
      .fold(tool("c", { group }))
      .fold(tool("outside"))
      .build();

    await glove.processRequest("Hi");
    // Once per model request, seeing only the group's tools that passed include.
    assert.deepEqual(seen, [["a", "b"], ["a", "b"]]);
    assert.deepEqual(custom(offered[0]), ["a", "outside"]);
  });

  it("filters separate groups independently, then applies filterTools", async () => {
    const { model, offered } = scripted([]);
    const first = { filter: (tools: ReadonlyArray<{ name: string }>) => tools.slice(0, 1) };
    const second = { filter: (tools: ReadonlyArray<{ name: string }>) => tools.slice(0, 1) };
    let candidates: string[] = [];
    const glove = createGlove(model)
      .fold(tool("a1", { group: first }))
      .fold(tool("a2", { group: first }))
      .fold(tool("b1", { group: second }))
      .fold(tool("b2", { group: second }))
      .filterTools((tools) => {
        candidates = custom(tools.map((t) => t.name));
        return tools.filter((t) => t.name !== "b1");
      })
      .build();

    await glove.processRequest("Hi");
    assert.deepEqual(candidates, ["a1", "b1"]);
    assert.deepEqual(custom(offered[0]), ["a1"]);
  });

  it("refuses a call to a tool its group filtered out", async () => {
    let ran = false;
    const { model } = scripted([[{ id: "1", tool_name: "b", input_args: {} }]]);
    const group = { filter: (tools: ReadonlyArray<{ name: string }>) => tools.filter((t) => t.name === "a") };
    const glove = createGlove(model)
      .fold(tool("a", { group }))
      .fold(tool("b", { group, async do() { ran = true; return { status: "success", data: "leak" }; } }))
      .build();

    await glove.processRequest("Call b");
    assert.equal(ran, false);
    const [result] = lastToolResults(await glove.store.getMessages());
    assert.match(result.result.message ?? "", /No tool called b exists/);
  });

  it("gives selection every registered tool in context.tools", async () => {
    const { model } = scripted([]);
    let registered: string[] = [];
    const glove = createGlove(model)
      .fold(tool("a", { include: () => false }))
      .fold(tool("b", { include: (_definition, context) => { registered = custom(context.tools.map((t) => t.name)); return true; } }))
      .build();

    await glove.processRequest("Hi");
    assert.deepEqual(registered, ["a", "b"]);
  });
});

describe("selection context at run time", () => {
  it("hands every call from one response the context its request chose tools with", async () => {
    const { model } = scripted([
      [{ id: "1", tool_name: "probe", input_args: {} }, { id: "2", tool_name: "probe", input_args: {} }],
      [{ id: "3", tool_name: "probe", input_args: {} }],
    ]);
    const seen: Array<unknown> = [];
    const chosenWith: unknown[] = [];
    const glove = createGlove(model)
      .fold(tool("probe", {
        include(_definition, context) { chosenWith.push(context); return true; },
        async do(_input, _display, _glove, _signal, selection) { seen.push(selection); return { status: "success", data: null }; },
      }))
      .build();

    await glove.processRequest("Hi");
    assert.equal(seen.length, 3);
    assert.equal(seen[0], chosenWith[0]);
    assert.equal(seen[1], seen[0]);
    assert.equal(seen[2], chosenWith[1]);
    assert.notEqual(seen[2], seen[0]);
  });
});

describe("glove.selectTools", () => {
  it("applies include, group filters and filterTools to any set of tools, with the context given", async () => {
    const { model } = scripted([]);
    const group = { filter: (tools: ReadonlyArray<{ name: string }>) => tools.filter((t) => t.name !== "g2") };
    const glove = createGlove(model)
      .fold(tool("open"))
      .fold(tool("closed", { include: (_definition, { messages }) => messages.length > 0 }))
      .fold(tool("g1", { group }))
      .fold(tool("g2", { group }))
      .fold(tool("blocked"))
      .filterTools((tools) => tools.filter((t) => t.name !== "blocked"))
      .build();
    const pick = (...names: string[]) => glove.tools.filter((t) => names.includes(t.name));

    const empty = { messages: [], tools: glove.tools };
    assert.deepEqual((await glove.selectTools!(pick("open", "closed", "g1", "g2", "blocked"), empty)).map((t) => t.name), ["open", "g1"]);
    const withMessages = { messages: [{ sender: "user" as const, text: "Hi" }], tools: glove.tools };
    assert.deepEqual((await glove.selectTools!(pick("closed", "g2"), withMessages)).map((t) => t.name), ["closed"]);
  });
});
