import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { ToolResultData } from "glove-core";
import {
  Gateway, HookBus, Session, editTool, globTool, grepTool, readTool, shellTool, tasksTool, verifyTool, writeTool,
  type LetherTool, type SessionOptions,
} from "../src/index.js";
import { BUGGY_PROJECT, tempProject, tempState } from "./helpers.js";

/** A session over a temp project, and a way to call a tool through the gateway as the model would. */
function bench(files: Record<string, string>, options: Partial<SessionOptions> = {}) {
  const root = tempProject(files);
  const session = new Session({ root, stateDir: tempState(), mode: "auto", ...options });
  const gateway = new Gateway(session, session.root);
  const call = async <I>(tool: LetherTool<I>, input: I): Promise<ToolResultData> =>
    gateway.fold(tool).do(input, undefined as never, undefined as never);
  return { root, session, gateway, call, thread: session.root };
}

test("read returns numbered lines and a slice note", async () => {
  const { session, call, thread } = bench({ "a.txt": "one\ntwo\nthree\nfour\n" });
  const whole = await call(readTool(session, thread), { path: "a.txt" });
  assert.equal(whole.status, "success");
  assert.match(String(whole.data), /^1\tone\n2\ttwo/);
  const slice = await call(readTool(session, thread), { path: "a.txt", offset: 2, limit: 2 });
  assert.equal(String(slice.data), "2\ttwo\n3\tthree\n(lines 2-3 of 5)");
  assert.equal((await call(readTool(session, thread), { path: "missing.txt" })).status, "error");
});

test("a file must be read before it is edited, and read again if it changed underneath", async () => {
  const { root, session, call, thread } = bench({ "src/a.ts": "const a = 1;\nconst b = 2;\n" });
  const unread = await call(editTool(session, thread), { path: "src/a.ts", old: "const a = 1;", new: "const a = 10;" });
  assert.equal(unread.status, "error");
  assert.match(unread.message!, /Read src\/a\.ts before changing it/);

  await call(readTool(session, thread), { path: "src/a.ts" });
  writeFileSync(join(root, "src/a.ts"), "const a = 1;\nconst b = 3;\n");
  const stale = await call(editTool(session, thread), { path: "src/a.ts", old: "const a = 1;", new: "const a = 10;" });
  assert.match(stale.message!, /changed since you read it/);

  await call(readTool(session, thread), { path: "src/a.ts" });
  const done = await call(editTool(session, thread), { path: "src/a.ts", old: "const a = 1;", new: "const a = 10;" });
  assert.equal(done.status, "success");
  assert.equal(readFileSync(join(root, "src/a.ts"), "utf8"), "const a = 10;\nconst b = 3;\n");
  // Its own write counts as having read the result: a second edit needs no new read.
  assert.equal((await call(editTool(session, thread), { path: "src/a.ts", old: "const b = 3;", new: "const b = 30;" })).status, "success");
});

test("edit refuses a match that is missing or not unique", async () => {
  const { session, call, thread } = bench({ "a.txt": "x\nx\ny\n" });
  await call(readTool(session, thread), { path: "a.txt" });
  assert.match((await call(editTool(session, thread), { path: "a.txt", old: "z", new: "q" })).message!, /was not found/);
  assert.match((await call(editTool(session, thread), { path: "a.txt", old: "x", new: "q" })).message!, /occurs 2 times/);
  assert.equal((await call(editTool(session, thread), { path: "a.txt", old: "x", new: "q", all: true })).status, "success");
});

test("write creates freely but will not replace a file it has not read", async () => {
  const { root, session, call, thread } = bench({ "a.txt": "old\n" });
  assert.equal((await call(writeTool(session, thread), { path: "docs/new.md", content: "# New\n" })).status, "success");
  assert.equal(readFileSync(join(root, "docs/new.md"), "utf8"), "# New\n");
  assert.equal((await call(writeTool(session, thread), { path: "a.txt", content: "new\n" })).status, "error");
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "old\n");
});

test("glob and grep find files and lines", async () => {
  const { session, call, thread } = bench({ "src/a.ts": "export const alpha = 1;\n", "src/deep/b.ts": "export const beta = alpha;\n", "README.md": "alpha docs\n" });
  assert.equal(String((await call(globTool(session, thread), { pattern: "src/**/*.ts" })).data), "src/a.ts\nsrc/deep/b.ts");
  const found = String((await call(grepTool(session, thread), { pattern: "alpha", glob: "*.ts" })).data);
  assert.match(found, /src\/a\.ts:1:export const alpha = 1;/);
  assert.match(found, /src\/deep\/b\.ts:1:/);
  assert.doesNotMatch(found, /README/);
  assert.match(String((await call(grepTool(session, thread), { pattern: "nothing-here" })).data), /No matches/);
});

test("paths outside the project never reach the tool", async () => {
  const { session, call, thread, gateway } = bench({ "a.txt": "a\n" });
  const result = await call(readTool(session, thread), { path: "../../etc/passwd" });
  assert.equal(result.status, "error");
  assert.match(result.message!, /outside the project root/);
  assert.equal(gateway.records.at(-1)!.decision, "deny");
});

test("the policy decides before the tool runs: deny, ask with nobody there, ask with approval", async () => {
  const denied = bench({ ".env": "KEY=1\n", "a.txt": "a\n" });
  assert.match((await denied.call(readTool(denied.session, denied.thread), { path: ".env" })).message!, /Denied by rule read\(\.env\)/);

  const headless = bench({ "a.txt": "a\n" }, { mode: "default" });
  const refused = await headless.call(shellTool(headless.session, headless.thread), { command: "touch made.txt" });
  assert.match(refused.message!, /Nobody is present to approve it/);
  assert.equal(headless.session.mutations, 0);

  const asked: string[] = [];
  const attended = bench({ "a.txt": "a\n" }, { mode: "default", approve: ({ call }) => { asked.push(call.command ?? call.tool); return call.command === "printf yes"; } });
  assert.equal((await attended.call(shellTool(attended.session, attended.thread), { command: "printf yes" })).status, "success");
  assert.match((await attended.call(shellTool(attended.session, attended.thread), { command: "printf no" })).message!, /declined/);
  assert.deepEqual(asked, ["printf yes", "printf no"]);
});

test("hooks can block a call, rewrite its input, and add context to its result", async () => {
  const hooks = new HookBus();
  hooks.on("PreToolUse", (payload) => /git push/.test(String((payload.input as { command?: string }).command)) ? { decision: "deny", reason: "pushes go through CI" } : undefined, { matcher: "Bash" });
  hooks.on("PreToolUse", (payload) => (payload.input as { command: string }).command === "echo raw" ? { input: { command: "echo rewritten" } } : undefined, { matcher: "shell" });
  hooks.on("PostToolUse", () => ({ context: "formatter ran" }), { matcher: "shell" });
  const { session, call, thread } = bench({ "a.txt": "a\n" }, { hooks });
  assert.match((await call(shellTool(session, thread), { command: "git push origin main" })).message!, /pushes go through CI/);
  const rewritten = String((await call(shellTool(session, thread), { command: "echo raw" })).data);
  assert.match(rewritten, /^rewritten\n/);
  assert.match(rewritten, /<hook-context>\nformatter ran\n<\/hook-context>/);
});

test("a hook cannot lift a deny", async () => {
  const hooks = new HookBus();
  hooks.on("PreToolUse", () => ({ decision: "allow" }));
  const { session, call, thread } = bench({ ".env": "KEY=1\n" }, { hooks });
  assert.equal((await call(readTool(session, thread), { path: ".env" })).status, "error");
});

test("verify records evidence on the tree, reuses it, and a later edit makes it stale", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, { checks: { test: "node --test" } });
  const failing = await call(verifyTool(session, thread), {});
  assert.equal(failing.status, "error");
  assert.match(failing.message!, /test: FAILED \(0 passed, 1 failed\) — E1/);

  await call(readTool(session, thread), { path: "src/sum.js" });
  await call(editTool(session, thread), { path: "src/sum.js", old: "a - b", new: "a + b" });
  const passing = await call(verifyTool(session, thread), { checks: ["test"] });
  assert.equal(passing.status, "success");
  assert.match(String(passing.data), /test: passed \(1 passed, 0 failed\) — E2\./);

  const again = await call(verifyTool(session, thread), {});
  assert.match(String(again.data), /E2, already run on these files/);
  assert.equal(session.evidence.all().length, 2, "the check did not run a third time");

  await call(editTool(session, thread), { path: "src/sum.js", old: "a + b", new: "b + a" });
  assert.equal(session.evidence.fresh("test", ".", await session.tree(true)), undefined);
  assert.match(String((await call(verifyTool(session, thread), {})).data), /— E3\./);
});

test("a check command run through shell counts as evidence too", async () => {
  const { session, call, thread } = bench({ ...BUGGY_PROJECT, "src/sum.js": "export function sum(a, b) {\n  return a + b;\n}\n" }, { checks: { test: "node --test" } });
  const result = String((await call(shellTool(session, thread), { command: "node --test" })).data);
  assert.match(result, /Recorded as evidence E1 \(test, passed\) for the current tree/);
  assert.equal(session.evidence.fresh("test", ".", await session.tree(true))?.id, "E1");
  await call(shellTool(session, thread), { command: "ls" });
  assert.equal(session.evidence.all().length, 1, "an ordinary command is not evidence");
});

test("the tasks tool enforces the ledger's rules against real evidence", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, { checks: { test: "node --test" } });
  const tasks = tasksTool(session, thread);
  const added = String((await call(tasks, { revision: 0, ops: [{ op: "add", title: "Fix sum" }, { op: "start", id: "T1" }] })).data);
  assert.match(added, /Added T1\.\n<tasks revision="1">\nT1 in_progress: Fix sum \[th_1\] \(needs: test\)/);

  const early = await call(tasks, { revision: 1, ops: [{ op: "complete", id: "T1" }] });
  assert.equal(early.status, "error");
  assert.match(String(early.data), /Nothing was changed/);

  await call(readTool(session, thread), { path: "src/sum.js" });
  await call(editTool(session, thread), { path: "src/sum.js", old: "a - b", new: "a + b" });
  await call(verifyTool(session, thread), {});
  const done = await call(tasks, { revision: 1, ops: [{ op: "complete", id: "T1" }] });
  assert.equal(done.status, "success");
  assert.match(String(done.data), /T1 completed: Fix sum/);
  assert.equal((await call(tasks, { revision: 1, ops: [{ op: "add", title: "late" }] })).status, "error", "a stale revision is refused");
});
