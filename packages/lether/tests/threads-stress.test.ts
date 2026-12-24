import assert from "node:assert/strict";
import test from "node:test";
import { ScriptedModel, type Step, type View } from "./helpers.js";
import { PROJECT, lether, project, read, results, retrying, seenRevision } from "./threads-helpers.js";

const WRITERS = [2, 3, 4, 5];
const EDITS = 6;

/**
 * One worktree writer: adds and starts its own task, counts its file up six
 * times, verifies, notes and completes, retrying any ledger call another
 * thread made stale. Records the order of its steps in `order`.
 */
function writer(n: number, order: string[]): Step[] {
  const file = `file_${n}.txt`;
  const tasks = (ops: (ids: string[]) => unknown[]) => (view: View, ids: string[]): Step => ({ call: "tasks", input: { revision: seenRevision(view), ops: ops(ids) } });
  return retrying([
    tasks(() => [{ op: "add", title: `Count ${file} up` }]),
    tasks((ids) => [{ op: "start", id: ids[0] }]),
    () => ({ call: "read", input: { path: file } }),
    ...Array.from({ length: EDITS }, (_, k) => (): Step => {
      order.push(`th_${n}`);
      return { call: "edit", input: { path: file, old: `count ${k}`, new: `count ${k + 1}` } };
    }),
    () => ({ call: "verify", input: {} }),
    tasks((ids) => [{ op: "note", id: ids[0], note: `${file} counted to ${EDITS}.` }, { op: "complete", id: ids[0] }]),
    () => ({ say: `th_${n} done` }),
  ]);
}

/** An explorer: reads and searches while the writers change their worktrees. */
function explorer(): Step[] {
  return [
    { call: "read", input: { path: "src/sum.js" } },
    { call: "grep", input: { pattern: "count" } },
    { call: "read", input: { path: "notes.txt" } },
    { call: "grep", input: { pattern: "sum" } },
    { say: "The project sums two numbers." },
  ];
}

test("threads: four worktree writers and two explorers at once keep the ledger, checkouts and evidence straight", async (t) => {
  const files = { ...PROJECT, "src/sum.js": "export function sum(a, b) {\n  return a + b;\n}\n", ...Object.fromEntries(WRITERS.map((n) => [`file_${n}.txt`, "count 0\n"])) };
  const where = project(files);
  const order: string[] = [];
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [
        ...WRITERS.map((n) => ({ name: `w${n}`, isolation: "worktree", goal: `Count file_${n}.txt up to ${EDITS}.` })),
        { agent: "explore", goal: "What does the project do?" },
        { agent: "explore", goal: "Where is count used?" },
      ] } },
      ...WRITERS.map((n): Step => (view) => {
        if (n === 2) assert.match(results(view), /<thread-report id="th_7" name="[^"]+" agent="explore" status="done">/);
        return { call: "integrate", input: { thread: `th_${n}` } };
      }),
      { call: "verify", input: {} },
      (view) => {
        assert.match(results(view), /test: passed/);
        return { say: "All four counted." };
      },
    ],
    ...Object.fromEntries(WRITERS.map((n) => [`th_${n}`, writer(n, order)])),
    th_6: explorer(),
    th_7: explorer(),
  });
  const agent = lether(model, where, { threads: { maxLive: 6, maxWorktrees: 4 } });
  t.after(() => agent.dispose());
  const result = await agent.run("Count every file up, and look around while you do.");
  assert.equal(result.complete, true, result.problems.join("; "));

  // Every writer's edits arrived, through its own worktree, in the user's checkout.
  for (const n of WRITERS) assert.equal(read(where.root, `file_${n}.txt`), `count ${EDITS}\n`);
  // The writers ran at the same time, not one after another.
  const firstFinished = order.findIndex((who, at) => order.slice(0, at + 1).filter((x) => x === who).length === EDITS);
  assert.ok(new Set(order.slice(0, firstFinished + 1)).size > 1, `edits interleaved: ${order.join(" ")}`);

  // No ledger update was lost: one task per writer, each completed with its note and its worktree's evidence.
  const tasks = agent.session.ledger.tasks;
  assert.deepEqual(tasks.map((task) => task.owner).sort(), WRITERS.map((n) => `th_${n}`));
  assert.equal(new Set(tasks.map((task) => task.id)).size, WRITERS.length);
  for (const task of tasks) {
    assert.equal(task.status, "completed", `${task.id} of ${task.owner}`);
    assert.deepEqual(task.notes, [`${task.title.match(/file_\d\.txt/)![0]} counted to ${EDITS}.`]);
    assert.match(task.evidence[0]!, new RegExp(`^${task.owner}\\.E\\d+$`));
  }
  for (const n of WRITERS) assert.equal(agent.session.threads.get(`th_${n}`)!.worktree!.state, "integrated");
});

test("threads: two ledger changes made from the same revision at once: one lands, the other is refused as stale, none is lost", async (t) => {
  const agent = lether(new ScriptedModel({ root: [] }), project());
  t.after(() => agent.dispose());
  await agent.ready();
  const ledger = agent.session.ledger;
  assert.equal((await ledger.apply([{ op: "add", title: "One", accept: [] }, { op: "add", title: "Two", accept: [] }], 0, "th_1")).ok, true);
  // Completing awaits the TaskCompleted hooks, so both changes are in flight together.
  const outcomes = await Promise.all([
    ledger.apply([{ op: "complete", id: "T1" }], 1, "th_1"),
    ledger.apply([{ op: "complete", id: "T2" }], 1, "th_1"),
  ]);
  assert.deepEqual(outcomes.map((outcome) => outcome.ok), [true, false]);
  assert.match((outcomes[1] as { error: string }).error, /The ledger is at revision 2, not 1/);
  assert.equal(ledger.revision, 2);
  assert.deepEqual(ledger.tasks.map((task) => task.status), ["completed", "pending"]);
});
