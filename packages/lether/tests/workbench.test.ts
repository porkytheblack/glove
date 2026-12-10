import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HostWorkbench, PathError } from "../src/index.js";
import { tempProject, tempState } from "./helpers.js";

test("paths are confined to the root, links included", () => {
  const root = tempProject({ "src/a.ts": "a\n" }, { git: false });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  assert.equal(bench.relative("./src/../src/a.ts"), "src/a.ts");
  assert.throws(() => bench.resolve("../outside.txt"), PathError);
  assert.throws(() => bench.resolve("/etc/passwd"), PathError);
  symlinkSync("/etc", join(root, "escape"));
  assert.throws(() => bench.resolve("escape/passwd"), /through a link/);
});

test("the shell keeps its working directory, inside the root", async () => {
  const root = tempProject({ "packages/api/x.txt": "x\n" }, { git: false });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  await bench.exec("cd packages/api");
  assert.equal(bench.cwd, "packages/api");
  assert.equal((await bench.exec("cat x.txt")).output.trim(), "x");
  await bench.exec("cd /tmp");
  assert.equal(bench.cwd, "packages/api", "a cd out of the project does not carry over");
  assert.equal((await bench.exec("exit 3")).exit, 3);
});

test("long output is cut in the middle and kept whole in a log", async () => {
  const root = tempProject({ "a.txt": "a\n" }, { git: false });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  const result = await bench.exec("for i in $(seq 1 5000); do echo line-$i; done", { maxOutput: 400 });
  assert.equal(result.truncated, true);
  assert.match(result.output, /^line-1\n/);
  assert.match(result.output, /line-5000\n?$/);
  assert.match(result.output, /characters omitted/);
  assert.equal(readFileSync(result.log!, "utf8").split("\n").filter(Boolean).length, 5000);
});

test("a command that runs too long is killed", async () => {
  const root = tempProject({ "a.txt": "a\n" }, { git: false });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  const result = await bench.exec("sleep 30", { timeoutMs: 300 });
  assert.equal(result.timedOut, true);
  assert.notEqual(result.exit, 0);
  assert.ok(result.durationMs < 5000);
});

test("the tree oid follows content, sees untracked files, and leaves the user's index alone", async () => {
  const root = tempProject({ "src/a.ts": "one\n", ".gitignore": "dist\n" });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  const first = await bench.treeOid();
  assert.equal(await bench.treeOid(), first);
  writeFileSync(join(root, "src/a.ts"), "two\n");
  const second = await bench.treeOid();
  assert.notEqual(second, first);
  writeFileSync(join(root, "src/new.ts"), "new\n");
  const third = await bench.treeOid();
  assert.notEqual(third, second);
  await bench.writeFile("dist/out.js", "ignored\n");
  assert.equal(await bench.treeOid(), third, "ignored files do not move the tree");
  writeFileSync(join(root, "src/a.ts"), "one\n");
  await bench.removeFile("src/new.ts");
  assert.equal(await bench.treeOid(), first, "the same content is the same tree");
  assert.equal(execFileSync("git", ["diff", "--cached", "--name-only"], { cwd: root }).toString().trim(), "", "nothing was staged in the user's index");
});

test("checkpoint and restore bring files back, added ones removed", async () => {
  const root = tempProject({ "src/a.ts": "one\n" });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  const saved = await bench.checkpoint("before the change", "s1");
  await bench.writeFile("src/a.ts", "broken\n");
  await bench.writeFile("src/extra.ts", "extra\n");
  const changed = await bench.treeOid();
  assert.deepEqual(await bench.changedBetween(saved.tree, changed), ["M src/a.ts", "A src/extra.ts"]);
  await bench.restore(saved.tree);
  assert.equal(readFileSync(join(root, "src/a.ts"), "utf8"), "one\n");
  assert.equal(existsSync(join(root, "src/extra.ts")), false);
  assert.equal(await bench.treeOid(), saved.tree);
  assert.match(execFileSync("git", ["log", "--format=%s", "refs/lether/checkpoints/s1"], { cwd: root }).toString(), /before the change/);
});

test("a directory that is not a repository still gets tree oids", async () => {
  const root = tempProject({ "a.txt": "one\n" }, { git: false });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  assert.equal(await bench.isRepository(), false);
  const first = await bench.treeOid();
  writeFileSync(join(root, "a.txt"), "two\n");
  assert.notEqual(await bench.treeOid(), first);
  assert.equal(existsSync(join(root, ".git")), false, "no repository is created in the project");
  assert.deepEqual(await bench.listFiles(), ["a.txt"]);
});

test("a failing node test run is a failure even when Lether itself runs under a test runner", async () => {
  const root = tempProject({
    "package.json": "{\"type\":\"module\"}",
    "test/a.test.js": "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\ntest(\"fails\", () => { assert.equal(1, 2); });\n",
  }, { git: false });
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  assert.ok(process.env.NODE_TEST_CONTEXT, "this test is only meaningful under node --test");
  assert.equal((await bench.exec("node --test")).exit, 1);
  assert.equal((await bench.run("bash", ["-c", "node --test"])).exit, 1);
});
