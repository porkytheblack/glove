import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HookBus, createLether, type LetherOptions } from "../src/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";

function lether(model: ScriptedModel, options: Partial<LetherOptions> = {}, files = BUGGY_PROJECT) {
  const root = tempProject(files);
  return {
    root,
    agent: createLether({
      root, stateDir: tempState(), model, mode: "accept-edits",
      rules: { allow: ["shell(node --test)"] }, checks: { test: "node --test" }, ...options,
    }),
  };
}

const fixSteps: Step[] = [
  { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum" }, { op: "start", id: "T1" }] } },
  { call: "read", input: { path: "src/sum.js" } },
  { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
];

test("the gate sends back a thread that says it is done without verifying", async () => {
  const model = new ScriptedModel({
    root: [
      ...fixSteps,
      { say: "Fixed sum. All tests pass." },
      // Sent back by the gate. Completing without evidence is refused; verifying first works.
      { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
      { call: "verify", input: {} },
      { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
      { say: "Fixed sum in src/sum.js:2; the test passes." },
    ],
  });
  const { root, agent } = lether(model);
  const result = await agent.run("sum(2, 3) returns -1. Fix it.");

  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), "export function sum(a, b) {\n  return a + b;\n}\n");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 1);
  assert.equal(result.text, "Fixed sum in src/sum.js:2; the test passes.");
  assert.match(result.report, /^Verified:\n- T1 Fix sum: test passed/);

  const seen = model.seenBy("root");
  // The first request already carried where the thread is and its (empty) ledger.
  assert.match(seen[0]!.transcript, /<location>\nroot {6}.*\ncwd {7}\.\ngit {7}main @ [0-9a-f]+, clean\nmode {6}accept-edits\nchecks {4}test = node --test/);
  assert.match(seen[0]!.transcript, /<tasks revision="0">\n\(none\)\n<\/tasks>/);
  // After the edit the ledger block says what T1 still needs.
  assert.match(seen[3]!.transcript, /T1 in_progress: Fix sum \[th_1\] \(needs: test\)/);
  // The gate's message named the open task and the unverified change.
  assert.match(seen[4]!.transcript, /not finished by the host&apos;s records|not finished by the host's records/);
  assert.match(seen[4]!.transcript, /T1 .*Fix sum.* is in progress/);
  // The early complete was refused by the ledger, not by the model's good sense.
  assert.match(seen[5]!.lastResult, /Nothing was changed/);
  assert.match(seen[6]!.lastResult, /test: passed \(1 passed, 0 failed\) — E1/);
});

test("a thread that keeps claiming success is stopped after the round limit and reported as incomplete", async () => {
  const model = new ScriptedModel({ root: [...fixSteps, { say: "Done." }, { say: "Really done." }, { say: "It is done." }] });
  const { agent } = lether(model, { gate: { maxRounds: 2 } });
  const result = await agent.run("Fix sum.");
  assert.equal(result.complete, false);
  assert.equal(result.rounds, 2);
  assert.equal(result.text, "It is done.");
  assert.ok(result.problems.some((problem) => /T1 "Fix sum" is in progress/.test(problem)));
  assert.ok(result.problems.some((problem) => /test check has not run/.test(problem)));
  assert.match(result.report, /Not verified:\n- test: not run on the files as they are now\nOpen tasks:\n- T1 in_progress: Fix sum/);
});

test("a change made with no task at all still has to be verified", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { say: "Changed it." },
      { call: "verify", input: {} },
      { say: "Changed and verified." },
    ],
  });
  const { agent } = lether(model);
  const result = await agent.run("Fix sum.");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 1);
  assert.match(result.report, /^Verified:\n- test: 1 passed, 0 failed \(E1\)$/);
});

test("a question that changes nothing passes the gate at once", async () => {
  const model = new ScriptedModel({ root: [{ call: "grep", input: { pattern: "export function" } }, { say: "sum is defined in src/sum.js:1." }] });
  const { agent } = lether(model);
  const result = await agent.run("Where is sum defined?");
  assert.equal(result.complete, true);
  assert.equal(result.rounds, 0);
  assert.equal(result.report, "No files changed.");
  assert.match(model.seenBy("root")[1]!.lastResult, /src\/sum\.js:1:export function sum/);
});

test("a blocked task with a reason is an honest ending", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Rotate the API key" }, { op: "block", id: "T1", reason: "needs the production key", question: "Who can issue one?" }] } },
      { say: "Blocked: I need a production key." },
    ],
  });
  const { agent } = lether(model);
  const result = await agent.run("Rotate the key.");
  assert.equal(result.complete, true);
  assert.match(result.report, /Open tasks:\n- T1 blocked: Rotate the API key \(needs the production key\) — Who can issue one\?/);
});

test("in default mode with nobody present, the edit is refused and the file is untouched", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      (view) => ({ say: /Nobody is present/.test(view.lastResult) ? "I could not edit src/sum.js: edits need approval here." : "unexpected" }),
    ],
  });
  const { root, agent } = lether(model, { mode: "default" });
  const result = await agent.run("Fix sum.");
  assert.equal(result.text, "I could not edit src/sum.js: edits need approval here.");
  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), BUGGY_PROJECT["src/sum.js"]);
  assert.equal(result.complete, true);
  assert.deepEqual(agent.calls().map((call) => `${call.tool}:${call.decision}`), ["read:allow", "edit:deny"]);
});

test("hooks: a prompt hook adds context, a Stop hook can ask for more work", async () => {
  const hooks = new HookBus();
  hooks.on("UserPromptSubmit", () => ({ context: "The team uses two-space indentation." }));
  let stops = 0;
  hooks.on("Stop", () => (++stops === 1 ? { decision: "block", reason: "Add a changelog line before stopping." } : undefined));
  const model = new ScriptedModel({ root: [{ say: "Nothing to do." }, { say: "No changelog is needed for a question." }] });
  const { agent } = lether(model, { hooks });
  const result = await agent.run("Is this project typed?");
  assert.equal(result.rounds, 1);
  assert.equal(result.complete, true);
  assert.match(model.seenBy("root")[0]!.transcript, /<hook-context>\nThe team uses two-space indentation\.\n<\/hook-context>/);
  assert.match(model.seenBy("root")[1]!.transcript, /Add a changelog line before stopping\./);
});

test("project instructions and a mounted tool reach the thread, and the mounted tool goes through the gateway", async () => {
  const model = new ScriptedModel({ root: [{ call: "lookup_ticket", input: { id: "ENG-1" } }, (view) => ({ say: view.lastResult.includes("Denied by rule lookup_ticket") ? "refused" : "ran" })] });
  let ran = 0;
  const { agent } = lether(model, {
    instructions: "Never touch the vendor directory.",
    rules: { deny: ["lookup_ticket"] },
    mount: (glove) => {
      glove.fold({
        name: "lookup_ticket",
        description: "Look up a ticket.",
        jsonSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
        do: async () => { ran++; return { status: "success", data: "ticket body" }; },
      });
    },
  });
  const result = await agent.run("What does ENG-1 say?");
  assert.equal(result.text, "refused");
  assert.equal(ran, 0, "the project's tool never ran");
  assert.ok(model.seenBy("root")[0]!.tools.includes("lookup_ticket"));
  assert.match(model.seenBy("root")[0]!.system, /Project instructions, from the developer:\nNever touch the vendor directory\./);
});
