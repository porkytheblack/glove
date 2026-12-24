import assert from "node:assert/strict";
import test from "node:test";
import { EvidenceStore, detectCheckProfile, recogniseCheck, summarise } from "../src/index.js";
import { tempProject } from "./helpers.js";

test("evidence is fresh only on the tree it ran against", () => {
  const store = new EvidenceStore();
  const record = store.record({ check: "test", scope: ".", tree: "aaa", exit: 0, summary: "3 passed", durationMs: 10 });
  assert.equal(store.fresh("test", ".", "aaa")?.id, record.id);
  assert.equal(store.fresh("test", ".", "bbb"), undefined);
  assert.equal(store.satisfies({ kind: "check", check: "test" }, "aaa"), "E1");
  assert.equal(store.satisfies({ kind: "check", check: "test" }, "bbb"), undefined);
});

test("a later failure on the same tree replaces an earlier pass", () => {
  const store = new EvidenceStore();
  store.record({ check: "test", scope: ".", tree: "aaa", exit: 0, summary: "ok", durationMs: 1 });
  store.record({ check: "test", scope: ".", tree: "aaa", exit: 1, summary: "1 failed", durationMs: 1 });
  assert.equal(store.fresh("test", ".", "aaa"), undefined);
  assert.equal(store.latest("test", ".", "aaa")?.exit, 1);
});

test("the store survives a round trip and keeps counting", () => {
  const store = new EvidenceStore();
  store.record({ check: "pnpm lint", scope: ".", tree: "aaa", exit: 0, summary: "ok", durationMs: 1 });
  const copy = EvidenceStore.from(JSON.parse(JSON.stringify(store.toJSON())));
  assert.equal(copy.satisfies({ kind: "command", command: "pnpm lint" }, "aaa"), "E1");
  assert.equal(copy.record({ check: "test", scope: ".", tree: "aaa", exit: 0, summary: "ok", durationMs: 1 }).id, "E2");
});

test("the check profile comes from the manifest, and overrides win", () => {
  const root = tempProject({
    "package.json": JSON.stringify({ scripts: { test: "vitest run", typecheck: "tsc --noEmit", lint: "eslint ." } }),
    "pnpm-lock.yaml": "",
  }, { git: false });
  assert.deepEqual(detectCheckProfile(root), { test: "pnpm run test", typecheck: "pnpm run typecheck", lint: "pnpm run lint" });
  const overridden = detectCheckProfile(root, { test: "pnpm vitest run --changed" });
  assert.equal(overridden.test, "pnpm vitest run --changed");
  assert.equal(recogniseCheck(overridden, "pnpm  run   typecheck"), "typecheck");
  assert.equal(recogniseCheck(overridden, "pnpm run typecheck --watch"), undefined);
});

test("the placeholder npm test script is not a check", () => {
  const root = tempProject({ "package.json": JSON.stringify({ scripts: { test: "echo \"Error: no test specified\" && exit 1" } }) }, { git: false });
  assert.deepEqual(detectCheckProfile(root), {});
});

test("summaries count passes and failures in either word order", () => {
  assert.equal(summarise("running\n# tests 12\n# pass 12\n# fail 0\n", 0), "12 passed, 0 failed");
  assert.equal(summarise("Tests  3 failed | 41 passed (44)\n", 1), "41 passed, 3 failed");
  assert.equal(summarise("5 passing (20ms)\n", 0), "5 passed, 0 failed");
  assert.equal(summarise("", 0), "exit 0");
  assert.match(summarise("src/a.ts(3,1): error TS2322: nope\n", 2), /^exit 2: .*TS2322/);
});
