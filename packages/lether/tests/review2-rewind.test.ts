import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether } from "../src/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState } from "./helpers.js";

test("review2: rewind checkpoints the tree as it is first, so a mistaken rewind can be undone", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { say: "Fixed." },
      { call: "write", input: { path: "notes.md", content: "notes\n" } },
      { say: "Wrote notes." },
    ],
  });
  const root = tempProject(BUGGY_PROJECT);
  const agent = createLether({ root, stateDir: tempState(), model, mode: "accept-edits", gate: { strictness: "off" } });
  await agent.run("Fix sum.");
  await agent.run("Take notes.");
  // Work after the last checkpoint: no checkpoint holds it.
  writeFileSync(join(root, "notes.md"), "notes\nmore notes since C2\n");
  writeFileSync(join(root, "late.txt"), "late\n");
  assert.deepEqual(agent.checkpoints().map((checkpoint) => checkpoint.id), ["C1", "C2"]);

  const preview = await agent.rewind("C1", { dryRun: true });
  assert.equal(preview.applied, false);
  assert.equal(preview.undo, undefined, "a dry run takes no checkpoint");
  assert.equal(agent.checkpoints().length, 2);

  const done = await agent.rewind("C1");
  assert.equal(done.applied, true);
  assert.ok(done.undo, "the tree before the rewind is checkpointed");
  assert.equal(done.undo!.id, "C3");
  assert.equal(done.undo!.tool, "rewind");
  assert.deepEqual(agent.checkpoints().map((checkpoint) => checkpoint.id), ["C1", "C2", "C3"]);
  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), BUGGY_PROJECT["src/sum.js"]);
  assert.throws(() => readFileSync(join(root, "late.txt")));
  const label = (await import("node:child_process")).execFileSync("git", ["--git-dir", join(root, ".git"), "log", "-1", "--format=%s", done.undo!.commit], { encoding: "utf8" }).trim();
  assert.match(label, /C3: before rewind to C1/);

  // Undo: back to the tree as it was, the unsaved work included.
  const undone = await agent.rewind("C3");
  assert.equal(undone.applied, true);
  assert.equal(readFileSync(join(root, "notes.md"), "utf8"), "notes\nmore notes since C2\n");
  assert.equal(readFileSync(join(root, "late.txt"), "utf8"), "late\n");
  assert.notEqual(readFileSync(join(root, "src/sum.js"), "utf8"), BUGGY_PROJECT["src/sum.js"]);
  // Undoing is a rewind too: the tree it replaces (C1's) is kept as C4.
  assert.equal(undone.undo?.id, "C4");
  assert.equal(agent.checkpoints().length, 4);

  // A rewind that changes nothing takes nothing.
  const same = await agent.rewind("C3");
  assert.equal(same.applied, false);
  assert.equal(same.undo, undefined);
  assert.equal(agent.checkpoints().length, 4);
});

test("review2: rewind takes no checkpoint when the latest one already holds the tree", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { say: "Fixed." },
      { call: "write", input: { path: "notes.md", content: "notes\n" } },
      { say: "Wrote notes." },
    ],
  });
  const root = tempProject(BUGGY_PROJECT);
  const agent = createLether({ root, stateDir: tempState(), model, mode: "accept-edits", gate: { strictness: "off" } });
  await agent.run("Fix sum.");
  await agent.run("Take notes.");
  // Back to the tree C2 recorded (before the write).
  (await import("node:fs")).rmSync(join(root, "notes.md"));
  const done = await agent.rewind("C1");
  assert.equal(done.applied, true);
  assert.equal(done.undo?.id, "C2", "the latest checkpoint is the undo point");
  assert.deepEqual(agent.checkpoints().map((checkpoint) => checkpoint.id), ["C1", "C2"]);
  await agent.rewind("C2");
  assert.notEqual(readFileSync(join(root, "src/sum.js"), "utf8"), BUGGY_PROJECT["src/sum.js"]);
});

test("review2: a worktree view's rewind keeps the tree it replaces too", async () => {
  const { checkoutView } = await import("../src/threads/checkout.js");
  const root = tempProject(BUGGY_PROJECT);
  const agent = createLether({ root, stateDir: tempState(), model: new ScriptedModel({ root: [{ say: "Nothing to do." }] }), mode: "accept-edits", gate: { strictness: "off" } });
  await agent.run("Start.");
  // The main checkout stands in for the worktree: the view only needs a workbench of its own.
  const view = checkoutView(agent.session, "th_2", agent.session.workbench);
  const first = await view.checkpointBefore("th_2", "edit");
  assert.ok(first);
  writeFileSync(join(root, "late.txt"), "late\n");
  const done = await view.rewind(first!.id);
  assert.equal(done.applied, true);
  assert.equal(done.undo?.id, "th_2.C2");
  assert.throws(() => readFileSync(join(root, "late.txt")));
  const undone = await view.rewind(done.undo!.id);
  assert.equal(undone.applied, true);
  assert.equal(readFileSync(join(root, "late.txt"), "utf8"), "late\n");
  await agent.dispose();
});
