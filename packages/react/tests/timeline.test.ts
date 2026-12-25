import assert from "node:assert/strict";
import { test } from "node:test";
import { DisplayManager } from "glove-core/display-manager";
import { Glove } from "glove-core/glove";
import type { ModelAdapter, ModelPromptResult, NotifySubscribersFunction, ToolCall } from "glove-core/core";
import z from "zod";
import { MemoryStore } from "../src/adapters/memory-store";
import { ReactSubscriber } from "../src/hooks/use-glove";
import type { GloveState } from "../src/types";

/** Streams its text and calls, then ends as `finish` says: `finish` may throw. */
interface Reply { text?: string; calls?: ToolCall[]; after?: string; finish?: () => Partial<ModelPromptResult> }

const dropped = () => { throw new TypeError("network error"); };

/** What a person sees after one message, with every state the screen went through. */
async function screen(...replies: Reply[]) {
  let state = { timeline: [], streamingText: "", stats: { turns: 0, tokens_in: 0, tokens_out: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as unknown as GloveState;
  const texts: string[] = [];
  const subscriber = new ReactSubscriber((update) => {
    state = typeof update === "function" ? update(state) : update;
    if (state.streamingText) texts.push(state.streamingText);
  });
  const model: ModelAdapter = {
    name: "scripted",
    setSystemPrompt() {},
    async prompt(_request, notify: NotifySubscribersFunction) {
      const { text = "", calls = [], after = "", finish } = replies.shift()!;
      if (text) await notify("text_delta", { text });
      for (const call of calls) await notify("tool_use", { id: call.id!, name: call.tool_name, input: call.input_args });
      if (after) await notify("text_delta", { text: after });
      const ending = finish?.() ?? {};
      const message = { sender: "agent" as const, text: text + after, ...(calls.length ? { tool_calls: calls } : {}) };
      await notify("model_response_complete", { text: message.text, ...(calls.length ? { tool_calls: calls } : {}) });
      return { messages: [message], tokens_in: 1, tokens_out: 1, ...ending };
    },
  };
  const agent = new Glove({
    model, store: new MemoryStore("timeline"), displayManager: new DisplayManager(), systemPrompt: "Help.",
    compaction_config: { compaction_instructions: "Summarize" },
    modelRetries: { retries: 1, delayMs: 0 },
  });
  agent.fold({ name: "look", description: "Look.", inputSchema: z.object({}), do: async () => ({ status: "success", data: "seen" }) });
  const built = agent.build();
  built.addSubscriber(subscriber);
  await built.processRequest("Hi");
  subscriber.flushStreamToTimeline();
  return {
    timeline: state.timeline.map((entry) => entry.kind === "tool" ? `${entry.name}: ${entry.status}` : entry.text),
    streaming: state.streamingText,
    texts,
  };
}

const look = (id: string): ToolCall => ({ id, tool_name: "look", input_args: {} });

test("a reply that broke off and came again is shown once", async () => {
  const shown = await screen({ text: "It is 5", finish: dropped }, { text: "It is 5 pm." });
  assert.deepEqual(shown.timeline, ["It is 5 pm."]);
  assert.deepEqual(shown.texts, ["It is 5", "It is 5 pm."]);
});

test("the tool calls of a reply that broke off go with it", async () => {
  // The same id twice: some providers count from zero in every reply.
  const shown = await screen(
    { text: "Let me look.", calls: [look("call_0")], after: "One mom", finish: dropped },
    { text: "Let me see.", calls: [look("call_0")] },
    { text: "Done." },
  );
  assert.deepEqual(shown.timeline, ["Let me see.", "look: success", "Done."]);
});

test("what an earlier reply wrote stays when the next one breaks off", async () => {
  const shown = await screen(
    { text: "Let me look.", calls: [look("call_0")], after: "One moment." },
    { text: "It i", finish: dropped },
    { text: "It is there." },
  );
  assert.deepEqual(shown.timeline, ["Let me look.", "look: success", "One moment.", "It is there."]);
});

test("a declined reply leaves no text, and its calls say why they did not run", async () => {
  const declined = () => ({ stop_reason: "refusal" });
  assert.deepEqual((await screen({ text: "Sure, first you", finish: declined })).timeline, []);
  assert.deepEqual((await screen({ text: "Sure, first", calls: [look("call_0")], finish: declined })).timeline, ["look: error"]);
});

test("the message a guardrail puts in the reply's place is shown", async () => {
  const shown = await screen({ text: "I can't help with that.", finish: () => ({ stop_reason: "guardrail_intervened" }) });
  assert.deepEqual(shown.timeline, ["I can't help with that."]);
});
