import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { z } from "zod";
import {
  Context,
  DisplayManager,
  Glove,
  MemoryStore,
  Observer,
  PromptMachine,
  wholePrompt,
  type Message,
  type ModelAdapter,
  type ModelPromptResult,
} from "../src/index";

const NOOP = { status: "success" as const, data: "ok" };

/** An agent whose model calls a tool `calls` times, then answers; every request reports `usage`. */
function looping(store: MemoryStore, calls: number, usage: Partial<ModelPromptResult>, limit = 100) {
  let made = 0;
  const compactions: string[] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt({ messages }) {
      if (messages.at(-1)?.is_compaction_request) {
        compactions.push("summary");
        return { messages: [{ sender: "agent", text: "Summary" }], tokens_in: 1, tokens_out: 1 };
      }
      const reply: Message = made++ < calls
        ? { sender: "agent", text: "", tool_calls: [{ id: `c${made}`, tool_name: "step", input_args: {} }] }
        : { sender: "agent", text: "Done" };
      return { messages: [reply], tokens_in: 0, tokens_out: 0, ...usage };
    },
  };
  const builder = new Glove({ model, displayManager: new DisplayManager(), systemPrompt: "s", compaction_config: { compaction_instructions: "Summarize", compaction_context_limit: limit } });
  builder.fold({ name: "step", description: "A step", inputSchema: z.object({}), do: async () => NOOP });
  return { agent: builder.build(store), compactions };
}

describe("Compaction follows how full the context is", () => {
  it("doesn't compact a context that stays small, however many requests it takes", async () => {
    const store = new MemoryStore("small-context");
    // Every request's prompt is 60 tokens: the context is never near 100, though the requests add up to 360.
    const { agent, compactions } = looping(store, 5, { tokens_in: 60, tokens_out: 5 });
    await agent.processRequest("Go");
    assert.deepEqual(compactions, []);
    assert.equal(await store.getContextTokens(), 65, "the latest request's prompt and its reply");
    assert.ok((await store.getTokenCount()) > 300, "what the requests consumed is still counted, for billing");
  });

  it("compacts once the latest request's prompt nears the limit", async () => {
    const store = new MemoryStore("full-context");
    const { agent, compactions } = looping(store, 2, { tokens_in: 120, tokens_out: 5 });
    await agent.processRequest("Go");
    assert.ok(compactions.length >= 1);
  });

  it("counts the cached part of the prompt when the adapter reports the whole prompt", async () => {
    const store = new MemoryStore("cached-context");
    // Anthropic-style usage: 5 uncached input tokens, 110 read from cache.
    const { agent, compactions } = looping(store, 1, { tokens_in: 5, tokens_out: 2, cache_read_input_tokens: 110, prompt_tokens: wholePrompt(5, 110) });
    await agent.processRequest("Go");
    assert.ok(compactions.length >= 1, "the whole prompt is 115 tokens, past the limit of 100");
  });

  it("keeps the reading in the store, so the next process decides before its first request", async () => {
    const store = new MemoryStore("lasting-context");
    const model: ModelAdapter = { name: "test", setSystemPrompt() {}, async prompt() { return { messages: [{ sender: "agent", text: "Summary" }], tokens_in: 1, tokens_out: 1 }; } };
    const first = new Observer(store, new Context(store), new PromptMachine(model, new Context(store), "s"), "Summarize", undefined, 100);
    await first.recordContext({ tokens_in: 140, tokens_out: 3 });
    const next = new Observer(store, new Context(store), new PromptMachine(model, new Context(store), "s"), "Summarize", undefined, 100);
    assert.equal(await next.getContextTokens(), 143);
    assert.equal(await next.isCompactionImminent(), true);
  });

  it("leaves the reading alone when a request reports no usage", async () => {
    const store = new MemoryStore("no-usage");
    const context = new Context(store);
    const observer = new Observer(store, context, new PromptMachine({ name: "t", setSystemPrompt() {}, async prompt() { return { messages: [], tokens_in: 0, tokens_out: 0 }; } }, context, "s"), "Summarize");
    await observer.recordContext({ tokens_in: 80, tokens_out: 1 });
    await observer.recordContext({ tokens_in: 0, tokens_out: 0 });
    assert.equal(await observer.getContextTokens(), 81);
  });
});

/** An observer over a conversation whose summary requests get `replies`, in turn. */
function summarising(replies: ModelPromptResult[], history: Message[] = [{ sender: "user", text: "Build the page." }, { sender: "agent", text: "Working on the footer." }]) {
  const store = new MemoryStore("summary");
  const asked: Message[][] = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt({ messages }) {
      asked.push(structuredClone(messages));
      return replies[Math.min(asked.length - 1, replies.length - 1)]!;
    },
  };
  const context = new Context(store);
  const observer = new Observer(store, context, new PromptMachine(model, context, "s"), "Summarize");
  return { store, context, observer, asked, ready: store.appendMessages(history) };
}

describe("A summary that doesn't come back whole", () => {
  it("is continued when it stops at the output limit", async () => {
    const { context, observer, asked, ready } = summarising([
      { messages: [{ sender: "agent", text: "Part one," }], tokens_in: 10, tokens_out: 8192, output_limit_reached: true },
      { messages: [{ sender: "agent", text: "part two." }], tokens_in: 12, tokens_out: 40 },
    ]);
    await ready;
    await observer.runCompactionNow();
    const [summary] = await context.getMessages();
    assert.match(summary!.text, /Part one,\npart two\./);
    assert.equal(asked.length, 2);
    assert.equal(asked[1]!.at(-2)?.text, "Part one,", "the model continues from what it wrote");
  });

  it("is asked for again when it comes back empty", async () => {
    const { context, observer, asked, ready } = summarising([
      { messages: [{ sender: "agent", text: "" }], tokens_in: 10, tokens_out: 8192, output_limit_reached: true },
      { messages: [{ sender: "agent", text: "Short summary." }], tokens_in: 10, tokens_out: 30 },
    ]);
    await ready;
    await observer.runCompactionNow();
    const [summary] = await context.getMessages();
    assert.match(summary!.text, /Short summary\./);
    assert.match(asked[1]!.at(-1)!.text, /No summary came back/);
  });

  it("keeps what the person asked when no attempt writes one, instead of an empty summary", async () => {
    const { store, context, observer, asked, ready } = summarising([{ messages: [], tokens_in: 10, tokens_out: 8192, output_limit_reached: true }]);
    await ready;
    await observer.runCompactionNow();
    const [summary] = await context.getMessages();
    assert.equal(asked.length, 3);
    assert.doesNotMatch(summary!.text, /No summary was generated/);
    assert.match(summary!.text, /The person's latest requests, oldest first:\n- Build the page\./);
    assert.match(summary!.text, /What the agent last said:\nWorking on the footer\./);
    assert.equal((await store.getTokenConsumption()).tokens_out, 3 * 8192, "every attempt's output is counted");
  });

  it("is not asked for again when the model declines, and a guardrail's message never replaces the conversation", async () => {
    for (const [stop_reason, text] of [["refusal", ""], ["refusal", "The person asked"], ["guardrail_intervened", "Sorry, I can't answer that."]] as const) {
      const { context, observer, asked, ready } = summarising([{ messages: [{ sender: "agent", text }], tokens_in: 10, tokens_out: 5, stop_reason }]);
      await ready;
      await observer.runCompactionNow();
      const [summary] = await context.getMessages();
      assert.equal(asked.length, 1);
      if (text) assert.ok(!summary!.text.includes(text));
      assert.match(summary!.text, /The person's latest requests, oldest first:\n- Build the page\./);
    }
  });
});

describe("A request from the host", () => {
  it("is stored as framework context, and compaction carries the person's request before it", async () => {
    const store = new MemoryStore("host-request");
    let summaries = 0;
    const model: ModelAdapter = {
      name: "test",
      setSystemPrompt() {},
      async prompt({ messages }) {
        if (messages.at(-1)?.is_compaction_request) {
          summaries++;
          return { messages: [{ sender: "agent", text: "Summary" }], tokens_in: 1, tokens_out: 1 };
        }
        const last = messages.filter((m) => m.sender === "user" && !m.tool_results?.length).at(-1);
        // The host's note: one tool call with a full context, so compaction runs partway through it.
        if (last?.framework_context === "host" && !messages.some((m) => m.tool_results?.length && m.tool_results[0]?.call_id === "fix"))
          return { messages: [{ sender: "agent", text: "", tool_calls: [{ id: "fix", tool_name: "step", input_args: {} }] }], tokens_in: 995, tokens_out: 1 };
        return { messages: [{ sender: "agent", text: "Done" }], tokens_in: 5, tokens_out: 1 };
      },
    };
    const builder = new Glove({ model, displayManager: new DisplayManager(), systemPrompt: "s", compaction_config: { compaction_instructions: "Summarize", compaction_context_limit: 1_000 } });
    builder.fold({ name: "step", description: "A step", inputSchema: z.object({}), do: async () => NOOP });
    const agent = builder.build(store);

    await agent.processRequest("Clone the landing page.");
    const note = "<leather-note kind=\"checks\">0/1 checks pass. /test failed.</leather-note>";
    await agent.processRequest(note, undefined, { from: "host" });

    const stored = await store.getMessages();
    assert.equal(stored.find((m) => m.text === note)?.framework_context, "host");
    assert.equal(summaries, 1);
    const summary = stored.find((m) => m.is_compaction)!;
    assert.ok(summary.text.includes('<request note="The request being worked on, word for word">\nClone the landing page.\n</request>'));
    assert.ok(summary.text.includes(`<host-note note="The note the agent was sent back to work with, word for word">\n${note}\n</host-note>`));
  });
});

describe("what Glove writes into the conversation", () => {
  it("is wrapped in XML elements, attributes escaped", async () => {
    const { frameworkBlock, formatSkillMessage } = await import("../src/index");
    assert.equal(frameworkBlock("note", "body", { a: 'x "y" <z> & w', b: undefined }), '<note a="x &quot;y&quot; &lt;z> &amp; w">\nbody\n</note>');
    assert.equal(formatSkillMessage("deploy", "Do the steps.").text, '<skill name="deploy">\nDo the steps.\n</skill>');
    const media = formatSkillMessage("look", [{ type: "image", data: "aGk=", mimeType: "image/png" } as never]);
    assert.deepEqual(media.content?.map((part) => part.type === "text" ? part.text : part.type), ['<skill name="look">', "image", "</skill>"]);
  });
});
