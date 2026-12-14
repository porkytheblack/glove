import assert from "node:assert/strict";
import fs, { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { appendLocalRule, loadSettings } from "../src/config/index.js";
import { json, tempHome } from "./config-helpers.js";

test("a writer that finds a stale lock does not remove one another writer took over in the meantime", () => {
  const root = tempHome({});
  mkdirSync(join(root, ".lether"));
  const lock = join(root, ".lether/settings.local.json.lock");
  writeFileSync(lock, "999999 left-by-a-dead-process\n");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const other = "424242 the-other-writer\n";
  const mutable = fs as { statSync: typeof fs.statSync };
  const statSync = fs.statSync;
  let raced = false;
  // Between this writer's look at the stale lock and its removal, another writer replaces it with its own.
  mutable.statSync = ((path: fs.PathLike, ...rest: unknown[]) => {
    const seen = (statSync as (...args: unknown[]) => fs.Stats)(path, ...rest);
    if (!raced && String(path) === lock) {
      raced = true;
      fs.unlinkSync(lock);
      fs.writeFileSync(lock, other);
    }
    return seen;
  }) as typeof fs.statSync;
  syncBuiltinESMExports();
  let result;
  try {
    result = appendLocalRule(root, "allow", "shell(make)", { lockWaitMs: 300 });
  } finally {
    mutable.statSync = statSync;
    syncBuiltinESMExports();
  }
  assert.equal(raced, true);
  assert.equal(result.ok, false, "it wrote while the other writer held the lock");
  assert.equal(readFileSync(lock, "utf8"), other, "the other writer's lock was removed");
});

test("a stale lock left by a writer that died is still taken over", () => {
  const root = tempHome({});
  mkdirSync(join(root, ".lether"));
  const lock = join(root, ".lether/settings.local.json.lock");
  writeFileSync(lock, "999999 left-by-a-dead-process\n");
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const result = appendLocalRule(root, "allow", "shell(make)", { lockWaitMs: 300 });
  assert.equal(result.ok, true, result.error);
  assert.match(readFileSync(join(root, ".lether/settings.local.json"), "utf8"), /shell\(make\)/);
  assert.throws(() => readFileSync(lock), /ENOENT/, "the lock is released");
});

test("models.classify is not a role: nothing classifies with a model, so settings say it is ignored", () => {
  const home = tempHome({ ".lether/settings.json": json({ models: { lead: "big", classify: "small" } }) });
  const root = tempHome({});
  const loaded = loadSettings({ root, home, projectTrusted: true });
  assert.deepEqual(loaded.settings.models, { lead: "big" });
  assert.ok(loaded.notes.some((note) => /models\.classify: not a model role \(lead, explore, plan, verifier, compact\); ignored\./.test(note)), loaded.notes.join("\n"));
});
