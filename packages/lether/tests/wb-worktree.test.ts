import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HostWorkbench, WorkbenchError } from "../src/workbench/index.js";
import { tempProject, tempState } from "./helpers.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("a worktree is created under the state directory on its own branch, once", async (t) => {
  const root = tempProject({ "src/a.ts": "one\n" });
  const primary = new HostWorkbench({ root, stateDir: tempState() });
  t.after(() => primary.dispose());
  const child = await primary.createWorktree({ name: "d1", session: "s1" });
  assert.equal(child.root.endsWith(join("worktrees", "d1")), true);
  assert.equal(readFileSync(join(child.root, "src/a.ts"), "utf8"), "one\n");
  assert.equal(git(child.root, "rev-parse", "--abbrev-ref", "HEAD"), "lether/s1/d1");
  assert.equal(await primary.createWorktree({ name: "d1", session: "s1" }), child, "idempotent on the name");
  await assert.rejects(primary.createWorktree({ name: "d1", session: "other" }), /exists on lether\/s1\/d1/);
  await assert.rejects(primary.createWorktree({ name: "../x", session: "s1" }), WorkbenchError);
  await assert.rejects(primary.createWorktree({ name: "d2", session: "s1", from: "nope" }), /does not name a commit/);
  const listed = await primary.listWorktrees();
  assert.deepEqual(listed.map((entry) => [entry.name, entry.branch, entry.session]), [["d1", "lether/s1/d1", "s1"]]);
  // Its tree oid is its own: a separate private index from the primary's.
  await child.writeFile("src/a.ts", "two\n");
  assert.notEqual(await child.treeOid(), await primary.treeOid());
  assert.equal(git(root, "status", "--porcelain"), "", "the primary checkout is untouched");
});

test("the diff against the branch point includes uncommitted work, and apply brings it over", async (t) => {
  const root = tempProject({ "src/a.ts": "one\n", "src/gone.ts": "x\n" });
  const primary = new HostWorkbench({ root, stateDir: tempState() });
  t.after(() => primary.dispose());
  const child = await primary.createWorktree({ name: "d1", session: "s1" });
  await child.writeFile("src/a.ts", "two\n");
  await child.writeFile("src/new.ts", "new\n");
  await child.removeFile("src/gone.ts");
  const diff = await primary.worktreeDiff("d1");
  assert.deepEqual(diff.files, ["M src/a.ts", "A src/new.ts", "D src/gone.ts"].sort((a, b) => a.slice(2).localeCompare(b.slice(2))));
  assert.match(diff.patch, /-one\n\+two/);
  const applied = await primary.integrateWorktree("d1", { mode: "apply" });
  assert.equal(applied.ok, true, applied.output);
  assert.equal(readFileSync(join(root, "src/a.ts"), "utf8"), "two\n");
  assert.equal(readFileSync(join(root, "src/new.ts"), "utf8"), "new\n");
  assert.equal(existsSync(join(root, "src/gone.ts")), false);
  assert.equal(git(root, "diff", "--cached", "--name-only"), "", "apply does not stage anything");
});

test("apply refuses all of a patch that conflicts and names the files", async (t) => {
  const root = tempProject({ "src/a.ts": "one\n", "src/b.ts": "b\n" });
  const primary = new HostWorkbench({ root, stateDir: tempState() });
  t.after(() => primary.dispose());
  const child = await primary.createWorktree({ name: "d1", session: "s1" });
  await child.writeFile("src/a.ts", "child\n");
  await child.writeFile("src/b.ts", "b2\n");
  writeFileSync(join(root, "src/a.ts"), "lead\n");
  const result = await primary.integrateWorktree("d1", { mode: "apply" });
  assert.equal(result.ok, false);
  assert.deepEqual(result.conflicts, ["src/a.ts"]);
  assert.equal(readFileSync(join(root, "src/b.ts"), "utf8"), "b\n", "nothing was applied");
});

test("merge commits the worktree's work and merges it; conflicts are reported and left to resolve", async (t) => {
  const root = tempProject({ "src/a.ts": "one\n", "src/b.ts": "b\n" });
  const primary = new HostWorkbench({ root, stateDir: tempState() });
  t.after(() => primary.dispose());
  const clean = await primary.createWorktree({ name: "clean", session: "s1" });
  await clean.writeFile("src/b.ts", "b2\n");
  const merged = await primary.integrateWorktree("clean");
  assert.equal(merged.ok, true, merged.output);
  assert.equal(readFileSync(join(root, "src/b.ts"), "utf8"), "b2\n");
  assert.match(git(root, "log", "--format=%s", "-1"), /Merge lether\/s1\/clean/);

  const clash = await primary.createWorktree({ name: "clash", session: "s1" });
  await clash.writeFile("src/a.ts", "child\n");
  writeFileSync(join(root, "src/a.ts"), "lead\n");
  git(root, "-c", "user.name=T", "-c", "user.email=t@l", "commit", "-qam", "lead change");
  const conflicted = await primary.integrateWorktree("clash");
  assert.equal(conflicted.ok, false);
  assert.deepEqual(conflicted.conflicts, ["src/a.ts"]);
  assert.equal(conflicted.inProgress, true);
  assert.match(readFileSync(join(root, "src/a.ts"), "utf8"), /<<<<<<<[\s\S]*lead[\s\S]*child/);
  await primary.abortMerge();
  assert.equal(readFileSync(join(root, "src/a.ts"), "utf8"), "lead\n");
});

test("remove stops what runs in a worktree and deletes it", async (t) => {
  const root = tempProject({ "a.txt": "a\n" });
  const primary = new HostWorkbench({ root, stateDir: tempState() });
  t.after(() => primary.dispose());
  const child = await primary.createWorktree({ name: "d1", session: "s1" });
  const job = await child.shell("sleep 300", { background: true });
  assert.ok(job.background);
  await primary.removeWorktree("d1", { deleteBranch: true });
  assert.equal(existsSync(child.root), false);
  assert.ok(child.backgroundJobs().every((entry) => entry.status !== "running"));
  assert.equal(git(root, "branch", "--list", "lether/*"), "");
  assert.deepEqual(await primary.listWorktrees(), []);
});

test("outside a git repository worktrees are refused with a reason", async (t) => {
  const primary = new HostWorkbench({ root: tempProject({ "a.txt": "a\n" }, { git: false }), stateDir: tempState() });
  t.after(() => primary.dispose());
  await assert.rejects(primary.createWorktree({ name: "d1", session: "s1" }), /needs a git repository.*git init/);
  await assert.rejects(primary.listWorktrees(), /needs a git repository/);
});
