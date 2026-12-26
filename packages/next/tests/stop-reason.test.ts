import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createChatHandler, type ChatHandlerConfig } from "../src/index";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Answer the provider's request with `chunks` as server-sent events. */
function provider(chunks: ReadonlyArray<Record<string, unknown>>): void {
  globalThis.fetch = (async () => new Response(
    `${chunks.map((chunk) => `${typeof chunk.type === "string" ? `event: ${chunk.type}\n` : ""}data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  )) as typeof fetch;
}

/** The events a browser gets for one request, up to `done`. */
async function answered(name: string, more: Partial<ChatHandlerConfig> = {}): Promise<Record<string, any>[]> {
  const POST = createChatHandler({ provider: name, apiKey: "test", model: "m", ...more });
  const response = await POST(new Request("http://app.test/api/chat", {
    method: "POST",
    body: JSON.stringify({ systemPrompt: "Help.", messages: [{ sender: "user", text: "Hi" }] }),
  }));
  const events = (await response.text()).split("\n\n").filter(Boolean).map((line) => JSON.parse(line.replace(/^data: /, "")));
  assert.equal(events.at(-1).type, "done");
  return events;
}

const done = async (name: string) => (await answered(name)).at(-1)!;

const chunk = (delta: unknown, finish_reason: string | null) => ({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason }] });

describe("what a browser is told of a reply", () => {
  it("anthropic: a refusal with no content", async () => {
    provider([
      { type: "message_start", message: { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 } } },
      { type: "message_delta", delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 1 } },
      { type: "message_stop" },
    ]);
    const event = await done("anthropic");
    assert.equal(event.stop_reason, "refusal");
    assert.equal(event.message.text, "");
  });

  for (const name of ["openai", "mimo"]) {
    it(`${name}: what the model thinks is marked, where it is part of the text`, async () => {
      provider([chunk({ role: "assistant", reasoning_content: "A greeting." }, null), chunk({ content: "Hello." }, null), chunk({}, "stop")]);
      const events = await answered(name, { includeReasoningInText: true });
      assert.deepEqual(events.slice(0, -1), [{ type: "text_delta", text: "A greeting.", reasoning: true }, { type: "text_delta", text: "Hello." }]);
    });

    it(`${name}: a reply cut off at the output limit`, async () => {
      provider([chunk({ role: "assistant", content: "Cut" }, null), chunk({}, "length")]);
      const event = await done(name);
      assert.equal(event.stop_reason, "length");
      assert.equal(event.message.text, "Cut");
    });
  }
});
