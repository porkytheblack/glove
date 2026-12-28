import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DisplayManager } from "glove-core/display-manager";
import { Glove } from "glove-core/glove";
import type { ModelAdapter, ModelPromptResult } from "glove-core/core";
import { createEndpointModel } from "../src/adapters/endpoint-model";
import { createRemoteModel, type RemoteStreamEvent } from "../src/adapters/remote-model";
import { MemoryStore } from "../src/adapters/memory-store";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

const reply = (text: string, stop_reason?: string): Extract<RemoteStreamEvent, { type: "done" }> =>
  ({ type: "done", message: { sender: "agent", text }, tokens_in: 1, tokens_out: 1, ...(stop_reason ? { stop_reason } : {}) });

/** The three ways a browser agent reaches its model, each answering with `replies` in turn. */
const models: Record<string, (replies: ReturnType<typeof reply>[]) => { model: ModelAdapter; asked: () => number }> = {
  createEndpointModel(replies) {
    let asked = 0;
    globalThis.fetch = (async () => new Response(`data: ${JSON.stringify(replies[asked++])}\n\n`)) as typeof fetch;
    return { model: createEndpointModel("/api/chat"), asked: () => asked };
  },
  "createRemoteModel, streamed"(replies) {
    let asked = 0;
    const model = createRemoteModel("m", {
      prompt: async () => { throw new Error("not used"); },
      async *promptStream() { yield replies[asked++]!; },
    });
    return { model, asked: () => asked };
  },
  "createRemoteModel, whole"(replies) {
    let asked = 0;
    return { model: createRemoteModel("m", { prompt: async () => replies[asked++]! }), asked: () => asked };
  },
};

for (const [name, connect] of Object.entries(models)) {
  const run = async (...replies: ReturnType<typeof reply>[]) => {
    const { model, asked } = connect(replies);
    const agent = new Glove({
      model, store: new MemoryStore(`stop-${name}`), displayManager: new DisplayManager(), systemPrompt: "Help.",
      compaction_config: { compaction_instructions: "Summarize" },
    }).build();
    const reasons: string[] = [];
    agent.addSubscriber({ async record(type, data) { if (type === "model_response_incomplete") reasons.push((data as { reason: string }).reason); } });
    const result = await agent.processRequest("Hi") as ModelPromptResult;
    return { text: result.messages.at(-1)?.text, reasons, asked: asked() };
  };

  test(`${name}: a declined reply ends the turn after one request`, async () => {
    assert.deepEqual(await run(reply("", "refusal")), { text: "", reasons: ["declined"], asked: 1 });
  });

  test(`${name}: cached tokens reach the agent`, async () => {
    const cached = { cache_read_input_tokens: 900, cache_creation_input_tokens: 40 };
    const { model } = connect([{ ...reply("Hello."), ...cached }]);
    let event: typeof cached | undefined;
    const result = await model.prompt({ messages: [], tools: [] }, async (_type, data) => { event = data as unknown as typeof cached; });
    for (const reported of [event, result]) {
      assert.equal(reported?.cache_read_input_tokens, 900);
      assert.equal(reported?.cache_creation_input_tokens, 40);
    }
  });

  test(`${name}: a reply cut off at the output limit is continued`, async () => {
    assert.deepEqual(await run(reply("The first half", "length"), reply(" and the rest.", "stop")), { text: "The first half and the rest.", reasons: ["output_limit"], asked: 2 });
  });
}

test("what a model thinks is still marked as that in the browser", async () => {
  const deltas: RemoteStreamEvent[] = [{ type: "text_delta", text: "A greeting.", reasoning: true }, { type: "text_delta", text: "Hello." }];
  const events = [...deltas, reply("Hello.")];
  globalThis.fetch = (async () => new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""))) as typeof fetch;
  const remote = createRemoteModel("m", { prompt: async () => { throw new Error("not used"); }, async *promptStream() { yield* events; } });
  for (const model of [createEndpointModel("/api/chat"), remote]) {
    const heard: unknown[] = [];
    await model.prompt({ messages: [], tools: [] }, async (type, data) => { if (type === "text_delta") heard.push({ type, ...data }); });
    assert.deepEqual(heard, deltas);
  }
});
