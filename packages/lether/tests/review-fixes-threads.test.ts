import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HookBus, hasUnintegratedWork, type HookPayload } from "../src/index.js";
import { CheckoutEvidence } from "../src/threads/checkout.js";
import { worktreeWork } from "../src/threads/worktrees.js";
import { ScriptedModel } from "./helpers.js";
import { git, lether, project, read } from "./threads-helpers.js";

/** A child in a worktree that changes notes.txt and is then left alone. */
const CHILD = [
  { call: "read", input: { path: "notes.txt" } },
  { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } },
  { say: "edited" },
];

/** Leave a stale lock on the private index of a thread's worktree, as a git process killed at abort would. */
function lockIndex(stateDir: string, name: string): string {
  const lock = join(stateDir, "worktree-state", name, "index.lock");
  writeFileSync(lock, "");
  return lock;
}

test("review A: a worktree whose diff cannot be taken is kept with its branch at dispose, and reported", async () => {
  const where = project();
  const hooks = new HookBus();
  const notices: HookPayload[] = [];
  hooks.on("Notification", (payload) => { if (payload.kind === "worktrees-kept") notices.push(payload); });
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "editor", isolation: "worktree", goal: "Change two to TWO in notes.txt." }] } },
      { say: "Done." },
      { say: "The change waits in th_2's worktree for review." },
    ],
    th_2: CHILD,
  });
  const agent = lether(model, where, { hooks });
  let disposed = false;
  try {
    const result = await agent.run("Edit notes in a worktree.");
    assert.equal(result.complete, true, result.problems.join("; "));
    const record = agent.session.threads.get("th_2")!.worktree!;
    lockIndex(where.stateDir, record.name);
    await agent.dispose();
    disposed = true;
    assert.equal(existsSync(record.path), true, "the worktree is not removed when it cannot be inspected");
    assert.equal(read(record.path, "notes.txt"), "one\nTWO\nthree\nfour\n", "the child's uncommitted work is still there");
    assert.match(git(where.root, "rev-parse", "--verify", `refs/heads/${record.branch}`), /^[0-9a-f]{40}/, "its branch is kept");
    assert.equal(record.state, "open");
    assert.deepEqual(agent.keptWorktrees.map((kept) => kept.thread), ["th_2"]);
    assert.equal(notices.length, 1);
    assert.match(String(notices[0]!.text), /- th_2: .+ \(branch lether\/[0-9a-f]+\/th_2-[0-9a-f]+\).*could not be inspected/);
  } finally {
    if (!disposed) await agent.dispose();
  }
});

test("review A: the Stop gate holds a parent whose child's worktree cannot be inspected; unknown is not 'nothing to integrate'", async () => {
  const where = project();
  let lock = "";
  let heldAgain = false;
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "editor", isolation: "worktree", goal: "Change two to TWO in notes.txt." }] } },
      () => {
        // Called while the parent is about to end its turn: the child's index is now locked.
        const record = agent.session.threads.get("th_2")!.worktree!;
        lock = lockIndex(where.stateDir, record.name);
        return { say: "Done." };
      },
      (view) => {
        heldAgain = true;
        assert.match(view.transcript, /th_2 \(editor: could not be inspected/);
        return { say: "Leaving th_2's work for the user." };
      },
    ],
    th_2: CHILD,
  });
  const agent = lether(model, where);
  try {
    await agent.run("Edit notes in a worktree.");
    assert.equal(heldAgain, true, "the parent was sent back once");
    const child = agent.session.threads.get("th_2")!;
    assert.equal(await hasUnintegratedWork(agent.session, child), true, "may hold work: true");
    const look = await worktreeWork(agent.session, child);
    assert.equal(look.state, "unknown");
    rmSync(lock);
    assert.deepEqual(await worktreeWork(agent.session, child), { state: "work", files: ["M notes.txt"] });
  } finally {
    rmSync(lock, { force: true });
    await agent.dispose();
  }
});

test("review B: restored worktree evidence keeps its thread-prefixed ids, and new ids carry on after them", () => {
  const base = { check: "test", scope: ".", tree: "t", exit: 0, summary: "ok", durationMs: 1 };
  const saved = [
    { ...base, id: "th_2.E1", at: "2026-01-01T00:00:00.000Z" },
    { ...base, id: "th_2.E2", at: "2026-01-01T00:00:01.000Z", exit: 1 },
  ];
  const store = new CheckoutEvidence("th_2.", saved);
  assert.deepEqual(store.all().map((record) => record.id), ["th_2.E1", "th_2.E2"]);
  assert.equal(store.get("th_2.E1")?.exit, 0);
  assert.equal(store.get("E1"), undefined, "no bare id that would collide with the session's own E1");
  assert.equal(store.all()[0]!.at, "2026-01-01T00:00:00.000Z");
  const next = store.record({ ...base });
  assert.equal(next.id, "th_2.E3");
  assert.deepEqual(store.toJSON().map((record) => record.id), ["th_2.E1", "th_2.E2", "th_2.E3"]);
  // Restored ids with a gap (or out of order) still never collide.
  const gappy = new CheckoutEvidence("th_3.", [{ ...base, id: "th_3.E5", at: "x" }, { ...base, id: "th_3.E2", at: "y" }]);
  assert.equal(gappy.record({ ...base }).id, "th_3.E6");
});
