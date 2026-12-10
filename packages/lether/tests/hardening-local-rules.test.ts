import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { appendLocalRule } from "../src/config/index.js";
import { tempState } from "./helpers.js";

const LOCAL = resolve(dirname(fileURLToPath(import.meta.url)), "../src/config/local.ts");

function settingsOf(root: string): { permissions?: { allow?: string[] } } {
  return JSON.parse(readFileSync(join(root, ".lether", "settings.local.json"), "utf8"));
}

function lockOf(root: string): string {
  return join(root, ".lether", "settings.local.json.lock");
}

test("a rule is not written while another writer holds the lock, and the lock is left alone", () => {
  const root = tempState();
  mkdirSync(join(root, ".lether"), { recursive: true });
  writeFileSync(lockOf(root), "another writer\n");
  const result = appendLocalRule(root, "allow", "shell(ls)", { lockWaitMs: 100 });
  assert.equal(result.ok, false);
  assert.match(result.error!, /being changed by another Lether process/);
  assert.equal(existsSync(result.path), false, "nothing was written behind the other writer's back");
  assert.equal(readFileSync(lockOf(root), "utf8"), "another writer\n");
});

test("a lock left by a process that died is taken over once it is old enough", () => {
  const root = tempState();
  mkdirSync(join(root, ".lether"), { recursive: true });
  writeFileSync(lockOf(root), "dead writer\n");
  const old = (Date.now() - 60_000) / 1000;
  utimesSync(lockOf(root), old, old);
  const result = appendLocalRule(root, "allow", "shell(ls)", { lockWaitMs: 100, staleLockMs: 5_000 });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(settingsOf(root).permissions?.allow, ["shell(ls)"]);
  assert.equal(existsSync(lockOf(root)), false, "the lock is released afterwards");
});

test("rules added by several processes at once are all kept", async () => {
  const root = tempState();
  const writers = 6;
  const each = 8;
  const script = `
    const { appendLocalRule } = await import(${JSON.stringify(LOCAL)});
    const id = process.argv[process.argv.length - 1];
    for (let i = 0; i < ${each}; i++) {
      const result = appendLocalRule(${JSON.stringify(root)}, "allow", "shell(echo " + id + "-" + i + ")", { lockWaitMs: 10000 });
      if (!result.ok) { console.error(result.error); process.exit(1); }
    }
  `;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const codes = await Promise.all(Array.from({ length: writers }, (_, id) => new Promise<number | null>((done) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script, String(id)], { env, stdio: ["ignore", "ignore", "inherit"] });
    child.on("close", done);
  })));
  assert.deepEqual(codes, Array(writers).fill(0));
  const allow = settingsOf(root).permissions?.allow ?? [];
  assert.equal(allow.length, writers * each, `kept ${allow.length} of ${writers * each}`);
  assert.equal(new Set(allow).size, writers * each);
  assert.equal(existsSync(lockOf(root)), false);
});
