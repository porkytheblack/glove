import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HostWorkbench, type ExternalChange } from "../src/workbench/index.js";
import { tempProject, tempState } from "./helpers.js";
import { sleep, until } from "./wb-helpers.js";

async function watched(files: Record<string, string>) {
  const root = tempProject(files);
  const bench = new HostWorkbench({ root, stateDir: tempState() });
  const changes: ExternalChange[] = [];
  bench.onExternalChange((change) => changes.push(change), { debounceMs: 150 });
  await bench.watching();
  // Let the recursive watch settle on every directory before anything changes.
  await sleep(300);
  return { root, bench, changes, paths: () => changes.filter((change) => change.kind === "files").flatMap((change) => change.paths) };
}

test("an edit made outside Lether is reported once, batched", async (t) => {
  const { root, bench, changes, paths } = await watched({ "src/a.ts": "a\n", "src/b.ts": "b\n", ".gitignore": "dist\n" });
  t.after(() => bench.dispose());
  writeFileSync(join(root, "src/a.ts"), "edited\n");
  writeFileSync(join(root, "src/b.ts"), "edited\n");
  assert.ok(await until(() => paths().includes("src/b.ts")), JSON.stringify(changes));
  assert.deepEqual([...new Set(paths())].sort(), ["src/a.ts", "src/b.ts"]);
  assert.ok(changes.length <= 2, "debounced into few batches");
});

test("Lether's own writes and what its commands change are not external; ignored paths never are", async (t) => {
  const { root, bench, paths } = await watched({ "src/a.ts": "a\n", ".gitignore": "dist\n" });
  t.after(() => bench.dispose());
  await bench.writeFile("src/a.ts", "by lether\n");
  await bench.exec("echo made > src/made.ts");
  await bench.shell("echo shelled > src/shelled.ts");
  mkdirSync(join(root, "node_modules/pkg"), { recursive: true });
  writeFileSync(join(root, "node_modules/pkg/index.js"), "x\n");
  mkdirSync(join(root, "dist"), { recursive: true });
  writeFileSync(join(root, "dist/out.js"), "x\n");
  await sleep(1500);
  writeFileSync(join(root, "src/outside.ts"), "x\n");
  assert.ok(await until(() => paths().includes("src/outside.ts")));
  await sleep(400);
  assert.deepEqual([...new Set(paths())], ["src/outside.ts"]);
});

test("an external edit to a file Lether wrote is reported", async (t) => {
  const { root, bench, paths } = await watched({ "src/a.ts": "a\n" });
  t.after(() => bench.dispose());
  await bench.writeFile("src/a.ts", "by lether\n");
  await sleep(1200);
  writeFileSync(join(root, "src/a.ts"), "by someone else\n");
  assert.ok(await until(() => paths().includes("src/a.ts")));
});

test("a branch switch outside Lether is reported; one Lether makes is not", async (t) => {
  const { root, bench, changes } = await watched({ "a.txt": "a\n" });
  t.after(() => bench.dispose());
  execFileSync("git", ["checkout", "-q", "-b", "feature"], { cwd: root });
  assert.ok(await until(() => changes.some((change) => change.kind === "branch")), JSON.stringify(changes));
  const branch = changes.find((change) => change.kind === "branch")!;
  assert.equal(branch.branch, "feature");
  assert.equal(branch.previous, "main");
  await sleep(500);
  await bench.exec("git checkout -q main");
  await sleep(1500);
  assert.equal(changes.filter((change) => change.kind === "branch").length, 1);
});

test("dispose stops the watcher", async () => {
  const { root, bench, changes } = await watched({ "a.txt": "a\n" });
  await bench.dispose();
  writeFileSync(join(root, "a.txt"), "after\n");
  await sleep(800);
  assert.deepEqual(changes, []);
  assert.throws(() => bench.onExternalChange(() => {}), /disposed/);
});
