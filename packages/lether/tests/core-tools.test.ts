import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { unifiedDiff } from "../src/diff.js";
import { inspectChange, isTestPath } from "../src/falsegreen.js";
import { manifestLocator } from "../src/location.js";
import { editTool, grepTool, readTool, shellSummary, submitReviewTool, writeTool, type Review } from "../src/tools.js";
import { HookBus } from "../src/index.js";
import { bench, text } from "./core-helpers.js";
import { tempProject, tempState } from "./helpers.js";
import { HostWorkbench } from "../src/workbench.js";

test("core: read takes several files and ranges in one call, and says what it read", async () => {
  const { session, call, thread } = bench({ "a.txt": "one\ntwo\nthree\n", "src/b.ts": "export const b = 1;\n" });
  const result = await call(readTool(session, thread), { files: [{ path: "a.txt", offset: 2, limit: 1 }, { path: "src/b.ts" }, { path: "a.txt", offset: 3, limit: 1 }] });
  assert.equal(result.status, "success");
  assert.equal(text(result), "==> a.txt (lines 2-2 of 4) <==\n2\ttwo\n\n==> src/b.ts <==\n1\texport const b = 1;\n2\t\n\n==> a.txt (lines 3-3 of 4) <==\n3\tthree");
  assert.equal(result.generateSummaryArgs && (result.generateSummaryArgs as { summary: string }).summary, "read a.txt:2-2, src/b.ts:1-2, a.txt:3-3");
  // Both files count as read for the edit rule.
  assert.ok(session.readHash("src/b.ts"));

  const partial = await call(readTool(session, thread), { files: [{ path: "a.txt" }, { path: "missing.txt" }] });
  assert.equal(partial.status, "error");
  assert.match(text(partial), /==> a\.txt <==\n1\tone/);
  assert.match(text(partial), /==> missing\.txt <==\nmissing\.txt does not exist\./);
  assert.match(text(await call(readTool(session, thread), {})), /Give path, or files/);
});

test("core: a large read stops at a line boundary and says where to go on", async () => {
  const lines = Array.from({ length: 3000 }, (_, index) => `line ${index + 1} ${"x".repeat(20)}`).join("\n");
  const { session, call, thread } = bench({ "big.txt": lines });
  const result = text(await call(readTool(session, thread), { path: "big.txt" }));
  const last = /\(lines 1-(\d+) of 3000; output budget reached, read from offset (\d+) to continue\)$/.exec(result);
  assert.ok(last, result.slice(-200));
  assert.equal(Number(last[2]), Number(last[1]) + 1);
  assert.ok(result.length < 21_000);
});

test("core: a read on a denied path refuses the whole batch", async () => {
  const { session, call, thread } = bench({ ".env": "KEY=1\n", "a.txt": "a\n" });
  const result = await call(readTool(session, thread), { files: [{ path: "a.txt" }, { path: ".env" }] });
  assert.match(text(result), /Denied by rule read\(\.env\)/);
});

test("core: edit applies several edits per file all-or-nothing, answers with the diff, and keeps read-before-write", async () => {
  const { root, session, call, thread } = bench({ "a.ts": "const a = 1;\nconst b = 2;\nconst c = 3;\n", "b.ts": "let x = 1;\n", "c.ts": "let y = 1;\n" });
  await call(readTool(session, thread), { files: [{ path: "a.ts" }, { path: "b.ts" }] });
  const result = await call(editTool(session, thread), {
    edits: [
      { path: "a.ts", old: "const a = 1;", new: "const a = 10;" },
      { path: "a.ts", old: "const c = 3;", new: "const c = 30;\nconst d = 4;" },
      { path: "b.ts", old: "let x = 1;", new: "let x = 2;" },
      { path: "b.ts", old: "not there", new: "anything" },
      { path: "c.ts", old: "let y = 1;", new: "let y = 2;" },
    ],
  });
  assert.equal(result.status, "error", "one file failed, so the call reports failure");
  const body = text(result);
  assert.match(body, /Edited a\.ts at line 1, line 3\.\n--- a\/a\.ts\n\+\+\+ b\/a\.ts\n@@ -1,4 \+1,5 @@\n-const a = 1;\n\+const a = 10;\n const b = 2;\n-const c = 3;\n\+const c = 30;\n\+const d = 4;\n \n/);
  assert.match(body, /b\.ts: not changed\. Edit 2 of 2: `old` was not found in b\.ts after the edits before it\. .*None of the edits to this file were applied\./);
  assert.match(body, /c\.ts: not changed\. Read c\.ts before changing it\./);
  assert.equal(readFileSync(join(root, "a.ts"), "utf8"), "const a = 10;\nconst b = 2;\nconst c = 30;\nconst d = 4;\n");
  assert.equal(readFileSync(join(root, "b.ts"), "utf8"), "let x = 1;\n", "the first edit to b.ts was not applied either");
  assert.equal(readFileSync(join(root, "c.ts"), "utf8"), "let y = 1;\n");
  assert.equal((result.generateSummaryArgs as { summary: string }).summary, "edited a.ts (+3 -2), b.ts failed, c.ts failed");

  // The single-edit form still works, with path given once for a list.
  assert.equal((await call(editTool(session, thread), { path: "a.ts", old: "const b = 2;", new: "const b = 20;" })).status, "success");
  assert.equal((await call(editTool(session, thread), { path: "a.ts", edits: [{ old: "const d = 4;", new: "const d = 40;" }] })).status, "success");
  assert.match(text(await call(editTool(session, thread), { path: "a.ts", old: "x" })), /A single edit needs path, old and new/);
});

test("core: an edit's diff is bounded", async () => {
  const before = Array.from({ length: 2000 }, (_, index) => `old ${index}`).join("\n");
  const after = Array.from({ length: 2000 }, (_, index) => `new ${index}`).join("\n");
  const diff = unifiedDiff("x.txt", before, after, { maxChars: 1000 });
  assert.ok(diff.length < 1100);
  assert.match(diff, /more lines not shown; read the file to see the rest/);
  assert.equal(unifiedDiff("x.txt", "same", "same"), "");
});

test("core: grep takes several patterns and answers per pattern", async () => {
  const { session, call, thread } = bench({ "src/a.ts": "export const alpha = 1;\n", "src/b.ts": "export const beta = 2;\n" });
  const result = await call(grepTool(session, thread), { patterns: ["alpha", "beta", "gamma"], glob: "*.ts" });
  assert.equal(result.status, "success");
  const body = text(result);
  assert.match(body, /==> alpha <==\nsrc\/a\.ts:1:export const alpha = 1;/);
  assert.match(body, /==> beta <==\nsrc\/b\.ts:1:export const beta = 2;/);
  assert.match(body, /==> gamma <==\nNo matches for gamma\./);
  assert.equal((result.generateSummaryArgs as { summary: string }).summary, "grep alpha: 1 lines; beta: 1 lines; gamma: none");
});

test("core: every tool result carries a short summary for when it is old", async () => {
  const { session, call, thread } = bench({ "a.txt": "a\n" });
  const written = await call(writeTool(session, thread), { path: "new.txt", content: "x\ny\n" });
  assert.equal((written.generateSummaryArgs as { summary: string }).summary, "created new.txt (3 lines)");
  assert.equal(shellSummary({ command: "npm test" }, { ok: true, text: "a\nb\nc\n\nexit 0 in 12 ms\nRecorded as evidence E1 (test, passed) for the current tree." }), "ran npm test, exit 0, 3 lines, evidence E1");
  assert.equal(shellSummary({ command: "true" }, { ok: true, text: "(no output)\n\nexit 0 in 1 ms" }), "ran true, exit 0, 0 lines");
});

test("core: redact is applied to results before hooks or the model see them", async () => {
  const hooks = new HookBus();
  let seenByHook = "";
  hooks.on("PostToolUse", (payload) => { seenByHook = String(payload.result); });
  const { session, call, thread } = bench({ "config.txt": "token=sk-abc123\n" }, { hooks, redact: (value) => value.replace(/sk-[a-z0-9]+/g, "[redacted]") });
  const result = await call(readTool(session, thread), { path: "config.txt" });
  assert.match(text(result), /token=\[redacted\]/);
  assert.doesNotMatch(JSON.stringify(result), /sk-abc123/);
  assert.doesNotMatch(seenByHook, /sk-abc123/);
});

test("core: submit_review records review evidence on the current tree", async () => {
  const { session, call, thread } = bench({ "a.txt": "a\n" });
  const reviews: Review[] = [];
  const tool = submitReviewTool(session, thread, (review) => reviews.push(review));
  const passing = await call(tool, { summary: "Read the diff.", findings: [{ severity: "minor", title: "naming" }] });
  assert.match(text(passing), /Recorded review E1: passing/);
  assert.equal(session.evidence.satisfies({ kind: "review" }, await session.tree(true)), "E1");
  const failing = await call(tool, { summary: "Found a bug.", findings: [{ severity: "blocking", title: "off by one", path: "a.txt", line: 1 }] });
  assert.match(text(failing), /failing, 1 blocking finding/);
  assert.equal(session.evidence.satisfies({ kind: "review" }, await session.tree(true)), undefined, "the newest review on the tree decides");
  assert.equal(reviews.length, 2);
  assert.equal(tool.inputSchema.safeParse({ summary: "x", findings: [{ severity: "fatal", title: "y" }] }).success, false, "the schema refuses an unknown severity");
});

test("core: check flags for deleted tests, new skip markers and changed check scripts", async () => {
  const root = tempProject({
    "package.json": JSON.stringify({ scripts: { test: "node --test" } }),
    "test/a.test.js": "test('a', () => {});\n",
    "test/b.test.js": "test('b', () => {});\n",
    "src/lib.js": "items.only(1);\n",
    "tests/test_x.py": "def test_x():\n    pass\n",
  });
  const workbench = new HostWorkbench({ root, stateDir: tempState() });
  const before = await workbench.treeOid();
  rmSync(join(root, "test/a.test.js"));
  writeFileSync(join(root, "test/b.test.js"), "test.skip('b', () => {});\nit.only('c', () => {});\n");
  writeFileSync(join(root, "src/lib.js"), "items.only(2);\ndescribe.only('not a test file');\n");
  writeFileSync(join(root, "tests/test_x.py"), "import pytest\n@pytest.mark.skip\ndef test_x():\n    pass\n");
  writeFileSync(join(root, "package.json"), JSON.stringify({ scripts: { test: "true" } }));
  const after = await workbench.treeOid();
  const flags = await inspectChange(workbench, before, after, await workbench.changedBetween(before, after));
  assert.deepEqual(flags.map((flag) => flag.detail).sort(), [
    "package.json: script \"test\" changed from \"node --test\" to \"true\"",
    "test/a.test.js: test file deleted",
    "test/b.test.js: 1 .only marker added",
    "test/b.test.js: 1 .skip marker added",
    "tests/test_x.py: 1 @pytest.mark.skip marker added",
  ]);
  assert.ok(isTestPath("pkg/foo_test.go") && isTestPath("src/__tests__/x.ts") && !isTestPath("src/testing.ts"));
});

test("core: the default package locator finds the nearest manifest", () => {
  const root = tempProject({ "package.json": "{}", "packages/a/package.json": "{}", "packages/a/src/x.ts": "", "docs/readme.md": "" }, { git: false });
  const locate = manifestLocator(root);
  assert.equal(locate.packageFor("packages/a/src/x.ts"), "packages/a");
  assert.equal(locate.packageFor("packages/a/src/gone.ts"), "packages/a");
  assert.equal(locate.packageFor("packages/a"), "packages/a");
  assert.equal(locate.packageFor("docs/readme.md"), ".");
  assert.equal(locate.packageFor("."), ".");
});
