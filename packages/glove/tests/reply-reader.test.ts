import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Glove,
  MemoryStore,
  ToolPermissionDeferred,
  isTurnSuspended,
  readableReply,
  replyPieces,
  replyText,
  type GloveFoldArgs,
  type Message,
  type ModelAdapter,
  type ModelPromptResult,
  type NotifySubscribersFunction,
  type PromptRequest,
  type ReplyOutput,
  type ReplyPart,
  type ReplyReader,
  type ToolCall,
} from "../src/index";
import { LeadingThought, reasoningLead } from "../src/reply";

// ─── A small reader: takes "[[…]]" out of a reply, wherever it is split ───────

interface Seen { request_id: string; continues: boolean; chunks: string[]; settled?: { text: string; continued: boolean }; dropped?: string }

function brackets(options: { name?: string; open?: string; close?: string; refuse?: (inner: string) => boolean } = {}) {
  const { name = "aside", open = "[[", close = "]]", refuse } = options;
  const seen: Seen[] = [];
  let carried = false;
  const cut = (text: string, inside: boolean): { parts: Array<{ start: number; end: number; whole: boolean }>; inside: boolean } => {
    const parts: Array<{ start: number; end: number; whole: boolean }> = [];
    let at = 0;
    let within = inside;
    while (at <= text.length) {
      if (within) {
        const end = text.indexOf(close, at);
        if (end < 0) { parts.push({ start: at, end: text.length, whole: false }); return { parts, inside: true }; }
        parts.push({ start: parts.length || !inside ? text.lastIndexOf(open, end) : 0, end: end + close.length, whole: true });
        at = end + close.length;
        within = false;
      } else {
        const start = text.indexOf(open, at);
        if (start < 0) break;
        at = start;
        const end = text.indexOf(close, start);
        if (end < 0) { parts.push({ start, end: text.length, whole: false }); return { parts, inside: true }; }
        parts.push({ start, end: end + close.length, whole: true });
        at = end + close.length;
      }
    }
    return { parts, inside: within };
  };
  const reader: ReplyReader = {
    begin({ request_id, continues }) {
      const record: Seen = { request_id, continues, chunks: [] };
      seen.push(record);
      const startedInside = continues && carried;
      let whole = "";
      let given = 0;
      const readable = (final: boolean): ReplyOutput[] => {
        const { parts, inside } = cut(whole, startedInside);
        // Hold back a character that could begin a marker.
        const limit = final || inside ? whole.length : whole.length - (whole.endsWith(open[0]!) ? 1 : 0);
        const left = replyText({ text: whole.slice(0, limit), reply_parts: parts.map((part) => ({ kind: name, ...part })) });
        const next = left.slice(given);
        given = left.length;
        return next ? [next] : [];
      };
      return {
        text(chunk) { record.chunks.push(chunk); whole += chunk; return readable(false); },
        end: () => readable(true),
        async settle(text, { continued }) {
          record.settled = { text, continued };
          const { parts, inside } = cut(text, startedInside);
          carried = inside && continued;
          let again = false;
          const found: ReplyPart[] = parts.map(({ start, end, whole: done }, index) => {
            const inner = text.slice(start, end);
            if (!done) return { kind: name, start, end, ...(continued ? {} : { note: "It was cut off." }) };
            if (refuse?.(inner)) { again = true; return { kind: name, start, end, note: `Refused: ${inner}` }; }
            return { kind: name, start, end, id: `${name}-${index + 1}`, url: `https://example.test/${index + 1}`, note: `Kept ${inner}` };
          });
          return { parts: found, again };
        },
        drop(reason) { record.dropped = reason; carried = false; },
      };
    },
  };
  return { reader, seen };
}

// ─── A scripted model ─────────────────────────────────────────────────────────

interface Step {
  /** Streamed one by one. Without them the adapter reports the whole text at once. */
  chunks?: Array<string | { reasoning: string }>;
  text?: string;
  calls?: ToolCall[];
  stop?: string;
  fails?: string;
  silent?: boolean;
  reasoning_content?: string;
}

function agent(steps: Step[], options: { readers?: ReplyReader[]; tools?: Array<GloveFoldArgs<unknown>>; store?: MemoryStore } = {}) {
  const requests: Message[][] = [];
  const events: Array<{ type: string; data: Record<string, any> }> = [];
  const model: ModelAdapter = {
    name: "test",
    setSystemPrompt() {},
    async prompt(request: PromptRequest, notify: NotifySubscribersFunction): Promise<ModelPromptResult> {
      const step = steps[requests.length]!;
      requests.push([...request.messages]);
      for (const chunk of step.chunks ?? []) {
        void notify("text_delta", typeof chunk === "string" ? { text: chunk } : { text: chunk.reasoning, reasoning: true });
      }
      if (step.fails) throw Object.assign(new Error(step.fails), { status: 503 });
      const text = step.text ?? (step.chunks ?? []).filter((chunk) => typeof chunk === "string").join("");
      if (!step.silent) {
        await notify(step.chunks ? "model_response_complete" : "model_response", { text, tool_calls: step.calls, stop_reason: step.stop });
      }
      return {
        messages: [{ sender: "agent", text, ...(step.calls ? { tool_calls: step.calls } : {}), ...(step.reasoning_content ? { reasoning_content: step.reasoning_content } : {}) }],
        tokens_in: 1,
        tokens_out: 1,
        ...(step.stop ? { stop_reason: step.stop } : {}),
      };
    },
  };
  const store = options.store ?? new MemoryStore("reply");
  const builder = new Glove({ model, store, systemPrompt: "Help", modelRetries: { retries: 1, delayMs: 1 }, compaction_config: { compaction_instructions: "Summarize" } });
  for (const reader of options.readers ?? []) builder.addReplyReader(reader);
  for (const tool of options.tools ?? []) builder.fold(tool);
  const glove = builder.build();
  glove.addSubscriber({ async record(type, data) { events.push({ type, data: data as Record<string, any> }); } });
  const heard = () => events.filter((event) => event.type === "text_delta" && !event.data.reasoning).map((event) => event.data.text).join("");
  const final = async (request: string) => {
    const result = await glove.processRequest(request) as ModelPromptResult;
    return result.messages.at(-1)!;
  };
  return { glove, store, requests, events, heard, final };
}

test("subscribers get the reply without what a reader took out, and history keeps it whole", async () => {
  const { reader } = brackets();
  const { final, heard, events, store } = agent([{ chunks: ["Here you go. [", "[secr", "et]] That is", " all."] }], { readers: [reader] });
  const reply = await final("Hi");

  assert.equal(heard(), "Here you go.  That is all.");
  assert.equal(events.find((event) => event.type === "model_response_complete")!.data.text, "Here you go.  That is all.");
  assert.equal(reply.text, "Here you go.  That is all.");
  assert.equal(replyText(reply, (part) => part.url), "Here you go. https://example.test/1 That is all.");

  const [, saved, note] = await store.getMessages();
  assert.equal(saved!.text, "Here you go. [[secret]] That is all.");
  assert.deepEqual(saved!.reply_parts!.map(({ kind, start, end, id }) => ({ kind, start, end, id })), [{ kind: "aside", start: 13, end: 23, id: "aside-1" }]);
  assert.equal(replyText(saved!), "Here you go.  That is all.");
  // Both can be drawn: the message as it is kept, and the one the host was handed.
  for (const message of [saved!, reply]) {
    assert.deepEqual(replyPieces(message).map((piece) => typeof piece === "string" ? piece : { id: piece.id }), ["Here you go. ", { id: "aside-1" }, " That is all."]);
  }
  assert.equal(note!.framework_context, "event");
  assert.match(note!.text, /source="glove" kind="aside"[^>]*>\nKept \[\[secret\]\]/);
});

test("an adapter that doesn't stream reports the readable text once, and no chunks", async () => {
  const { reader } = brackets();
  const { final, events } = agent([{ text: "One [[two]] three" }], { readers: [reader] });
  assert.equal((await final("Hi")).text, "One  three");
  assert.equal(events.some((event) => event.type === "text_delta"), false);
  assert.equal(events.find((event) => event.type === "model_response")!.data.text, "One  three");
});

test("an adapter that reports nothing is still read", async () => {
  const { reader, seen } = brackets();
  const { final } = agent([{ text: "One [[two]]", silent: true }], { readers: [reader] });
  assert.equal((await final("Hi")).text, "One ");
  assert.deepEqual(seen[0]!.chunks, ["One [[two]]"]);
});

test("reasoning never reaches a reader, whoever put it in the text", async () => {
  const flagged = brackets();
  const one = agent([{
    chunks: [{ reasoning: "maybe [[this]]" }, "Yes [[that]]"],
    text: "<think>maybe [[this]]</think>\nYes [[that]]",
    reasoning_content: "maybe [[this]]",
  }], { readers: [flagged.reader] });
  assert.equal((await one.final("Hi")).text, "<think>maybe [[this]]</think>\nYes ");
  assert.equal(one.events.find((event) => event.type === "model_response_complete")!.data.text, "<think>maybe [[this]]</think>\nYes ");
  assert.equal(flagged.seen[0]!.settled!.text, "Yes [[that]]");
  const saved = (await one.store.getMessages())[1]!;
  assert.equal(saved.text.slice(saved.reply_parts![0]!.start, saved.reply_parts![0]!.end), "[[that]]");

  const written = brackets();
  const two = agent([{ chunks: ["<th", "ink>a [[b]] c</thi", "nk>\nDone [[d]]."] }], { readers: [written.reader] });
  assert.equal((await two.final("Hi")).text, "<think>a [[b]] c</think>\nDone .");
  assert.equal(two.heard(), "Done .");
  assert.equal(two.events.filter((event) => event.data.reasoning).map((event) => event.data.text).join(""), "<think>a [[b]] c</think>\n");
});

test("a request that is sent again drops what its reader had, and says what subscribers saw", async () => {
  const { reader, seen } = brackets();
  const { final, events, heard } = agent([{ chunks: ["Half [[a"], fails: "overloaded" }, { chunks: ["Whole [[a]]!"] }], { readers: [reader] });
  assert.equal((await final("Hi")).text, "Whole !");
  assert.equal(seen[0]!.dropped, "retried");
  assert.equal(events.find((event) => event.type === "model_request_retry")!.data.discarded_text, "Half ");
  assert.equal(heard(), "Half Whole !");
  assert.notEqual(seen[0]!.request_id, seen[1]!.request_id);
});

test("a turn that fails or is aborted drops the reply it was reading", async () => {
  const failed = brackets();
  const one = agent([{ chunks: ["a [[b"], fails: "x" }, { chunks: ["a [[b"], fails: "x" }], { readers: [failed.reader] });
  await assert.rejects(one.final("Hi"));
  assert.deepEqual(failed.seen.map((entry) => entry.dropped), ["retried", "failed"]);

  const aborted = brackets();
  const controller = new AbortController();
  const two = agent([{ chunks: ["a [[b]]"] }], { readers: [aborted.reader] });
  two.glove.addSubscriber({ async record(type) { if (type === "model_response_complete") controller.abort(); } });
  await assert.rejects(two.glove.processRequest("Hi", controller.signal));
  assert.equal(aborted.seen[0]!.dropped, "failed");
  assert.equal(aborted.seen[0]!.settled, undefined);
});

test("a declined reply is dropped", async () => {
  const { reader, seen } = brackets();
  const { final } = agent([{ chunks: ["No [[a]]"], stop: "refusal" }], { readers: [reader] });
  await final("Hi");
  assert.equal(seen[0]!.dropped, "failed");
});

test("a reply cut off at the output limit is read on from where it stopped", async () => {
  const { reader, seen } = brackets();
  const { final, store, heard } = agent([{ chunks: ["Look: [[be"], stop: "max_tokens" }, { chunks: ["gun]] and done."] }], { readers: [reader] });
  const reply = await final("Hi");
  assert.equal(reply.text, "Look:  and done.");
  assert.equal(heard(), "Look:  and done.");
  assert.deepEqual(seen.map((entry) => entry.continues), [false, true]);
  assert.deepEqual(seen.map((entry) => entry.settled!.continued), [true, false]);
  const saved = (await store.getMessages()).filter((message) => message.sender === "agent");
  assert.deepEqual(saved.map((message) => message.text), ["Look: [[be", "gun]] and done."]);
  assert.deepEqual(saved.map((message) => replyText(message)), ["Look: ", " and done."]);
  assert.equal(saved[0]!.reply_parts![0]!.id, undefined);
  assert.equal(saved[1]!.reply_parts![0]!.id, "aside-1");
  // The first note the model reads after the cut is the one that sends it back.
  const notes = (await store.getMessages()).filter((message) => message.framework_context === "event");
  assert.match(notes[0]!.text, /output_limit/);
});

test("a marker cut in two at the output limit is still a marker", async () => {
  // Takes out "@@", and holds back an "@" that could be the first half of one.
  let carried = "";
  const cuts: boolean[] = [];
  const reader: ReplyReader = {
    begin({ continues }) {
      let held = continues ? carried : "";
      carried = "";
      const readable = (): ReplyOutput[] => {
        const text = held.replaceAll("@@", "");
        held = text.endsWith("@") ? "@" : "";
        return [held ? text.slice(0, -1) : text];
      };
      return {
        text(chunk) { held += chunk; return readable(); },
        end({ cutOff }) { cuts.push(cutOff); if (!cutOff) return [held]; carried = held; return []; },
        async settle() { return {}; },
        drop() {},
      };
    },
  };
  const { final, heard } = agent([{ chunks: ["One @"], stop: "length" }, { chunks: ["@two @"] }], { readers: [reader] });
  await final("Hi");
  assert.equal(heard(), "One two @");
  assert.deepEqual(cuts, [true, false]);
  // An adapter that reports nothing says it in what it returns.
  const quiet = agent([{ text: "One @", stop: "length", silent: true }, { text: "@two", silent: true }], { readers: [reader] });
  await quiet.final("Hi");
  assert.deepEqual(cuts.slice(2), [true, false]);
});

test("a reader can send the model back once more in the same turn, within the budget", async () => {
  const wrong = brackets({ refuse: (inner) => inner.includes("bad") });
  const one = agent([{ chunks: ["Try this. [[bad]]"] }, { chunks: ["[[good]] There."] }], { readers: [wrong.reader] });
  const reply = await one.final("Hi");
  assert.equal(reply.text, "Try this.\n\n There.");
  assert.match(one.requests[1]!.at(-1)!.text, /Refused: \[\[bad\]\]/);
  assert.equal(replyText(reply, (part) => part.id), "Try this.\n\naside-1 There.");

  const always = brackets({ refuse: () => true });
  const two = agent(Array.from({ length: 5 }, () => ({ chunks: ["[[bad]]"] })), { readers: [always.reader] });
  await two.final("Hi");
  assert.equal(two.requests.length, 3);
});

test("the agent is told what came of its reply after its calls have their results, also when the turn stopped in between", async () => {
  const call: ToolCall = { tool_name: "look", input_args: {}, id: "a" };
  const look: GloveFoldArgs<unknown> = { name: "look", description: "look", jsonSchema: { type: "object" }, async do() { return { status: "success", data: "seen" }; } };
  const { reader } = brackets();
  const one = agent([{ chunks: ["[[a]] Looking."], calls: [call] }, { chunks: ["Done."] }], { readers: [reader], tools: [look] });
  await one.final("Hi");
  assert.deepEqual(one.requests[1]!.slice(-3).map((message) => message.tool_calls ? "call" : message.tool_results ? "result" : message.framework_context), ["call", "result", "event"]);

  let decided = false;
  class Store extends MemoryStore {
    override async getPermission() { return decided ? "granted" as const : "unset" as const; }
  }
  const later = brackets();
  const two = agent([{ chunks: ["[[a]] Looking."], calls: [call] }, { chunks: ["Done."] }], {
    readers: [later.reader],
    store: new Store("suspended"),
    tools: [{ ...look, requiresPermission: true }],
  });
  two.glove.setDisplayManager({ ...two.glove.displayManager, pushAndWait: async () => { throw new ToolPermissionDeferred(); } } as never);
  await assert.rejects(two.glove.processRequest("Hi"), isTurnSuspended);
  decided = true;
  await two.glove.resumeToolCalls!();
  assert.match(two.requests[1]!.at(-1)!.text, /Kept \[\[a\]\]/);
  assert.ok(two.requests[1]!.at(-2)!.tool_results);
});

test("a compaction summary is not a reply", async () => {
  const { reader, seen } = brackets();
  const { glove } = agent([{ chunks: ["Hello [[a]]"] }, { chunks: ["Summary [[b]]"] }], { readers: [reader] });
  await glove.processRequest("Hi");
  const controls = (glove as unknown as { observer: { runCompactionNow(): Promise<void> } }).observer;
  await controls.runCompactionNow();
  assert.equal(seen.length, 1);
});

test("two readers each take out their own, in places of the text as written", async () => {
  const first = brackets({ name: "one" });
  const second = brackets({ name: "two", open: "{{", close: "}}" });
  const { final, store, heard } = agent([{ chunks: ["a[[1]]b{{2}}c{", "{3}}[[4]]d"] }], { readers: [first.reader, second.reader] });
  const reply = await final("Hi");
  assert.equal(reply.text, "abcd");
  assert.equal(heard(), "abcd");
  // What is put in runs into nothing, not into another part's either.
  assert.equal(replyText(reply, (part) => `<${part.id}>`), "a\n<one-1>\nb\n<two-1>\nc\n<two-2>\n<one-2>\nd");
  assert.equal(replyText(reply, (part) => part.id === "one-1" ? " and " : undefined), "a and bcd");
  const saved = (await store.getMessages())[1]!;
  assert.deepEqual(saved.reply_parts!.map((part) => saved.text.slice(part.start, part.end)), ["[[1]]", "[[4]]", "{{2}}", "{{3}}"]);
});

test("without readers nothing changes, and a reader can be taken away", async () => {
  const { reader } = brackets();
  const { glove, heard, store } = agent([{ chunks: ["a [[b]]"] }, { chunks: ["c [[d]]"] }]);
  const remove = glove.addReplyReader!(reader);
  await glove.processRequest("One");
  remove();
  const reply = await glove.processRequest("Two") as ModelPromptResult;
  assert.equal(reply.messages[0]!.text, "c [[d]]");
  assert.equal(heard(), "a c [[d]]");
  assert.equal((await store.getMessages()).at(-1)!.reply_parts, undefined);
});

test("readableReply marks each part at the place it left", () => {
  const message: Message = { sender: "agent", text: "ab[x]cd[y]", reply_parts: [{ kind: "k", start: 7, end: 10, id: "y" }, { kind: "k", start: 2, end: 5, id: "x" }] };
  assert.deepEqual(readableReply(message), { sender: "agent", text: "abcd", reply_parts: [{ kind: "k", start: 2, end: 2, id: "x" }, { kind: "k", start: 4, end: 4, id: "y" }] });
  const plain: Message = { sender: "agent", text: "ab" };
  assert.equal(readableReply(plain), plain);
});

test("a leading block of thinking is found in every way it can be split", () => {
  const whole = "<think>one\ntwo</think>\nanswer <think>not this</think>";
  assert.equal(reasoningLead(whole), "<think>one\ntwo</think>\n");
  assert.equal(reasoningLead("answer <think>x</think>"), "");
  assert.equal(reasoningLead("<think>never closed"), "<think>never closed");
  assert.equal(reasoningLead("<think>a</think>b</think>\nc", "a</think>b"), "<think>a</think>b</think>\n");
  for (let first = 0; first <= whole.length; first++) {
    for (let second = first; second <= whole.length; second++) {
      const front = new LeadingThought();
      const pieces = [front.split(whole.slice(0, first)), front.split(whole.slice(first, second)), front.split(whole.slice(second)), front.end()];
      assert.equal(pieces.map((piece) => piece.thought).join(""), "<think>one\ntwo</think>\n");
      assert.equal(pieces.map((piece) => piece.text).join(""), "answer <think>not this</think>");
    }
  }
});
