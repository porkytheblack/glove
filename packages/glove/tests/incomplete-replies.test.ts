import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  DisplayManager,
  Glove,
  MemoryStore,
  isOutputLimitStop,
  type Message,
  type ModelAdapter,
  type ModelPromptResult,
  type SubscriberEvent,
} from "../src/index";

type Reply = Partial<ModelPromptResult> & { messages: Message[] };
type Step = Reply | ((notify: Parameters<ModelAdapter["prompt"]>[1]) => Reply | Promise<Reply>);

/** One reply per model call, in order; every request it was sent is kept. */
function scripted(...steps: Step[]): ModelAdapter & { readonly seen: Message[][] } {
  const seen: Message[][] = [];
  return {
    name: "scripted",
    seen,
    setSystemPrompt() {},
    async prompt({ messages }, notify) {
      seen.push(structuredClone(messages));
      const step = steps.shift();
      if (!step) throw new Error("The model was called more times than scripted.");
      const reply = typeof step === "function" ? await step(notify) : step;
      return { tokens_in: 1, tokens_out: 1, ...reply };
    },
  };
}

const say = (text: string, stop_reason?: string): Reply => ({ messages: [{ sender: "agent", text }], ...(stop_reason ? { stop_reason } : {}) });

function make(model: ModelAdapter, options: { maxContinuations?: number } = {}) {
  const store = new MemoryStore(`incomplete-${Math.random()}`);
  const glove = new Glove({ model, store, displayManager: new DisplayManager(), systemPrompt: "Help.", compaction_config: { compaction_instructions: "Summarize" }, ...options });
  const events: Array<{ type: SubscriberEvent["type"]; data: any }> = [];
  glove.addSubscriber({ async record(type, data) { events.push({ type, data }); } });
  return { glove, store, events };
}

const notes = (messages: ReadonlyArray<Message>) => messages.filter((m) => m.framework_context === "event" && m.text.includes('source="glove"'));

test("output-limit stop reasons are recognised for every provider's spelling", () => {
  for (const reason of ["length", "max_tokens", "MAX_TOKENS", "max_output_tokens"]) assert.equal(isOutputLimitStop(reason), true, reason);
  for (const reason of [undefined, "", "stop", "end_turn", "tool_calls", "tool_use", "STOP", "content_filter", "model_context_window_exceeded"]) assert.equal(isOutputLimitStop(reason), false, String(reason));
});

test("a reply cut off at the output limit is sent back and the turn continues", async () => {
  const model = scripted(say("The first half", "length"), say(" and the second half.", "stop"));
  const { glove, store, events } = make(model);
  const agent = glove.build();
  const result = await agent.processRequest("Write it all") as ModelPromptResult;

  assert.equal(model.seen.length, 2, "the model is asked again");
  const second = model.seen[1];
  assert.equal(second.at(-2)?.sender, "agent");
  assert.equal(second.at(-2)?.text, "The first half", "the cut-off part stays in the conversation");
  const note = second.at(-1)!;
  assert.equal(note.sender, "user");
  assert.equal(note.framework_context, "event", "the note is framework input, not the person's words");
  assert.match(note.text, /^<events note=/);
  assert.match(note.text, /kind="output_limit"/);
  assert.match(note.text, /output token limit/);
  assert.match(note.text, /Continue/);
  assert.match(note.text, /files/);

  // History keeps each part; the turn's result is the whole reply.
  const history = await store.getMessages();
  assert.deepEqual(history.map((m) => m.sender), ["user", "agent", "user", "agent"]);
  assert.equal(notes(history).length, 1);
  assert.equal(result.messages.at(-1)?.text, "The first half and the second half.");

  const incomplete = events.filter((e) => e.type === "model_response_incomplete");
  assert.equal(incomplete.length, 1);
  assert.equal(incomplete[0].data.reason, "output_limit");
  assert.equal(incomplete[0].data.continued, true);
  assert.ok(incomplete[0].data.request_id);
});

test("the stop reason an adapter only reports on its model_response_complete event counts too", async () => {
  const model = scripted(
    async (notify) => {
      await notify("model_response_complete", { text: "Cut", stop_reason: "max_tokens" });
      return { messages: [{ sender: "agent", text: "Cut" }] };
    },
    say(" short."),
  );
  const { glove } = make(model);
  await glove.build().processRequest("Go");
  assert.equal(model.seen.length, 2);
});

test("an adapter's output_limit_reached flag wins over its stop reason", async () => {
  const model = scripted({ messages: [{ sender: "agent", text: "Cut" }], stop_reason: "incomplete", output_limit_reached: true }, say(" done."));
  const { glove } = make(model);
  await glove.build().processRequest("Go");
  assert.equal(model.seen.length, 2);
});

test("a request sends the model back at most twice, then ends the turn with what it has", async () => {
  const model = scripted(say("one", "length"), say("two", "length"), say("three", "length"));
  const { glove, store, events } = make(model);
  const result = await glove.build().processRequest("Go") as ModelPromptResult;

  assert.equal(model.seen.length, 3, "two continuations, then the turn ends");
  assert.equal(notes(await store.getMessages()).length, 2);
  assert.equal(result.messages.at(-1)?.text, "onetwothree");
  assert.deepEqual(events.filter((e) => e.type === "model_response_incomplete").map((e) => e.data.continued), [true, true, false]);

  // The budget is per request: the next request gets its own.
  const next = scripted(say("four", "length"), say("five"));
  glove.setModel(next);
  await glove.processRequest("Again");
  assert.equal(next.seen.length, 2);
});

test("maxContinuations: 0 ends the turn on an incomplete reply as before", async () => {
  const model = scripted(say("Cut", "length"));
  const { glove, store } = make(model, { maxContinuations: 0 });
  await glove.build().processRequest("Go");
  assert.equal(model.seen.length, 1);
  assert.equal(notes(await store.getMessages()).length, 0);
});

test("an empty reply is sent back without saving the empty message", async () => {
  const model = scripted(say(""), { messages: [] }, say("Hello!"));
  const { glove, store, events } = make(model);
  const result = await glove.build().processRequest("Hi") as ModelPromptResult;

  assert.equal(model.seen.length, 3);
  const history = await store.getMessages();
  assert.ok(!history.some((m) => m.sender === "agent" && !m.text.trim()), "no blank assistant message reaches history (Anthropic and Bedrock reject one)");
  const saved = notes(history);
  assert.equal(saved.length, 2);
  assert.match(saved[0].text, /kind="empty_reply"/);
  assert.match(saved[0].text, /empty/);
  assert.equal(result.messages.at(-1)?.text, "Hello!");
  assert.deepEqual(events.filter((e) => e.type === "model_response_incomplete").map((e) => e.data.reason), ["empty", "empty"]);
});

test("a reply cut off before any text is written is not saved, and the note says so", async () => {
  const model = scripted({ messages: [{ sender: "agent", text: "", reasoning_content: "thinking..." }], stop_reason: "length" }, say("Answer."));
  const { glove, store } = make(model);
  await glove.build().processRequest("Hi");
  const second = model.seen[1];
  assert.equal(second.at(-1)?.framework_context, "event");
  assert.match(second.at(-1)!.text, /kind="output_limit"/);
  assert.match(second.at(-1)!.text, /before any of its text/);
  assert.ok(!(await store.getMessages()).some((m) => m.sender === "agent" && !m.text.trim()));
});

test("a reply that ends normally is untouched", async () => {
  const model = scripted(say("Done.", "end_turn"));
  const { glove, store, events } = make(model);
  const result = await glove.build().processRequest("Hi") as ModelPromptResult;
  assert.equal(model.seen.length, 1);
  assert.deepEqual((await store.getMessages()).map((m) => m.sender), ["user", "agent"]);
  assert.equal(result.messages[0].text, "Done.");
  assert.ok(!events.some((e) => e.type === "model_response_incomplete"));
});

test("a tool call cut off at the output limit does not run; the model is told why and the turn goes on", async () => {
  const ran: unknown[] = [];
  const model = scripted(
    {
      messages: [{ sender: "agent", text: "Writing both files.", tool_calls: [
        { id: "c1", tool_name: "write_file", input_args: { path: "a.txt", content: "short" } },
        { id: "c2", tool_name: "write_file", input_args: '{"path":"b.txt","content":"a very long' },
      ] }],
      stop_reason: "length",
    },
    say("Wrote a.txt; b.txt next, in parts."),
  );
  const { glove, store, events } = make(model);
  glove.fold({
    name: "write_file",
    description: "Write a file",
    inputSchema: z.object({ path: z.string(), content: z.string() }),
    do: async (input) => { ran.push(input); return { status: "success", data: "written" }; },
  });
  await glove.build().processRequest("Write a and b");

  assert.deepEqual(ran, [{ path: "a.txt", content: "short" }], "only the complete call runs");
  const history = await store.getMessages();
  const results = history.find((m) => m.tool_results?.length)!.tool_results!;
  assert.equal(results.length, 2);
  const cut = results.find((r) => r.call_id === "c2")!;
  assert.equal(cut.result.status, "error");
  assert.match(cut.result.message ?? "", /cut off at the output token limit/);
  assert.match(cut.result.message ?? "", /smaller parts|parts/);
  const call = history.find((m) => m.tool_calls?.length)!.tool_calls!.find((c) => c.id === "c2")!;
  assert.deepEqual(call.input_args, {}, "incomplete JSON is not sent back to the provider");
  assert.equal(model.seen.length, 2);

  const result = events.find((e) => e.type === "tool_use_result" && e.data.call_id === "c2");
  assert.ok(result, "subscribers get the cut-off call's result");
  assert.equal(result!.data.uid, call.uid);
  const incomplete = events.find((e) => e.type === "model_response_incomplete");
  assert.equal(incomplete?.data.reason, "output_limit");
  assert.equal(incomplete?.data.call_uid, call.uid);
});

test("a cut-off tool call whose input parsed is still not run (partial JSON can parse)", async () => {
  const ran: unknown[] = [];
  const model = scripted(
    { messages: [{ sender: "agent", text: "", tool_calls: [{ id: "c1", tool_name: "write_file", input_args: { path: "a.txt", content: "trunc" } }] }], stop_reason: "max_tokens" },
    say("Ok."),
  );
  const { glove, store } = make(model);
  glove.fold({ name: "write_file", description: "Write", inputSchema: z.object({ path: z.string(), content: z.string() }), do: async (input) => { ran.push(input); return { status: "success", data: "ok" }; } });
  await glove.build().processRequest("Write");
  assert.deepEqual(ran, []);
  const call = (await store.getMessages()).find((m) => m.tool_calls?.length)!.tool_calls![0];
  assert.deepEqual(call.input_args, { path: "a.txt", content: "trunc" }, "an object input is kept as the model sent it");
});
