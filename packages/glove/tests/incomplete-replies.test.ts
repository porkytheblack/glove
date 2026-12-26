import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import {
  DisplayManager,
  Glove,
  MemoryStore,
  formatAnthropicMessages,
  formatBedrockMessages,
  isDeclinedStop,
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

/** What Anthropic and Bedrock reject in a later request. */
const blank = (messages: ReadonlyArray<Message>) => messages.filter((m) => m.sender === "agent" && !m.text.trim() && !m.tool_calls?.length);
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

test("a blank reply is not saved when the turn ends with it", async () => {
  for (const [replies, options] of [[3, {}], [1, { maxContinuations: 0 }]] as const) {
    const model = scripted(...Array.from({ length: replies }, () => say("", "end_turn")), say("Hello!"));
    const { glove, store, events } = make(model, options);
    const agent = glove.build();
    const result = await agent.processRequest("Hi") as ModelPromptResult;

    assert.equal(model.seen.length, replies, "the turn ends with the blank reply");
    assert.equal(result.messages.at(-1)?.text, "");
    assert.deepEqual(events.filter((e) => e.type === "model_response_incomplete").at(-1)?.data.continued, false);
    assert.deepEqual(blank(await store.getMessages()), []);

    await agent.processRequest("Are you there?");
    assert.deepEqual(blank(model.seen.at(-1)!), [], "the next request holds no blank message either");
  }
});

test("declined stop reasons are recognised for every provider's spelling", () => {
  for (const reason of ["refusal", "content_filter", "content_filtered", "guardrail_intervened", "sensitive", "CONTENT_FILTER"]) assert.equal(isDeclinedStop(reason), true, reason);
  for (const reason of [undefined, null, "", "stop", "end_turn", "tool_calls", "tool_use", "length", "max_tokens"]) assert.equal(isDeclinedStop(reason), false, String(reason));
});

test("a declined reply ends the turn at once: the same is not asked again", async () => {
  for (const reason of ["refusal", "content_filter", "content_filtered", "sensitive"]) {
    const model = scripted({ messages: [{ sender: "agent", text: "" }], stop_reason: reason }, say("Paris."));
    const { glove, store, events } = make(model);
    const agent = glove.build();
    const result = await agent.processRequest("Something the model won't answer") as ModelPromptResult;

    assert.equal(model.seen.length, 1, "one request, no more");
    assert.equal(result.stop_reason, reason);
    assert.equal(result.messages.at(-1)?.text, "");
    const incomplete = events.filter((e) => e.type === "model_response_incomplete");
    assert.equal(incomplete.length, 1);
    const { request_id, ...rest } = incomplete[0].data;
    assert.ok(request_id);
    assert.deepEqual(rest, { reason: "declined", continued: false, stop_reason: reason });
    assert.deepEqual((await store.getMessages()).map((m) => m.sender), ["user"], "no blank message, and no note to the model");

    // The conversation goes on.
    const next = await agent.processRequest("The capital of France?") as ModelPromptResult;
    assert.equal(next.messages.at(-1)?.text, "Paris.");
    assert.deepEqual(model.seen[1].map((m) => m.text), ["Something the model won't answer", "The capital of France?"]);
  }
});

test("a reply declined partway keeps nothing, and its tool calls never run", async () => {
  const ran: unknown[] = [];
  const model = scripted(
    async (notify) => {
      await notify("text_delta", { text: "First, " });
      await notify("tool_use", { id: "c1", name: "send", input: { to: "a" } });
      // Anthropic can refuse after a complete tool call; the stop reason is all that says so.
      const message: Message = { sender: "agent", text: "First, ", tool_calls: [{ id: "c1", tool_name: "send", input_args: { to: "a" } }] };
      await notify("model_response_complete", { text: message.text, tool_calls: message.tool_calls, stop_reason: "refusal" });
      return { messages: [message] };
    },
  );
  const { glove, store, events } = make(model);
  glove.fold({ name: "send", description: "Send", inputSchema: z.object({ to: z.string() }), do: async (input) => { ran.push(input); return { status: "success", data: "sent" }; } });
  const agent = glove.build();
  const result = await agent.processRequest("Send it") as ModelPromptResult;

  assert.deepEqual(ran, []);
  assert.equal(model.seen.length, 1);
  assert.deepEqual(result.messages, [{ sender: "agent", text: "" }], "neither the text nor the call");
  assert.deepEqual((await store.getMessages()).map((m) => m.text), ["Send it"]);
  assert.equal(await agent.resumeToolCalls(), undefined, "nothing is left that a resume could run");
  assert.deepEqual(ran, []);

  // A UI that showed the call as running learns that it never will.
  const announced = events.find((e) => e.type === "tool_use")!;
  const settled = events.filter((e) => e.type === "tool_use_result");
  assert.equal(settled.length, 1);
  assert.equal(settled[0].data.uid, announced.data.uid);
  assert.equal(settled[0].data.result.status, "error");
  assert.match(settled[0].data.result.message, /did not run/);
  assert.ok(!events.some((e) => e.type === "tool_use_start"));
});

test("a reply declined after a tool step leaves a conversation that can go on", async () => {
  const model = scripted(
    { messages: [{ sender: "agent", text: "", tool_calls: [{ id: "c1", tool_name: "look", input_args: {} }] }], stop_reason: "tool_use" },
    { messages: [], stop_reason: "refusal" },
    say("Hello."),
  );
  const { glove, store } = make(model);
  glove.fold({ name: "look", description: "Look", inputSchema: z.object({}), do: async () => ({ status: "success", data: "found" }) });
  const agent = glove.build();
  await agent.processRequest("Look it up");
  assert.deepEqual((await store.getMessages()).map((m) => m.sender), ["user", "agent", "user"]);

  await agent.processRequest("Never mind. Hi!");
  const sent = formatAnthropicMessages(model.seen[2]);
  assert.deepEqual(sent.map((m) => m.role), ["user", "assistant", "user"]);
  assert.deepEqual((sent[2].content as Array<{ type: string }>).map((block) => block.type), ["tool_result", "text"], "the call has its result, then the new message");
});

test("a guardrail's own message is the reply; the calls beside it don't run", async () => {
  const model = scripted({
    messages: [{ sender: "agent", text: "I can't help with that here.", tool_calls: [{ id: "c1", tool_name: "send", input_args: {} }] }],
    stop_reason: "guardrail_intervened",
  });
  const { glove, store, events } = make(model);
  glove.fold({ name: "send", description: "Send", inputSchema: z.object({}), do: async () => { throw new Error("must not run"); } });
  const result = await glove.build().processRequest("Send it") as ModelPromptResult;
  assert.equal(result.messages.at(-1)?.text, "I can't help with that here.");
  const history = await store.getMessages();
  assert.deepEqual(history.map((m) => m.text), ["Send it", "I can't help with that here."]);
  assert.ok(!history.some((m) => m.tool_calls));
  assert.equal(events.find((e) => e.type === "model_response_incomplete")?.data.stop_reason, "guardrail_intervened");
});

test("a continuation that is declined returns the part that was already written", async () => {
  const model = scripted(say("The first half", "length"), { messages: [], stop_reason: "refusal" });
  const { glove, store, events } = make(model);
  const result = await glove.build().processRequest("Write it all") as ModelPromptResult;
  assert.equal(model.seen.length, 2);
  assert.equal(result.messages.at(-1)?.text, "The first half");
  assert.deepEqual(blank(await store.getMessages()), []);
  assert.deepEqual(events.filter((e) => e.type === "model_response_incomplete").map((e) => e.data.reason), ["output_limit", "declined"]);
});

test("the parent of a declined subagent is told so, not handed an empty answer", async () => {
  const model = scripted(
    { messages: [{ sender: "agent", text: "", tool_calls: [{ id: "c1", tool_name: "glove_invoke_subagent", input_args: { name: "helper", prompt: "Do it" } }] }] },
    { messages: [], stop_reason: "refusal" },
    say("It declined."),
  );
  const { glove, store } = make(model);
  glove.defineSubAgent({ name: "helper", description: "Helps", factory: () => make(model).glove.build() });
  await glove.build().processRequest("Ask the helper");
  assert.equal(model.seen.length, 3, "the subagent's model is asked once");
  const [answer] = (await store.getMessages()).flatMap((m) => m.tool_results ?? []);
  assert.equal(answer.result.status, "error");
  assert.match(answer.result.message ?? "", /declined the request \(refusal\)/);
});

test("conversations saved with a blank reply can go on: Anthropic and Bedrock never see it", () => {
  const saved: Message[] = [
    { sender: "user", text: "Hi" },
    { sender: "agent", text: "" },
    { sender: "user", text: "Look it up" },
    { sender: "agent", text: "\n\n", tool_calls: [{ id: "c1", tool_name: "look", input_args: {} }] },
    { sender: "user", text: "tool results", tool_results: [{ tool_name: "look", call_id: "c1", result: { status: "success", data: "found" } }] },
  ];
  const anthropic = formatAnthropicMessages(saved);
  assert.deepEqual(anthropic.map((m) => m.role), ["user", "assistant", "user"]);
  assert.deepEqual((anthropic[1].content as Array<{ type: string }>).map((block) => block.type), ["tool_use"], "no text block with only whitespace");
  const bedrock = formatBedrockMessages(saved);
  assert.deepEqual(bedrock.map((m) => m.role), ["user", "assistant", "user"]);
  assert.deepEqual(bedrock[1].content?.map((block) => Object.keys(block)[0]), ["toolUse"]);
});
