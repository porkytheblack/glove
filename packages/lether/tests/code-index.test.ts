import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { CodeIndex } from "../src/code/code-index.js";
import { HostWorkbench } from "../src/workbench.js";
import { TS_WORKSPACE } from "./code-helpers.js";
import { tempProject, tempState } from "./helpers.js";

const here = dirname(fileURLToPath(import.meta.url));

function indexFor(root: string, stateDir = tempState()) {
  return new CodeIndex(new HostWorkbench({ root, stateDir }), { listTtlMs: 0 });
}

test("the index finds definitions, name-based references, callers and enclosing symbols, and skips ignored files", async () => {
  const root = tempProject({ ...TS_WORKSPACE, "node_modules/junk/index.ts": "export function createRefund() {}\n" });
  const index = indexFor(root);
  try {
    const status = await index.refresh(30_000);
    assert.equal(status.complete, true);
    assert.equal(status.files, 7, "the ignored node_modules file and non-source files are not indexed");

    const defs = await index.definitions("createRefund");
    assert.deepEqual(defs.symbols.map((symbol) => `${symbol.path}:${symbol.line}`), ["packages/api/src/refunds/service.ts:14"]);
    const method = await index.definitions("RefundService.create");
    assert.deepEqual(method.symbols.map((symbol) => `${symbol.path}:${symbol.line} ${symbol.container}`), ["packages/api/src/refunds/service.ts:8 RefundService"]);

    const callers = await index.callersOf("createRefund");
    assert.equal(callers.summary, "`createRefund` has 3 callers in 1 file");
    assert.deepEqual(callers.sites.map((site) => `${site.path}:${site.line} ${site.enclosing}`), [
      "packages/api/src/routes.ts:4 handle", "packages/api/src/routes.ts:8 retry", "packages/api/src/routes.ts:9 retry",
    ]);
    const types = await index.callersOf("Database");
    assert.ok(types.total >= 2 && types.summary.includes("references"), "a class is counted where it is named or constructed");

    assert.equal(await index.enclosingSymbol("packages/api/src/refunds/service.ts", 9), "RefundService.create");
    assert.equal(await index.enclosingSymbol("packages/api/src/refunds/service.ts", 5, 10), "RefundService");
    assert.equal(await index.enclosingSymbol("packages/api/src/refunds/service.ts", 1), undefined);
  } finally {
    await index.close();
  }
});

test("indexing is incremental by content hash, and a file not indexed yet is parsed on demand", async () => {
  const root = tempProject(TS_WORKSPACE);
  const stateDir = tempState();
  const first = indexFor(root, stateDir);
  await first.refresh(30_000);
  await first.close();

  // A new process: everything is in the database already.
  const second = indexFor(root, stateDir);
  try {
    const db = await second.database();
    const before = new Map(db.files().map((row) => [row.path, row.id]));
    const util = "packages/api/src/util.ts";
    writeFileSync(join(root, util), "export function validate(amount: number, max = 10): void {}\nexport function clamp(n: number) { return n; }\n");
    const routes = "packages/api/src/routes.ts";
    const content = TS_WORKSPACE[routes]!;
    writeFileSync(join(root, routes), content); // same content, new mtime
    await second.refresh(30_000);
    const after = new Map(db.files().map((row) => [row.path, row.id]));
    assert.notEqual(after.get(util), before.get(util), "a changed file is re-indexed");
    assert.equal(after.get(routes), before.get(routes), "a touched file with the same hash is not");
    assert.equal(after.get("packages/db/src/database.ts"), before.get("packages/db/src/database.ts"));
    assert.deepEqual((await second.definitions("clamp")).symbols.map((symbol) => symbol.line), [2]);

    // On demand: a file written after the last refresh is outlined at once.
    writeFileSync(join(root, "packages/api/src/fresh.ts"), "export class Fresh { go() {} }\n");
    const outline = await second.outline("packages/api/src/fresh.ts");
    assert.deepEqual(outline!.map((symbol) => symbol.name), ["Fresh", "go"]);

    const removed = "packages/api/src/legacy.js";
    spawnSync("git", ["rm", "-q", removed], { cwd: root });
    second.invalidate();
    await second.refresh(30_000);
    assert.equal(db.file(removed), undefined, "a deleted file leaves the index");
  } finally {
    await second.close();
  }
});

test("a tracked symlink to a file outside the root is not indexed", async () => {
  const outside = tempProject({ "secret.ts": "export const apiKey = \"sk-live\";\n" }, { git: false });
  const root = tempProject({ "src/a.ts": "export const a = 1;\n" });
  symlinkSync(join(outside, "secret.ts"), join(root, "src/linked.ts"));
  spawnSync("git", ["add", "src/linked.ts"], { cwd: root });
  const index = indexFor(root);
  try {
    await index.refresh(30_000);
    assert.deepEqual((await index.definitions("apiKey")).symbols, []);
    assert.equal(await index.outline("src/linked.ts"), undefined);
  } finally {
    await index.close();
  }
});

test("a refresh stops at its time budget and the background warm finishes the job", async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 120; i++) files[`src/f${i}.ts`] = `export function f${i}(x: number) { return f${(i + 1) % 120}(x); }\n`;
  const root = tempProject(files);
  const index = indexFor(root);
  try {
    const partial = await index.refresh(0);
    assert.equal(partial.complete, false);
    assert.ok(partial.indexed < 120);
    await index.warm(20);
    const done = await index.refresh(0);
    assert.equal(done.complete, true);
    assert.equal(done.indexed, 120);
  } finally {
    await index.close();
  }
});

test("loading node:sqlite does not print its experimental warning", () => {
  const script = `import { loadSqlite } from ${JSON.stringify(resolve(here, "../src/code/db.ts"))};\nawait loadSqlite();\nprocess.emitWarning("other warning");\n`;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { cwd: resolve(here, ".."), env, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stderr, /SQLite is an experimental feature/);
  assert.match(result.stderr, /other warning/, "other warnings still pass through");
});

test("scale: indexing packages/glove/src of this repository", { timeout: 180_000 }, async () => {
  const root = resolve(here, "../../glove/src");
  const index = new CodeIndex(new HostWorkbench({ root, stateDir: tempState() }));
  try {
    const started = Date.now();
    const status = await index.refresh(150_000);
    const elapsed = Date.now() - started;
    assert.equal(status.complete, true);
    assert.ok(status.files >= 15, `${status.files} files`);
    // Generous: the machine is shared. Locally this takes well under two seconds.
    assert.ok(elapsed < 60_000, `indexing took ${elapsed} ms`);
    const glove = await index.definitions("Glove");
    assert.ok(glove.symbols.some((symbol) => symbol.path === "glove.ts" && symbol.kind === "class" && symbol.exported), JSON.stringify(glove.symbols));
    const fold = await index.definitions("Glove.fold");
    assert.ok(fold.symbols.some((symbol) => symbol.path === "glove.ts" && symbol.kind === "method"));
    const store = await index.definitions("StoreAdapter");
    assert.ok(store.symbols.some((symbol) => symbol.kind === "interface" && symbol.exported));
    const refs = await index.references("StoreAdapter");
    assert.ok(refs.files >= 3, `${refs.files} files mention StoreAdapter`);
    const again = Date.now();
    await index.refresh(150_000);
    assert.ok(Date.now() - again < 15_000, "a refresh with nothing changed is quick");
  } finally {
    await index.close();
  }
});
