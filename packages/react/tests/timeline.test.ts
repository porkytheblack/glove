import assert from "node:assert/strict";
import { test } from "node:test";
import { DisplayManager } from "glove-core/display-manager";
import { Glove } from "glove-core/glove";
import type { ModelAdapter, ModelPromptResult, NotifySubscribersFunction, ToolCall } from "glove-core/core";
import type { ReplyOutput, ReplyReader } from "glove-core/reply";
import z from "zod";
import { MemoryStore } from "../src/adapters/memory-store";
import { messagesToTimeline, ReactSubscriber } from "../src/hooks/use-glove";
import type { GloveState, TimelineEntry } from "../src/types";

/** Streams its text and calls, then ends as `finish` says: `finish` may throw. `whole` sends them at the end only. */
interface Reply { text?: string; calls?: ToolCall[]; after?: string; whole?: boolean; finish?: () => Partial<ModelPromptResult> }

const dropped = () => { throw new TypeError("network error"); };

/** Opens each `<name>` in a reply as a terminal, the way glove-terminals does. `<bad>` is refused. */
const terminalReader = (notify: NotifySubscribersFunction): ReplyReader => ({
  begin: ({ request_id }) => {
    const draft = (name: string) => `${request_id}:${name}`;
    return {
      text: (chunk) => chunk.split(/(<\w+>)/).filter(Boolean).map((piece): ReplyOutput => {
        const name = /^<(\w+)>$/.exec(piece)?.[1];
        return name ? { type: "terminal_draft", data: { draft: draft(name), document: { title: name } } } : piece;
      }),
      end: () => [],
      async settle(text) {
        const parts = [...text.matchAll(/<(\w+)>/g)].map(({ 0: { length }, 1: name, index }) => {
          const place = { kind: "terminal", start: index, end: index + length };
          return name === "bad" ? place : { ...place, id: name, url: `https://go.example.com/${name}` };
        });
        for (const [index, name] of [...text.matchAll(/<(\w+)>/g)].map((match) => match[1]!).entries()) {
          if (name === "bad") await notify("terminal_dropped", { draft: draft(name), reason: "refused" });
          else await notify("terminal_opened", { draft: draft(name), id: parts[index]!.id!, url: parts[index]!.url! });
        }
        return { parts };
      },
      async drop() {
        await notify("terminal_dropped", { draft: draft("menu"), reason: "retried" });
      },
    };
  },
});

/** A conversation with a scripted model, and what the person sees of it. */
function chat(...replies: Reply[]) {
  let state = { timeline: [], streamingText: "", stats: { turns: 0, tokens_in: 0, tokens_out: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } } as unknown as GloveState;
  const texts: string[] = [];
  const drafts: unknown[] = [];
  let looks = 0;
  const subscriber = new ReactSubscriber((update) => {
    state = typeof update === "function" ? update(state) : update;
    if (state.streamingText) texts.push(state.streamingText);
    for (const entry of state.timeline) if (entry.kind === "terminal" && entry.draft && !drafts.includes(entry.draft)) drafts.push(entry.draft);
  });
  const store = new MemoryStore("timeline");
  const model: ModelAdapter = {
    name: "scripted",
    setSystemPrompt() {},
    async prompt(_request, notify: NotifySubscribersFunction) {
      const { text = "", calls = [], after = "", whole, finish } = replies.shift()!;
      if (text && !whole) await notify("text_delta", { text });
      if (!whole) for (const call of calls) await notify("tool_use", { id: call.id!, name: call.tool_name, input: call.input_args });
      if (after) await notify("text_delta", { text: after });
      const ending = finish?.() ?? {};
      const message = { sender: "agent" as const, text: text + after, ...(calls.length ? { tool_calls: calls } : {}) };
      await notify(whole ? "model_response" : "model_response_complete", { text: message.text, ...(calls.length ? { tool_calls: calls } : {}) });
      return { messages: [message], tokens_in: 1, tokens_out: 1, ...ending };
    },
  };
  const agent = new Glove({
    model, store, displayManager: new DisplayManager(), systemPrompt: "Help.",
    compaction_config: { compaction_instructions: "Summarize" },
    modelRetries: { retries: 1, delayMs: 0 },
  });
  agent.fold({ name: "look", description: "Look.", inputSchema: z.object({}), do: async () => ({ status: "success", data: `seen ${++looks}` }) });
  agent.fold({
    name: "glove_terminal_open", description: "Open.", inputSchema: z.object({}),
    async do() {
      const terminal = { id: "form", url: "https://go.example.com/form" };
      await built.notifySubscribers("terminal_opened", terminal);
      return { status: "success", data: "It is open.", renderData: { terminal } };
    },
  });
  const built = agent.build();
  built.addSubscriber(subscriber);
  built.addReplyReader!(terminalReader((type, data) => built.notifySubscribers(type, data)));
  const inWords = (timeline: TimelineEntry[]) => timeline.map((entry) => {
    switch (entry.kind) {
      case "tool": return `${entry.name}: ${entry.status}`;
      case "terminal": return `→ ${entry.url}`;
      default: return entry.text;
    }
  });
  return {
    say: (text: string) => built.processRequest(text).finally(() => subscriber.flushStreamToTimeline()),
    /** What is there after a reload. */
    reloaded: async () => inWords(messagesToTimeline(await store.getMessages())).slice(1),
    shown: () => ({
      timeline: inWords(state.timeline),
      /** What was drawn of terminals that weren't open yet. */
      drafts,
      /** Every text that was on the screen while it streamed. */
      texts,
      outputs: state.timeline.flatMap((entry) => entry.kind === "tool" ? [entry.output] : []),
      isCompacting: state.isCompacting,
    }),
  };
}

/** What a person sees after one message. */
async function screen(...replies: Reply[]) {
  const { say, shown } = chat(...replies);
  await say("Hi");
  return shown();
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

test("a reply that arrives whole is shown, and each call keeps its own result", async () => {
  const shown = await screen(
    { text: "Let me look.", calls: [look("call_0")], whole: true },
    { text: "And again.", calls: [look("call_0")], whole: true },
    { text: "Done.", whole: true },
  );
  assert.deepEqual(shown.timeline, ["Let me look.", "look: success", "And again.", "look: success", "Done."]);
  assert.deepEqual(shown.outputs, ["seen 1", "seen 2"]);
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

for (const whole of [false, true]) {
  test(`a compaction summary is not shown as a reply (${whole ? "whole" : "streamed"})`, async () => {
    const shown = await screen(
      { text: "Let me look.", calls: [look("call_0")], whole, finish: () => ({ tokens_in: 200_000 }) },
      { text: "The person said hi.", whole },
      { text: "Done.", whole },
    );
    assert.deepEqual(shown.timeline, ["Let me look.", "look: success", "Done."]);
    assert.ok(!shown.texts.some((text) => text.includes("said hi")));
  });
}

test("a terminal stands where the agent wrote it, and is still there after a reload", async () => {
  const { say, shown, reloaded } = chat(
    { text: "Pick one:\n<menu>\nOr call us.", calls: [{ id: "call_0", tool_name: "glove_terminal_open", input_args: {} }] },
    { text: "Both are open." },
  );
  await say("Hi");
  const timeline = ["Pick one:", "→ https://go.example.com/menu", "Or call us.", "glove_terminal_open: success", "→ https://go.example.com/form", "Both are open."];
  assert.deepEqual(shown().timeline, timeline);
  assert.deepEqual(shown().drafts, [{ title: "menu" }]);
  assert.deepEqual(await reloaded(), timeline);
});

test("nothing stands where a terminal didn't open", async () => {
  const { say, shown, reloaded } = chat(
    { text: "Pick one: <menu>", finish: dropped },
    { text: "Pick one: <bad> or call us." },
  );
  await say("Hi");
  assert.deepEqual(shown().drafts, [{ title: "menu" }, { title: "bad" }]);
  assert.deepEqual(shown().timeline, ["Pick one:", "or call us."]);
  assert.deepEqual(await reloaded(), ["Pick one:", "or call us."]);
});

test("a reply that arrives whole keeps its text beside its terminal", async () => {
  const { say, shown, reloaded } = chat({ text: "Pick one: <menu>", whole: true });
  await say("Hi");
  assert.deepEqual([...shown().timeline].sort(), ["Pick one:", "→ https://go.example.com/menu"]);
  assert.deepEqual(await reloaded(), ["Pick one:", "→ https://go.example.com/menu"]);
});

test("replies are shown again after a compaction that failed", async () => {
  const { say, shown } = chat(
    { text: "Let me look.", calls: [look("call_0")], finish: () => ({ tokens_in: 200_000 }) },
    { text: "The person", finish: () => { throw new Error("no summary"); } },
    { text: "Hello again." },
    { text: "Hello again." },
  );
  await assert.rejects(say("Hi"), /no summary/);
  assert.equal(shown().isCompacting, false);
  await say("Hello?");
  assert.equal(shown().timeline.at(-1), "Hello again.");
});

test("after a reload, what Glove wrote for the model is not shown as the person's words", () => {
  assert.deepEqual(messagesToTimeline([
    { sender: "user", text: "Hi" },
    { sender: "agent", text: "Hello." },
    { sender: "user", text: "<conversation_summary>The person said hi.</conversation_summary>", is_compaction: true },
    { sender: "user", text: "<skill name=\"brief\">Be brief.</skill>", is_skill_injection: true },
    { sender: "user", text: "Bye" },
  ]), [{ kind: "user", text: "Hi" }, { kind: "agent_text", text: "Hello." }, { kind: "user", text: "Bye" }]);
});
