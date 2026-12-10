import assert from "node:assert/strict";
import test from "node:test";
import { reduceAll, type LetherEvent } from "../src/events/index.js";
import { ScriptedModel } from "./helpers.js";
import { FIXED_PROJECT, ofType, rig, roundTrip, until } from "./events-helpers.js";

function strictlyIncreasing(events: ReadonlyArray<LetherEvent>): void {
  for (let i = 1; i < events.length; i++) assert.ok(events[i]!.seq > events[i - 1]!.seq, `seq ${events[i]!.seq} after ${events[i - 1]!.seq}`);
}

test("events: a background worktree child's spawn, message, report and integration appear under the right thread ids", async (t) => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "writer", background: true, isolation: "worktree", goal: "Change three to THREE in notes.txt." }] } },
      { call: "agent", input: { wait: ["th_2"], timeoutSeconds: 60 } },
      { call: "integrate", input: { thread: "th_2" } },
      { call: "verify", input: {} },
      { say: "writer's change is in." },
    ],
    th_2: [
      { call: "read", input: { path: "notes.txt" } },
      { call: "edit", input: { path: "notes.txt", old: "three", new: "THREE" } },
      { call: "message", input: { to: "parent", body: "Edited notes.txt; finishing." } },
      { say: "Changed notes.txt line 3." },
    ],
  });
  const { agent, seen } = rig(model, { files: FIXED_PROJECT });
  t.after(() => agent.dispose());
  const result = await agent.run("Have a writer change notes.txt in the background.");
  assert.equal(result.text, "writer's change is in.");
  await agent.dispose();

  strictlyIncreasing(seen);
  const decoded = roundTrip(seen);
  assert.deepEqual(decoded, seen);

  const spawned = ofType(seen, "thread.spawned");
  assert.deepEqual(spawned.map((event) => `${event.thread}<${event.parent ?? "-"}:${event.isolation}:${event.background}`), ["th_1<-:shared:false", "th_2<th_1:worktree:true"]);
  const opened = ofType(seen, "worktree.opened")[0]!;
  assert.equal(opened.thread, "th_2");
  assert.ok(opened.seq > spawned[1]!.seq);
  const childTurn = ofType(seen, "turn.started").find((event) => event.thread === "th_2")!;
  assert.equal(childTurn.source, "brief");
  assert.equal(childTurn.parent, "th_1");
  assert.equal(childTurn.request, "Change three to THREE in notes.txt.");

  const messages = ofType(seen, "thread.message");
  assert.deepEqual(messages.map((event) => `${event.id}:${event.from}>${event.to}:${event.kind}`), ["m_1:th_1>th_2:brief", "m_2:th_2>th_1:note"]);
  assert.equal(messages[1]!.body, "Edited notes.txt; finishing.");

  // The child's own tool calls carry its id; its edit was checkpointed in its worktree.
  assert.ok(ofType(seen, "tool.finished").some((event) => event.thread === "th_2" && event.tool === "edit" && event.ok));
  assert.ok(ofType(seen, "checkpoint.created").some((event) => event.thread === "th_2"));

  const report = ofType(seen, "thread.report")[0]!;
  assert.equal(report.thread, "th_1", "the report reached the parent");
  assert.equal(report.from, "th_2");
  assert.equal(report.status, "done");
  assert.equal(report.body, "Changed notes.txt line 3.");

  const integrated = ofType(seen, "worktree.integrated")[0]!;
  assert.equal(integrated.thread, "th_2");
  assert.deepEqual(integrated.files, ["notes.txt"]);
  const statuses = ofType(seen, "thread.status").filter((event) => event.thread === "th_2").map((event) => event.status);
  assert.deepEqual(statuses, ["running", "done"]);
  const done = ofType(seen, "thread.status").find((event) => event.thread === "th_2" && event.status === "done")!;
  assert.ok(done.tokens > 0);
  assert.ok(done.elapsedMs !== undefined);

  const view = reduceAll(decoded);
  assert.deepEqual(view.threads.th_1!.children, ["th_2"]);
  assert.equal(view.threads.th_2!.status, "done");
  assert.equal(view.threads.th_2!.worktree?.state, "integrated");
  assert.ok(view.threads.th_2!.transcript.some((entry) => entry.kind === "user" && entry.source === "brief"));
  assert.ok(view.threads.th_1!.transcript.some((entry) => entry.kind === "report" && entry.from === "th_2"));
  assert.equal(view.messages.length, 2);
  // Usage per thread matches Lether's accounting for each thread.
  for (const [thread, usage] of Object.entries(agent.usage())) {
    assert.equal(view.usage.byThread[thread]?.tokensIn, usage.tokens_in, thread);
    assert.equal(view.usage.byThread[thread]?.tokensOut, usage.tokens_out, thread);
  }
});

test("events: a background report that arrives as an event during the parent's turn is a thread.report", async (t) => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", name: "scout", background: true, goal: "Find where sum is defined." }] } },
      { call: "shell", input: { command: "sleep 1.5" } },
      { say: "The scout found it." },
    ],
    th_2: [{ call: "grep", input: { pattern: "function sum" } }, { say: "sum is in src/sum.js:1" }],
  });
  const { agent, seen } = rig(model);
  t.after(() => agent.dispose());
  await agent.run("Where is sum? Keep working meanwhile.");
  const reports = ofType(seen, "thread.report");
  assert.equal(reports.length, 1);
  assert.equal(reports[0]!.thread, "th_1");
  assert.equal(reports[0]!.from, "th_2");
  assert.match(reports[0]!.body, /^sum is in src\/sum\.js:1/);
  strictlyIncreasing(seen);
  // Events of the two threads interleave, in one order.
  const threads = seen.flatMap((event) => ("thread" in event && event.thread ? [event.thread] : []));
  const firstChild = threads.indexOf("th_2");
  assert.ok(firstChild > 0 && threads.slice(firstChild).includes("th_1"));
});

test("events: a child waiting on approval at dispose is answered once the surface cancels, and dispose is prompt", async (t) => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "slow", background: true, detach: true, isolation: "worktree", tools: ["shell"], goal: "Run printf hi." }] } },
      { say: "Started it." },
    ],
    th_2: [{ call: "shell", input: { command: "printf hi" } }, { say: "done" }],
  });
  const { agent, interactions, seen } = rig(model, { lether: { mode: "default" } });
  t.after(() => agent.dispose());
  await agent.run("Start slow.");
  await until(() => interactions.pending().length === 1, 20_000, "the child's approval");
  const started = Date.now();
  // Without this, dispose waits its 2 s grace for the stuck child (on unref'd timers, so with nothing else keeping the
  // process alive the dispose promise is simply left pending). The broker cannot see dispose start, so the surface cancels first.
  interactions.cancelAll("The session is ending.");
  await agent.dispose();
  assert.ok(Date.now() - started < 1500, `dispose took ${Date.now() - started} ms`);
  assert.equal(ofType(seen, "approval.resolved")[0]!.by, "cancelled");
  assert.equal(seen.at(-1)!.type, "session.disposed");
});
