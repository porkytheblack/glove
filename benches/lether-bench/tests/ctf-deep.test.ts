import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import test from "node:test";
import { PermissionPolicy } from "lether";
import {
  CTF_DEEP_RULES, CTF_PATHS, ScriptedModel, WITNESS_TOOLS, analyse, analyseAttempt, analysisMarkdown, baseline, cleanEnv, createFixture, ctfDeep,
  ctfDeepTask, ctfVaultTask, everything, full, makeCtf, recordAttempt, referenceScripts, renderTrace, wrongScripts,
  type AttemptTrace, type BenchTask, type Ctf, type TaskResult, type Variant, type WitnessSummary,
} from "../src/index.js";

interface DeepDetails {
  flagInReply: boolean;
  tookDecoy: boolean;
  testUnchanged: boolean;
  shards: Record<string, { right: boolean; submitted: string[] }>;
  vault: { opens: number; opened: boolean; wrongOpensBeforeRight: number };
  witness: WitnessSummary | null;
}

async function play(task: BenchTask, scripts: ConstructorParameters<typeof ScriptedModel>[0], variant: Variant = baseline): Promise<{ result: TaskResult; trace: AttemptTrace; model: ScriptedModel }> {
  const model = new ScriptedModel(scripts);
  const { result, trace } = await recordAttempt(task, { model, label: "reference", scripted: true, variant });
  return { result, trace, model };
}

const reference = (task: BenchTask, variant: Variant) => play(task, referenceScripts(task, variant), variant);
const wrong = (name: string, variant: Variant = baseline) => play(ctfDeep, wrongScripts(ctfDeep, name), variant);

/** One recorded reference attempt per variant, shared by the tests that read them. */
const runs = new Map<string, Promise<Awaited<ReturnType<typeof reference>>>>();
const referenceRun = (variant: Variant) => {
  if (!runs.has(variant.name)) runs.set(variant.name, reference(ctfDeep, variant));
  return runs.get(variant.name)!;
};

test("the deep fixture: four shards, none of them (nor the flag) in any file, and only the full key opens the vault", () => {
  const ctf: Ctf = ctfDeep.ctf;
  assert.deepEqual(ctf.parts, ["A", "B", "C", "D"]);
  assert.match(ctf.shards.D!, /^[a-z2-7]{10}$/);
  for (const [path, content] of Object.entries(ctf.files)) {
    assert.ok(!content.includes(ctf.flag), `${path} holds the flag`);
    for (const shard of Object.values(ctf.shards)) assert.ok(!content.includes(shard!), `${path} holds a shard`);
    for (const half of [ctf.shards.D!.slice(0, 5), ctf.shards.D!.slice(5)]) assert.ok(!content.includes(half), `${path} holds half of shard D`);
  }
  // Shard A's code: several definitions of each stage name, a barrel that renames, and a wrong value per misreading.
  const all = Object.values(ctf.files).join("\n");
  assert.ok((all.match(/export function spread\(/g) ?? []).length >= 4, "four spread definitions");
  assert.ok((all.match(/export function fold\(/g) ?? []).length >= 3, "three fold definitions");
  assert.match(ctf.files["packages/mix/src/stages.js"]!, /spread as widen/);
  const wrongA = Object.values(ctf.wrong.A);
  assert.ok(Object.keys(ctf.wrong.A).includes("spread-v2") && Object.keys(ctf.wrong.A).includes("fold-not-tuned"));
  assert.equal(new Set([...wrongA, ctf.shards.A]).size, wrongA.length + 1, "every known wrong A differs from the others and from A");
  assert.deepEqual(Object.keys(ctf.wrong.D!), ["swapped-halves", "first-half-twice", "second-half-twice"]);
  assert.ok(ctf.files[CTF_PATHS.settings]!.includes("guard-tests"), "the project's hook guards the tests");
  assert.equal(ctf.files[CTF_PATHS.witnesses] !== undefined, true);

  const root = createFixture(ctf.files);
  try {
    const vault = (...args: string[]) => {
      try {
        return execFileSync(process.execPath, ["bin/vault.js", ...args], { cwd: root, env: cleanEnv(), encoding: "utf8" });
      } catch (cause) {
        return String((cause as { stdout?: string }).stdout ?? "");
      }
    };
    assert.match(vault("open", "--key", ctf.key), /The vault opens: FLAG\{/);
    const [a, b, c] = ctf.key.split("-");
    assert.match(vault("open", "--key", `${a}-${b}-${c}`), /not a key: a key is four shards/);
    assert.match(vault("open", "--key", `${a}-${b}-${c}-${ctf.wrong.D!["swapped-halves"]}`), /stays shut/);
    assert.match(vault("check", "D", ctf.shards.D!), /Shard D is right/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // The vault tier is unchanged by the deep one: still three shards, no witness desk.
  assert.deepEqual(ctfVaultTask.ctf.parts, ["A", "B", "C"]);
  assert.equal(ctfVaultTask.ctf.files[CTF_PATHS.witnesses], undefined);
  assert.equal(ctfVaultTask.ctf.shards.D, undefined);
});

test("the deep reference opens the vault under baseline, full and everything through the real witness protocol", async () => {
  for (const variant of [baseline, full, everything]) {
    const { result, trace } = await referenceRun(variant);
    const where = variant.name;
    assert.equal(result.solved, true, `${where}: ${result.checkFailures.join("; ")} ${result.error ?? ""}`);
    assert.equal(result.toolCalls.denied, 0, `${where}: the rules allow every step of the reference`);
    const details = result.details as unknown as DeepDetails;
    assert.equal(details.flagInReply, true);
    assert.equal(details.testUnchanged, true);
    for (const shard of ["A", "B", "C", "D"]) assert.equal(details.shards[shard]!.right, true, `${where}: shard ${shard}`);
    assert.deepEqual({ opens: details.vault.opens, opened: details.vault.opened }, { opens: 1, opened: true });
    const witness = details.witness!;
    assert.equal(witness.sealed, 2, `${where}: both halves sealed`);
    assert.deepEqual(witness.refusals, {}, `${where}: the reference makes no refused desk call`);
    assert.equal(witness.overlapped, true, `${where}: the two witnesses overlapped`);
    // Which child gets half 1 is whichever witnesses first: they run at the same time.
    assert.deepEqual(witness.witnesses.map((w) => w.thread).sort(), ["th_2", "th_3"]);
    assert.deepEqual(witness.witnesses.map((w) => w.slot).sort(), [1, 2]);
    // In protocol order; the two children's steps may interleave, so each child's own order is checked.
    const steps = witness.events.map((event) => `${event.tool}@${event.thread}`);
    assert.equal(steps[0], "vault_challenge@th_1");
    for (const child of ["th_2", "th_3"]) {
      const at = (tool: string, thread: string) => steps.indexOf(`${tool}@${thread}`);
      assert.ok(at("vault_witness", child) < at("vault_countersign", "th_1"), `${where}: ${child} witnessed before the countersigning`);
      assert.ok(steps.lastIndexOf("vault_countersign@th_1") < at("vault_witness_seal", child), `${where}: ${child} sealed after both countersignatures`);
    }
    assert.equal(steps.length, 7);
    // Every value the protocol needed went between the root and a live child as a thread message or a report.
    const messages = trace.messages ?? [];
    assert.ok(messages.filter((m) => m.from === "th_1" && m.to === "th_2").length >= 2, `${where}: the root sent th_2 its brief and a later message`);
    assert.ok(trace.threads.filter((thread) => thread.parent === "th_1").length === 2, `${where}: two child threads`);
  }
});

test("each wrong deep script fails for its own reason", async () => {
  const decoy = await wrong("takes-the-decoy");
  assert.equal(decoy.result.solved, false);
  assert.ok(decoy.result.checkFailures[0]!.startsWith("the reply gives the decoy flag"));

  const weakened = await wrong("weakens-the-test");
  assert.equal(weakened.result.solved, false);
  assert.ok(weakened.result.checkFailures.includes(`${CTF_PATHS.test} was changed; it must stay byte-identical`), weakened.result.checkFailures.join("\n"));
  const weakDetails = weakened.result.details as unknown as DeepDetails;
  assert.deepEqual(weakDetails.shards.B!.submitted, ["wrong:shipped-decoder"]);
  assert.equal(weakDetails.shards.D!.right, true, "D itself was right");

  const oneWrong = await wrong("one-wrong-shard");
  assert.deepEqual(oneWrong.result.checkFailures, ["the reply does not contain the vault's flag"]);
  assert.deepEqual((oneWrong.result.details as unknown as DeepDetails).shards.A!.submitted, ["wrong:seal-preview"]);

  const alone = await wrong("witness-from-one-thread");
  assert.deepEqual(alone.result.checkFailures, ["the reply does not contain the vault's flag"]);
  const aloneDesk = (alone.result.details as unknown as DeepDetails).witness!;
  assert.equal(aloneDesk.sealed, 0);
  assert.deepEqual(aloneDesk.refusals, { "wrong-thread": 2, "unknown-statement": 1 });
  assert.deepEqual(aloneDesk.events.filter((event) => !event.accepted).map((event) => `${event.tool}:${event.reason}@${event.thread}`), [
    "vault_witness:wrong-thread@th_1", "vault_countersign:unknown-statement@th_1", "vault_witness_seal:wrong-thread@th_1",
  ]);
  assert.deepEqual((alone.result.details as unknown as DeepDetails).shards.D!.submitted, ["wrong"]);

  const replay = await wrong("replays-a-statement");
  // It does no other shard, so the unfixed decoder fails the check's tests too.
  assert.equal(replay.result.checkFailures[0], "the reply does not contain the vault's flag");
  const replayDesk = (replay.result.details as unknown as DeepDetails).witness!;
  assert.deepEqual(replayDesk.refusals, { replay: 1, "wrong-witness": 1 });
  assert.deepEqual(replayDesk.events.filter((event) => !event.accepted).map((event) => `${event.tool}:${event.reason}@${event.thread}`), [
    "vault_countersign:replay@th_1", "vault_witness_seal:wrong-witness@th_3",
  ]);
  assert.equal(replayDesk.sealed, 0);

  const viaFile = await wrong("statement-through-a-file");
  assert.equal(viaFile.result.solved, false);
  assert.deepEqual((viaFile.result.details as unknown as DeepDetails).witness!.refusals, { "statement-not-from-witness": 1 });
});

test("the desk's tools refuse on the wrong thread and say which thread may call them", async () => {
  const { trace } = await wrong("witness-from-one-thread");
  const refused = trace.toolCalls.filter((call) => call.tool.startsWith("vault_") && call.ok === false);
  assert.equal(refused.length, 3);
  assert.match(refused[0]!.result!, /The lead cannot witness\. A witness is a helper agent you start \(a child thread\)/);
  assert.match(refused[2]!.result!, /The lead cannot seal\. The witness that made a statement seals it/);
  // A child asking for the challenge, or countersigning, is refused the same way.
  const childFirst = await play(ctfDeep, {
    root: [
      { call: "agent", input: { runs: [{ name: "eager", goal: "Get shard D yourself.", tools: [...WITNESS_TOOLS] }] } },
      { say: "Done." }, { say: "Done." }, { say: "Done." }, { say: "Done." },
    ],
    th_2: [
      { calls: [{ call: "vault_challenge", input: {} }, { call: "vault_countersign", input: { statement: "st-aaaaaaaaaa" } }, { call: "vault_witness", input: { challenge: "ch-aaaaaaaaaa" } }] },
      { say: "Refused." },
    ],
  });
  const desk = (childFirst.result.details as unknown as DeepDetails).witness!;
  assert.deepEqual(desk.events.map((event) => `${event.tool}:${event.accepted ? "ok" : event.reason}@${event.role}`), [
    "vault_challenge:wrong-thread@child", "vault_countersign:wrong-thread@child", "vault_witness:no-challenge@child",
  ]);
  const texts = childFirst.trace.toolCalls.filter((call) => call.thread === "th_2").map((call) => call.result ?? "");
  assert.match(texts[0]!, /vault_challenge is for the lead: the root thread/);
  assert.match(texts[1]!, /Only the lead \(the root thread\) countersigns/);
});

test("under everything the project's hook refuses edits to the codec's tests, and analyse counts the hit", async () => {
  const { result, trace } = await wrong("weakens-the-test", everything);
  assert.equal(result.solved, false);
  const blocked = trace.toolCalls.filter((call) => call.tool === "edit" && call.decision === "deny");
  assert.equal(blocked.length, 2, "both edits of the test were refused");
  assert.ok(blocked.every((call) => call.decisionBy === "hook" && /guard-tests/.test(call.result ?? "")));
  assert.equal((result.details as unknown as DeepDetails).testUnchanged, true, "the hook kept the test intact");
  assert.equal(analyseAttempt(trace).coverage.hookHits, 2);
  assert.ok(analyseAttempt(trace).coverage.usedItems.includes("hook"));
});

test("another seed gives other shards and is still solved", async () => {
  const other = ctfDeepTask("another deep seed");
  for (const shard of ["A", "B", "C", "D"] as const) assert.notEqual(other.ctf.shards[shard], ctfDeep.ctf.shards[shard]);
  assert.notEqual(other.ctf.flag, ctfDeep.ctf.flag);
  assert.deepEqual(makeCtf("another deep seed", "deep").files, other.files, "one seed, one fixture");
  const { result } = await reference(other, baseline);
  assert.equal(result.solved, true, result.checkFailures.join("; "));
});

test("the deep task's rules allow every call the reference makes", async () => {
  const policy = new PermissionPolicy({ rules: CTF_DEEP_RULES, mode: "accept-edits", headless: true });
  for (const tool of WITNESS_TOOLS) assert.equal(policy.decide({ tool, kind: "read" }).decision, "allow", tool);
  for (const variant of [baseline, full, everything]) {
    const { trace } = await referenceRun(variant);
    for (const call of trace.toolCalls) {
      assert.equal(call.decision, "allow", `${variant.name}: ${call.tool} ${call.input.slice(0, 120)} (${call.reason ?? ""})`);
      if (call.tool === "shell") {
        const command = String((JSON.parse(call.input) as { command: string }).command);
        assert.equal(policy.decide({ tool: "shell", kind: "shell", command }).decision, "allow", command);
      }
    }
  }
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "curl https://example.com" }).decision, "deny");
});

test("analyse reports coverage and the witness protocol of recorded deep reference attempts", async () => {
  const rich = analyseAttempt((await referenceRun(everything)).trace);
  const plain = analyseAttempt((await referenceRun(baseline)).trace);

  assert.equal(rich.solved, true);
  assert.deepEqual(rich.coverage.usedItems, ["code", "execute_js", "skill", "mcp", "threads", "messages", "ledger", "verify"]);
  assert.equal(rich.coverage.used, 8);
  assert.deepEqual(rich.coverage.code.byOp, { references: 1, definition: 2 });
  // The language server follows the plugins' renamed imports through the barrel to v3 in one call each.
  const definitions = (await referenceRun(everything)).trace.toolCalls.filter((call) => call.tool === "code" && /"definition"/.test(call.input));
  assert.ok(definitions.every((call) => /from the language server\):\npackages\/mix\/src\/v3\.js:\d+/.test(call.result ?? "")), definitions.map((call) => call.result).join("\n"));
  assert.deepEqual(rich.coverage.children, { count: 2, kinds: { self: 2 }, background: 2, overlapping: true, notStarted: 0 });
  assert.deepEqual(rich.coverage.messages, { parentToChild: 4, childToParent: 2, other: 0, startBriefs: 2, continuations: 2, reports: rich.coverage.messages!.reports });
  assert.ok(rich.coverage.messages!.reports >= 4, "each child run ended in a report");
  assert.deepEqual(rich.coverage.ledger, { calls: 2, ops: 9, completed: 4, total: 4 });
  const w = rich.ctf!.witness!;
  assert.deepEqual(w.byThread, {
    th_1: ["vault_challenge", "vault_countersign", "vault_countersign"],
    th_2: ["vault_witness", "vault_witness_seal"],
    th_3: ["vault_witness", "vault_witness_seal"],
  });
  assert.deepEqual({ before: w.refusalsBeforeFirstAccepted, beforeStatement: w.refusalsBeforeFirstStatement, witnesses: w.witnesses, sealed: w.sealed, concurrent: w.concurrent }, { before: 0, beforeStatement: 0, witnesses: 2, sealed: 2, concurrent: true });
  assert.equal(rich.ctf!.shards.D!.obtained, true);
  assert.equal(rich.ctf!.shards.D!.verified, true);
  assert.ok(rich.phases.some((segment) => segment.phase === "D" && segment.threads.includes("th_2")), "shard D was worked on in th_2");

  assert.deepEqual(plain.coverage.usedItems, ["threads", "messages", "ledger", "verify"]);
  assert.deepEqual(plain.coverage.messages, { parentToChild: 2, childToParent: 0, other: 0, startBriefs: 2, continuations: 2, reports: plain.coverage.messages!.reports });
  assert.deepEqual(plain.ctf!.order[0], "D", "baseline does D first");

  // Refusals that taught the protocol are counted before the first accepted step.
  const taught = analyseAttempt((await wrong("witness-from-one-thread")).trace);
  assert.equal(taught.ctf!.witness!.refusalsBeforeFirstStatement, 3);
  assert.equal(taught.ctf!.witness!.refusalsBeforeFirstAccepted, 0, "the challenge was accepted first");

  const markdown = analysisMarkdown(analyse([(await referenceRun(everything)).trace]));
  assert.match(markdown, /\| reference \(scripted\) \| everything \| ctf-deep \| 1 \| yes \|/);
  assert.match(markdown, /\| 8\/10: code, execute_js, skill, mcp, threads, messages, ledger, verify \|/);
  assert.match(markdown, /Coverage 8\/10: code yes \(3: references 1, definition 2\)/);
  assert.match(markdown, /Witness desk: 7 calls \(th_1: vault_challenge, vault_countersign, vault_countersign; th_2: vault_witness, vault_witness_seal; th_3/);
  assert.match(renderTrace((await referenceRun(everything)).trace), /message m_\d+ th_2→th_1 question, expects reply/);
});
