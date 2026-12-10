import assert from "node:assert/strict";
import test from "node:test";
import { ThreadStore, createLether } from "../src/index.js";
import { listSessions, openSession } from "../src/store/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState, type View } from "./helpers.js";
import { BASE, FIXTURE, MeteredModel, TURN_ONE, TURN_TWO, revision, runScript, tempHome } from "./store-helpers.js";

test("store: a session continues in a second Lether with its conversation, ledger and evidence", async (t) => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  const a = await openSession({ root, home });
  assert.equal(a.restore, undefined);
  const first = createLether({ root, stateDir: tempState(), model: new ScriptedModel({ root: TURN_ONE }), ...BASE, extensions: [a.extension] });
  const one = await first.run("Fix sum.");
  assert.equal(one.complete, true, one.problems.join("; "));
  const stats = a.extension.stats();
  await first.dispose();
  t.diagnostic(`snapshot writes in turn one: ${stats.saves}, ${(stats.totalMs / stats.saves).toFixed(2)} ms on average, ${stats.maxMs.toFixed(2)} ms at most, ${stats.lastBytes} bytes`);

  const [listed] = listSessions({ root, home });
  assert.deepEqual({ ...listed, createdAt: undefined, updatedAt: undefined }, {
    id: a.sessionId, title: "Fix sum.", root: listed!.root, createdAt: undefined, updatedAt: undefined, openTasks: 0, inUse: false, interrupted: false,
  });

  // A new process would do exactly this: nothing is carried over but the database.
  const b = await openSession({ root, home, session: "latest" });
  assert.equal(b.sessionId, a.sessionId);
  assert.equal(b.interrupted, undefined, "turn one ended normally");
  const model = new ScriptedModel({ root: TURN_TWO });
  const second = createLether({ root, stateDir: tempState(), model, ...BASE, restore: b.restore!, extensions: [b.extension] });
  const two = await second.run("Check it still passes.");
  assert.equal(two.complete, true, two.problems.join("; "));
  const seen = model.seenBy("root");
  assert.match(seen[0]!.transcript, /^Fix sum\./, "turn one's request");
  // Results from before the latest request reach the model as their one-line summaries; the store keeps them whole.
  assert.match(seen[0]!.transcript, /read src\/sum\.js:1-\d+[\s\S]*edited src\/sum\.js \(\+1 -1\)/, "turn one's tool results");
  assert.match(seen[0]!.transcript, /Fixed sum in src\/sum\.js:2\.\n---\nCheck it still passes\./, "turn one's reply, then the new request");
  assert.match(seen[0]!.transcript, /<tasks revision="2">\nT1 completed: Fix sum \[th_1\]\n<\/tasks>/, "the ledger");
  assert.match(seen[1]!.lastResult, /test: passed \(1 passed, 0 failed\) — E1, already run on these files\./, "turn one's evidence is a cache hit");
  await second.dispose();
  assert.equal(listSessions({ root, home }).length, 1);
});

test("store: the same two turns in two separate node processes", async () => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  const parse = (run: Awaited<ReturnType<typeof runScript>>) => {
    assert.equal(run.code, 0, run.stderr);
    return JSON.parse(run.stdout.trim().split("\n").at(-1)!) as { sessionId: string; restored: boolean; result: { complete: boolean }; seen: Array<{ transcript: string; lastResult: string }> };
  };
  const one = parse(await runScript(FIXTURE, ["turn1", root, home]));
  assert.equal(one.restored, false);
  assert.equal(one.result.complete, true);
  const two = parse(await runScript(FIXTURE, ["turn2", root, home]));
  assert.equal(two.sessionId, one.sessionId);
  assert.equal(two.restored, true);
  assert.equal(two.result.complete, true);
  assert.match(two.seen[0]!.transcript, /^Fix sum\.[\s\S]*Fixed sum in src\/sum\.js:2\.\n---\nCheck it still passes\./);
  assert.match(two.seen[0]!.transcript, /T1 completed: Fix sum \[th_1\]/);
  assert.match(two.seen[1]!.lastResult, /— E1, already run on these files\./);
});

test("store: a run that died mid-turn is resumed knowingly, and its child can be continued", async () => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  // The process is killed, so its exit cleanup never runs: the state directory is this process's.
  const died = await runScript(FIXTURE, ["die", root, home, tempState()]);
  assert.equal(died.signal, "SIGKILL", died.stderr);
  const { sessionId, pid } = JSON.parse(died.stdout.split("\n")[0]!) as { sessionId: string; pid: number };
  const [listed] = listSessions({ root, home });
  assert.equal(listed!.id, sessionId);
  assert.equal(listed!.interrupted, true);
  assert.equal(listed!.inUse, false, "its process is dead");

  const opened = await openSession({ root, home, session: "latest" });
  assert.equal(opened.sessionId, sessionId);
  assert.deepEqual({ ...opened.interrupted, at: undefined }, { pid, at: undefined, tasks: ["T1", "T2"], threads: ["th_2"], calls: 2 });
  assert.equal(opened.database.lockHolder(sessionId)!.pid, process.pid, "the dead process's lock was taken over");

  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ thread: "th_2", goal: "Carry on with the docs check." }] } },
      { call: "verify", input: {} },
      (view: View) => ({ call: "tasks", input: { revision: revision(view), ops: [{ op: "complete", id: "T1" }] } }),
      { say: "Fixed sum; the check passes." },
    ],
    th_2: [
      (view: View) => ({ call: "tasks", input: { revision: revision(view), ops: [{ op: "cancel", id: "T2", reason: "The docs need nothing." }] } }),
      { say: "The docs are fine." },
    ],
  });
  const agent = createLether({ root, stateDir: tempState(), model, ...BASE, restore: opened.restore!, extensions: [opened.extension] });
  const { ledger, threads } = agent.session;
  for (const id of ["T1", "T2"]) {
    assert.equal(ledger.get(id)!.status, "in_progress");
    assert.match(ledger.get(id)!.notes.at(-1)!, new RegExp(`^Interrupted: the process running this session \\(pid ${pid}\\) stopped in the middle of a turn`));
  }
  assert.deepEqual(ledger.history.slice(-2).map((entry) => [entry.by, entry.ops.map((op) => op.op)]), [["th_1", ["note"]], ["th_2", ["note"]]], "the notes went through the ledger");
  assert.equal(threads.get("th_2")!.status, "failed", "the child is not shown as running");

  const result = await agent.run("Carry on.");
  assert.equal(result.complete, true, result.problems.join("; "));
  const rootSeen = model.seenBy("root");
  assert.match(rootSeen[0]!.transcript, /^Fix sum\./);
  assert.match(rootSeen[0]!.transcript, /<resumed>\nThe previous run of this session stopped in the middle of a turn[\s\S]*Tasks it had in progress: T1, T2\.[\s\S]*marked failed: th_2\.[\s\S]*2 tool calls had not finished/);
  assert.match(rootSeen[0]!.transcript, /The process running this turn stopped before this call finished/, "the dangling agent call has an aborted result");
  assert.match(rootSeen[0]!.transcript, /child +th_2 +helper +self +failed/);
  assert.match(rootSeen.at(-1)!.transcript, /<resumed>/, "the notice stays for the whole of the first turn");

  const child = model.seenBy("th_2");
  assert.match(child[0]!.transcript, /^<thread-message id="m_1" from="th_1"[^>]*kind="brief">\nCheck the docs mention sum\./, "its first brief");
  assert.match(child[0]!.transcript, /The process running this turn stopped before this call finished[\s\S]*Carry on with the docs check\./, "its own aborted call, then the new goal");
  assert.equal(ledger.get("T2")!.status, "cancelled");
  assert.equal(await opened.extension.context!(agent.session, agent.root), undefined, "and is gone once it ends");
  await agent.dispose();
  assert.equal(listSessions({ root, home })[0]!.interrupted, false);
});

test("store: a child's conversation survives a restart, so the parent can continue it", async () => {
  const home = tempHome();
  const root = tempProject(BUGGY_PROJECT);
  const a = await openSession({ root, home });
  const first = createLether({
    root, stateDir: tempState(), ...BASE, extensions: [a.extension],
    model: new ScriptedModel({
      root: [{ call: "agent", input: { runs: [{ agent: "explore", name: "scout", goal: "Find where sum is defined." }] } }, { say: "Found it." }],
      th_2: [{ call: "read", input: { path: "src/sum.js" } }, { say: "sum is defined in src/sum.js:1." }],
    }),
  });
  await first.run("Where is sum?");
  await first.dispose();

  const b = await openSession({ root, home, session: "latest" });
  const model = new ScriptedModel({
    root: [{ call: "agent", input: { runs: [{ thread: "th_2", goal: "What does it return?" }] } }, { say: "It subtracts." }],
    th_2: [{ say: "It returns a - b." }],
  });
  const second = createLether({ root, stateDir: tempState(), ...BASE, model, restore: b.restore!, extensions: [b.extension] });
  await second.run("What does it return?");
  const [seen] = model.seenBy("th_2");
  assert.match(seen!.system, /You are thread th_2 \("scout"\)/);
  assert.match(seen!.transcript, /Find where sum is defined\.[\s\S]*read src\/sum\.js:1-\d+[\s\S]*sum is defined in src\/sum\.js:1\.[\s\S]*What does it return\?/);
  assert.match(model.seenBy("root")[1]!.lastResult, /<thread-report id=\\"th_2\\" name=\\"scout\\"[^>]*status=\\"done\\">\\nIt returns a - b\./);
  await second.dispose();
});

test("store: saving adds little to a tool step", async (t) => {
  const run = async (persist: boolean) => {
    const home = tempHome();
    const root = tempProject(BUGGY_PROJECT);
    const opened = persist ? await openSession({ root, home, debounceMs: 0 }) : undefined;
    const model = new MeteredModel(50, () => ({ tokens_in: 8_000, tokens_out: 100 }));
    const agent = createLether({
      root, stateDir: tempState(), model,
      extensions: opened ? [opened.extension] : [{ name: "memory", store: (thread) => new ThreadStore(thread.id) }],
    });
    await agent.run("Read it fifty times.");
    const stats = opened?.extension.stats();
    await agent.dispose();
    return stats;
  };
  const timed = async (persist: boolean) => {
    const started = performance.now();
    const stats = await run(persist);
    return { ms: performance.now() - started, stats };
  };
  await timed(false); // warm up
  const memory = await timed(false);
  const saved = await timed(true);
  const stats = saved.stats!;
  const perSave = stats.totalMs / stats.saves;
  t.diagnostic(`50 tool steps: ${memory.ms.toFixed(0)} ms in memory, ${saved.ms.toFixed(0)} ms persisted; ${stats.saves} snapshot writes, ${perSave.toFixed(2)} ms average, ${stats.maxMs.toFixed(2)} ms max, ${stats.lastBytes} bytes`);
  assert.ok(stats.saves >= 10, `a write after each tool call with no debounce (${stats.saves})`);
  assert.ok(perSave < 25, `a snapshot write took ${perSave.toFixed(2)} ms on average`);
});
