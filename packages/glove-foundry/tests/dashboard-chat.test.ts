import assert from "node:assert/strict";
import { test } from "node:test";
import { DASHBOARD_CHAT_KIT_SCRIPT } from "../src/dashboard-chat.js";
import { DASHBOARD_TRACE_SCRIPT } from "../src/dashboard-trace.js";
import { requestTracer } from "../src/request-trace.js";
import type { Message } from "glove-core";

interface Entry { kind: string; index: number; message: Message; promptIndex?: number | null; promptText?: string; tools?: number }
interface Run { id: string; createdAt: string; input?: unknown }
const kit = new Function(`${DASHBOARD_TRACE_SCRIPT}; ${DASHBOARD_CHAT_KIT_SCRIPT}; return { chatTimeline, chatReplyRunOrder, traceReplyRequest, chatUnwrapJson, buildRunTrace };`)() as {
  chatTimeline(messages: Message[]): Entry[];
  chatReplyRunOrder(runs: Run[], entry: Entry, timeline: Entry[]): Run[];
  traceReplyRequest(trace: unknown, text: string): { key: string; index: number } | null;
  chatUnwrapJson(value: unknown): unknown;
  buildRunTrace(events: unknown[], run?: unknown): unknown;
};

const history: Message[] = [
  { sender: "user", text: "Book dinner for two" },
  { sender: "agent", text: "", tool_calls: [{ id: "c1", tool_name: "search", input_args: { q: "dinner" } }] },
  { sender: "user", text: "tool results", tool_results: [{ call_id: "c1", tool_name: "search", result: { status: "success", data: ["Verde"] } }] },
  { sender: "agent", text: "Booking Verde.", tool_calls: [{ id: "c2", tool_name: "book", input_args: { place: "Verde" } }] },
  { sender: "user", text: "tool results", tool_results: [{ call_id: "c2", tool_name: "book", result: { status: "success", data: "ok" } }] },
  { sender: "agent", text: "Booked Verde for 8pm." },
  { sender: "user", text: "Memory: vegetarian", framework_context: "runtime" },
  { sender: "user", text: "Summary of earlier turns", is_compaction: true },
  { sender: "user", text: "Thanks!" },
  { sender: "agent", text: "Enjoy." },
];

test("the messenger shows only what a person and the agent sent each other", () => {
  const timeline = kit.chatTimeline(history);
  assert.deepEqual(timeline.map(entry => `${entry.kind}:${entry.message.text}`), [
    "human:Book dinner for two", "reply:Booking Verde.", "reply:Booked Verde for 8pm.", "human:Thanks!", "reply:Enjoy.",
  ]);
  const [, booking, booked, , enjoy] = timeline;
  // Each reply counts the tool calls made since the last thing sent, and knows what it answers.
  assert.equal(booking!.tools, 2);
  assert.equal(booked!.tools, 0);
  assert.equal(booked!.promptText, "Book dinner for two");
  assert.equal(enjoy!.promptIndex, 8);
});

test("a reply's likeliest run is the one its person's message started, the n-th time it was sent", () => {
  const messages: Message[] = [
    { sender: "user", text: "status?" }, { sender: "agent", text: "All green." },
    { sender: "user", text: "status?" }, { sender: "agent", text: "One failing check." },
  ];
  const timeline = kit.chatTimeline(messages);
  const runs: Run[] = [
    { id: "r1", createdAt: "2026-12-01T10:00:00Z", input: { message: "status?" } },
    { id: "r2", createdAt: "2026-12-01T10:05:00Z", input: { message: [{ type: "text", text: "something else" }] } },
    { id: "r3", createdAt: "2026-12-01T10:10:00Z", input: { message: [{ type: "text", text: "status?" }] } },
  ];
  assert.equal(kit.chatReplyRunOrder(runs, timeline[1]!, timeline)[0]!.id, "r1");
  assert.equal(kit.chatReplyRunOrder(runs, timeline[3]!, timeline)[0]!.id, "r3");
  // Every run stays a candidate, so the trace can confirm a different one.
  assert.equal(kit.chatReplyRunOrder(runs, timeline[3]!, timeline).length, 3);
});

test("the request whose response is the reply's text is the one marked as the reply", () => {
  const tracer = requestTracer();
  let sequence = 0; let clock = Date.parse("2026-12-01T10:00:00Z");
  const events: unknown[] = [];
  const push = (type: string, data: unknown) => { clock += 100; events.push({ id: `e${++sequence}`, sequence, timestamp: new Date(clock).toISOString(), type, runId: "r1", data }); };
  const user: Message = { sender: "user", text: "Book dinner" };
  const call: Message = { sender: "agent", text: "", tool_calls: [{ id: "c1", tool_name: "search", input_args: {} }] };
  push("agent.model_request", tracer.request({ request_id: "q1", model: "m", purpose: "turn", system_prompt: "S", messages: [user], tools: [] }));
  push("agent.model_request_end", tracer.end({ request_id: "q1", model: "m", duration_ms: 50, status: "success", messages: [call] }));
  push("agent.tool_use_result", { id: "c1", name: "search", result: { status: "success", data: [] } });
  push("agent.model_request", tracer.request({ request_id: "q2", model: "m", purpose: "turn", system_prompt: "S", messages: [user, call], tools: [] }));
  push("agent.model_request_end", tracer.end({ request_id: "q2", model: "m", duration_ms: 50, status: "success", messages: [{ sender: "agent", text: "Booked  Verde.\n" }] }));
  const trace = kit.buildRunTrace(events, { status: "completed", createdAt: "2026-12-01T10:00:00Z" });
  assert.equal(kit.traceReplyRequest(trace, "Booked Verde.")?.key, "m:q2");
  assert.equal(kit.traceReplyRequest(trace, "Something else entirely"), null);
});

test("JSON a tool returned inside a string opens up as JSON", () => {
  assert.deepEqual(kit.chatUnwrapJson({ data: "{\"rows\":[1,2]}", note: "{not json", n: 1 }), { data: { rows: [1, 2] }, note: "{not json", n: 1 });
});
