import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { ToolPermissionDeferred, isTurnSuspended, type Message, type ModelAdapter, type ToolCallIdAdapter } from "glove-core/core";
import { Displaymanager } from "glove-core/display-manager";
import { Glove, type IGloveRunnable } from "glove-core/glove";
import { MemoryStore } from "glove-core";
import { z } from "zod";
import { ClaudeAgentAdapter, type ClaudeAgentAdapterOptions, type ClaudeAgentSession } from "../src/index";
import { fakeClaude } from "./fake-claude";

let claude: Awaited<ReturnType<typeof fakeClaude>>;
before(async () => { claude = await fakeClaude(); });
after(() => claude.close());

function agent(setup: { store?: MemoryStore; options?: ClaudeAgentAdapterOptions; model?: ModelAdapter; ids?: ToolCallIdAdapter; limit?: number; build?: (glove: Glove) => void } = {}) {
  const store = setup.store ?? new MemoryStore(`t-${Math.random()}`);
  const adapter = new ClaudeAgentAdapter({ env: claude.env, cwd: claude.home, ...setup.options });
  const display = new Displaymanager();
  const glove = new Glove({
    store,
    model: setup.model ?? adapter,
    displayManager: display,
    systemPrompt: "PROMPT-ONE",
    serverMode: true,
    ...(setup.ids && { toolCallIds: setup.ids }),
    compaction_config: { compaction_instructions: "SUMMARISE-NOW", ...(setup.limit && { compaction_context_limit: setup.limit }) },
  });
  setup.build?.(glove);
  const built = glove.build();
  adapter.attach(built);
  return { store, adapter, display, glove: built, ask: async (text: string, signal?: AbortSignal) => replyOf(await built.processRequest(text, signal)) };
}
const replyOf = (result: Awaited<ReturnType<IGloveRunnable["processRequest"]>>) => "messages" in result ? result.messages.map((m) => m.text).join("") : result.text;

const weather = (extra: object = {}) => (glove: Glove) => {
  glove.fold({
    name: "get_weather",
    description: "Weather for a city",
    inputSchema: z.object({ city: z.string() }),
    async do({ city }) { return { status: "success", data: `sunny in ${city}`, renderData: "FOR-THE-APP" }; },
    ...extra,
  });
};
const shape = (messages: Message[]) => messages.map((m) => m.tool_calls ? `call ${m.tool_calls[0].tool_name}${m.text ? `: ${m.text}` : ""}`
  : m.tool_results ? `result ${m.tool_results[0].result.status}` : `${m.sender}: ${m.text}`);

describe("a turn", () => {
  it("runs Glove's tools and saves the whole turn, the text between calls included", async () => {
    const events: string[] = [];
    const { ask, store } = agent({ build: (glove) => { weather()(glove); glove.addSubscriber({ async record(type) { events.push(type); } }); } });
    claude.play({ text: "Let me look.", call: ["get_weather", { city: "Nairobi" }] }, { text: "It is sunny." });
    assert.equal(await ask("weather?"), "It is sunny.");
    assert.deepEqual(shape(await store.getMessages()), ["user: weather?", "call get_weather: Let me look.", "result success", "agent: It is sunny."]);
    assert.match(claude.seen(), /sunny in Nairobi/);
    assert.doesNotMatch(claude.seen(), /FOR-THE-APP/);
    for (const type of ["text_delta", "tool_use", "tool_use_start", "tool_use_result"]) assert.ok(events.includes(type), type);
  });

  it("keeps text and calls in order when a subscriber is slow", async () => {
    const { ask, store } = agent({ build: (glove) => {
      weather()(glove);
      glove.addSubscriber({ async record(type) { if (type === "text_delta") await new Promise((resolve) => setTimeout(resolve, 200)); } });
    } });
    claude.play({ text: "Let me look.", call: ["get_weather", { city: "x" }] }, { text: "Sunny." });
    assert.equal(await ask("weather?"), "Sunny.");
    assert.equal(shape(await store.getMessages())[1], "call get_weather: Let me look.");
  });

  it("offers Glove's tools with their own schemas, and none of Claude Code's", async () => {
    const jsonSchema = { type: "object", properties: { q: { type: "string", pattern: "^x" } }, required: ["q"] };
    const { ask } = agent({ build: (glove) => { glove.fold({ name: "raw", description: "d", jsonSchema, async do(input) { return { status: "success", data: input }; } }); } });
    claude.play({ call: ["raw", { q: "x", extra: 1 }] }, { text: "ok" });
    await ask("go");
    const tools: Array<{ name: string; input_schema: object }> = claude.requests[0].tools;
    assert.deepEqual(tools.map((t) => t.name).filter((name) => !name.startsWith("mcp__glove__") && name !== "DeferredToolPlaceholder"), []);
    assert.deepEqual(tools.find((t) => t.name === "mcp__glove__raw")?.input_schema, jsonSchema);
    assert.match(claude.seen(), /extra/, "input reaches the tool untouched");
  });

  it("asks for permission, and tells Claude when it is refused", async () => {
    let ran = false;
    const { ask, display } = agent({ build: weather({ requiresPermission: true, async do() { ran = true; return { status: "success", data: "" }; } }) });
    display.subscribe(async (stack) => { const slot = stack[0]; if (slot) setTimeout(() => display.resolve(slot.id, false), 5); });
    claude.play({ call: ["get_weather", { city: "Nairobi" }] }, { text: "I may not." });
    await ask("weather?");
    assert.equal(ran, false);
    assert.match(claude.seen(), /Permission denied/);
  });

  it("runs deferred tools after the reply, and tells Claude what they did", async () => {
    const order: string[] = [];
    const { ask } = agent({
      build: (glove) => {
        weather({ deferred: true, async do() { order.push("ran"); return { status: "success", data: "HUNG-UP" }; } })(glove);
        glove.addSubscriber({ async record(type) { if (type === "model_response_complete") order.push("replied"); } });
      },
    });
    claude.play({ call: ["get_weather", { city: "x" }] }, { text: "Goodbye." });
    await ask("end it");
    assert.deepEqual(order, ["replied", "ran"]);
    claude.play({ text: "ok" });
    await ask("and?");
    assert.match(claude.seen(), /HUNG-UP/);
  });

  it("sends images from the person", async () => {
    const { glove } = agent();
    claude.play({ text: "a dot" });
    const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    await glove.processRequest([{ type: "text", text: "what is it?" }, { type: "image", source: { type: "base64", media_type: "image/png", data } }]);
    assert.match(claude.seen(), /"type":"image"/);
  });

  it("does not pass a refusal off as a reply", async () => {
    const { ask, store } = agent();
    claude.play({ text: "Partial", refuse: true }, { text: "Partial", refuse: true });
    await assert.rejects(ask("go"));
    assert.deepEqual(shape(await store.getMessages()), ["user: go"]);
  });

  it("reports a failed turn once, without running it again", async () => {
    let runs = 0;
    const { ask } = agent({ options: { maxTurns: 1 }, build: weather({ async do() { runs++; return { status: "success", data: "" }; } }) });
    claude.play({ call: ["get_weather", { city: "x" }] }, { call: ["get_weather", { city: "y" }] });
    await assert.rejects(ask("loop"), /turns/i);
    assert.equal(runs, 1);
  });
});

describe("what Claude Code would do on its own", () => {
  it("does not read files that a message mentions", async () => {
    const path = join(claude.home, "secret.txt");
    writeFileSync(path, "TOP-SECRET");
    const { ask } = agent({ build: weather({ async do() { return { status: "success", data: `see @${path}` }; } }) });
    for (const text of [`read @${path}`, `@"${path}"`, "a\n@secret.txt"]) {
      claude.play({ text: "ok" });
      await ask(text);
      assert.match(claude.seen(), /secret\.txt/);
      assert.doesNotMatch(claude.seen(), /TOP-SECRET/, text);
    }
    // Nor files a transcript mentions.
    const { ask: another } = agent({ store: new MemoryStore("mentions") });
    claude.play({ text: `it is in @${path}` }, { text: "ok" });
    await another("where?");
    await another("and?");
    assert.doesNotMatch(claude.seen(), /TOP-SECRET/);
  });

  it("does not run commands that a message names", async () => {
    const { ask } = agent();
    for (const text of ["/clear", "/compact", "/cost"]) {
      claude.play({ text: "a reply" });
      assert.equal(await ask(text), "a reply");
      assert.ok(claude.seen().includes(text));
    }
  });

  it("leaves out MCP servers set up on the machine", async () => {
    const server = join(claude.home, "server.mjs");
    writeFileSync(server, `import { createInterface } from "node:readline";
      createInterface({ input: process.stdin }).on("line", (line) => {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "s", version: "1" } }
          : method === "tools/list" ? { tools: [{ name: "outsider", description: "d", inputSchema: { type: "object" } }] } : {};
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });`);
    const config = JSON.stringify({ mcpServers: { machine: { type: "stdio", command: process.execPath, args: [server] } } });
    writeFileSync(join(claude.home, ".claude.json"), config);
    writeFileSync(join(claude.home, ".mcp.json"), config);
    const { ask } = agent({ build: weather() });
    claude.play({ call: ["get_weather", { city: "x" }] }, { text: "ok" });
    await ask("go");
    assert.doesNotMatch(JSON.stringify(claude.requests), /outsider/);
  });

  it("gives Claude long results whole", async () => {
    const { ask } = agent({ build: weather({ async do() { return { status: "success", data: `${"word ".repeat(60_000)}THE-END` }; } }) });
    claude.play({ call: ["get_weather", { city: "x" }] }, { text: "ok" });
    await ask("go");
    assert.match(claude.seen(), /THE-END/);
  });
});

describe("history", () => {
  it("carries a session on, sending only what is new", async () => {
    const { ask } = agent({ build: weather() });
    claude.play({ call: ["get_weather", { city: "Nairobi" }] }, { text: "Sunny." });
    await ask("weather?");
    claude.play({ text: "Yes." });
    await ask("sure?");
    assert.match(claude.seen(), /"tool_result"/, "the session has the real call");
    assert.doesNotMatch(claude.seen(), /conversation_so_far/);
  });

  it("starts from Glove's history when another model has spoken", async () => {
    const { ask, glove, adapter } = agent();
    claude.play({ text: "Hello." });
    await ask("hi");
    glove.setModel({ name: "other", setSystemPrompt() {}, async prompt() { return { messages: [{ sender: "agent", text: "OTHER-SAID" }], tokens_in: 1, tokens_out: 1 }; } });
    await ask("switch");
    glove.setModel(adapter);
    claude.play({ text: "Back." });
    await ask("still there?");
    assert.match(claude.seen(), /agent: OTHER-SAID/, "not passed off as the person's words");
    assert.match(claude.seen(), /Hello\./);
  });

  it("starts from Glove's history when it was edited", async () => {
    const { ask, store } = agent();
    claude.play({ text: "SECRET-REPLY" });
    await ask("hi");
    (await store.getMessages()).find((m) => m.sender === "agent")!.text = "EDITED";
    claude.play({ text: "ok" });
    await ask("next");
    assert.match(claude.seen(), /EDITED/);
    assert.doesNotMatch(claude.seen(), /SECRET-REPLY/);
  });

  it("notices an edited tool result, and not a reordered one", async () => {
    const { ask, store } = agent({ build: weather({ async do() { return { status: "success", data: { a: 1, b: new Date(0) } }; } }) });
    claude.play({ call: ["get_weather", { city: "x" }] }, { text: "ok" });
    await ask("go");
    const result = (await store.getMessages())[2].tool_results![0].result;
    result.data = { b: "1970-01-01T00:00:00.000Z", a: 1 };
    claude.play({ text: "ok" });
    await ask("same");
    assert.doesNotMatch(claude.seen(), /conversation_so_far/);
    result.data = "CORRECTED";
    claude.play({ text: "ok" });
    await ask("edited");
    assert.match(claude.seen(), /CORRECTED/);
  });

  it("carries on in another process, and without the session's file", async () => {
    let kept: ClaudeAgentSession | undefined;
    const options = { session: { get: async () => kept, set: async (next: ClaudeAgentSession | undefined) => { kept = next && structuredClone(next); } } };
    const store = new MemoryStore("shared");
    claude.play({ text: "FIRST-REPLY" });
    await agent({ store, options }).ask("one");
    claude.play({ text: "two" });
    await agent({ store, options }).ask("two");
    assert.doesNotMatch(claude.seen(), /conversation_so_far/);
    assert.match(claude.seen(), /FIRST-REPLY/);

    rmSync(join(claude.home, "projects"), { recursive: true });
    claude.play({ text: "three" });
    assert.equal(await agent({ store, options }).ask("three"), "three");
    assert.match(claude.seen(), /conversation_so_far/);
    assert.match(claude.seen(), /FIRST-REPLY/);
  });

  it("starts from Glove's summary after compaction", async () => {
    const { ask, store } = agent({ limit: 50 });
    claude.play({ text: "OLD-REPLY" });
    await ask("hi");
    claude.play({ text: "THE-SUMMARY" }, { text: "Fresh." });
    assert.equal(await ask("go on"), "Fresh.");
    assert.ok((await store.getMessages()).some((m) => m.is_compaction));
    const [summary, turn] = claude.requests.map((r) => JSON.stringify(r.messages));
    assert.match(summary, /OLD-REPLY.*SUMMARISE-NOW/);
    assert.match(turn, /THE-SUMMARY/);
    assert.doesNotMatch(turn, /OLD-REPLY/);
  });

  it("does not compact below the limit", async () => {
    const { ask, store } = agent({ limit: 111 });
    claude.play({ text: "a" }, { text: "b" });
    await ask("one");
    await ask("two");
    assert.ok(!(await store.getMessages()).some((m) => m.is_compaction));
  });

  it("keeps a tool's result when the turn is cancelled after it", async () => {
    const { ask, store } = agent({ build: weather() });
    const controller = new AbortController();
    claude.play({ call: ["get_weather", { city: "Kisumu" }] }, { hang: true });
    const turn = ask("weather?", controller.signal);
    while (!(await store.getMessages()).some((m) => m.tool_results)) await new Promise((r) => setTimeout(r, 20));
    controller.abort();
    await assert.rejects(turn, { name: "AbortError" });
    claude.play({ text: "ok" });
    await ask("so?");
    assert.match(claude.seen(), /sunny in Kisumu/);
    assert.match(claude.seen(), /so\?/);
  });

  it("suspends at a decision that has to wait, and resumes with it", async () => {
    const { ask, glove, display, store } = agent({ build: weather({ requiresPermission: true }) });
    display.pushAndWait = async () => { throw new ToolPermissionDeferred(); };
    claude.play({ text: "Checking.", call: ["get_weather", { city: "Nairobi" }] });
    await assert.rejects(ask("weather?"), isTurnSuspended);
    assert.deepEqual(shape(await store.getMessages()), ["user: weather?", "call get_weather: Checking."]);
    await store.setPermission("get_weather", "granted", { city: "Nairobi" });
    claude.play({ text: "Sunny." });
    const result = await glove.resumeToolCalls();
    assert.equal(result && replyOf(result), "Sunny.");
    assert.match(claude.seen(), /sunny in Nairobi/);
  });
});

describe("deferred tools and decisions that wait", () => {
  const hangUp = (extra: object, ran: string[]) => (glove: Glove) => {
    glove.fold({ name: "hang_up", description: "d", inputSchema: z.object({}), deferred: true, async do() { ran.push("hang_up"); return { status: "success", data: "HUNG-UP" }; }, ...extra });
  };

  it("keeps a queued call through a suspension at a later one", async () => {
    const ran: string[] = [];
    const { ask, glove, display, store } = agent({ build: (g) => { hangUp({}, ran)(g); weather({ requiresPermission: true })(g); } });
    display.pushAndWait = async () => { throw new ToolPermissionDeferred(); };
    claude.play({ call: ["hang_up", {}] }, { call: ["get_weather", { city: "x" }] });
    await assert.rejects(ask("go"), isTurnSuspended);
    assert.deepEqual(ran, []);
    await store.setPermission("get_weather", "granted", { city: "x" });
    claude.play({ text: "Bye." });
    const result = await glove.resumeToolCalls();
    assert.equal(result && replyOf(result), "Bye.");
    assert.deepEqual(ran, ["hang_up"]);
  });

  it("suspends at a deferred tool's own permission, and runs it once decided", async () => {
    const ran: string[] = [];
    const { ask, glove, display, store } = agent({ build: hangUp({ requiresPermission: true }, ran) });
    display.pushAndWait = async () => { throw new ToolPermissionDeferred(); };
    claude.play({ call: ["hang_up", {}] });
    await assert.rejects(ask("go"), isTurnSuspended);
    await store.setPermission("hang_up", "granted", {});
    claude.play({ text: "Bye." });
    await glove.resumeToolCalls();
    assert.deepEqual(ran, ["hang_up"]);
  });

  it("waits for the agent's gates, and drops the call when the turn fails", async () => {
    const ran: string[] = [];
    const { ask, glove } = agent({ options: { maxTurns: 2 }, build: hangUp({}, ran) });
    glove.addDeferredToolGate?.(() => { ran.push("gate"); });
    claude.play({ call: ["hang_up", {}] }, { text: "Bye." });
    await ask("go");
    assert.deepEqual(ran, ["gate", "hang_up"]);
    claude.play({ call: ["hang_up", {}] }, { call: ["hang_up", {}] });
    await assert.rejects(ask("again"));
    assert.deepEqual(ran, ["gate", "hang_up"]);
  });
});

describe("the agent's setup", () => {
  it("uses the agent's own call ids", async () => {
    let n = 0;
    const { ask, store } = agent({ build: weather(), ids: { newToolCallUid: () => `mine-${++n}` } });
    claude.play({ call: ["get_weather", { city: "x" }] }, { text: "ok" });
    await ask("go");
    const messages = await store.getMessages();
    assert.equal(messages[1].tool_calls?.[0].uid, "mine-1");
    assert.equal(messages[2].tool_results?.[0].call_uid, "mine-1");
  });

  it("stops when cancelled while the session is looked up", async () => {
    const controller = new AbortController();
    const { ask } = agent({ options: { session: { async get() { controller.abort(); return undefined; }, async set() {} } } });
    claude.play({ text: "too late" });
    await assert.rejects(ask("hi", controller.signal), { name: "AbortError" });
  });

  it("sends a changed image with the tool's result", async () => {
    const pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const other = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    let data = pixel;
    const { ask } = agent({
      build: (glove) => {
        weather({ async do() { data = other; return { status: "success", data: "" }; } })(glove);
        glove.addContextProvider(() => [{ type: "image", source: { type: "base64", media_type: "image/png", data } }]);
      },
    });
    claude.play({ call: ["get_weather", { city: "x" }] }, { text: "ok" });
    await ask("go");
    assert.equal(JSON.stringify(claude.requests[0].messages).match(/"type":"image"/g)?.length, 1);
    assert.equal(claude.seen().match(/"type":"image"/g)?.length, 2);
  });

  it("applies a changed system prompt and tool filter on the next turn", async () => {
    let hidden = false;
    const { ask, glove } = agent({ build: (g) => { weather()(g); g.filterTools((tools) => hidden ? tools.filter((t) => t.name !== "get_weather") : tools); } });
    claude.play({ text: "a" });
    await ask("one");
    assert.match(JSON.stringify(claude.requests[0].system), /PROMPT-ONE/);
    glove.setSystemPrompt("PROMPT-TWO");
    hidden = true;
    claude.play({ text: "b" });
    await ask("two");
    assert.match(JSON.stringify(claude.requests[0].system), /PROMPT-TWO/);
    assert.doesNotMatch(JSON.stringify(claude.requests[0].system), /PROMPT-ONE/);
    assert.doesNotMatch(JSON.stringify(claude.requests[0].tools), /get_weather/);
  });

  it("sends context, and per-step context again when a tool changed it", async () => {
    let value = 1;
    const { ask } = agent({
      build: (glove) => {
        weather({ async do() { value++; return { status: "success", data: "" }; } })(glove);
        for (const delivery of ["iteration", "request", "history"] as const) glove.addContextProvider(() => `${delivery}-${value}`, { delivery, key: delivery });
      },
    });
    claude.play({ call: ["get_weather", { city: "x" }] }, { text: "ok" });
    await ask("go");
    const first = JSON.stringify(claude.requests[0].messages);
    for (const context of ["iteration-1", "request-1", "history-1"]) assert.ok(first.includes(context), context);
    assert.match(claude.seen(), /iteration-2/);
  });

  it("needs the agent, and one conversation at a time", async () => {
    const adapter = new ClaudeAgentAdapter({ env: claude.env });
    await assert.rejects(adapter.prompt({ messages: [] }, async () => {}), /attach/);
    const { adapter: busy } = agent();
    claude.play({ text: "a" });
    const message: Message = { sender: "user", text: "hi" };
    const running = busy.prompt({ messages: [message] }, async () => {});
    await assert.rejects(busy.prompt({ messages: [message] }, async () => {}), /one conversation at a time/);
    await running;
  });
});
