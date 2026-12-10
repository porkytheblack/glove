import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether, type LetherOptions } from "../src/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState } from "./helpers.js";

function lether(model: ScriptedModel, options: Partial<LetherOptions> = {}) {
  const root = tempProject(BUGGY_PROJECT);
  return {
    root,
    agent: createLether({
      root, stateDir: tempState(), model, mode: "accept-edits",
      rules: { allow: ["shell(node --test)"] }, checks: { test: "node --test" }, ...options,
    }),
  };
}

test("an explore child gets a host-written brief, read-only tools, and reports back", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", name: "finder", goal: "Find where sum is defined. Report path:line." }] } },
      (view) => ({ say: /sum is defined at src\/sum\.js:1/.test(view.lastResult) ? "It is in src/sum.js:1." : `unexpected: ${view.lastResult}` }),
    ],
    th_2: [
      { call: "grep", input: { pattern: "function sum" } },
      // Not offered, and refused if called anyway.
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { say: "sum is defined at src/sum.js:1 <no changes made>" },
    ],
  });
  const { root, agent } = lether(model);
  const result = await agent.run("Where is sum?");
  assert.equal(result.text, "It is in src/sum.js:1.");
  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), BUGGY_PROJECT["src/sum.js"]);

  const child = model.seenBy("th_2");
  assert.deepEqual([...child[0]!.tools].sort(), ["glob", "grep", "message", "read"]);
  assert.match(child[0]!.system, /You are thread th_2 \("finder"\), a child of thread th_1\. You are a read-only explorer/);
  assert.match(child[0]!.transcript, /<thread-message id="m_1" from="th_1" name="root" relation="parent" to="th_2" kind="brief">\nFind where sum is defined\. Report path:line\.\n<\/thread-message>/);
  assert.match(child[0]!.transcript, /mode {6}plan/);
  assert.match(child[0]!.transcript, /<threads>\nyou {6}th_2 {3}finder .*\nparent {3}th_1 {3}root/);
  assert.doesNotMatch(child[0]!.transcript, /Where is sum\?/, "a fresh child sees nothing of the parent's conversation");

  const report = model.seenBy("root")[1]!.lastResult;
  assert.match(report, /<thread-report id=\\"th_2\\" name=\\"finder\\" agent=\\"explore\\" status=\\"done\\">/);
  assert.match(report, /&lt;no changes made&gt;/, "the child's text is escaped inside the report");
  assert.match(report, /<host-observed>\\nfiles changed: none\\nevidence recorded: none\\n<\/host-observed>/);
  assert.equal(agent.session.threads.get("th_2")!.status, "done");
});

test("the parent spawns itself on another model; the child fixes, verifies, and the host reports what it saw", async () => {
  const main = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum" }] } },
      { call: "agent", input: { runs: [{ agent: "self", model: "fast", context: "fork", name: "fixer", goal: "Fix the bug in src/sum.js so the test passes, and verify." }] } },
      { call: "verify", input: {} },
      { call: "tasks", input: { revision: 3, ops: [{ op: "start", id: "T1" }, { op: "complete", id: "T1" }] } },
      { say: "The fixer changed src/sum.js; the test passes." },
    ],
  }, "main");
  const fast = new ScriptedModel({
    th_2: [
      { call: "tasks", input: { revision: 1, ops: [{ op: "add", title: "Patch sum" }, { op: "start", id: "T2" }] } },
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { call: "verify", input: {} },
      { call: "tasks", input: { revision: 2, ops: [{ op: "complete", id: "T2" }] } },
      { say: "Changed src/sum.js:2 to add. Test passes." },
    ],
  }, "fast");
  const { root, agent } = lether(main, { models: { fast } });
  const result = await agent.run("sum is wrong, please fix it.");

  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8").includes("a + b"), true);
  assert.equal(result.complete, true);
  assert.equal(main.seenBy("th_2").length, 0, "the child ran on the model it was given");
  const child = fast.seenBy("th_2");
  assert.equal(child.length, 6);
  assert.match(child[0]!.system, /You are a child thread doing one piece of a larger job/);
  assert.match(child[0]!.transcript, /sum is wrong, please fix it\./, "a forked child starts with the parent's conversation");
  assert.ok(!child[0]!.tools.includes("agent"), "at the depth limit a child cannot start children");
  // The child's ledger view holds its own task only.
  assert.match(child[1]!.transcript, /<tasks revision="2">\nT2 in_progress: Patch sum \(needs: test\)\n<\/tasks>/);

  const report = main.seenBy("root")[2]!.lastResult;
  assert.match(report, /<thread-report id=\\"th_2\\" name=\\"fixer\\" agent=\\"self\\" model=\\"fast\\" status=\\"done\\">/);
  assert.match(report, /tasks: T2 completed: Patch sum/);
  assert.match(report, /files changed: M src\/sum\.js/);
  assert.match(report, /evidence recorded: E1 test passed\\n/);
  // The parent's own verify is a cache hit on the tree the child left.
  assert.match(main.seenBy("root")[3]!.lastResult, /E1, already run on these files/);
  assert.equal(agent.session.evidence.all().length, 1);
  assert.equal(agent.session.threads.get("th_2")!.overrides.model, "fast");
});

test("a child asks its parent a question, waits, and is continued with the answer", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", name: "scout", goal: "Decide which file holds the public API." }] } },
      (view) => {
        assert.match(view.lastResult, /status=\\"waiting\\"/);
        assert.match(view.lastResult, /waiting on: m_2 to th_1/);
        return { call: "message", input: { to: "th_2", re: "m_2", body: "Only src/ counts as public." } };
      },
      { call: "agent", input: { runs: [{ thread: "th_2", goal: "You have your answer. Finish." }] } },
      { say: "The public API is src/sum.js." },
    ],
    th_2: [
      { call: "message", input: { to: "parent", expects: "reply", body: "Does test/ count as public API?" } },
      { say: "Waiting for an answer." },
      (view) => {
        assert.match(view.transcript, /<thread-messages note="Sent by other agent threads[^>]*>\n<thread-message id="m_3" from="th_1" name="root" relation="parent" to="th_2" re="m_2" kind="answer">\nOnly src\/ counts as public\.\n<\/thread-message>/);
        assert.match(view.transcript, /<thread-message id="m_4" from="th_1" name="root" relation="parent" to="th_2" kind="brief">\nYou have your answer\. Finish\./);
        return { say: "The public API is src/sum.js." };
      },
    ],
  });
  const { agent } = lether(model);
  const result = await agent.run("What is the public API?");
  assert.equal(result.text, "The public API is src/sum.js.");
  assert.equal(result.complete, true);
  // The parent saw the question in an envelope the host wrote, and the roster showed it as open.
  const afterFirstRun = model.seenBy("root")[1]!.transcript;
  assert.match(afterFirstRun, /<thread-message id="m_2" from="th_2" name="scout" relation="child" to="th_1" kind="question" expects="reply">\nDoes test\/ count as public API\?/);
  assert.match(afterFirstRun, /open {5}m_2 from th_2, waiting for your reply/);
  assert.deepEqual(agent.session.threads.log().map((message) => `${message.id} ${message.from}>${message.to} ${message.kind}`), [
    "m_1 th_1>th_2 brief", "m_2 th_2>th_1 question", "m_3 th_1>th_2 answer", "m_4 th_1>th_2 brief",
  ]);
  assert.equal(agent.session.threads.open().length, 0);
  assert.equal(agent.session.threads.get("th_2")!.status, "done");
});

test("the parent cannot end its turn while a child's question is unanswered", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", goal: "Check the API." }] } },
      { say: "All done." },
      (view) => {
        assert.match(view.transcript, /Thread th_2 is waiting for your reply to m_2/);
        return { call: "message", input: { to: "th_2", re: "m_2", body: "Yes." } };
      },
      { say: "Answered the child; done." },
    ],
    th_2: [{ call: "message", input: { to: "parent", expects: "reply", body: "Is v1 still supported?" } }, { say: "Waiting." }],
  });
  const { agent } = lether(model);
  const result = await agent.run("Check the API.");
  assert.equal(result.rounds, 1);
  assert.equal(result.complete, true);
});

test("runs in one call go at the same time, and only one of them may write", async () => {
  const order: string[] = [];
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "self", goal: "Fix sum." }, { agent: "self", goal: "Fix the tests." }] } },
      (view) => {
        assert.match(view.lastResult, /2 of these threads could change files in the same checkout/);
        assert.match(view.lastResult, /No thread was started/);
        return { call: "agent", input: { runs: [{ agent: "explore", name: "a", goal: "Read src." }, { agent: "explore", name: "b", goal: "Read test." }] } };
      },
      { say: "Both explored." },
    ],
    // The refused call registered no thread, so the explorers are th_2 and th_3.
    th_2: [() => { order.push("a starts"); return { call: "shell", input: { command: "sleep 0.3" } }; }, () => { order.push("a ends"); return { say: "a done" }; }],
    th_3: [() => { order.push("b starts"); return { call: "glob", input: { pattern: "test/*" } }; }, () => { order.push("b ends"); return { say: "b done" }; }],
  });
  const { agent } = lether(model);
  const result = await agent.run("Look around.");
  assert.equal(result.text, "Both explored.");
  assert.deepEqual(order.slice(0, 2).sort(), ["a starts", "b starts"], "both children started before either finished");
  assert.deepEqual(agent.session.threads.all().map((thread) => `${thread.id}:${thread.status}`), ["th_1:waiting", "th_2:done", "th_3:done"]);
});

test("a child cannot be given more than its parent has: mode, model, or a kind that does not exist", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "self", mode: "auto", goal: "Do anything." }] } },
      (view) => { assert.match(view.lastResult, /Permissions only narrow/); return { call: "agent", input: { runs: [{ agent: "self", model: "huge", goal: "Think hard." }] } }; },
      (view) => { assert.match(view.lastResult, /No model is configured under the name huge/); return { call: "agent", input: { runs: [{ agent: "wizard", goal: "Magic." }] } }; },
      (view) => { assert.match(view.lastResult, /There is no agent kind wizard\. Known: self, explore, verifier/); return { say: "None of those are possible." }; },
    ],
  });
  const { agent } = lether(model);
  assert.equal((await agent.run("Try things.")).text, "None of those are possible.");
  assert.equal(agent.session.threads.all().filter((thread) => thread.status === "running").length, 0);
});

test("a plan-mode child of a writing parent cannot change files even with every tool", async () => {
  const model = new ScriptedModel({
    root: [{ call: "agent", input: { runs: [{ agent: "self", mode: "plan", goal: "Plan the fix; change nothing." }] } }, { say: "Planned." }],
    th_2: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      // Plan mode does not offer edit, so a call to it is refused before it reaches the gateway.
      (view) => ({ say: /No tool called edit exists/.test(view.lastResult) ? "Plan: change - to + in src/sum.js:2." : "edited?!" }),
    ],
  });
  const { root, agent } = lether(model);
  await agent.run("Plan it.");
  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), BUGGY_PROJECT["src/sum.js"]);
  assert.match(model.seenBy("root")[1]!.lastResult, /Plan: change - to \+ in src\/sum\.js:2\./);
  assert.deepEqual([...model.seenBy("th_2")[0]!.tools].sort(), ["glob", "grep", "message", "read", "tasks"], "only what plan mode allows is offered");
});
