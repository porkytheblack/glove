import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { z } from "zod";
import { HookBus, createLether, type LetherExtension, type LetherOptions } from "../src/index.js";
import { Metered } from "./core-helpers.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState } from "./helpers.js";

const FIXED_SUM = "export function sum(a, b) {\n  return a + b;\n}\n";

function lether(model: LetherOptions["model"], options: Partial<LetherOptions> = {}, files = BUGGY_PROJECT) {
  const root = tempProject(files);
  return {
    root,
    agent: createLether({
      root, stateDir: tempState(), model, mode: "accept-edits",
      rules: { allow: ["shell(node --test)", "shell(sleep *)", "shell(rm *)"] }, checks: { test: "node --test" }, ...options,
    }),
  };
}

test("core: an old read and an old shell result reach the model as their summaries, the newest in full", async () => {
  const model = new ScriptedModel({
    root: [
      { calls: [{ call: "read", input: { path: "src/sum.js" } }, { call: "shell", input: { command: "node --test" } }] },
      (view) => {
        assert.match(view.lastResult, /return a - b/, "within the request the result is whole");
        return { say: "Read it." };
      },
      { say: "Still here." },
    ],
  });
  const { agent } = lether(model, { gate: { strictness: "off" } });
  await agent.run("Look at sum.");
  await agent.run("Anything else?");
  const later = model.seenBy("root")[2]!.transcript;
  assert.doesNotMatch(later, /return a - b/, "the old read is not sent again");
  assert.match(later, /"data":"read src\/sum\.js:1-4"/);
  assert.match(later, /"data":"ran node --test, exit 1, \d+ lines, evidence E1"/);
});

test("core: a mounted tool keeps its own summary; one without gets the gateway's", async () => {
  const model = new ScriptedModel({
    root: [
      { calls: [{ call: "lookup_ticket", input: { id: "ENG-1" } }, { call: "fetch_page", input: {} }] },
      { say: "Looked." },
      { say: "Again." },
    ],
  });
  const { agent } = lether(model, {
    mount: (glove) => {
      glove.fold({
        name: "lookup_ticket",
        description: "Look up a ticket.",
        jsonSchema: { type: "object", properties: { id: { type: "string" } } },
        do: async (input) => ({ status: "success", data: "a very long ticket body ".repeat(20), generateSummaryArgs: { id: (input as { id: string }).id } }),
        generateToolSummary: async (args) => `looked up ticket ${(args as { id: string }).id}`,
      });
      glove.fold({ name: "fetch_page", description: "Fetch.", jsonSchema: { type: "object" }, do: async () => ({ status: "success", data: "page body\nline two" }) });
    },
  });
  await agent.run("Look up ENG-1.");
  await agent.run("And again?");
  const later = model.seenBy("root")[2]!.transcript;
  assert.doesNotMatch(later, /a very long ticket body/);
  assert.match(later, /"data":"looked up ticket ENG-1"/);
  assert.match(later, /"data":"fetch_page returned: page body \(2 lines\)"/);
});

test("core: plan mode does not offer the tools it would refuse", async () => {
  const model = new ScriptedModel({ root: [{ say: "Here is the plan." }] });
  const { agent } = lether(model, {
    mode: "plan",
    extensions: [{ name: "probe", tools: () => [
      { name: "lookup", description: "Read a ticket.", inputSchema: z.object({}), kind: "read", run: async () => ({ ok: true, text: "" }) },
      { name: "deploy", description: "Deploy.", inputSchema: z.object({}), kind: "external", run: async () => ({ ok: true, text: "" }) },
    ] }],
  });
  await agent.run("Plan the fix.");
  assert.deepEqual([...model.seenBy("root")[0]!.tools].sort(), ["agent", "ask", "glob", "grep", "lookup", "message", "read", "tasks"]);
});

test("core: ask with nobody there says to block the task; a turn that ends on the question is not sent back", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Pick the rounding rule" }, { op: "add", title: "Write the docs" }, { op: "start", id: "T1" }] } },
      { call: "ask", input: { question: "Round half up or half even?", options: ["half up", "half even"] } },
      (view) => {
        assert.match(view.lastResult, /Nobody is here to answer.*Block the task/);
        return { call: "tasks", input: { revision: 1, ops: [{ op: "block", id: "T1", reason: "needs a decision", question: "Round half up or half even?" }] } };
      },
      { say: "Blocked T1 on your decision: half up or half even?" },
    ],
  });
  const { agent } = lether(model);
  const result = await agent.run("Add rounding.");
  assert.equal(result.rounds, 0, "not sent back although T2 is still pending");
  assert.equal(result.complete, false);
  assert.deepEqual(result.questions, ["Round half up or half even?"]);
  assert.match(result.report, /Waiting on the user:\n- Round half up or half even\?/);
  assert.match(result.report, /T2 pending: Write the docs/);
});

test("core: ask with a person there returns the answer and raises a Notification", async () => {
  const hooks = new HookBus();
  const notes: string[] = [];
  hooks.on("Notification", (payload) => { notes.push(String(payload.kind)); });
  const asked: unknown[] = [];
  const model = new ScriptedModel({
    root: [
      { call: "ask", input: { question: "Which file?", options: ["a", "b"] } },
      (view) => ({ say: /The user answered: b/.test(view.lastResult) ? "Using b." : "no answer" }),
    ],
  });
  const { agent } = lether(model, { hooks, ask: async (question) => { asked.push(question); return "b"; } });
  const result = await agent.run("Go.");
  assert.equal(result.text, "Using b.");
  assert.deepEqual(asked, [{ thread: "th_1", question: "Which file?", options: ["a", "b"] }]);
  assert.deepEqual(notes, ["question", "turn-finished"]);
});

test("core: a checkpoint before each turn's first change, and rewind restores files after showing the diff", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { call: "edit", input: { path: "src/sum.js", old: "a + b", new: "b + a" } },
      { say: "Changed." },
      { call: "write", input: { path: "notes.md", content: "notes\n" } },
      { say: "Wrote notes." },
    ],
  });
  const { root, agent } = lether(model, { gate: { strictness: "off" } });
  await agent.run("Fix sum.");
  await agent.run("Take notes.");
  const checkpoints = agent.checkpoints();
  assert.deepEqual(checkpoints.map((checkpoint) => `${checkpoint.id} ${checkpoint.thread} ${checkpoint.tool}`), ["C1 th_1 edit", "C2 th_1 write"], "one per turn, before its first change");

  const preview = await agent.rewind("C1", { dryRun: true });
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.changes, ["D notes.md", "M src/sum.js"]);
  assert.match(preview.diff, /-  return b \+ a;\n\+  return a - b;/);
  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), "export function sum(a, b) {\n  return b + a;\n}\n", "a dry run writes nothing");

  const done = await agent.rewind("C1");
  assert.equal(done.applied, true);
  assert.equal(readFileSync(join(root, "src/sum.js"), "utf8"), BUGGY_PROJECT["src/sum.js"]);
  assert.throws(() => readFileSync(join(root, "notes.md")));
  await assert.rejects(agent.rewind("C9"), /There is no checkpoint C9/);
});

test("core: changes that weaken checks are allowed but listed under their own heading", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { files: [{ path: "test/sum.test.js" }, { path: "package.json" }] } },
      { call: "edit", input: { path: "test/sum.test.js", old: "test(\"adds\"", new: "test.skip(\"adds\"" } },
      { call: "edit", input: { path: "package.json", old: "\"test\": \"node --test\"", new: "\"test\": \"true\"" } },
      { call: "shell", input: { command: "rm test/sum.test.js" } },
      { say: "Tests are green now." },
    ],
  });
  const { agent } = lether(model, { gate: { strictness: "off" } });
  const result = await agent.run("Make the tests pass.");
  assert.match(result.report, /Checks weakened or changed:\n- test\/sum\.test\.js: 1 \.skip marker added \(by th_1, edit\)\n- package\.json: script "test" changed from "node --test" to "true" \(by th_1, edit\)\n- test\/sum\.test\.js: test file deleted \(by th_1, shell\)/);
});

test("core: the system prompt carries the bug-fix plan", async () => {
  const model = new ScriptedModel({ root: [{ say: "ok" }] });
  const { agent } = lether(model);
  await agent.run("Hi.");
  assert.match(model.seenBy("root")[0]!.system, /first make a test fail on it \(verify records the failure\), then fix the code and see it pass/);
});

test("core: a verifier gets a host-written brief and its review is evidence for the task", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum", accept: [{ kind: "check", check: "test" }, { kind: "review" }] }, { op: "start", id: "T1" }] } },
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { call: "verify", input: {} },
      { call: "agent", input: { runs: [{ agent: "verifier", task: "T1", goal: "Review my fix; I am sure it is right." }] } },
      (view) => {
        assert.match(view.lastResult, /review E2: passing\. Read the diff and ran the test\./);
        assert.match(view.lastResult, /finding: \[minor\] no test for negative numbers \(test\/sum\.test\.js\)/);
        return { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } };
      },
      { say: "Fixed and reviewed." },
    ],
    th_2: [
      (view) => {
        assert.match(view.transcript, /&lt;review-brief note=.*&gt;\ntask: T1 Fix sum\nacceptance: test, review\nfiles changed since the session started: M src\/sum\.js\ndiff:\ndiff --git a\/src\/sum\.js b\/src\/sum\.js/);
        assert.match(view.transcript, /-  return a - b;\n\+  return a \+ b;/);
        assert.match(view.transcript, /From your parent: Review my fix/);
        return { call: "submit_review", input: { summary: "Read the diff and ran the test.", findings: [{ severity: "minor", title: "no test for negative numbers", path: "test/sum.test.js" }] } };
      },
      { say: "Looks right." },
    ],
  });
  const { agent } = lether(model);
  const result = await agent.run("Fix sum and have it reviewed.");
  assert.equal(result.complete, true, result.problems.join("; "));
  assert.ok(model.seenBy("th_2")[0]!.tools.includes("submit_review"));
  assert.ok(!model.seenBy("root")[0]!.tools.includes("submit_review"), "only reviewers get it");
  assert.equal(agent.session.ledger.get("T1")!.status, "completed");
  assert.deepEqual(agent.session.ledger.get("T1")!.evidence, ["E1", "E2"]);
});

test("core: a review with blocking findings fails, reaches the parent, and a verifier cannot be forked", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "verifier", context: "fork", goal: "Review." }] } },
      (view) => {
        assert.match(view.lastResult, /starts fresh so that it does not inherit your reasoning/);
        return { call: "agent", input: { runs: [{ agent: "verifier", goal: "Review." }] } };
      },
      (view) => {
        assert.match(view.lastResult, /review E1: failing, 1 blocking/);
        assert.match(view.lastResult, /finding: \[blocking\] subtracts instead of adding \(src\/sum\.js:2\): sum\(2, 3\) is -1/);
        return { say: "The reviewer found a bug." };
      },
    ],
    // The refused fork started no thread, so the verifier is th_2.
    th_2: [
      { call: "submit_review", input: { summary: "Checked sum.", findings: [{ severity: "blocking", title: "subtracts instead of adding", path: "src/sum.js", line: 2, detail: "sum(2, 3) is -1" }] } },
      { say: "Blocking bug." },
    ],
  });
  const { agent } = lether(model);
  await agent.run("Review the code.");
  assert.equal(agent.session.evidence.get("E1")!.exit, 1);
});

test("core: effort reaches the model through a models entry that is a function", async () => {
  const deep = new ScriptedModel({ th_2: [{ say: "thought hard" }] }, "deep");
  const quick = new ScriptedModel({ th_3: [{ say: "thought fast" }] }, "quick");
  const seen: string[] = [];
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", model: "thinker", effort: "high", goal: "Think hard." }] } },
      { call: "agent", input: { runs: [{ agent: "explore", model: "thinker", effort: "low", goal: "Think fast." }] } },
      { say: "done" },
    ],
  });
  const { agent } = lether(model, {
    models: { thinker: ({ effort, thread }) => { seen.push(`${thread.id}:${effort}`); return effort === "high" ? deep : quick; } },
  });
  await agent.run("Think.");
  assert.equal(deep.seenBy("th_2").length, 1);
  assert.equal(quick.seenBy("th_3").length, 1);
  assert.ok(seen.includes("th_2:high") && seen.includes("th_3:low"));
});

test("core: a child's token budget stops its turn and the report says so", async () => {
  const child = new ScriptedModel({
    th_2: [
      { call: "glob", input: { pattern: "*" } },
      { call: "glob", input: { pattern: "src/*" } },
      { say: "never reached" },
    ],
  }, "child");
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", model: "costly", maxTokens: 1500, goal: "Look around." }] } },
      (view) => {
        assert.match(view.lastResult, /status=\\"stopped\\"/);
        assert.match(view.lastResult, /Stopped by the host: the token budget ran out \(2002 of 1500 tokens used\)/);
        assert.match(view.lastResult, /budget: the token budget ran out/);
        return { say: "The explorer ran out of budget." };
      },
    ],
  });
  const { agent } = lether(model, { models: { costly: new Metered(child, () => 1000) } });
  const result = await agent.run("Explore.");
  assert.equal(result.text, "The explorer ran out of budget.");
  assert.equal(child.seenBy("th_2").length, 2, "the third model call never happened");
  assert.equal(agent.usage()["th_2"]!.tokens_in, 2000);
});

test("core: a child's wall-time budget stops it at the next step", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "self", goal: "Take a while." }] } },
      (view) => {
        assert.match(view.lastResult, /status=\\"stopped\\"/);
        assert.match(view.lastResult, /the wall-time budget ran out/);
        return { say: "stopped" };
      },
    ],
    th_2: [{ call: "shell", input: { command: "sleep 0.6" } }, { say: "never reached" }],
  });
  const { agent } = lether(model, { childBudget: { maxWallMs: 200 } });
  await agent.run("Go.");
  assert.equal(model.seenBy("th_2").length, 1);
});

test("core: PreCompact adds to the compaction instructions, PostCompact sees the summary, and usage counts compaction", async () => {
  const hooks = new HookBus();
  const events: string[] = [];
  hooks.on("PreCompact", () => { events.push("pre"); return { context: "Keep the list of files you changed." }; });
  hooks.on("PostCompact", (payload) => { events.push(`post: ${String(payload.summary).includes("Summary of the work") ? "summary" : "?"}`); });
  const inner = new ScriptedModel({
    root: [
      { call: "glob", input: { pattern: "*" } },
      (view) => {
        assert.match(view.transcript, /Summarise the work so far[\s\S]*Keep the list of files you changed\./);
        return { say: "Summary of the work." };
      },
      { say: "done" },
    ],
  });
  const { agent } = lether(new Metered(inner, (call) => (call === 1 ? 150_000 : 10)), { hooks });
  const result = await agent.run("Go.");
  assert.equal(result.text, "done");
  assert.deepEqual(events, ["pre", "post: summary"]);
  assert.equal(agent.usage()["th_1"]!.tokens_in, 150_020, "the compaction request is counted too");
});

test("core: a TaskCompleted handler can veto a completion with a reason", async () => {
  const hooks = new HookBus();
  let vetoes = 0;
  hooks.on("TaskCompleted", (payload) => ((payload.task as { id: string }).id === "T1" && vetoes++ === 0 ? { decision: "block", reason: "Update the changelog first." } : undefined));
  const model = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Answer", accept: [{ kind: "stated", statement: "answered" }] }] } },
      { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
      (view) => {
        assert.match(view.lastResult, /Task T1 cannot be completed: Update the changelog first\./);
        return { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } };
      },
      { say: "done" },
    ],
  });
  const { agent } = lether(model, { hooks });
  const result = await agent.run("Answer.");
  assert.equal(result.complete, true);
  assert.equal(agent.session.ledger.get("T1")!.status, "completed");
});

test("core: an approval raises a Notification before the person is asked", async () => {
  const hooks = new HookBus();
  const order: string[] = [];
  hooks.on("Notification", (payload) => { order.push(`notify ${String(payload.kind)}`); });
  const model = new ScriptedModel({ root: [{ call: "shell", input: { command: "printf hi" } }, { say: "ok" }] });
  const { agent } = lether(model, { hooks, mode: "default", approve: () => { order.push("approve"); return true; } });
  await agent.run("Say hi.");
  assert.deepEqual(order, ["notify approval", "approve", "notify turn-finished"]);
});

const MONOREPO: Record<string, string> = {
  "package.json": JSON.stringify({ name: "mono", private: true, scripts: { test: "node --test" } }),
  "packages/a/package.json": JSON.stringify({ name: "a", type: "module", scripts: { test: "node --test" } }),
  "packages/a/src/sum.js": BUGGY_PROJECT["src/sum.js"]!,
  "packages/a/test/sum.test.js": BUGGY_PROJECT["test/sum.test.js"]!,
  "packages/b/package.json": JSON.stringify({ name: "b", type: "module" }),
  "packages/b/test/broken.test.js": "import test from \"node:test\";\ntest(\"broken\", () => { throw new Error(\"b is broken\"); });\n",
};

test("core: verify with no scope runs in the package the thread changed, and the location shows the task", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum in a" }, { op: "start", id: "T1" }] } },
      { call: "read", input: { path: "packages/a/src/sum.js" } },
      (view) => {
        assert.match(view.transcript, /task {6}T1 in_progress: Fix sum in a\n<\/location>/);
        return { call: "edit", input: { path: "packages/a/src/sum.js", old: "a - b", new: "a + b" } };
      },
      (view) => {
        assert.match(view.transcript, /working {3}packages\/a \(verify runs here unless given a scope\)/);
        return { call: "verify", input: {} };
      },
      (view) => {
        assert.match(view.lastResult, /test in packages\/a: passed \(1 passed, 0 failed\) — E1\./);
        return { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } };
      },
      { say: "Fixed a." },
    ],
  });
  // No lockfile, so both the project's and the package's test check are `npm test`.
  const { root, agent } = lether(model, { checks: {}, rules: { allow: ["shell(npm test)"] } }, MONOREPO);
  const result = await agent.run("Fix sum in package a.");
  assert.equal(readFileSync(join(root, "packages/a/src/sum.js"), "utf8"), FIXED_SUM);
  assert.equal(result.complete, true, result.problems.join("; "));
  assert.equal(agent.session.evidence.get("E1")!.scope, "packages/a");
});

test("core: an extension's redact hides secrets from the model and the conversation store, and usage is per thread", async () => {
  const model = new ScriptedModel({ root: [{ call: "read", input: { path: ".npmrc" } }, { say: "read it" }] });
  const extension: LetherExtension = { name: "noop" };
  const { agent } = lether(model, { extensions: [extension], redact: (value) => value.replace(/npm_[A-Za-z0-9]+/g, "[secret]") }, { ...BUGGY_PROJECT, ".npmrc": "//registry/:_authToken=npm_ABCDEF123\n" });
  await agent.run("Read the npm config.");
  assert.match(model.seenBy("root")[1]!.lastResult, /_authToken=\[secret\]/);
  const stored = JSON.stringify(await (await agent.glove()).store.getMessages());
  assert.doesNotMatch(stored, /npm_ABCDEF123/);
  assert.deepEqual(agent.usage(), { th_1: { tokens_in: 2, tokens_out: 2, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, input_total: 2, model_calls: 2 } });
});
