import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import test from "node:test";
import { openSession } from "../src/store/index.js";
import { ScriptedModel } from "./helpers.js";
import { tempHome } from "./store-helpers.js";
import { git, lether, project, read, results } from "./threads-helpers.js";

/** Turn one: a worktree child fixes sum; the parent leaves the work there, saying why. */
const TURN_ONE = {
  root: [
    { call: "agent", input: { runs: [{ name: "fixer", isolation: "worktree", goal: "Fix src/sum.js." }] } },
    { say: "Done." },
    { say: "The fix waits in th_2's worktree until the user has seen it." },
  ],
  th_2: [
    { call: "read", input: { path: "src/sum.js" } },
    { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
    { call: "verify", input: {} },
    { say: "Fixed in the worktree." },
  ],
};

test("threads: a session with an isolated child is reopened and the child continues in its worktree, with its reads and evidence", async () => {
  const home = tempHome();
  const where = project();
  const a = await openSession({ root: where.root, home });
  const first = lether(new ScriptedModel(TURN_ONE), where, { extensions: [a.extension] });
  let path: string;
  try {
    const one = await first.run("Fix sum, but do not bring it in yet.");
    assert.equal(one.complete, true, one.problems.join("; "));
    path = first.session.threads.get("th_2")!.worktree!.path;
  } finally {
    await first.dispose();
  }
  assert.deepEqual(first.keptWorktrees.map((kept) => kept.thread), ["th_2"]);
  assert.match(read(path, "src/sum.js"), /a \+ b/);

  const b = await openSession({ root: where.root, home, session: "latest" });
  assert.equal(b.restore!.threads.threads.find((thread) => thread.id === "th_2")!.worktree!.state, "open");
  assert.equal(b.restore!.checkouts!.th_2!.evidence[0]!.id, "th_2.E1");
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ thread: "th_2", goal: "Also write the sum as (a) + (b)." }] } },
      (view) => {
        assert.match(results(view), /<thread-report id="th_2" name="fixer" agent="self" worktree="th_2-[0-9a-f]+" status="done">/);
        assert.match(results(view), /files changed: M src\/sum\.js/);
        return { call: "integrate", input: { thread: "th_2" } };
      },
      { call: "verify", input: {} },
      { say: "Integrated the fixer's work." },
    ],
    th_2: [
      // No read first: the read record of the worktree came back with the session.
      { call: "edit", input: { path: "src/sum.js", old: "a + b", new: "(a) + (b)" } },
      (view) => {
        assert.match(results(view), /src\/sum\.js/);
        assert.doesNotMatch(results(view), /Read src\/sum\.js before changing it/);
        return { call: "verify", input: {} };
      },
      (view) => {
        assert.match(results(view), /test: passed \(1 passed, 0 failed\) — th_2\.E2\./, "the worktree's evidence ids carry on from the saved ones");
        return { say: "Rewritten." };
      },
    ],
  });
  const second = lether(model, where, { restore: b.restore!, extensions: [b.extension] });
  try {
    // The thread's tools act in its worktree again, not in the user's checkout.
    await second.ready();
    assert.equal(second.session.workbenchFor(second.session.threads.get("th_2")!).root, path!);
    const two = await second.run("Continue the fixer and bring it in.");
    assert.equal(two.complete, true, two.problems.join("; "));
    assert.match(read(where.root, "src/sum.js"), /\(a\) \+ \(b\)/);
    assert.equal(second.session.threads.get("th_2")!.worktree!.state, "integrated");
  } finally {
    await second.dispose();
  }
});

test("threads: a restored child whose worktree is gone is marked failed with the reason", async () => {
  const home = tempHome();
  const where = project();
  const a = await openSession({ root: where.root, home });
  const first = lether(new ScriptedModel(TURN_ONE), where, { extensions: [a.extension] });
  try {
    await first.run("Fix sum.");
  } finally {
    await first.dispose();
  }
  const path = first.session.threads.get("th_2")!.worktree!.path;
  rmSync(path, { recursive: true, force: true });
  git(where.root, "worktree", "prune");

  const b = await openSession({ root: where.root, home, session: "latest" });
  const model = new ScriptedModel({
    root: [
      (view) => {
        assert.match(view.transcript, /child +th_2 +fixer +self +failed worktree missing/);
        return { call: "agent", input: { runs: [{ thread: "th_2", goal: "Carry on." }] } };
      },
      (view) => {
        assert.match(results(view), new RegExp(`th_2's worktree was missing: its worktree th_2-[0-9a-f]+ \\(${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\) could not be opened after a restart: .+\\. Start a new thread for more work\\.\\nNo thread was started\\.`));
        return { say: "The fixer's worktree is gone." };
      },
    ],
  });
  const second = lether(model, where, { restore: b.restore!, extensions: [b.extension] });
  try {
    assert.equal((await second.run("Continue the fixer.")).text, "The fixer's worktree is gone.");
    const thread = second.session.threads.get("th_2")!;
    assert.equal(thread.status, "failed");
    assert.equal(thread.worktree!.state, "missing");
  } finally {
    await second.dispose();
  }
});
