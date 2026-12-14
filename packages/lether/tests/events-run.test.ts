import assert from "node:assert/strict";
import test from "node:test";
import { decodeEvent, encodeEvent, EventDecodeError, initialView, reduceAll, type LetherEvent } from "../src/events/index.js";
import { ScriptedModel, type Step } from "./helpers.js";
import { ofType, rig, roundTrip, StreamingModel, subsequence } from "./events-helpers.js";

const fixAndVerify: Step[] = [
  { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum" }, { op: "start", id: "T1" }] } },
  { call: "read", input: { path: "src/sum.js" } },
  { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
  { say: "Fixed sum. All tests pass." },
  // Sent back by the gate: verify, then complete.
  { call: "verify", input: {} },
  { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
  { say: "Fixed sum in src/sum.js:2; the test passes." },
];

test("events: a full run streams its events in order, they survive the wire, and the reduced view matches what Lether reports", async (t) => {
  const model = new StreamingModel({ root: fixAndVerify });
  const { agent, events, seen } = rig(model);
  t.after(() => agent.dispose());
  const result = await agent.run("sum(2, 3) returns -1. Fix it.");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 1);
  await agent.dispose();

  const types = seen.map((event) => event.type);
  const order = subsequence(types, [
    "session.started", "thread.spawned", "turn.started",
    "model.request", "tool.requested", "model.usage", "tool.started", "ledger.changed", "tool.decision", "tool.finished",
    "tool.requested", "tool.started", "tool.decision", "tool.finished",
    "tool.requested", "tool.started", "checkpoint.created", "tool.decision", "tool.finished",
    "text.delta", "message", "gate.round",
    "tool.requested", "tool.started", "evidence.recorded", "tool.decision", "tool.finished",
    "ledger.changed", "text.delta", "message", "turn.finished", "notification", "session.disposed",
  ]);
  assert.ok(order.ok, `missing ${order.missing} after position ${order.at} in:\n${types.join("\n")}`);
  assert.equal(seen.at(-1)!.type, "session.disposed");

  // One total order, numbered from 1 with no gap; history holds the same events.
  assert.deepEqual(seen.map((event) => event.seq), seen.map((_, index) => index + 1));
  assert.deepEqual(events.history(), seen);
  assert.ok(seen.every((event) => event.session === agent.session.id));

  // Every event survives the wire unchanged.
  const decoded = roundTrip(seen);
  assert.deepEqual(decoded, seen);
  for (const event of seen) assert.equal(encodeEvent(event).split("\n").length, 2, "one line per event");

  // The view a client rebuilds from the decoded stream agrees with Lether's own records.
  const view = reduceAll(decoded);
  assert.equal(view.status, "ended");
  assert.equal(view.partial, false);
  const root = view.threads[agent.root.id]!;
  const tools = root.transcript.filter((entry) => entry.kind === "tool");
  assert.deepEqual(
    tools.map((entry) => `${entry.tool}:${entry.decision}:${entry.status === "done"}`),
    agent.calls().map((call) => `${call.tool}:${call.decision}:${call.ok}`),
  );
  const usage = agent.usage()[agent.root.id]!;
  assert.deepEqual(view.usage.byThread[agent.root.id], {
    tokensIn: usage.tokens_in, tokensOut: usage.tokens_out, cacheRead: usage.cache_read_input_tokens, cacheCreation: usage.cache_creation_input_tokens,
  });
  assert.equal(view.ledger?.revision, agent.session.ledger.revision);
  assert.deepEqual(view.ledger?.tasks.map((task) => `${task.id}:${task.status}:${task.evidence.join(",")}`), agent.session.ledger.tasks.map((task) => `${task.id}:${task.status}:${task.evidence.join(",")}`));
  const assistant = root.transcript.filter((entry) => entry.kind === "assistant");
  assert.deepEqual(assistant.map((entry) => entry.text), ["Fixed sum. All tests pass.", result.text]);
  assert.ok(assistant.every((entry) => !entry.streaming));
  assert.equal(root.transcript.filter((entry) => entry.kind === "gate").length, 1);
  assert.deepEqual(root.lastTurn, { text: result.text, complete: true, rounds: 1, problems: [], questions: [] });
  assert.equal(view.evidence.length, 1);
  assert.equal(view.evidence[0]!.passed, true);
  assert.equal(view.checkpoints.length, 1);
  assert.deepEqual(view.threads[agent.root.id]!.transcript[0], { kind: "user", source: "user", text: "sum(2, 3) returns -1. Fix it.", seq: ofType(seen, "turn.started")[0]!.seq });
  // The edit's decision came after it ran (the policy's allow is not observable earlier), and before its result.
  const edit = ofType(seen, "tool.finished").find((event) => event.tool === "edit")!;
  const decision = ofType(seen, "tool.decision").find((event) => event.call === edit.call)!;
  assert.equal(decision.decision, "allow");
  assert.ok(decision.seq < edit.seq);

  // The first model request names the tools the thread was offered.
  const first = ofType(seen, "model.request")[0]!;
  assert.ok(first.tools?.includes("edit") && first.tools.includes("verify"));
  assert.equal(first.model, "streaming");
});

test("events: text deltas arrive before the message they belong to and concatenate to it", async (t) => {
  const reply = "A reply long enough to be split into many small chunks, with punctuation: done.";
  const model = new StreamingModel({ root: [{ say: reply }] }, 3);
  const { agent, seen } = rig(model);
  t.after(() => agent.dispose());
  await agent.run("Say something.");
  const messages = ofType(seen, "message");
  assert.equal(messages.length, 1);
  const message = messages[0]!;
  const deltas = ofType(seen, "text.delta").filter((event) => event.request === message.request);
  assert.ok(deltas.length > 5, "streamed in pieces");
  assert.ok(deltas.every((delta) => delta.seq < message.seq));
  assert.equal(deltas.map((delta) => delta.text).join(""), message.text);
  assert.equal(message.text, reply);
  // A model request announced the request id first.
  const request = ofType(seen, "model.request").find((event) => event.request === message.request)!;
  assert.ok(request.seq < deltas[0]!.seq);
});

test("events: a model that does not stream still produces a message and tool requests, from the request's end", async (t) => {
  const model = new ScriptedModel({ root: [{ call: "grep", input: { pattern: "function sum" } }, { say: "It is in src/sum.js." }] });
  const { agent, seen } = rig(model);
  t.after(() => agent.dispose());
  await agent.run("Where is sum?");
  assert.deepEqual(ofType(seen, "message").map((event) => event.text), ["It is in src/sum.js."]);
  assert.equal(ofType(seen, "text.delta").length, 0);
  const requested = ofType(seen, "tool.requested");
  assert.deepEqual(requested.map((event) => event.tool), ["grep"]);
  assert.equal(JSON.parse(requested[0]!.input).pattern, "function sum");
  const finished = ofType(seen, "tool.finished")[0]!;
  assert.equal(finished.call, requested[0]!.call);
  assert.match(finished.preview, /src\/sum\.js:1:export function sum/);
});

test("events: a secret printed by a command never appears in any event", async (t) => {
  const key = "AKIAIOSFODNN7EXAMPLE";
  const secret = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
  const model = new StreamingModel({
    root: [
      { call: "shell", input: { command: "cat creds.txt" } },
      // The model repeats it; the chunks split the key across deltas.
      { say: `The file holds ${key} and aws_secret_access_key = ${secret} for the deploy user.` },
    ],
  }, 4);
  const { agent, events, seen } = rig(model, {
    files: { "creds.txt": `[default]\naws_access_key_id = ${key}\naws_secret_access_key = ${secret}\n` },
    lether: { rules: { allow: ["shell(cat creds.txt)"] } },
  });
  t.after(() => agent.dispose());
  const result = await agent.run("What is in creds.txt?");
  assert.match(result.text, /AKIAIOSFODNN7EXAMPLE/, "Lether itself does not redact what the model reads or says (no redact option)");
  const wire = seen.map(encodeEvent).join("");
  assert.ok(!wire.includes(key), "the access key id is redacted");
  assert.ok(!wire.includes(secret), "the secret access key is redacted");
  assert.ok(!wire.includes("IOSFODNN7"), "no fragment of the key either");
  assert.match(wire, /\[REDACTED:aws-access-key-id\]/);
  const message = ofType(seen, "message")[0]!;
  assert.equal(ofType(seen, "text.delta").filter((delta) => delta.request === message.request).map((delta) => delta.text).join(""), message.text);
  assert.equal(events.history().length, seen.length);
});

test("events: a slow stream consumer does not slow the run and is told what it missed; a throwing listener breaks nothing", async (t) => {
  const model = new StreamingModel({ root: fixAndVerify });
  const { agent, events, seen } = rig(model, { events: { streamBuffer: 8 } });
  t.after(() => agent.dispose());
  events.on(() => { throw new Error("listener failure"); });
  events.on(async () => { throw new Error("async listener failure"); });
  // A consumer that takes 200 ms per event.
  const received: LetherEvent[] = [];
  const consumer = (async () => {
    for await (const event of events.stream()) {
      received.push(event);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  })();
  const started = Date.now();
  const result = await agent.run("sum(2, 3) returns -1. Fix it.");
  const elapsed = Date.now() - started;
  assert.equal(result.complete, true);
  assert.ok(seen.length > 40, `${seen.length} events`);
  // Waiting on the consumer would have taken at least 200 ms per event.
  assert.ok(elapsed < seen.length * 200 / 2, `the run took ${elapsed} ms for ${seen.length} events`);
  await agent.dispose();
  await consumer;
  const dropped = ofType(received, "dropped");
  assert.ok(dropped.length >= 1, "the consumer was told events were dropped");
  assert.ok(dropped.reduce((sum, event) => sum + event.count, 0) > 0);
  // What it did get is still in order, and the stream ended with the session.
  const seqs = received.map((event) => event.seq);
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b));
  assert.equal(received.at(-1)!.type, "session.disposed");
  assert.equal(received.length + dropped.reduce((sum, event) => sum + event.count, 0) - dropped.length, seen.length, "every event was either received or counted as dropped");
});

test("events: the reducer rebuilds a usable view from a stream joined mid-session, deterministically", async (t) => {
  const model = new StreamingModel({ root: fixAndVerify });
  const { agent, seen } = rig(model, { events: { historySize: 10_000 } });
  t.after(() => agent.dispose());
  await agent.run("sum(2, 3) returns -1. Fix it.");
  const full = reduceAll(seen);
  // Join in the middle of a tool call, after a gap the hub reported.
  const middle = seen.findIndex((event) => event.type === "tool.finished" && event.tool === "edit");
  const marker: LetherEvent = { v: 1, type: "dropped", seq: seen[middle - 1]!.seq, at: seen[middle]!.at, session: seen[0]!.session, from: 1, to: seen[middle - 1]!.seq, count: middle };
  const tail = roundTrip([marker, ...seen.slice(middle)]);
  const late = reduceAll(tail);
  assert.equal(late.partial, true);
  assert.equal(late.dropped, middle);
  assert.equal(late.lastSeq, full.lastSeq);
  // The ledger is sent whole, so it is right from the next change on.
  assert.deepEqual(late.ledger, full.ledger);
  const lateRoot = late.threads[agent.root.id]!;
  assert.ok(lateRoot.transcript.some((entry) => entry.kind === "tool" && entry.tool === "edit" && entry.status === "done"), "the edit's result made an entry of its own");
  assert.equal(lateRoot.lastTurn?.complete, true);
  assert.equal(late.status, "idle");
  // Starting with no marker at all is also fine.
  assert.doesNotThrow(() => reduceAll(seen.slice(middle + 3)));
  // Deterministic, and replaying an overlap changes nothing.
  assert.deepEqual(reduceAll(seen), full);
  assert.deepEqual(reduceAll([...seen.slice(0, 40), ...seen.slice(20)]), full);
  // The reducer leaves its input alone.
  const before = JSON.stringify(full);
  reduceAll(seen.slice(-5), full);
  assert.equal(JSON.stringify(full), before);
  assert.deepEqual(initialView().threads, {});
});

test("events: decodeEvent refuses an unknown version or type, tolerates extra fields, and checks bounds", () => {
  const good = { v: 1, type: "location.changed", seq: 3, at: new Date(0).toISOString(), session: "s", thread: "th_1", cwd: "src" };
  assert.deepEqual(decodeEvent(JSON.stringify({ ...good, extra: "ignored" })), good);
  assert.throws(() => decodeEvent(JSON.stringify({ ...good, v: 2 })), (error: unknown) => error instanceof EventDecodeError && /Unsupported event schema version 2/.test(error.message));
  assert.throws(() => decodeEvent(JSON.stringify({ ...good, type: "location.moved" })), /Unknown event type "location.moved"/);
  assert.throws(() => decodeEvent(JSON.stringify({ ...good, cwd: "x".repeat(501) })), /Invalid location.changed event: cwd/);
  assert.throws(() => decodeEvent(JSON.stringify({ ...good, seq: -1 })), /seq/);
  assert.throws(() => decodeEvent("{not json"), /Not a JSON line/);
  assert.throws(() => decodeEvent("[]"), /must be a JSON object/);
});
