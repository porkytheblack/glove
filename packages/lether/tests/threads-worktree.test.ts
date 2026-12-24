import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { ScriptedModel, tempProject, tempState } from "./helpers.js";
import { PROJECT, git, lether, project, read, results } from "./threads-helpers.js";

/** A tool result as the model read it, with the JSON escaping undone. */
const text = results;

test("threads: two worktree writers run at once from the parent's uncommitted files; apply brings one in, the other conflicts and changes nothing until the parent resolves it", async (t) => {
  const where = project();
  const head = git(where.root, "rev-parse", "HEAD").trim();
  const order: string[] = [];
  const sawParentEdit: string[] = [];
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "notes.txt" } },
      // Not committed: the children must still start from it.
      { call: "edit", input: { path: "notes.txt", old: "one", new: "ONE" } },
      { call: "agent", input: { runs: [
        { name: "alpha", isolation: "worktree", goal: "Change three to THREE-A in notes.txt and fix src/sum.js." },
        { name: "beta", isolation: "worktree", goal: "Change three to THREE-B in notes.txt and add docs.txt." },
      ] } },
      (view) => {
        const report = text(view);
        assert.match(report, /<thread-report id="th_2" name="alpha" agent="self" worktree="th_2-[0-9a-f]+" status="done">/);
        assert.match(report, /<host-observed worktree="th_2-[0-9a-f]+">\nbranch: lether\/[0-9a-f]+\/th_2-[0-9a-f]+, started from [0-9a-f]{10} \(your files when it started, uncommitted changes included\)\nfiles changed: M notes\.txt, M src\/sum\.js\ndiff stat: notes\.txt \+1 -1, src\/sum\.js \+1 -1; \+2 -2 in all/);
        assert.match(report, /<host-observed worktree="th_3-[0-9a-f]+">[\s\S]*files changed: A docs\.txt, M notes\.txt\ndiff stat: docs\.txt \+1 -0, notes\.txt \+1 -1/);
        assert.match(report, /not integrated: bring it into your checkout with integrate\(\{ thread: "th_2" \}\)/);
        // The parent's own checkout did not change during the call.
        assert.match(report, /<host-observed>\nfiles changed: none\nevidence recorded: none\n<\/host-observed>$/);
        return { call: "integrate", input: { thread: "th_2" } };
      },
      (view) => {
        assert.match(text(view), /^Integrated th_2 \(alpha\) by apply: 2 files — notes\.txt, src\/sum\.js\.\nThe changes are in your working tree, uncommitted\./);
        return { call: "integrate", input: { thread: "th_3" } };
      },
      (view) => {
        assert.match(text(view), /Nothing was integrated: these files conflict with your checkout: notes\.txt\. Your checkout is as it was\./);
        assert.equal(read(where.root, "notes.txt"), "ONE\ntwo\nTHREE-A\nfour\n", "nothing of beta's patch landed");
        assert.equal(existsSync(`${where.root}/docs.txt`), false, "all or nothing: the file that would apply did not");
        return { call: "read", input: { path: "notes.txt" } };
      },
      // The parent decides beta's line wins and puts the line back as beta's change expects it.
      { call: "edit", input: { path: "notes.txt", old: "THREE-A", new: "three" } },
      { call: "integrate", input: { thread: "th_3" } },
      (view) => {
        assert.match(text(view), /^Integrated th_3 \(beta\) by apply: 2 files — docs\.txt, notes\.txt\./);
        return { call: "verify", input: {} };
      },
      { say: "Both children's work is in; beta's line won." },
    ],
    th_2: [
      () => { order.push("alpha starts"); return { call: "read", input: { files: [{ path: "notes.txt" }, { path: "src/sum.js" }] } }; },
      (view) => {
        if (/ONE/.test(view.lastResult)) sawParentEdit.push("alpha");
        return { calls: [
          { call: "edit", input: { path: "notes.txt", old: "three", new: "THREE-A" } },
          { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
        ] };
      },
      { call: "shell", input: { command: "sleep 0.5" } },
      () => { order.push("alpha ends"); return { say: "alpha done" }; },
    ],
    th_3: [
      () => { order.push("beta starts"); return { call: "read", input: { path: "notes.txt" } }; },
      (view) => {
        if (/ONE/.test(view.lastResult)) sawParentEdit.push("beta");
        return { calls: [
          { call: "edit", input: { path: "notes.txt", old: "three", new: "THREE-B" } },
          { call: "write", input: { path: "docs.txt", content: "docs\n" } },
        ] };
      },
      { call: "shell", input: { command: "sleep 0.5" } },
      () => { order.push("beta ends"); return { say: "beta done" }; },
    ],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Get alpha and beta done in parallel.");
  assert.equal(result.complete, true, result.problems.join("; "));
  assert.deepEqual(order.slice(0, 2).sort(), ["alpha starts", "beta starts"], "both writers started before either finished");
  assert.deepEqual(sawParentEdit.sort(), ["alpha", "beta"], "each worktree started from the parent's uncommitted edit");
  assert.equal(read(where.root, "notes.txt"), "ONE\ntwo\nTHREE-B\nfour\n");
  assert.equal(read(where.root, "docs.txt"), "docs\n");
  assert.match(read(where.root, "src/sum.js"), /a \+ b/);
  // The user's branch, index and refs are as they were: everything is uncommitted work in the tree.
  assert.equal(git(where.root, "rev-parse", "HEAD").trim(), head);
  assert.equal(git(where.root, "diff", "--cached", "--name-only").trim(), "");
  assert.equal(git(where.root, "branch", "--list", "lether/*").trim(), "", "integrated worktrees' branches are deleted");
  for (const id of ["th_2", "th_3"]) {
    const thread = agent.session.threads.get(id)!;
    assert.equal(thread.worktree?.state, "integrated");
    assert.equal(existsSync(thread.worktree!.path), false, "an integrated worktree is removed");
  }
  // Integration counts as the parent's change: it is in what the parent worked on.
  assert.deepEqual(agent.session.worked("th_1").sort(), ["docs.txt", "notes.txt", "src/sum.js"]);
});

test("threads: evidence recorded in a child's worktree is not a cache hit for the parent after integration, even on the same tree oid", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "fixer", isolation: "worktree", goal: "Fix src/sum.js so the test passes; verify it." }] } },
      (view) => {
        assert.match(text(view), /evidence recorded there: th_2\.E1 test passed\. It holds in that worktree only\./);
        return { call: "integrate", input: { thread: "th_2", keep: true } };
      },
      (view) => {
        assert.match(text(view), /Evidence recorded in the worktree \(th_2\.E1 test passed\) does not count for your checkout\. Run verify here before you rely on it\./);
        assert.match(text(view), /The worktree is kept at /);
        return { call: "verify", input: {} };
      },
      (view) => {
        assert.doesNotMatch(view.lastResult, /already run on these files/, "the parent's verify ran the check itself");
        assert.match(text(view), /test: passed \(1 passed, 0 failed\) — E1\./);
        return { say: "Fixed and verified here." };
      },
    ],
    th_2: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { call: "verify", input: {} },
      { say: "Fixed src/sum.js:2; test passes." },
    ],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Fix sum in a worktree.");
  // The two checkouts hold the same files, so the oids match: only the separate stores keep the evidence apart.
  assert.equal(await agent.session.tree(true), await agent.session.checkoutOf("th_2")!.tree(true));
  assert.equal(result.complete, true, result.problems.join("; "));
  assert.deepEqual(agent.session.evidence.all().map((record) => record.id), ["E1"]);
  assert.deepEqual(agent.session.checkoutOf("th_2")!.evidence.all().map((record) => record.id), ["th_2.E1"]);
  // Kept with its work integrated, it holds nothing new, so dispose removes it.
  const path = agent.session.threads.get("th_2")!.worktree!.path;
  await agent.dispose();
  assert.equal(existsSync(path), false);
  assert.deepEqual(agent.keptWorktrees, []);
});

test("threads: the gate holds a parent that ends its turn with unintegrated work in a child's worktree, once", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "fixer", isolation: "worktree", goal: "Fix src/sum.js." }] } },
      { say: "The fixer is done." },
      (view) => {
        assert.match(view.transcript, /Work in child worktrees has not been brought into your checkout: th_2 \(fixer: 1 file in th_2-[0-9a-f]+\)\. Integrate it with the integrate tool, discard it with agent\(\{ discard: \[\.\.\.\] \}\), or say in your reply why you are leaving it\./);
        return { call: "integrate", input: { thread: "th_2" } };
      },
      { call: "verify", input: {} },
      { say: "Integrated and verified." },
    ],
    th_2: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { say: "Fixed." },
    ],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Fix sum.");
  assert.equal(result.complete, true, result.problems.join("; "));
  assert.equal(result.rounds, 1);
  assert.match(read(where.root, "src/sum.js"), /a \+ b/);
});

test("threads: a parent may leave a worktree unintegrated after saying why; discard removes one and its branch", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [
        { name: "keep", isolation: "worktree", goal: "Edit notes.txt." },
        { name: "drop", isolation: "worktree", goal: "Edit notes.txt differently." },
      ] } },
      (view) => {
        assert.match(text(view), /<thread-report id="th_3" name="drop"[^>]*status="done">/);
        return { call: "agent", input: { discard: ["th_3"] } };
      },
      (view) => {
        assert.match(text(view), /^Discarded th_3's worktree and its changes to 1 file \(notes\.txt\)\./);
        return { say: "Done." };
      },
      (view) => {
        assert.match(view.transcript, /has not been brought into your checkout: th_2 /);
        assert.doesNotMatch(view.transcript, /has not been brought into your checkout:[^\n]*th_3/);
        return { say: "th_2's change is for the user to review first, so I left it in its worktree." };
      },
    ],
    th_2: [{ call: "read", input: { path: "notes.txt" } }, { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } }, { say: "ok" }],
    th_3: [{ call: "read", input: { path: "notes.txt" } }, { call: "edit", input: { path: "notes.txt", old: "two", new: "2" } }, { say: "ok" }],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Try two edits.");
  assert.equal(result.complete, true, result.problems.join("; "));
  assert.equal(result.rounds, 1, "held once, then allowed");
  const dropped = agent.session.threads.get("th_3")!.worktree!;
  assert.equal(dropped.state, "discarded");
  assert.equal(existsSync(dropped.path), false);
  assert.equal(git(where.root, "branch", "--list", dropped.branch).trim(), "");
  assert.equal(read(where.root, "notes.txt"), PROJECT["notes.txt"], "nothing reached the parent's checkout");
});

test("threads: plan-mode threads are not offered integrate and cannot use it", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "planner", mode: "plan", goal: "Plan; change nothing." }] } },
      (view) => ({ say: /No tool called integrate exists/.test(view.lastResult) ? "The planner could not integrate." : `unexpected: ${view.lastResult.slice(0, 300)}` }),
    ],
    th_2: [
      { call: "integrate", input: { thread: "th_3" } },
      (view) => ({ say: /No tool called integrate exists/.test(view.lastResult) ? "No tool called integrate exists for me." : "integrated?!" }),
    ],
  });
  const agent = lether(model, where, { threads: { maxDepth: 2 } });
  t.after(() => agent.dispose());
  const result = await agent.run("Plan.");
  assert.equal(result.text, "The planner could not integrate.");
  assert.ok(model.seenBy("root")[0]!.tools.includes("integrate"), "a parent that can edit has it");
  assert.ok(!model.seenBy("th_2")[0]!.tools.includes("integrate"), "a plan-mode thread is not offered it");
  assert.ok(model.seenBy("th_2")[0]!.tools.includes("agent"));

  // A whole session in plan mode cannot integrate either: the gateway refuses the edit if it is called.
  const plan = project();
  const planModel = new ScriptedModel({
    root: [{ call: "integrate", input: { thread: "th_2" } }, (view) => ({ say: view.lastResult.slice(0, 200) })],
  });
  const planner = lether(planModel, plan, { mode: "plan" });
  t.after(() => planner.dispose());
  assert.match((await planner.run("Integrate.")).text, /No tool called integrate exists/);
});

test("threads: limits on worktrees, writers, background writers and starts are enforced with messages that name the way out", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ isolation: "worktree", goal: "One." }, { isolation: "worktree", goal: "Two." }] } },
      (view) => {
        assert.match(text(view), /0 worktrees are open and this call would open 2 more; the limit is 1 \(threads\.maxWorktrees\)\. Integrate or discard one first, or run a thread with isolation "shared"\.\nNo thread was started\./);
        return { call: "agent", input: { runs: [{ name: "w1", goal: "Write one." }, { name: "w2", goal: "Write two." }] } };
      },
      (view) => {
        assert.match(text(view), /2 of these threads could change files in the same checkout \(w1, w2\)\. Only one may: run the writers one after another, make the others explore or mode plan, or give each its own checkout with isolation: "worktree"\./);
        return { call: "agent", input: { runs: [{ name: "bg", background: true, goal: "Write in the background." }] } };
      },
      (view) => {
        assert.match(text(view), /bg would change files in your checkout while you keep working there\. A background thread that can change files needs isolation: "worktree"/);
        return { call: "agent", input: { runs: [{ detach: true, goal: "Detached." }] } };
      },
      (view) => {
        assert.match(text(view), /detach applies to a background thread only/);
        return { call: "agent", input: { runs: [{ goal: "x" }], wait: ["th_2"] } };
      },
      (view) => {
        assert.match(text(view), /Give exactly one of runs, wait, stop or discard, not runs and wait\./);
        return { call: "agent", input: { wait: ["th_99"] } };
      },
      (view) => {
        assert.match(text(view), /There is no thread th_99/);
        return { say: "Limits hold." };
      },
    ],
  });
  const agent = lether(model, where, { threads: { maxWorktrees: 1 } });
  t.after(() => agent.dispose());
  assert.equal((await agent.run("Push the limits.")).text, "Limits hold.");
  assert.equal(agent.session.threads.all().filter((thread) => thread.worktree?.state === "open").length, 0, "a refused call opens no worktree");
  assert.equal(git(where.root, "worktree", "list").trim().split("\n").length, 1);

  const small = project();
  const counted = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", goal: "Look once." }] } },
      { call: "agent", input: { runs: [{ agent: "explore", goal: "Look twice." }] } },
      (view) => ({ say: /threads\.maxTotal is 1/.test(view.lastResult) ? "Only one start allowed." : `unexpected: ${view.lastResult.slice(0, 300)}` }),
    ],
    th_2: [{ say: "looked" }],
  });
  const capped = lether(counted, small, { threads: { maxTotal: 1 } });
  t.after(() => capped.dispose());
  assert.equal((await capped.run("Look.")).text, "Only one start allowed.");

  const loose = { root: tempProject(PROJECT, { git: false }), stateDir: tempState() };
  const plain = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ isolation: "worktree", goal: "Edit." }] } },
      (view) => ({ say: /isolation "worktree" needs a git repository/.test(text(view)) ? "No repository, no worktree." : `unexpected: ${view.lastResult.slice(0, 300)}` }),
    ],
  });
  const outside = lether(plain, loose);
  t.after(() => outside.dispose());
  assert.equal((await outside.run("Edit in a worktree.")).text, "No repository, no worktree.");
  assert.equal(outside.session.threads.get("th_2")!.status, "cancelled");
});

test("threads: merge moves the user's branch only with an explicit rule, and never from a worktree that holds the parent's uncommitted changes", async (t) => {
  const run = async (allow: string[], dirtyFirst: boolean) => {
    const where = project();
    const head = git(where.root, "rev-parse", "HEAD").trim();
    const seen: string[] = [];
    const model = new ScriptedModel({
      root: [
        ...(dirtyFirst ? [{ call: "read", input: { path: "notes.txt" } }, { call: "edit", input: { path: "notes.txt", old: "four", new: "FOUR" } }] : []),
        { call: "agent", input: { runs: [{ name: "fixer", isolation: "worktree", goal: "Fix src/sum.js." }] } },
        { call: "integrate", input: { thread: "th_2", mode: "merge", message: "Fix sum" } },
        (view) => { seen.push(text(view)); return { call: "verify", input: {} }; },
        { say: "done" },
        { say: "Leaving it: the merge was refused." },
        { say: "Leaving it: the merge was refused." },
        { say: "Leaving it: the merge was refused." },
      ],
      th_2: [
        { call: "read", input: { path: "src/sum.js" } },
        { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
        { say: "fixed" },
      ],
    });
    const agent = lether(model, where, { rules: { allow: ["shell(node --test)", ...allow] } });
    t.after(() => agent.dispose());
    await agent.run("Fix and merge.");
    return { where, head, seen };
  };

  const refused = await run([], false);
  assert.match(refused.seen[0]!, /Merging lether\/[0-9a-f]+\/th_2-[0-9a-f]+ commits and moves your branch's HEAD\. Nobody is present to approve it, and no rule integrate\(merge\) allows it\. Use mode apply\./);
  assert.equal(git(refused.where.root, "rev-parse", "HEAD").trim(), refused.head, "no rule, no merge");

  const dirty = await run(["integrate(merge)"], true);
  assert.match(dirty.seen[0]!, /th_2 started from your uncommitted changes, so a merge would commit them as well\. Use mode apply/);
  assert.equal(git(dirty.where.root, "rev-parse", "HEAD").trim(), dirty.head);

  const merged = await run(["integrate(merge)"], false);
  assert.match(merged.seen[0]!, /^Integrated th_2 \(fixer\) by merge: 1 file — src\/sum\.js\.\nIts work was committed on lether\/[0-9a-f]+\/th_2-[0-9a-f]+ and merged into your branch: HEAD moved\./);
  assert.notEqual(git(merged.where.root, "rev-parse", "HEAD").trim(), merged.head);
  assert.match(git(merged.where.root, "log", "--format=%s", "-3"), /Fix sum/);
  assert.equal(git(merged.where.root, "status", "--porcelain").trim(), "", "the merge left a clean tree");
});
