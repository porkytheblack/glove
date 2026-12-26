import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AnthropicAdapter } from "../src/models/anthropic";
import { AnthropicCompatAdapter } from "../src/models/anthropic-compat";
import { BedrockAdapter } from "../src/models/bedrock";
import { createAdapter, providers } from "../src/models/providers";

/**
 * Ids a provider no longer serves, per provider: a gateway can keep a model
 * its vendor has shut down (Vercel still serves google/gemini-2.5-pro).
 * Checked against the vendors' pages and the gateways' lists on 25 December 2026.
 */
const RETIRED: Record<string, RegExp[]> = {
  anthropic: [/claude-(instant|2|3)/, /claude-(sonnet|opus)-4-(0|2025)/, /claude-opus-4-1/, /claude-sonnet-4-5/],
  openrouter: [/^anthropic\/claude-(sonnet|opus)-4$/, /^google\/gemini-2\.5-(flash|pro)$/],
  vercel: [/^anthropic\/claude-sonnet-4$/],
  gemini: [/^gemini-2\.5-(flash|pro)$/],
  bedrock: [/claude-3/, /llama3-2/, /command-r/],
};

describe("the provider registry", () => {
  for (const def of Object.values(providers)) {
    it(`${def.id}: the default is one of its own models, and none is retired`, () => {
      // Local servers have no default and no list: the user names the model.
      if (def.defaultModel) assert.ok(def.models.includes(def.defaultModel), `${def.defaultModel} is not in ${def.id}'s models`);
      else assert.deepEqual(def.models, []);
      for (const model of [def.defaultModel, ...def.models]) {
        assert.ok(!RETIRED[def.id]?.some((id) => id.test(model)), `${def.id} no longer serves ${model}`);
      }
      assert.equal(new Set(def.models).size, def.models.length, `${def.id} lists a model twice`);
    });
  }

  it("names Claude on Bedrock by inference profile, which current models need", () => {
    const claude = providers.bedrock.models.filter((id) => id.includes("claude"));
    assert.ok(claude.length > 0);
    for (const id of claude) assert.match(id, /^global\.anthropic\.claude-/);
  });
});

describe("the output limit", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  /** Answer every request with one short message, and keep the bodies sent. */
  function recordRequests(): Array<Record<string, unknown>> {
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(await new Request(input, init).json());
      return Response.json({
        id: "msg_1", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", stop_sequence: null,
        content: [{ type: "text", text: "hi" }], usage: { input_tokens: 1, output_tokens: 1 },
      });
    }) as typeof fetch;
    return bodies;
  }
  const hello = { messages: [{ sender: "user" as const, text: "hello" }] };

  it("leaves Claude room to think: 16,000 from the registry and from the adapter", async () => {
    const bodies = recordRequests();
    // Not streamed: the SDK refuses such a request above its own limit, so this also shows 16,000 is under it.
    await createAdapter({ provider: "anthropic", apiKey: "test", stream: false }).prompt(hello, async () => undefined);
    await new AnthropicAdapter({ apiKey: "test", model: "claude-opus-5-6" }).prompt(hello, async () => undefined);
    await new AnthropicAdapter({ apiKey: "test", model: "claude-opus-5-6", maxTokens: 512 }).prompt(hello, async () => undefined);
    assert.deepEqual(bodies.map((body) => [body.model, body.max_tokens]), [
      ["claude-sonnet-5-6", 16000],
      ["claude-opus-5-6", 16000],
      ["claude-opus-5-6", 512],
    ]);
  });

  it("stays at 8,192 for Anthropic-compatible endpoints, whose models can be smaller", async () => {
    const bodies = recordRequests();
    await new AnthropicCompatAdapter({ apiKey: "test", model: "some-model", baseURL: "https://compat.test" }).prompt(hello, async () => undefined);
    assert.equal(bodies[0]!.max_tokens, 8192);
  });
});

describe("the Bedrock adapter and reasoning", () => {
  type Sent = { input: { modelId?: string; messages?: unknown[] } };

  /** An adapter whose AWS client answers with `reply` and keeps what it was sent. */
  function bedrock(stream: boolean, reply: unknown) {
    const adapter = new BedrockAdapter({ model: "global.anthropic.claude-sonnet-5-6", region: "us-east-1", stream });
    const sent: Sent[] = [];
    (adapter as unknown as { client: unknown }).client = { send: async (command: Sent) => { sent.push(command); return reply; } };
    return { adapter, sent };
  }
  const question = { messages: [{ sender: "user" as const, text: "What is the weather in Paris?" }] };
  const usage = { inputTokens: 5, outputTokens: 40, totalTokens: 45 };

  it("keeps reasoning blocks out of a whole reply", async () => {
    const { adapter } = bedrock(false, {
      stopReason: "tool_use",
      usage,
      output: { message: { role: "assistant", content: [
        { reasoningContent: { reasoningText: { text: "They want the weather.", signature: "sig" } } },
        { reasoningContent: { redactedContent: new Uint8Array([1, 2, 3]) } },
        { text: "Checking." },
        { toolUse: { toolUseId: "t1", name: "get_weather", input: { city: "Paris" } } },
      ] } },
    });
    const { messages } = await adapter.prompt(question, async () => undefined);
    assert.deepEqual(messages, [{
      sender: "agent",
      text: "Checking.",
      tool_calls: [{ tool_name: "get_weather", input_args: { city: "Paris" }, id: "t1" }],
    }]);
  });

  it("keeps reasoning deltas out of a streamed reply and its text events", async () => {
    async function* events() {
      yield { messageStart: { role: "assistant" } };
      yield { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: "They want " } } } };
      yield { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { text: "the weather." } } } };
      yield { contentBlockDelta: { contentBlockIndex: 0, delta: { reasoningContent: { signature: "sig" } } } };
      yield { contentBlockStop: { contentBlockIndex: 0 } };
      yield { contentBlockDelta: { contentBlockIndex: 1, delta: { text: "Checking." } } };
      yield { contentBlockStop: { contentBlockIndex: 1 } };
      yield { contentBlockStart: { contentBlockIndex: 2, start: { toolUse: { toolUseId: "t1", name: "get_weather" } } } };
      yield { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: "{\"city\":" } } } };
      yield { contentBlockDelta: { contentBlockIndex: 2, delta: { toolUse: { input: "\"Paris\"}" } } } };
      yield { contentBlockStop: { contentBlockIndex: 2 } };
      yield { messageStop: { stopReason: "tool_use" } };
      yield { metadata: { usage } };
    }
    const { adapter } = bedrock(true, { stream: events() });
    const said: string[] = [];
    const { messages, tokens_out } = await adapter.prompt(question, async (type, data) => {
      if (type === "text_delta") said.push((data as { text: string }).text);
    });
    assert.deepEqual(said, ["Checking."]);
    assert.deepEqual(messages, [{
      sender: "agent",
      text: "Checking.",
      tool_calls: [{ tool_name: "get_weather", input_args: { city: "Paris" }, id: "t1" }],
    }]);
    assert.equal(tokens_out, 40);
  });
});
