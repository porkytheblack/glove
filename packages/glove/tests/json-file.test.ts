import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JsonFile } from "../src/json-file";

async function folder(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "glove-json-file-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a file is read, changed and removed", () => folder(async (dir) => {
  const file = new JsonFile<{ n: number }>(join(dir, "deep", "state.json"));
  assert.equal(await file.read(), undefined);
  assert.equal(await file.update((now) => ({ next: { n: (now?.n ?? 0) + 1 }, result: "first" })), "first");
  assert.deepEqual(await file.read(), { n: 1 });
  assert.equal((await stat(file.path)).mode & 0o777, 0o600);
  assert.equal(await file.remove(), true);
  assert.equal(await file.remove(), false);
  assert.deepEqual(await readdir(join(dir, "deep")), []);
}));

test("changes made at once all count, across instances", () => folder(async (dir) => {
  const path = join(dir, "state.json");
  await Promise.all(Array.from({ length: 40 }, () =>
    new JsonFile<{ n: number }>(path).update((now) => ({ next: { n: (now?.n ?? 0) + 1 }, result: undefined }))));
  assert.deepEqual(await new JsonFile<{ n: number }>(path).read(), { n: 40 });
}));

test("changes made at once from two processes all count", () => folder(async (dir) => {
  const path = join(dir, "state.json");
  const script = join(dir, "count.mts");
  await writeFile(script, `
    import { JsonFile } from ${JSON.stringify(new URL("../src/json-file.ts", import.meta.url).href)};
    const file = new JsonFile(process.argv[2]);
    for (let i = 0; i < 25; i++) await file.update((now) => ({ next: { n: (now?.n ?? 0) + 1 }, result: undefined }));
  `);
  const run = () => new Promise<void>((done, fail) => {
    const child = fork(script, [path], { execArgv: ["--import", "tsx"], cwd: new URL("..", import.meta.url).pathname });
    child.once("exit", (code) => code === 0 ? done() : fail(new Error(`exit ${code}`)));
  });
  await Promise.all([run(), run()]);
  assert.deepEqual(await new JsonFile<{ n: number }>(path).read(), { n: 50 });
}));

test("a change that throws, or gives nothing, leaves the file and the lock as they were", () => folder(async (dir) => {
  const file = new JsonFile<{ n: number }>(join(dir, "state.json"));
  await file.update(() => ({ next: { n: 1 }, result: undefined }));
  await assert.rejects(file.update(() => { throw new Error("no"); }), /no/);
  assert.equal(await file.update((now) => ({ result: now?.n })), 1);
  assert.deepEqual(await readdir(dir), ["state.json"]);
}));

test("a lock left behind by a process that is gone, or an old one, is cleared", () => folder(async (dir) => {
  const { hostname } = await import("node:os");
  const file = new JsonFile<{ n: number }>(join(dir, "state.json"), { lockTimeoutMs: 400 });
  // No process has this id: it is past the largest one any system gives out.
  await writeFile(`${file.path}.lock`, `99999999 ${hostname()} x`);
  await file.update(() => ({ next: { n: 1 }, result: undefined }));

  await writeFile(`${file.path}.lock`, `1 another-machine x`);
  await assert.rejects(file.update(() => ({ next: { n: 2 }, result: undefined })), /Timed out/);
  const old = new Date(Date.now() - 60_000);
  await utimes(`${file.path}.lock`, old, old);
  await file.update(() => ({ next: { n: 3 }, result: undefined }));
  assert.deepEqual(await file.read(), { n: 3 });
}));

test("a process that lost its lock writes nothing", () => folder(async (dir) => {
  const file = new JsonFile<{ n: number }>(join(dir, "state.json"));
  await file.update(() => ({ next: { n: 1 }, result: undefined }));
  await assert.rejects(file.update(async () => {
    await writeFile(`${file.path}.lock`, "1 another-machine y");
    return { next: { n: 2 }, result: undefined };
  }), /Lost the lock/);
  assert.equal(await readFile(`${file.path}.lock`, "utf8"), "1 another-machine y");
  assert.deepEqual(await file.read(), { n: 1 });
}));

test("a file that isn't JSON is reported and never replaced", () => folder(async (dir) => {
  const path = join(dir, "state.json");
  await writeFile(path, "{ half");
  const file = new JsonFile<{ n: number }>(path);
  await assert.rejects(file.update(() => ({ next: { n: 1 }, result: undefined })), /readable JSON/);
  assert.equal(await readFile(path, "utf8"), "{ half");
}));
