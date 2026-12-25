import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  Context,
  Glove,
  MemoryStore,
  Observer,
  PromptMachine,
  type CompactionConfig,
  type ModelAdapter,
  type PromptRequest,
  type ToolCall,
} from "../src/index";

/** An adapter that records the system prompt it held for each request. */
function adapter(name: string, steps: ToolCall[][] = [], tokens = 10) {
  const requests: Array<{ systemPrompt: string; last?: string }> = [];
  let systemPrompt = "";
  const model: ModelAdapter = {
    name,
    setSystemPrompt(prompt) { systemPrompt = prompt; },
    async prompt(request: PromptRequest) {
      requests.push({ systemPrompt, last: request.messages.at(-1)?.text });
      const calls = steps[requests.length - 1] ?? [];
      return {
        messages: [{ sender: "agent", text: calls.length ? "" : `${name} reply`, ...(calls.length ? { tool_calls: calls } : {}) }],
        tokens_in: tokens,
        tokens_out: 0,
      };
    },
  };
  return { model, requests };
}

const noop = { name: "noop", description: "noop", jsonSchema: { type: "object" }, async do() { return { status: "success" as const, data: null }; } };
const call = (id: string): ToolCall => ({ id, tool_name: "noop", input_args: {} });

describe("model as a function", () => {
  it("asks the function before every model request and primes its adapter with the system prompt", async () => {
    const first = adapter("first", [[call("1")]]);
    const second = adapter("second");
    let current = first.model;
    let asked = 0;
    const glove = new Glove({
      model: () => { asked++; return current; },
      systemPrompt: "Be brief",
      compaction_config: { compaction_instructions: "Summarize" },
    })
      .fold({
        ...noop,
        async do() { current = second.model; return { status: "success", data: null }; },
      })
      .build();
    assert.equal(asked, 0, "not asked at construction");

    await glove.processRequest("Hi");
    assert.equal(first.requests.length, 1);
    assert.equal(second.requests.length, 1, "the request after the tool step goes to the new answer");
    assert.equal(second.requests[0].systemPrompt, "Be brief");
    assert.ok(asked >= 2);
  });

  it("exposes the current answer as glove.model and keeps the function across build(store)", async () => {
    const a = adapter("a");
    const b = adapter("b");
    let current = a.model;
    const glove = new Glove({ model: () => current, systemPrompt: "S", compaction_config: { compaction_instructions: "C" } })
      .build(new MemoryStore("model-source"));
    assert.equal(glove.model, a.model);
    current = b.model;
    assert.equal(glove.model, b.model);
    await glove.processRequest("Hi");
    assert.equal(a.requests.length, 0);
    assert.equal(b.requests.length, 1);
  });

  it("setModel takes a function or an adapter", async () => {
    const fixed = adapter("fixed");
    const dynamic = adapter("dynamic");
    const glove = new Glove({ model: fixed.model, systemPrompt: "S", compaction_config: { compaction_instructions: "C" } }).build();

    glove.setModel(() => dynamic.model);
    await glove.processRequest("One");
    glove.setModel(fixed.model);
    await glove.processRequest("Two");
    assert.deepEqual(dynamic.requests.map((r) => r.last), ["One"]);
    assert.deepEqual(fixed.requests.map((r) => [r.last, r.systemPrompt]), [["Two", "S"]]);
  });

  it("setSystemPrompt reaches the function's adapter at its next request without asking the function", async () => {
    const a = adapter("a");
    let asked = 0;
    const glove = new Glove({ model: () => { asked++; return a.model; }, systemPrompt: "Old", compaction_config: { compaction_instructions: "C" } }).build();
    glove.setSystemPrompt("New");
    assert.equal(asked, 0);
    await glove.processRequest("Hi");
    assert.equal(a.requests[0].systemPrompt, "New");
  });

  it("sends compaction to the function's answer at that moment", async () => {
    const turn = adapter("turn", [[call("1")]], 500);
    const summarizer = adapter("summarizer");
    let compacting = false;
    const glove = new Glove({
      model: () => (compacting ? summarizer.model : turn.model),
      systemPrompt: "S",
      compaction_config: { compaction_instructions: "Summarize now", compaction_context_limit: 100 },
    })
      .fold(noop)
      .build();
    glove.addSubscriber({
      async record(type) {
        if (type === "compaction_start") compacting = true;
        if (type === "compaction_end") compacting = false;
      },
    });
    await glove.processRequest("Hi");
    assert.deepEqual(summarizer.requests.map((r) => r.last), ["Summarize now"]);
    assert.equal(turn.requests.length, 2, "the turn carries on with the turn model");
  });
});

describe("compaction config as a function", () => {
  it("reads the turn limit before every model call", async () => {
    const steps = Array.from({ length: 5 }, (_, i) => [call(String(i))]);
    const model = adapter("m", steps);
    let config: CompactionConfig = { compaction_instructions: "C", max_turns: 2 };
    const glove = new Glove({ model: model.model, systemPrompt: "S", compaction_config: () => config })
      .fold(noop)
      .build();

    const stopped = await glove.processRequest("First");
    assert.match((stopped as { messages: Array<{ text: string }> }).messages[0].text, /maximum number of turns \(2\)/);
    assert.equal(model.requests.length, 2);

    config = { compaction_instructions: "C", max_turns: 3 };
    await glove.processRequest("Second");
    assert.equal(model.requests.length, 5);
  });

  it("reads the token limit and instructions each time compaction is considered", async () => {
    // Compaction is considered after each tool step.
    const model = adapter("m", [[call("1")], [], [call("2")]], 1_000);
    let config: CompactionConfig = { compaction_instructions: "Not yet", compaction_context_limit: 10_000 };
    const glove = new Glove({ model: model.model, systemPrompt: "S", compaction_config: () => config })
      .fold(noop)
      .build();

    await glove.processRequest("One");
    assert.ok(!model.requests.some((r) => r.last === "Not yet"));

    // Each request's prompt is 1,000 tokens: a limit below that is reached at the next step.
    config = { compaction_instructions: "Summarize briefly", compaction_context_limit: 900 };
    await glove.processRequest("Two");
    assert.ok(model.requests.some((r) => r.last === "Summarize briefly"));
  });
});

describe("Observer settings", () => {
  it("lets values set on the observer win over a config function", () => {
    const store = new MemoryStore("observer-settings");
    const context = new Context(store);
    const observer = new Observer(store, context, new PromptMachine(adapter("m").model, context, "S"), () => ({
      compaction_instructions: "From config",
      max_turns: 7,
    }));
    assert.equal(observer.MAX_TURNS, 7);
    assert.equal(observer.CONTEXT_COMPACTION_LIMIT, 100_000);
    observer.setMaxTurns(3);
    observer.setCompactionInstructions("Set directly");
    assert.equal(observer.MAX_TURNS, 3);
    assert.equal(observer.COMPACTION_INSTRUCTIONS, "Set directly");
  });

  it("still takes instructions and limits positionally", () => {
    const store = new MemoryStore("observer-positional");
    const context = new Context(store);
    const observer = new Observer(store, context, new PromptMachine(adapter("m").model, context, "S"), "Summarize", 9, 5_000);
    assert.equal(observer.COMPACTION_INSTRUCTIONS, "Summarize");
    assert.equal(observer.MAX_TURNS, 9);
    assert.equal(observer.CONTEXT_COMPACTION_LIMIT, 5_000);
  });
});

describe("a shared adapter", () => {
  it("carries each Glove's own system prompt, so a subagent built on the parent's adapter leaves the parent's alone", async () => {
    const shared = adapter("shared");
    const cc = { compaction_instructions: "C" };
    const parent = new Glove({ model: shared.model, systemPrompt: "PARENT", compaction_config: cc }).build();
    await parent.processRequest("before");
    const child = new Glove({ model: parent.model, systemPrompt: "CHILD", compaction_config: cc }).build();
    await child.processRequest("child work");
    await parent.processRequest("after");
    assert.deepEqual(shared.requests.map((r) => r.systemPrompt), ["PARENT", "CHILD", "PARENT"]);
  });

  it("is primed in the same step as the call, so concurrent requests keep their prompts", async () => {
    const shared = adapter("shared");
    const cc = { compaction_instructions: "C" };
    // A request observer that awaits gives concurrent requests a chance to interleave.
    const slow = { modelRequests: true, async record() { await new Promise((resolve) => setTimeout(resolve, 5)); } };
    const gloves = ["A", "B", "C"].map((prompt) => {
      const glove = new Glove({ model: shared.model, systemPrompt: prompt, compaction_config: cc }).build();
      glove.addSubscriber(slow);
      return glove;
    });
    await Promise.all(gloves.map((glove, index) => glove.processRequest(`from ${"ABC"[index]}`)));
    for (const request of shared.requests) assert.equal(request.last, `from ${request.systemPrompt}`);
  });
});
