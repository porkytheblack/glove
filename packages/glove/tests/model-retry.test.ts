import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DisplayManager,
  Glove,
  MemoryStore,
  OpenAICompatAdapter,
  isRetriedByTransport,
  isTransientModelError,
  markRetriedByTransport,
  type ModelAdapter,
  type ModelPromptResult,
  type SubscriberEvent,
} from "../src/index";

type Recorded = { type: SubscriberEvent["type"]; data: any };

function make(model: ModelAdapter, modelRetries: unknown = { delayMs: 0 }) {
  const glove = new Glove({ model, store: new MemoryStore(`retry-${Math.random()}`), displayManager: new DisplayManager(), systemPrompt: "Help.", compaction_config: { compaction_instructions: "Summarize" }, modelRetries: modelRetries as any });
  const events: Recorded[] = [];
  const observed: Recorded[] = [];
  glove.addSubscriber({ async record(type, data) { events.push({ type, data }); } });
  glove.addSubscriber({ modelRequests: true, async record(type, data) { if (type.startsWith("model_request")) observed.push({ type, data }); } });
  return { glove, events, observed };
}

/** undici's error when a response body is cut: `TypeError: terminated`, caused by the socket closing. */
function terminated(): Error {
  const socket = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
  return new TypeError("terminated", { cause: socket });
}

const ok = (text: string): ModelPromptResult => ({ messages: [{ sender: "agent", text }], tokens_in: 1, tokens_out: 1, stop_reason: "stop" });

test("transient errors are told apart from the rest", () => {
  assert.equal(isTransientModelError(terminated()), true, "stream cut mid-reply");
  assert.equal(isTransientModelError(new TypeError("fetch failed", { cause: Object.assign(new Error("connect"), { code: "ECONNRESET" }) })), true);
  assert.equal(isTransientModelError(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })), true);
  assert.equal(isTransientModelError(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })), true);
  assert.equal(isTransientModelError(Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" })), true);
  for (const status of [408, 429, 500, 502, 503, 529]) assert.equal(isTransientModelError(Object.assign(new Error(`HTTP ${status}`), { status })), true, `status ${status}`);
  for (const status of [400, 401, 403, 404, 409, 413, 422]) assert.equal(isTransientModelError(Object.assign(new Error(`HTTP ${status}`), { status })), false, `status ${status}`);
  assert.equal(isTransientModelError(Object.assign(new Error("throttled"), { $metadata: { httpStatusCode: 429 } })), true, "AWS SDK shape");
  assert.equal(isTransientModelError(Object.assign(new Error("Overloaded"), { error: { type: "error", error: { type: "overloaded_error" } } })), true, "an error event in the stream");
  assert.equal(isTransientModelError(Object.assign(new Error("model stream"), { name: "ModelStreamErrorException" })), true);
  assert.equal(isTransientModelError(Object.assign(new Error("Provider returned error"), { status: undefined, error: { code: 502, message: "Provider returned error" } })), true, "OpenRouter's error event mid-stream");
  assert.equal(isTransientModelError(Object.assign(new Error("Bad input"), { error: { code: 400 } })), false);
  const aborted = new Error("This operation was aborted");
  aborted.name = "AbortError";
  assert.equal(isTransientModelError(aborted), false);
  assert.equal(isTransientModelError(new Error("Invalid tool schema")), false);
  assert.equal(isTransientModelError("terminated"), false);
  assert.equal(isTransientModelError(markRetriedByTransport(terminated())), false, "the transport already retried it");
  assert.equal(isRetriedByTransport(markRetriedByTransport(new Error("x"))), true);
});

test("a stream that drops midway is sent again, and subscribers learn what was discarded", async () => {
  let calls = 0;
  const model: ModelAdapter = { name: "flaky", setSystemPrompt() {}, async prompt(_request, notify) {
    calls++;
    if (calls === 1) {
      await notify("text_delta", { text: "Hel" });
      await notify("tool_use", { id: "t1", name: "lookup", input: {} });
      throw terminated();
    }
    await notify("text_delta", { text: "Hello there." });
    await notify("model_response_complete", { text: "Hello there.", stop_reason: "stop" });
    return ok("Hello there.");
  } };
  const { glove, events, observed } = make(model);
  const result = await glove.build().processRequest("Hi") as ModelPromptResult;

  assert.equal(calls, 2);
  assert.equal(result.messages[0].text, "Hello there.");
  const retry = events.find((e) => e.type === "model_request_retry");
  assert.ok(retry, "subscribers are told about the retry");
  assert.equal(retry!.data.attempt, 1);
  assert.equal(retry!.data.max_retries, 2);
  assert.equal(retry!.data.discarded_text, "Hel");
  assert.equal(retry!.data.discarded_tool_calls.length, 1);
  assert.equal(retry!.data.discarded_tool_calls[0].id, "t1");
  assert.ok(retry!.data.discarded_tool_calls[0].uid);
  assert.match(retry!.data.error, /terminated/);

  // Every streamed event of the failed attempt carries the id the retry event names; the retry streams under a new one.
  const deltas = events.filter((e) => e.type === "text_delta");
  assert.equal(deltas[0].data.request_id, retry!.data.request_id);
  assert.notEqual(deltas[1].data.request_id, retry!.data.request_id);
  const order = events.map((e) => e.type === "text_delta" ? `delta:${e.data.text}` : e.type).filter((t) => t.startsWith("delta") || t === "model_request_retry");
  assert.deepEqual(order, ["delta:Hel", "model_request_retry", "delta:Hello there."]);

  // Observers see two requests: the failed one ended in error, the retry succeeded.
  assert.deepEqual(observed.filter((e) => e.type === "model_request_end").map((e) => e.data.status), ["error", "success"]);
  assert.equal(observed.filter((e) => e.type === "model_request").length, 2);
});

test("retries are bounded: two by default, then the error surfaces", async () => {
  let calls = 0;
  const { glove, events } = make({ name: "down", setSystemPrompt() {}, async prompt() { calls++; throw Object.assign(new Error("Service Unavailable"), { status: 503 }); } });
  await assert.rejects(glove.build().processRequest("Hi"), /Service Unavailable/);
  assert.equal(calls, 3);
  assert.deepEqual(events.filter((e) => e.type === "model_request_retry").map((e) => e.data.attempt), [1, 2]);
});

test("modelRetries sets the count; 0 turns retrying off", async () => {
  for (const [option, expected] of [[0, 1], [{ retries: 1, delayMs: 0 }, 2], [{ retries: 0 }, 1]] as const) {
    let calls = 0;
    const { glove } = make({ name: "down", setSystemPrompt() {}, async prompt() { calls++; throw terminated(); } }, option);
    await assert.rejects(glove.build().processRequest("Hi"), /terminated/);
    assert.equal(calls, expected, JSON.stringify(option));
  }
});

test("a 4xx other than 408 and 429 is not retried", async () => {
  let calls = 0;
  const { glove, events } = make({ name: "bad", setSystemPrompt() {}, async prompt() { calls++; throw Object.assign(new Error("Bad Request: invalid tool schema"), { status: 400 }); } });
  await assert.rejects(glove.build().processRequest("Hi"), /Bad Request/);
  assert.equal(calls, 1);
  assert.ok(!events.some((e) => e.type === "model_request_retry"));
});

test("a 429 is retried", async () => {
  let calls = 0;
  const { glove } = make({ name: "busy", setSystemPrompt() {}, async prompt() {
    if (calls++ === 0) throw Object.assign(new Error("Too Many Requests"), { status: 429 });
    return ok("Fine.");
  } });
  await glove.build().processRequest("Hi");
  assert.equal(calls, 2);
});

test("an abort is never retried, even when the error looks transient", async () => {
  const controller = new AbortController();
  let calls = 0;
  const { glove } = make({ name: "slow", setSystemPrompt() {}, async prompt() {
    calls++;
    controller.abort();
    throw terminated();
  } });
  await assert.rejects(glove.build().processRequest("Hi", controller.signal));
  assert.equal(calls, 1);
});

test("an abort during the wait before a retry stops it", async () => {
  const controller = new AbortController();
  let calls = 0;
  const { glove } = make({ name: "flaky", setSystemPrompt() {}, async prompt() { calls++; throw terminated(); } }, { delayMs: 60_000 });
  glove.addSubscriber({ async record(type) { if (type === "model_request_retry") setTimeout(() => controller.abort(), 5); } });
  const started = Date.now();
  await assert.rejects(glove.build().processRequest("Hi", controller.signal), (error: Error) => error.name === "AbortError");
  assert.equal(calls, 1);
  assert.ok(Date.now() - started < 5_000, "did not wait the whole delay");
});

test("an error the adapter's own transport already retried is not retried again", async () => {
  let calls = 0;
  const { glove } = make({ name: "sdk", setSystemPrompt() {}, async prompt() { calls++; throw markRetriedByTransport(Object.assign(new Error("Connection error."), { status: 503 })); } });
  await assert.rejects(glove.build().processRequest("Hi"), /Connection error/);
  assert.equal(calls, 1);
});

test("compaction's summary request is retried too", async () => {
  const store = new MemoryStore("retry-compaction");
  const purposes: string[] = [];
  let summaries = 0;
  const glove = new Glove({ model: { name: "m", setSystemPrompt() {}, async prompt({ messages }) {
    if (!messages.at(-1)?.is_compaction_request) return ok("Hello");
    if (summaries++ === 0) throw terminated();
    return ok("Summary");
  } }, store, displayManager: new DisplayManager(), systemPrompt: "S", compaction_config: { compaction_instructions: "Summarize now" }, modelRetries: { delayMs: 0 } });
  glove.addSubscriber({ modelRequests: true, async record(type, data: any) { if (type === "model_request") purposes.push(data.purpose); } });
  const agent = glove.build();
  await agent.processRequest("Hi");
  await (agent as any).observer.runCompactionNow();
  assert.deepEqual(purposes, ["turn", "compaction", "compaction"], "the failed summary request is sent again");
  assert.match((await store.getMessages()).find((m) => m.is_compaction)!.text, /Summary/);
});

// ─── The OpenAI-compatible adapter over a scripted fetch ─────────────────────

function sse(chunks: unknown[], cutAfter?: number): Response {
  const encoder = new TextEncoder();
  const lines = chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`);
  // One line per read, so what comes before the cut reaches the reader first.
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (cutAfter !== undefined && sent === cutAfter) return controller.error(terminated());
      if (sent === lines.length) { controller.enqueue(encoder.encode("data: [DONE]\n\n")); return controller.close(); }
      controller.enqueue(encoder.encode(lines[sent++]!));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const chunk = (content: string, finish_reason: string | null = null) => ({ id: "c", object: "chat.completion.chunk", created: 1, model: "m", choices: [{ index: 0, delta: { content }, finish_reason }] });

async function withFetch<T>(fetch: typeof globalThis.fetch, run: () => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  try { return await run(); } finally { globalThis.fetch = original; }
}

test("openai-compat: a stream cut midway is retried by Glove, and the reply is whole", async () => {
  let requests = 0;
  let seen: Recorded[] = [];
  const responses = [() => sse([chunk("Hel"), chunk("lo")], 1), () => sse([chunk("Hello"), chunk(" world", "stop")])];
  const result = await withFetch(async () => responses[requests++]!(), async () => {
    // The SDK takes `fetch` when the client is made.
    const { glove, events } = make(new OpenAICompatAdapter({ apiKey: "k", baseURL: "https://provider.test/v1", model: "m", stream: true }));
    seen = events;
    return glove.build().processRequest("Hi");
  }) as ModelPromptResult;
  assert.equal(requests, 2);
  assert.equal(result.messages[0].text, "Hello world");
  assert.equal(seen.find((e) => e.type === "model_request_retry")?.data.discarded_text, "Hel");
});

test("openai-compat: an HTTP error the SDK already retried is not retried by Glove", async () => {
  let requests = 0;
  const failing = async () => {
    requests++;
    return new Response(JSON.stringify({ error: { message: "upstream unavailable" } }), { status: 503, headers: { "content-type": "application/json", "retry-after-ms": "1" } });
  };
  const run = () => make(new OpenAICompatAdapter({ apiKey: "k", baseURL: "https://provider.test/v1", model: "m", stream: true })).glove.build().processRequest("Hi");
  await assert.rejects(withFetch(failing, run), (error: Error) => isRetriedByTransport(error));
  assert.equal(requests, 3, "the SDK's own three attempts, not nine");
});

test("openai-compat: finish_reason length is reported as an output-limit stop", async () => {
  const config = { apiKey: "k", baseURL: "https://provider.test/v1", model: "m" };
  const streamed = await withFetch(async () => sse([chunk("Cut", "length")]), () => new OpenAICompatAdapter({ ...config, stream: true }).prompt({ messages: [{ sender: "user", text: "Hi" }] }, async () => undefined));
  assert.equal(streamed.stop_reason, "length");
  assert.equal(streamed.output_limit_reached, true);

  const body = { id: "c", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", content: "Done" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } };
  const answered = await withFetch(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }), () => new OpenAICompatAdapter(config).prompt({ messages: [{ sender: "user", text: "Hi" }] }, async () => undefined));
  assert.equal(answered.stop_reason, "stop");
  assert.equal(answered.output_limit_reached, false);
});

// ─── The Anthropic adapter over a scripted fetch ─────────────────────────────

function anthropicEvents(events: Array<[string, unknown]>, cutAfter?: number): Response {
  const encoder = new TextEncoder();
  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (cutAfter !== undefined && sent === cutAfter) return controller.error(terminated());
      if (sent === events.length) return controller.close();
      const [event, data] = events[sent++]!;
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

const anthropicReply = (text: string, stop_reason: string): Array<[string, unknown]> => [
  ["message_start", { type: "message_start", message: { id: "msg", type: "message", role: "assistant", model: "claude-test", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 } } }],
  ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
  ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
  ["content_block_stop", { type: "content_block_stop", index: 0 }],
  ["message_delta", { type: "message_delta", delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 5 } }],
  ["message_stop", { type: "message_stop" }],
];

test("anthropic: max_tokens is an output-limit stop; a stream cut midway is Glove's to retry, a failed connection the SDK's", async () => {
  const { AnthropicAdapter } = await import("../src/models/anthropic");
  const config = { apiKey: "k", baseURL: "https://anthropic.test", model: "claude-test", stream: true };
  const ask = (adapter: InstanceType<typeof AnthropicAdapter>) => adapter.prompt({ messages: [{ sender: "user", text: "Hi" }] }, async () => undefined);

  const cut = await withFetch(async () => anthropicEvents(anthropicReply("Half", "max_tokens")), () => ask(new AnthropicAdapter(config)));
  assert.equal(cut.stop_reason, "max_tokens");
  assert.equal(cut.output_limit_reached, true);

  const midway = await withFetch(async () => anthropicEvents(anthropicReply("Half", "end_turn"), 3), () => ask(new AnthropicAdapter(config)).then(() => undefined, (error) => error));
  assert.ok(midway instanceof Error);
  assert.equal(isRetriedByTransport(midway), false);
  assert.equal(isTransientModelError(midway), true, "the dropped stream is retried by Glove");

  let requests = 0;
  const overloaded = async () => {
    requests++;
    return new Response(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }), { status: 529, headers: { "content-type": "application/json", "retry-after-ms": "1" } });
  };
  const refused = await withFetch(overloaded, () => ask(new AnthropicAdapter(config)).then(() => undefined, (error) => error));
  assert.equal(requests, 3, "the SDK's own attempts");
  assert.equal(isRetriedByTransport(refused), true);
  assert.equal(isTransientModelError(refused), false, "Glove does not retry it a second time");
});
