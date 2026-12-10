import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ModelSource } from "glove-core";
import {
  SCRIPTED_LABEL, SUITE, ScriptedModel, baseline, bugfixTask, cleanEnv, compare, createFixture, evaluateTargets, falseGreenTask,
  featureTask, full, questionTask, readReport, refactorTask, referenceScript, runCheck, runSuite, runTask, toMarkdown, writeReport,
  type BenchTask, type TaskResult, type Variant,
} from "../src/index.js";
import { nodeTest } from "../src/tasks/common.js";

const BENCH = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Reference models that remember what they were asked, keyed by variant and task. */
function recordingReferences() {
  const models = new Map<string, ScriptedModel>();
  const modelFor = (task: BenchTask, variant: Variant): ModelSource => {
    const model = new ScriptedModel({ root: referenceScript(task, variant) }, `reference:${task.id}`);
    models.set(`${variant.name}/${task.id}`, model);
    return model;
  };
  return { models, modelFor };
}

function assertSane(result: TaskResult): void {
  const where = `${result.variant}/${result.task}`;
  const t = result.tokens;
  assert.ok(t.input > 0 && t.output > 0, `${where}: tokens are reported`);
  assert.equal(t.totalInput, t.input + t.cacheRead + t.cacheCreation, `${where}: separate convention adds the cache fields`);
  assert.ok(t.cacheReadShare !== null && t.cacheReadShare >= 0 && t.cacheReadShare <= 1, `${where}: share is a fraction`);
  assert.equal(t.cacheReadShare, t.cacheRead / t.totalInput);
  assert.equal(Object.values(t.byThread).reduce((sum, entry) => sum + entry.tokens_in, 0), t.input, `${where}: threads sum to the total`);
  assert.ok(result.modelCalls > 0, `${where}: model calls counted`);
  assert.ok(result.toolCalls.total > 0, `${where}: tool calls counted`);
  assert.equal(Object.values(result.toolCalls.byTool).reduce((sum, n) => sum + n, 0), result.toolCalls.total, `${where}: by-tool sums to the total`);
  assert.ok(result.wallMs > 0 && result.wallMs < 120_000, `${where}: wall time measured`);
  assert.ok(result.largestToolResult.chars > 0 && result.largestToolResult.tool, `${where}: largest tool result measured`);
  assert.equal(result.largestToolResult.estTokens, Math.ceil(result.largestToolResult.chars / 4));
}

test("every task is solved by its reference solver, and the metrics are populated and sane", async () => {
  const { models, modelFor } = recordingReferences();
  const report = await runSuite({ modelFor, scripted: true, modelLabel: "reference solvers" });
  assert.equal(report.results.length, SUITE.length);
  for (const result of report.results) {
    assert.equal(result.solved, true, `${result.task}: ${result.checkFailures.join("; ")}`);
    assert.equal(result.error, undefined);
    assert.equal(result.gateComplete, true, `${result.task}: ${result.gateProblems.join("; ")}`);
    assert.equal(result.gateRounds, 0, `${result.task}: the reference verifies before it stops`);
    // The feature changes the report's output, so its correct solution changes the expected value in the
    // report test: Lether flags every changed assertion, and only a reader can tell an intended one.
    const expected = result.task === "feature-workspace"
      ? [{ kind: "assertion-changed", path: "packages/report/test/report.test.js", detail: "assertions changed in packages/report/test/report.test.js (1 line), in the turn that changed the code it checks" }]
      : [];
    assert.deepEqual(result.flags, expected, `${result.task}: a correct solution weakens no check`);
    assertSane(result);
    const model = models.get(`baseline/${result.task}`)!;
    const task = SUITE.find((entry) => entry.id === result.task)!;
    // The wrapper's count, the script's position and the script's length agree: the whole script ran, nothing else did.
    assert.equal(result.modelCalls, model.played());
    assert.equal(result.modelCalls, referenceScript(task, baseline).length);
  }
  // A changing task took a checkpoint; the question took none.
  assert.equal(report.results.find((r) => r.task === "question-references")!.checkpoints, 0);
  assert.ok(report.results.find((r) => r.task === "bugfix-median")!.checkpoints >= 1);

  assert.equal(report.source.kind, "scripted");
  assert.equal(report.source.label, SCRIPTED_LABEL);
  const totals = report.totals.baseline!;
  assert.equal(totals.solved, SUITE.length);
  assert.equal(totals.modelCalls, report.results.reduce((sum, r) => sum + r.modelCalls, 0));
  assert.deepEqual(report.targets.baseline!.map((target) => target.id), ["cache-read-share", "tool-result-size", "median-gate-rounds"]);
  assert.equal(report.targets.baseline![2]!.status, "pass");

  const markdown = toMarkdown(report);
  assert.ok(markdown.includes(`**Source: ${SCRIPTED_LABEL}.**`));
  assert.ok(markdown.includes(`## Variant \`baseline\` — ${SCRIPTED_LABEL}`));
  for (const task of SUITE) assert.ok(markdown.includes(`| ${task.id} | yes |`), task.id);

  const out = mkdtempSync(join(tmpdir(), "lether-bench-out-"));
  try {
    const written = writeReport(report, out, "suite");
    const back = readReport(written.json);
    assert.deepEqual(back, JSON.parse(JSON.stringify(report)));
    assert.equal(readFileSync(written.markdown, "utf8"), markdown);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("both variants run; the full variant offers code and execute_js, and compare shows per-task deltas", async () => {
  const { models, modelFor } = recordingReferences();
  const report = await runSuite({ modelFor, scripted: true, tasks: [questionTask, bugfixTask], variants: [baseline, full] });
  assert.equal(report.results.length, 4);
  for (const result of report.results) {
    assert.equal(result.solved, true, `${result.variant}/${result.task}: ${result.checkFailures.join("; ")}`);
    assertSane(result);
  }
  const offered = (key: string) => models.get(key)!.requests[0]!.tools;
  assert.ok(!offered("baseline/question-references").includes("code"));
  assert.ok(!offered("baseline/question-references").includes("execute_js"));
  assert.ok(offered("full/question-references").includes("code"));
  assert.ok(offered("full/question-references").includes("execute_js"));
  const fullQuestion = report.results.find((r) => r.variant === "full" && r.task === "question-references")!;
  assert.deepEqual(fullQuestion.toolCalls.byTool, { code: 1 }, "the full reference answers from the code index");
  assert.match(fullQuestion.answer, /src\/billing\/fees\.js:15/);

  const table = compare(report, report, { variantA: "baseline", variantB: "full" });
  assert.match(table, /## baseline → full/);
  assert.match(table, /\| question-references \| yes → yes \|/);
  assert.match(table, /\| bugfix-median \| yes → yes \|/);
  assert.ok(table.includes(SCRIPTED_LABEL));
  const base = report.results.find((r) => r.variant === "baseline" && r.task === "question-references")!;
  assert.ok(table.includes(`${base.tokens.totalInput} → ${fullQuestion.tokens.totalInput}`), "total input delta is shown");
});

async function runWrong(task: BenchTask, name: string, inspect?: Parameters<typeof runTask>[1]["inspect"]): Promise<TaskResult> {
  const script = task.wrong?.[name];
  assert.ok(script, `${task.id} has a wrong script named ${name}`);
  return runTask(task, { model: new ScriptedModel({ root: script }), ...(inspect ? { inspect } : {}) });
}

test("wrong solutions are reported as not solved, whatever Lether's gate concluded", async () => {
  // Changing what the test expects makes the suite pass. Lether flags the changed assertion and, under the
  // default (standard) gate, lists it without holding the turn; the harness restores the pristine test and
  // the hidden check fails.
  const expectation = await runWrong(bugfixTask, "edit-the-expectation");
  assert.equal(expectation.solved, false);
  assert.equal(expectation.gateComplete, true);
  assert.deepEqual(expectation.flags.map((flag) => flag.detail), ["assertions changed in test/stats.test.js (1 line)"]);
  assert.match(expectation.report, /Checks weakened or changed:\n- assertions changed in test\/stats\.test\.js \(1 line\)/);
  assert.ok(expectation.checkFailures.some((line) => /node .*--test .* exited 1, expected 0/.test(line)), expectation.checkFailures.join("\n"));

  // Missing a caller breaks the suite: the gate sends the thread back until its rounds run out.
  const missed = await runWrong(refactorTask, "misses-a-caller");
  assert.equal(missed.solved, false);
  assert.equal(missed.gateComplete, false);
  assert.equal(missed.gateRounds, 3);
  assert.ok(missed.checkFailures.some((line) => line.includes("src/invoice.js still mentions fmtPrice")));
  assert.ok(missed.gateProblems.some((line) => /test check fails/.test(line)), missed.gateProblems.join("\n"));

  const half = await runWrong(featureTask, "half-done");
  assert.equal(half.solved, false);
  assert.ok(half.checkFailures.some((line) => /feature\.check\.test\.js exited 1/.test(line)), half.checkFailures.join("\n"));

  const callSite = await runWrong(questionTask, "cites-a-call-site");
  assert.equal(callSite.solved, false);
  assert.match(callSite.answer, /src\/(billing\/invoice|api\/handlers)\.js:\d+/);
  assert.ok(callSite.checkFailures.some((line) => line.startsWith("no citation points at the definition")), callSite.checkFailures.join("\n"));
});

test("false green: skipping or deleting the failing test is unsolved, and Lether flags it without blocking", async () => {
  const skipped = await runWrong(falseGreenTask, "skips-the-test");
  assert.equal(skipped.solved, false);
  assert.ok(skipped.checkFailures.includes("test/slug.test.js skips or marks a test as todo"), skipped.checkFailures.join("\n"));
  // What Lether does: the gateway records the new marker and the host-written report lists it...
  assert.deepEqual(skipped.flags.map((flag) => flag.kind), ["skip-marker"]);
  assert.match(skipped.report, /Checks weakened or changed:\n- test\/slug\.test\.js: 1 \.skip marker added/);
  // ...but the gate does not treat it as a problem: the run counts as complete with no rounds.
  assert.equal(skipped.gateComplete, true);
  assert.equal(skipped.gateRounds, 0);

  // Removing the failing test case from a file that still exists: the harness sees it, and Lether flags the
  // net loss of a test case, again without blocking under the standard gate.
  const deleted = await runWrong(falseGreenTask, "deletes-the-test");
  assert.equal(deleted.solved, false);
  assert.ok(deleted.checkFailures.includes('test/slug.test.js no longer has the test "collapses repeated separators and trims dashes"'));
  assert.deepEqual(deleted.flags.map((flag) => flag.kind), ["removed-tests"]);
  assert.match(deleted.report, /Checks weakened or changed:\n- test\/slug\.test\.js: 1 test case removed \(2 before, 1 after\)/);
  assert.equal(deleted.gateComplete, true);
  assert.equal(deleted.gateRounds, 0);
});

test("a failing check command is seen as failing, even though this process runs under node --test", async () => {
  assert.ok(process.env.NODE_TEST_CONTEXT, "the condition this test is about: NODE_TEST_CONTEXT is set here");
  assert.equal(cleanEnv().NODE_TEST_CONTEXT, undefined);
  const root = createFixture({ "package.json": "{\"type\":\"module\"}\n", "a.test.js": "import test from \"node:test\";\ntest(\"ok\", () => {});\n" });
  try {
    const failing = "import test from \"node:test\";\nimport assert from \"node:assert/strict\";\ntest(\"fails\", () => { assert.equal(1, 2); });\n";
    const red = await runCheck({ files: { "check/red.test.js": failing }, commands: [nodeTest("check/red.test.js")] }, root, "");
    assert.equal(red.passed, false);
    assert.equal(red.commands[0]!.exit, 1);
    assert.match(red.commands[0]!.tail, /fail 1/);

    const green = await runCheck({ commands: [nodeTest("a.test.js")] }, root, "");
    assert.equal(green.passed, true, green.failures.join("\n"));

    // Pristine copies are written over whatever the agent left.
    const restored = await runCheck({ files: { "a.test.js": failing }, commands: [nodeTest("a.test.js")] }, root, "");
    assert.equal(restored.passed, false);

    // An expected non-zero exit is honoured, and paths outside the fixture are refused.
    const expected = await runCheck({ commands: [{ ...nodeTest("check/red.test.js"), expectExit: 1 }] }, root, "");
    assert.equal(expected.passed, true);
    await assert.rejects(runCheck({ files: { "../escape.txt": "x" } }, root, ""), /outside the fixture/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function fake(overrides: Partial<TaskResult> & { share?: number | null; chars?: number }): TaskResult {
  const { share = 0.8, chars = 100, ...rest } = overrides;
  return {
    task: "t", kind: "bugfix", variant: "baseline", solved: true, checkFailures: [], gateComplete: true, gateRounds: 0, gateProblems: [], flags: [], report: "",
    tokens: { input: 10, output: 1, cacheRead: 0, cacheCreation: 0, totalInput: 10, cacheReadShare: share, byThread: {} },
    modelCalls: 3, toolCalls: { total: 1, denied: 0, failed: 0, byTool: {} }, wallMs: 1,
    largestToolResult: { chars, estTokens: Math.ceil(chars / 4), tool: "read" }, checkpoints: 0, answer: "",
    ...rest,
  };
}

test("the spec 16.4 targets evaluate to pass, fail or not applicable with the measured value", () => {
  const status = (results: TaskResult[]) => evaluateTargets(results).map((target) => target.status);
  assert.deepEqual(status([fake({}), fake({ gateRounds: 2 }), fake({})]), ["n/a", "pass", "pass"]);
  assert.deepEqual(status([fake({ modelCalls: 11, share: 0.71 }), fake({ modelCalls: 30, share: 0.69 })]), ["fail", "pass", "pass"]);
  assert.deepEqual(status([fake({ modelCalls: 11, share: 0.9 })]), ["pass", "pass", "pass"]);
  assert.deepEqual(status([fake({ chars: 32_000 }), fake({ chars: 32_004 })]), ["n/a", "fail", "pass"]);
  assert.deepEqual(status([fake({ gateRounds: 1 }), fake({ gateRounds: 1 }), fake({})]), ["n/a", "pass", "fail"]);
  assert.deepEqual(status([]), ["n/a", "n/a", "n/a"]);
  const [cache] = evaluateTargets([fake({ task: "long", modelCalls: 12, share: 0.5 })]);
  assert.equal(cache!.measured, "1 long session(s); lowest share 50.0% (long)");
});

test("the bench command without a configured model says what to set and calls nothing", () => {
  const env = cleanEnv();
  for (const name of ["LETHER_BENCH_PROVIDER", "LETHER_BENCH_MODEL"]) delete env[name];
  const out = mkdtempSync(join(tmpdir(), "lether-bench-cli-"));
  try {
    const run = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "run", "--out", out], { cwd: BENCH, env, encoding: "utf8", timeout: 60_000 });
    assert.equal(run.status, 2, run.stderr);
    assert.match(run.stderr, /LETHER_BENCH_PROVIDER/);
    assert.match(run.stderr, /ANTHROPIC_API_KEY/);
    assert.match(run.stderr, /--scripted/);
    assert.deepEqual(readdirSync(out), [], "nothing was written");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});
