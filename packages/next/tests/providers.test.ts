import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { createChatHandler, type ChatHandlerConfig } from "../src/index";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Where a handler sends its request. */
async function address(config: ChatHandlerConfig): Promise<string> {
  let sentTo = "";
  globalThis.fetch = (async (input: unknown) => {
    sentTo = input instanceof Request ? input.url : String(input);
    return new Response("data: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  const response = await createChatHandler(config)(new Request("http://app.test/api/chat", {
    method: "POST",
    body: JSON.stringify({ systemPrompt: "Help.", messages: [{ sender: "user", text: "Hi" }] }),
  }));
  await response.text();
  return sentTo;
}

describe("where a request goes", () => {
  for (const provider of ["openai", "anthropic", "mimo"]) {
    it(`${provider}: to the baseURL it was given`, async () => {
      assert.match(await address({ provider, apiKey: "test", model: "m", baseURL: "https://proxy.test/v1" }), /^https:\/\/proxy\.test\//);
    });
  }

  it("bedrock: nowhere, since the handler can't sign its requests", () => {
    assert.throws(() => createChatHandler({ provider: "bedrock" }), /does not support "bedrock".*BedrockAdapter/);
  });
});
