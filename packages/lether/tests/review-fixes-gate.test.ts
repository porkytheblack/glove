import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HostWorkbench, verifyTool } from "../src/index.js";
import { completionGate } from "../src/gate.js";
import { bench, text } from "./core-helpers.js";
import { tempProject, tempState } from "./helpers.js";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, stdio: "pipe" }).toString();
}

/** An embedded repository (its own .git, not a submodule) at `path` under `root`, with one commit. */
function embed(root: string, path: string, files: Record<string, string>): string {
  const dir = join(root, path);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q");
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(dir, name, ".."), { recursive: true });
    writeFileSync(join(dir, name), content);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
}

// ── C: embedded repositories and the tree oid ───────────────────────────

test("review C: a write inside an embedded repository changes the tree oid, and the change is listed", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  embed(root, "vendor/lib", { "x.txt": "x\n" });
  const wb = new HostWorkbench({ root, stateDir: tempState() });
  try {
    const before = await wb.treeOid();
    assert.equal(await wb.treeOid(), before, "stable while nothing changes");
    writeFileSync(join(root, "vendor/lib/x.txt"), "x changed\n");
    const after = await wb.treeOid();
    assert.notEqual(after, before, "a write inside vendor/lib/ must change the key");
    assert.deepEqual(await wb.changedBetween(before, after), ["M vendor/lib/x.txt"]);
    writeFileSync(join(root, "vendor/lib/new.txt"), "new\n");
    const added = await wb.treeOid();
    assert.deepEqual(await wb.changedBetween(after, added), ["A vendor/lib/new.txt"]);
    // A commit inside the embedded repository that leaves its files as they are changes nothing.
    git(join(root, "vendor/lib"), "add", "-A");
    git(join(root, "vendor/lib"), "commit", "-qm", "two");
    assert.equal(await wb.treeOid(), added);
    // Rewind still works: the embedded repository's files come back as they were.
    await wb.restore(before);
    assert.equal(readFileSync(join(root, "vendor/lib/x.txt"), "utf8"), "x\n");
    assert.equal(await wb.treeOid(), before);
  } finally {
    await wb.dispose();
  }
});

test("review C: embedded repositories nested in embedded repositories are keyed too, and the common case is unchanged", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const plain = new HostWorkbench({ root, stateDir: tempState() });
  const outerOnly = await plain.treeOid();
  // No embedded repository: the oid is the plain tree of the files.
  assert.equal(outerOnly, git(root, "rev-parse", "HEAD^{tree}").trim());
  await plain.dispose();

  const lib = embed(root, "vendor/lib", { "x.txt": "x\n" });
  embed(lib, "deep", { "d.txt": "d\n" });
  const wb = new HostWorkbench({ root, stateDir: tempState() });
  try {
    const before = await wb.treeOid();
    writeFileSync(join(lib, "deep/d.txt"), "d changed\n");
    const after = await wb.treeOid();
    assert.notEqual(after, before);
    assert.deepEqual(await wb.changedBetween(before, after), ["M vendor/lib/deep/d.txt"]);
  } finally {
    await wb.dispose();
  }
});

test("review C: a root that is a directory inside the repository folds its embedded repositories at the right path", async () => {
  const top = tempProject({ "top.txt": "t\n", "app/a.txt": "a\n" });
  embed(top, "app/vendor/lib", { "x.txt": "x\n" });
  const wb = new HostWorkbench({ root: join(top, "app"), stateDir: tempState() });
  try {
    const before = await wb.treeOid();
    writeFileSync(join(top, "app/vendor/lib/x.txt"), "x changed\n");
    const after = await wb.treeOid();
    assert.deepEqual(await wb.changedBetween(before, after), ["M app/vendor/lib/x.txt"]);
  } finally {
    await wb.dispose();
  }
});

test("review C: passing evidence goes stale after a write inside an embedded repository, and the gate sees a change", async () => {
  const b = bench({ "package.json": JSON.stringify({ name: "p", scripts: {} }), "a.txt": "a\n" }, { checks: { test: "true" } });
  embed(b.root, "vendor/lib", { "x.txt": "x\n" });
  b.session.touched();
  const start = await b.session.treeAtStart();
  const first = await b.session.tree(true);
  assert.equal(first, start);
  b.session.evidence.record({ check: "test", scope: ".", tree: first, exit: 0, summary: "1 passed", durationMs: 1 });
  writeFileSync(join(b.root, "vendor/lib/x.txt"), "x changed\n");
  b.session.touched();
  const now = await b.session.tree(true);
  assert.notEqual(now, first);
  assert.equal(b.session.evidence.fresh("test", ".", now), undefined, "the old pass is stale");
  const gate = await completionGate(b.session, b.thread);
  assert.equal(gate.changed, true);
  assert.equal(gate.ok, false);
  assert.doesNotMatch(gate.report, /No files changed/);
});

// ── D: a scoped check result and the gate ───────────────────────────────

const MONOREPO: Record<string, string> = {
  "package.json": JSON.stringify({ name: "mono", private: true, workspaces: ["packages/*"] }, null, 2),
  "packages/a/package.json": JSON.stringify({ name: "a", type: "module", scripts: { test: "node --test" } }, null, 2),
  "packages/a/index.js": "export const a = 1;\n",
  "packages/a/test/a.test.js": "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { a } from \"../index.js\";\ntest(\"a\", () => assert.equal(a, 1));\n",
  "packages/b/package.json": JSON.stringify({ name: "b", type: "module", scripts: { test: "node --test" } }, null, 2),
  "packages/b/index.js": "export const b = 2;\n",
  "packages/b/test/b.test.js": "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\nimport { b } from \"../index.js\";\ntest(\"b\", () => assert.equal(b, 2));\n",
};

async function monorepo() {
  const b = bench(MONOREPO, { checks: { test: "node --test" }, rules: { allow: ["shell(node --test)"] } });
  await b.session.treeAtStart();
  writeFileSync(join(b.root, "packages/a/index.js"), "export const a = 1; // touched\n");
  writeFileSync(join(b.root, "packages/b/index.js"), "export const b = 2; // touched\n");
  b.session.touched();
  return b;
}

test("review D: test passing in packages/a does not satisfy the gate when packages/b changed too", async () => {
  const b = await monorepo();
  const out = await b.call(verifyTool(b.session, b.thread), { checks: ["test"], scope: "packages/a" });
  assert.match(text(out), /test in packages\/a: passed/);
  const gate = await completionGate(b.session, b.thread);
  assert.equal(gate.ok, false, `the gate passed with packages/b untested: ${gate.report}`);
  assert.doesNotMatch(gate.report, /Verified:\n- test:/);
  assert.match(gate.problems.join("\n"), /packages\/b\/index\.js/);
  assert.deepEqual(gate.runnable, [{ checks: ["test"], scope: "." }]);

  // Once packages/b passes on the same tree too, every changed file is covered.
  await b.call(verifyTool(b.session, b.thread), { checks: ["test"], scope: "packages/b" });
  const after = await completionGate(b.session, b.thread);
  assert.equal(after.ok, true, after.problems.join("; "));
  assert.match(after.report, /Verified:\n- test:/);
});

test("review D: a root-scoped pass covers everything, and a scoped pass covers a change inside its package", async () => {
  const b = await monorepo();
  const tree = await b.session.tree(true);
  b.session.evidence.record({ check: "test", scope: ".", tree, exit: 0, summary: "2 passed", durationMs: 1 });
  assert.equal((await completionGate(b.session, b.thread)).ok, true);

  const only = bench(MONOREPO, { checks: { test: "node --test" } });
  await only.session.treeAtStart();
  writeFileSync(join(only.root, "packages/a/index.js"), "export const a = 1; // touched\n");
  only.session.touched();
  const t2 = await only.session.tree(true);
  only.session.evidence.record({ check: "test", scope: "packages/a", tree: t2, exit: 0, summary: "1 passed", durationMs: 1 });
  const gate = await completionGate(only.session, only.thread);
  assert.equal(gate.ok, true, gate.problems.join("; "));
  // A scope that is only a prefix of a name ("packages/a" and "packages/ab") does not cover it.
  const near = bench({ ...MONOREPO, "packages/ab/package.json": JSON.stringify({ name: "ab" }) }, { checks: { test: "node --test" } });
  await near.session.treeAtStart();
  writeFileSync(join(near.root, "packages/ab/x.js"), "x\n");
  near.session.touched();
  const t3 = await near.session.tree(true);
  near.session.evidence.record({ check: "test", scope: "packages/a", tree: t3, exit: 0, summary: "1 passed", durationMs: 1 });
  assert.equal((await completionGate(near.session, near.thread)).ok, false);
});
