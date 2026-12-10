import assert from "node:assert/strict";
import test from "node:test";
import {
  assemble, createLether, readTool, redactSecrets, shellTool, type Approver,
} from "../src/index.js";
import { options, tempDir } from "./assemble-helpers.js";
import { bench, text } from "./core-helpers.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState } from "./helpers.js";

const CHECKED = { checks: { test: "npm test" } };

test("read takes files as plain strings", async () => {
  const { session, call, thread } = bench({ "a.txt": "one\n", "b.txt": "two\n" });
  const result = await call(readTool(session, thread), { files: ["a.txt", "b.txt"] } as never);
  assert.equal(result.status, "success", text(result));
  assert.match(text(result), /one/);
  assert.match(text(result), /two/);
});

test("an invalid input reaches the model with the path, what was sent and the expected shape", async () => {
  const { session, gateway, thread } = bench({ "a.txt": "one\n" });
  const result = await gateway.fold(readTool(session, thread)).do({ path: 3 } as never, undefined as never, undefined as never);
  assert.equal(result.status, "error");
  const message = text(result);
  assert.match(message, /Invalid input for read; nothing was run/);
  assert.match(message, /- path: .*expected string.*got 3/);
  assert.match(message, /Expected: /);
});

test("a refused command that is a configured check points at verify with the check's name", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, { ...CHECKED, mode: "default" });
  const shell = shellTool(session, thread);
  const direct = await call(shell, { command: "npm test 2>&1 | tail -20" });
  assert.equal(direct.status, "error");
  assert.match(text(direct), /This is the project's test check: run verify \{"checks":\["test"\]\}/);
  const alias = await call(shell, { command: "npm run test" });
  assert.match(text(alias), /verify \{"checks":\["test"\]\}/);
});

test("a check run from a subdirectory is pointed at verify with that scope", async () => {
  const { session, call, thread } = bench({ ...BUGGY_PROJECT, "pkg/package.json": "{}" }, { ...CHECKED, mode: "default" });
  const result = await call(shellTool(session, thread), { command: "cd pkg && npm test" });
  assert.equal(result.status, "error");
  assert.match(text(result), /verify \{"checks":\["test"\],"scope":"pkg"\}/);
});

/** A run that tries one shell command the rules do not allow, then reports what it saw. */
async function refusedOnce(approve: Approver): Promise<string> {
  const model = new ScriptedModel({
    root: [
      { call: "shell", input: { command: "touch made-by-shell" } },
      (view) => ({ say: view.lastResult }),
    ],
  });
  const agent = createLether({ root: tempProject({ "a.txt": "x\n" }), stateDir: tempState(), model, mode: "default", approve, redact: redactSecrets });
  return (await agent.run("Make a file.")).text;
}

test("a person's reason for refusing a call reaches the model", async () => {
  const seen = await refusedOnce(async () => ({ allow: false, reason: "Use the write tool for that, not touch" }));
  assert.match(seen, /Use the write tool for that, not touch\. Do not retry it unchanged/);
});

test("a reason is redacted and bounded before the model sees it", async () => {
  const secret = `sk-ant-${"a".repeat(40)}`;
  const seen = await refusedOnce(async () => ({ allow: false, reason: `No; key ${secret} ${"x".repeat(5000)}` }));
  assert.ok(!seen.includes(secret));
  assert.ok(seen.length < 1200, `${seen.length} characters`);
});

test("a plain false from the approver still refuses, with the old text", async () => {
  const seen = await refusedOnce(async () => false);
  assert.match(seen, /declined/);
});

test("maxTurns is passed from assemble to the agent", async () => {
  const root = tempProject({ "a.txt": "x\n" });
  const steps = Array.from({ length: 6 }, () => ({ call: "read", input: { path: "a.txt" } }));
  const model = new ScriptedModel({ root: [...steps, { say: "done" }] });
  const assembled = await assemble({ ...options(root, tempDir("lether-home-"), model), persist: false, semantic: false, maxTurns: 2 } as never);
  try {
    await assembled.lether.run("Read a.txt over and over.").catch(() => undefined);
    assert.ok(model.seenBy("root").length <= 3, `the model was called ${model.seenBy("root").length} times`);
  } finally {
    await assembled.dispose();
  }
});

test("the gate runs a check the turn left unrun and sends back what failed", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a * b" } },
      { say: "Fixed." },
      // Sent back with the failing output; the second fix passes when the host runs the check again.
      { call: "edit", input: { path: "src/sum.js", old: "a * b", new: "a + b" } },
      { say: "Fixed sum." },
    ],
  });
  const agent = createLether({
    root: tempProject(BUGGY_PROJECT), stateDir: tempState(), model, mode: "accept-edits",
    rules: { allow: ["shell(node --test)"] }, checks: { test: "node --test" },
  });
  const result = await agent.run("Fix sum.");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 1);
  assert.equal(result.hostChecks, 2);
  const sentBack = model.seenBy("root")[3]!.transcript;
  assert.match(sentBack, /The host ran the checks; what failed:/);
  assert.match(sentBack, /test: FAILED \(0 passed, 1 failed\)/);
});
