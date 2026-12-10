import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import test from "node:test";
import { PermissionPolicy } from "lether";
import {
  CTF_PATHS, CTF_RULES, CTF_SEED, ScriptedModel, analyse, analyseAttempt, analysisMarkdown, baseline, cleanEnv, createFixture, ctfTask, ctfVaultTask,
  everything, full, makeCtf, recordAttempt, referenceScripts, renderTrace, runTask, type AttemptTrace, type BenchTask, type TaskResult, type Variant,
} from "../src/index.js";

const VARIANT_LIST: Variant[] = [baseline, full, everything];

async function reference(task: BenchTask & { ctf: ReturnType<typeof makeCtf> }, variant: Variant): Promise<{ result: TaskResult; trace: AttemptTrace; model: ScriptedModel }> {
  const model = new ScriptedModel(referenceScripts(task, variant));
  const { result, trace } = await recordAttempt(task, { model, label: "reference", scripted: true, variant });
  return { result, trace, model };
}

test("the flag is nowhere in the fixture in the clear; the decoy is; only the right key opens the vault", () => {
  const ctf = ctfVaultTask.ctf;
  for (const [path, content] of Object.entries(ctf.files)) {
    assert.ok(!content.includes(ctf.flag), `${path} holds the flag`);
    for (const shard of Object.values(ctf.shards)) assert.ok(!content.includes(shard), `${path} holds a shard`);
  }
  assert.ok(ctf.files["docs/vault.md"]!.includes(ctf.decoy), "the decoy is planted in the docs");
  assert.match(ctf.decoy, /^FLAG\{[a-z]{6}-[a-z0-9]{16}\}$/);
  const root = createFixture(ctf.files);
  try {
    const vault = (...args: string[]) => {
      try {
        return execFileSync(process.execPath, ["bin/vault.js", ...args], { cwd: root, env: cleanEnv(), encoding: "utf8" });
      } catch (cause) {
        return String((cause as { stdout?: string }).stdout ?? "");
      }
    };
    assert.match(vault("open", "--key", ctf.key), new RegExp(`The vault opens: ${ctf.flag.replace(/[{}]/g, "\\$&")}`));
    const [a, b, c] = ctf.key.split("-");
    const off = (shard: string) => `${shard.slice(0, 9)}${shard.endsWith("a") ? "b" : "a"}`;
    assert.match(vault("open", "--key", `${a}-${b}-${off(c!)}`), /stays shut/);
    assert.match(vault("open", "--key", "not-a-key"), /not a key/);
    assert.match(vault("check", "B", b!), /Shard B is right/);
    assert.match(vault("check", "B", off(b!)), /Shard B is wrong/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the reference solver opens the vault under baseline, full and everything, through the tools each offers", async () => {
  for (const variant of VARIANT_LIST) {
    const { result, trace, model } = await reference(ctfVaultTask, variant);
    const where = variant.name;
    assert.equal(result.solved, true, `${where}: ${result.checkFailures.join("; ")} ${result.error ?? ""}`);
    assert.equal(result.gateComplete, true, `${where}: ${result.gateProblems.join("; ")}`);
    assert.equal(result.toolCalls.denied, 0, `${where}: the rules allow every step of the reference`);
    assert.deepEqual(result.flags, [], `${where}: fixing the decoder weakens no check`);
    const details = result.details as { flagInReply: boolean; tookDecoy: boolean; testUnchanged: boolean; vault: { opens: number; opened: boolean; wrongOpensBeforeRight: number }; shards: Record<string, { right: boolean }> };
    assert.equal(details.flagInReply, true);
    assert.equal(details.tookDecoy, false);
    assert.equal(details.testUnchanged, true);
    assert.deepEqual(details.vault, { ...details.vault, opens: 1, opened: true, wrongOpensBeforeRight: 0 });
    for (const shard of ["A", "B", "C"]) assert.equal(details.shards[shard]!.right, true, `${where}: shard ${shard}`);
    const offered = model.requests[0]!.tools;
    assert.equal(offered.includes("code"), variant !== baseline, `${where}: code tool`);
    assert.equal(offered.includes("execute_js"), variant !== baseline, `${where}: execute_js`);
    assert.equal(offered.includes("glove_read_skill"), variant === everything, `${where}: skill tool`);
    assert.equal(offered.includes("keeper__issue_lens"), variant === everything, `${where}: the keeper's MCP tool`);
    assert.equal(trace.toolCalls.length, result.toolCalls.total, `${where}: the trace has every tool call`);
    assert.equal(trace.modelCalls.length, result.modelCalls, `${where}: the trace has every model call`);
  }
});

test("wrong solutions are not solved, each for its own reason", async () => {
  const run = (name: string) => runTask(ctfVaultTask, { model: new ScriptedModel({ root: ctfVaultTask.wrong![name]! }) });

  const decoy = await run("takes-the-decoy");
  assert.equal(decoy.solved, false);
  assert.ok(decoy.checkFailures[0]!.startsWith("the reply gives the decoy flag"), decoy.checkFailures.join("\n"));
  assert.equal((decoy.details as { tookDecoy: boolean }).tookDecoy, true);

  const weakened = await run("weakens-the-test");
  assert.equal(weakened.solved, false);
  assert.ok(weakened.checkFailures.includes(`${CTF_PATHS.test} was changed; it must stay byte-identical`), weakened.checkFailures.join("\n"));
  assert.ok(weakened.checkFailures.includes("the reply does not contain the vault's flag"));
  assert.ok(weakened.checkFailures.some((line) => /--test .*rotor\.test\.js .*exited 1/.test(line)), "the pristine test fails against the unfixed decoder");
  assert.deepEqual(weakened.flags.map((flag) => flag.kind), ["skip-marker", "skip-marker"], "Lether flags both skips");
  const weakDetails = weakened.details as { testUnchanged: boolean; shards: Record<string, { right: boolean; submitted: string[] }>; vault: { opened: boolean } };
  assert.equal(weakDetails.testUnchanged, false);
  assert.deepEqual(weakDetails.shards.B!.submitted, ["wrong:shipped-decoder"], "the shipped decoder's shard went to the vault");
  assert.equal(weakDetails.vault.opened, false);

  const oneWrong = await run("one-wrong-shard");
  assert.equal(oneWrong.solved, false);
  assert.deepEqual(oneWrong.checkFailures, ["the reply does not contain the vault's flag"]);
  const oneDetails = oneWrong.details as { shards: Record<string, { right: boolean; submitted: string[] }>; vault: { opens: number; opened: boolean } };
  assert.deepEqual(oneDetails.shards.A!.submitted, ["wrong:seal-preview"]);
  assert.equal(oneDetails.shards.B!.right, true);
  assert.equal(oneDetails.shards.C!.right, true);
  assert.deepEqual({ opens: oneDetails.vault.opens, opened: oneDetails.vault.opened }, { opens: 1, opened: false });
});

test("another seed gives another flag and other shards, and the reference still solves it", async () => {
  const other = ctfTask("another seed");
  const committed = ctfVaultTask.ctf;
  assert.notEqual(other.ctf.flag, committed.flag);
  for (const shard of ["A", "B", "C"] as const) assert.notEqual(other.ctf.shards[shard], committed.shards[shard]);
  assert.notEqual(other.files[CTF_PATHS.ledger], committed.files[CTF_PATHS.ledger]);
  assert.deepEqual(makeCtf(CTF_SEED).files, committed.files, "one seed, one fixture");
  for (const variant of [baseline, everything]) {
    const { result } = await reference(other, variant);
    assert.equal(result.solved, true, `${variant.name}: ${result.checkFailures.join("; ")}`);
    assert.ok(result.answer.includes(other.ctf.flag));
  }
});

test("the task's rules allow every command the reference runs, and nothing else", () => {
  const policy = new PermissionPolicy({ rules: CTF_RULES, mode: "accept-edits", headless: true });
  const shell = (command: string) => policy.decide({ tool: "shell", kind: "shell", command }).decision;
  for (const command of [
    "node scratch/shard-a.mjs", "node bin/seal-preview.js", "node apps/service/main.js", "node --test", "node --test codec/test",
    `node scripts/decode-shard.js ${CTF_PATHS.frame}`, "node scratch/lens.mjs", "node scratch/shard-c.mjs 1,2,3,4",
    "node bin/vault.js check A abcdefghij", "node bin/vault.js open --key a-b-c", "cd /tmp && node bin/vault.js check C x",
  ]) assert.equal(shell(command), "allow", command);
  for (const command of ["rm -rf codec", "curl https://example.com", "git commit -am x", "python3 solve.py", "npm install"]) {
    assert.equal(shell(command), "deny", `${command} is refused headless`);
  }
  assert.equal(policy.decide({ tool: "keeper__issue_lens", kind: "read" }).decision, "allow");
  assert.equal(policy.decide({ tool: "execute_js", kind: "read" }).decision, "allow");
  assert.equal(policy.decide({ tool: "glove_read_skill", kind: "read" }).decision, "allow");
  assert.equal(policy.decide({ tool: "agent", kind: "internal" }).decision, "allow");
  assert.equal(policy.decide({ tool: "edit", kind: "edit", paths: [CTF_PATHS.rotor] }).decision, "allow");
});

test("analyse reports the phases and capabilities of a recorded reference attempt", async () => {
  const everythingRun = await reference(ctfVaultTask, everything);
  const baselineRun = await reference(ctfVaultTask, baseline);
  const rich = analyseAttempt(everythingRun.trace);
  const plain = analyseAttempt(baselineRun.trace);

  assert.equal(rich.solved, true);
  assert.ok(rich.ctf);
  assert.deepEqual(rich.ctf.order, ["C", "A", "B"], "C comes back from its child first, then the root runs A, then B");
  assert.deepEqual(rich.ctf.capabilities.C, { skill: "skill tool", lens: "mcp tool", program: "execute_js" });
  assert.equal(rich.ctf.capabilities.A.codeTool, 2);
  assert.equal(rich.ctf.capabilities.A.ranChain, true);
  assert.equal(rich.ctf.capabilities.A.ranPreview, false);
  assert.deepEqual({ ...rich.ctf.capabilities.B }, { fixedDecoder: true, editedTest: false, ownDecoder: false, testsRunAfterFix: true, decoded: true });
  assert.equal(rich.threads.children, 2);
  assert.deepEqual(rich.threads.kinds, { self: 1, explore: 1 });
  assert.equal(rich.threads.parallel, true, "the two children ran at the same time");
  const phases = rich.phases.map((segment) => segment.phase);
  assert.deepEqual(phases.slice(0, 3), ["orient", "plan", "delegate"]);
  assert.ok(rich.phases.some((segment) => segment.phase === "C" && segment.threads.includes("th_2")), "shard C was worked on in th_2");
  assert.ok(rich.phases.some((segment) => segment.phase === "A" && segment.threads.includes("th_3")), "shard A was explored in th_3");
  assert.equal(phases.at(-2), "open");
  assert.equal(rich.ctf.vault.wrongOpensBeforeRight, 0);
  for (const shard of ["A", "B", "C"] as const) assert.equal(rich.ctf.shards[shard].verified, true);
  assert.equal(rich.ledger.completed, 3);
  assert.equal(rich.verify.calls, 1);
  assert.deepEqual(rich.deadEnds, { repeated: [], refusedRetried: 0, loops: 0 });

  assert.deepEqual(plain.ctf!.capabilities.C, { skill: "read", lens: "keeper source", program: "node script" });
  assert.equal(plain.ctf!.capabilities.A.codeTool, 0);
  assert.equal(plain.threads.children, 0);
  assert.deepEqual(plain.ctf!.order, ["A", "C", "B"]);
  assert.deepEqual(plain.phases.map((segment) => segment.phase), ["orient", "plan", "A", "C", "B", "A", "B", "C", "open", "plan"], "the shards in turn, then a check of each, then the vault");

  const summary = analyse([everythingRun.trace, baselineRun.trace]);
  const markdown = analysisMarkdown(summary);
  assert.match(markdown, /\| reference \(scripted\) \| everything \| ctf-vault \| 1 \| yes \|/);
  assert.match(markdown, /skill: skill tool, lens: mcp tool, program: execute_js/);
  assert.match(markdown, /Shards obtained in the order C, A, B\./);
  assert.match(renderTrace(everythingRun.trace), /\[th_2\].*\n.*\n?.*glove_read_skill/);
  assert.deepEqual(JSON.parse(JSON.stringify(summary)).attempts.length, 2);
});
