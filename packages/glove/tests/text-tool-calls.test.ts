import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { DisplayManager, Glove, MemoryStore, MimoAdapter, type Message, type SubscriberEvent } from "../src/index";
import { recoverTextToolCalls, visibleTextEnd } from "../src/models/text-tool-calls";

const bash = {
  name: "bash",
  parameters: {
    type: "object",
    properties: { command: { type: "string" }, timeout: { type: "integer" }, background: { type: "boolean" }, env: { type: "object" } },
  },
};

test("a call written out in MiMo's syntax becomes a call, its values typed by the tool's schema", () => {
  const text = [
    "Let me check the page.",
    "<tool_call>",
    "<function=bash>",
    "<parameter=command>",
    "curl -sL https://example.com | head -5",
    "</parameter>",
    "<parameter=timeout>",
    "30",
    "</parameter>",
    "<parameter=background>false</parameter>",
    '<parameter=env>{"CI": "1"}</parameter>',
    "</function>",
    "</tool_call>",
  ].join("\n");
  const { text: kept, calls } = recoverTextToolCalls(text, [bash]);
  assert.equal(kept, "Let me check the page.");
  assert.deepEqual(calls, [{ name: "bash", args: { command: "curl -sL https://example.com | head -5", timeout: 30, background: false, env: { CI: "1" } } }]);
});

test("the JSON syntax works too, and several calls come out in order", () => {
  const text = '<tool_call>{"name": "read_file", "arguments": {"path": "a.js"}}</tool_call>\n<tool_call>{"name": "read_file", "arguments": "{\\"path\\": \\"b.js\\"}"}</tool_call>';
  assert.deepEqual(recoverTextToolCalls(text).calls, [
    { name: "read_file", args: { path: "a.js" } },
    { name: "read_file", args: { path: "b.js" } },
  ]);
});

test("text after a written-out call is dropped: it narrates a result the model has not seen", () => {
  const text = "Fetching it.<tool_call><function=bash><parameter=command>ls</parameter></function></tool_call>\nBash works. The listing shows three files.";
  const { text: kept, calls } = recoverTextToolCalls(text, [bash]);
  assert.equal(kept, "Fetching it.");
  assert.equal(calls.length, 1);
});

test("a call cut off before it closed is left as text, never run", () => {
  const text = "Running it.<tool_call><function=bash><parameter=command>rm -rf bui";
  assert.deepEqual(recoverTextToolCalls(text, [bash]), { text, calls: [] });
  assert.deepEqual(recoverTextToolCalls("No calls here, just <b>markup</b>."), { text: "No calls here, just <b>markup</b>.", calls: [] });
});

test("a tool that wasn't offered still comes out as a call, so the model hears it doesn't exist", () => {
  const { calls } = recoverTextToolCalls("<tool_call><function=deploy><parameter=target>prod</parameter></function></tool_call>", [bash]);
  assert.deepEqual(calls, [{ name: "deploy", args: { target: "prod" } }]);
});

test("streamed text shows everything but a call, holding back what may start one", () => {
  assert.equal(visibleTextEnd("Hello"), 5);
  assert.equal(visibleTextEnd("Hello <tool_"), 6);
  assert.equal(visibleTextEnd("Hello <"), 6);
  assert.equal(visibleTextEnd("a < b"), 5);
  assert.equal(visibleTextEnd("Hi <tool_call><function=bash>"), 3);
});

// ── Through the MiMo adapter and Glove's loop ─────────────────────────────────

const chunk = (content: string, finish_reason: string | null = null) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { content }, finish_reason }] });

function sse(chunks: unknown[]): Response {
  const body = [...chunks.map((item) => `data: ${JSON.stringify(item)}\n\n`), "data: [DONE]\n\n"].join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function withFetch<T>(fetch: typeof globalThis.fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("MiMo: a call written as text runs, the stream never shows it, and a tool that isn't there is reported", async () => {
  const replies = [
    // Plan mode, say: `bash` isn't offered, but the model writes a call to it anyway, split across chunks.
    () => sse([chunk("I'll fetch the page. <tool_"), chunk("call><function=bash><parameter=command>curl -s x</parameter></function></tool_call>"), chunk("\nBash works.", "stop")]),
    () => sse([chunk("I can't run commands here. Switch to build mode and I'll fetch it.", "stop")]),
  ];
  const bodies: Array<{ messages: Array<{ role: string; content?: unknown }> }> = [];
  const events: Array<{ type: SubscriberEvent["type"]; data: any }> = [];
  const store = new MemoryStore(`text-calls-${Math.random()}`);
  await withFetch(async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return replies[bodies.length - 1]!();
  }, async () => {
    const glove = new Glove({
      model: new MimoAdapter({ apiKey: "k", baseURL: "https://mimo.test/v1", model: "mimo-v2.6-pro", stream: true }),
      store,
      displayManager: new DisplayManager(),
      systemPrompt: "Help.",
      compaction_config: { compaction_instructions: "Summarize" },
    });
    glove.fold({ name: "read_file", description: "Read a file", inputSchema: z.object({ path: z.string() }), async do() { return { status: "success", data: "" }; } });
    glove.addSubscriber({ async record(type, data) { events.push({ type, data }); } });
    await glove.build().processRequest("Fetch example.com and compare it with my page.");
  });

  const streamed = events.filter((event) => event.type === "text_delta").map((event) => event.data.text).join("");
  assert.equal(streamed.includes("<tool_call"), false, "the written-out call never reached the screen");
  assert.equal(streamed.includes("Bash works"), false, "nor the made-up outcome after it");
  assert.ok(streamed.startsWith("I'll fetch the page."));

  const messages: Message[] = await store.getMessages();
  const asked = messages.find((message) => message.sender === "agent" && message.tool_calls?.length);
  assert.equal(asked?.text, "I'll fetch the page.");
  assert.deepEqual(asked?.tool_calls?.map((call) => [call.tool_name, call.input_args]), [["bash", { command: "curl -s x" }]]);
  const result = messages.flatMap((message) => message.tool_results ?? [])[0];
  assert.equal(result?.result.status, "error");
  assert.match(String(result?.result.message), /No tool called bash exists\. Available tools: .*read_file/);
  assert.equal(bodies.length, 2, "the model got the error back and answered it");
});
