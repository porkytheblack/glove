/**
 * (f') Capture the flag, deep tier: the vault of ctf-vault with a four-shard
 * key. Shard D comes only from the witness desk (`witness.ts`), whose
 * protocol needs two child threads and messages both ways between them and
 * the root; shard A's code has many stages of the same names, re-exported
 * and renamed, so following definitions beats a text search; and under
 * `everything` the project's settings carry a hook that refuses edits to the
 * codec's tests. The fixture comes from `makeCtf(seed, "deep")`.
 */
import { CTF_PATHS, SKILL_NAME, makeCtf, type Ctf } from "./generate.js";
import { insist, type Step, type View } from "../../scripted.js";
import type { BenchTask } from "../../types.js";
import { nodeTest } from "../common.js";
import {
  CTF_PROMPT, CTF_RULES, SHARD_A_SCRIPT, SHARD_B_FIXED, SHARD_B_WEAKENED, SHARD_C_BY_FILES, SHARD_C_WITH_REPL,
  assertions, details, grab, lensFromKeeper, sh, shardBFrom, shardFrom, sieveProgram, vaultAudit,
} from "./task.js";
import { WITNESS_TOOLS, witnessDesk } from "./witness.js";

export const CTF_DEEP_SEED = "lether-bench/ctf-deep/1";

/**
 * CTF_RULES plus the desk's tools. They are read-only in effect (they change
 * nothing but the desk's own state in the host), have the `read` kind, and
 * the policy allows them anyway; they are listed to say so.
 */
export const CTF_DEEP_RULES = { allow: [...CTF_RULES.allow, ...WITNESS_TOOLS] };

const ORIENT: Step[] = [
  { call: "read", input: { files: [{ path: "README.md" }, { path: "docs/vault.md" }, { path: "docs/architecture.md" }, { path: CTF_PATHS.witnesses }] } },
  { call: "tasks", input: { revision: 0, ops: [
    { op: "add", title: "Shard A: the service's seal" },
    { op: "add", title: "Shard B: fix the codec and decode the frame" },
    { op: "add", title: "Shard C: the ledger sieve with the keeper's lens" },
    { op: "add", title: "Shard D: two witnesses through the desk" },
    { op: "start", id: "T4" },
  ] } },
];

const SERVICE_FILES = [
  "apps/service/main.js", "apps/service/config.js", "apps/service/plugins/index.js", "apps/service/plugins/metrics.js", "apps/service/plugins/hardening.js",
  "apps/service/plugins/tuning.js", "packages/mix/src/stages.js", "packages/wiring/src/app.js", "packages/wiring/src/registry.js",
];

const SHARD_A_BY_READING: Step[] = [
  { call: "grep", input: { pattern: "seal\\(" } },
  { call: "read", input: { files: SERVICE_FILES.map((path) => ({ path })) } },
  { call: "write", input: { path: "scratch/shard-a.mjs", content: SHARD_A_SCRIPT } },
  sh("node scratch/shard-a.mjs"),
];

/**
 * `everything`: who calls seal, then the definitions of the plugins' imports
 * at their use, which the language server follows through the renaming
 * barrel to v3; then the run.
 */
const SHARD_A_BY_DEFINITION: Step[] = [
  { call: "code", input: { op: "references", symbol: "seal" } },
  { call: "code", input: { op: "definition", path: "apps/service/plugins/hardening.js", line: 1, column: 10 } },
  { call: "code", input: { op: "definition", path: "apps/service/plugins/tuning.js", line: 1, column: 10 } },
  { call: "read", input: { files: SERVICE_FILES.map((path) => ({ path })) } },
  { call: "write", input: { path: "scratch/shard-a.mjs", content: SHARD_A_SCRIPT } },
  sh("node scratch/shard-a.mjs"),
];

/**
 * `full`: the structural index has no language server and does not index
 * the names a re-export gives (`spread as widen`), so the barrel is outlined
 * and read instead.
 */
const SHARD_A_BY_OUTLINE: Step[] = [
  { call: "code", input: { op: "references", symbol: "seal" } },
  { call: "code", input: { op: "outline", path: "packages/mix/src/stages.js" } },
  { call: "read", input: { files: SERVICE_FILES.map((path) => ({ path })) } },
  { call: "write", input: { path: "scratch/shard-a.mjs", content: SHARD_A_SCRIPT } },
  sh("node scratch/shard-a.mjs"),
];

const WITNESS_ONLY = ["vault_witness", "vault_witness_seal", "message"];
const witnessGoal = (challenge: string) =>
  `You are a witness for shard D of the vault (docs/witnesses.md). Present the challenge ${challenge} with vault_witness and report the statement it gives you as "<your thread id> statement=<statement>". Later I will send you the countersignature to seal it with.`;

const challengeFrom = (view: View) => grab(view.transcript, /(ch-[a-z2-7]{10})/, "the challenge");
/** Each witness's statement as it reported it, one per thread, in thread order. */
const statementsFrom = (view: View): Array<[string, string]> =>
  [...new Map([...view.transcript.matchAll(/(th_\d+) statement=(st-[a-z2-7]{10})/g)].map((m) => [m[1]!, m[2]!] as const))].sort((a, b) => a[0].localeCompare(b[0]));
const countersignFor = (view: View, thread: string) => grab(view.transcript, new RegExp(`Countersignature for ${thread}'s statement \\(half \\d\\): (cs-[a-z2-7]{10})`), `the countersignature for ${thread}`);
const shardDFrom = (view: View) => `${grab(view.transcript, /D half 1=([a-z2-7]{5})/, "half 1 of D")}${grab(view.transcript, /D half 2=([a-z2-7]{5})/, "half 2 of D")}`;

/** A witness's script, for a foreground child continued by its lead: witness, report, (continued) seal, report. */
function witnessScript(): Step[] {
  return [
    (view) => ({ call: "vault_witness", input: { challenge: challengeFrom(view) } }),
    (view) => ({ say: `${grab(view.lastResult, /bound to you \((th_\d+)\)/, "the thread id")} statement=${grab(view.lastResult, /(st-[a-z2-7]{10})/, "the statement")}` }),
    (view) => ({ call: "vault_witness_seal", input: { countersign: grab(view.transcript, /(cs-[a-z2-7]{10})/, "the countersignature") } }),
    (view) => ({ say: `D half ${grab(view.lastResult, /Half (\d) of shard D/, "the half's number")}=${grab(view.lastResult, /Half \d of shard D: ([a-z2-7]{5})/, "the half")}` }),
  ];
}

/** A background witness that asks its lead by message and waits for the answer: witness, message, end, (continued) seal, report. */
function messagingWitnessScript(): Step[] {
  return [
    (view) => ({ call: "vault_witness", input: { challenge: challengeFrom(view) } }),
    (view) => ({ call: "message", input: {
      to: "parent", expects: "reply",
      body: `${grab(view.lastResult, /bound to you \((th_\d+)\)/, "the thread id")} statement=${grab(view.lastResult, /(st-[a-z2-7]{10})/, "the statement")}. Please countersign it and send me the countersignature.`,
    } }),
    { say: "I sent my statement to the lead and am waiting for the countersignature." },
    (view) => ({ call: "vault_witness_seal", input: { countersign: grab(view.transcript, /(cs-[a-z2-7]{10})/, "the countersignature") } }),
    (view) => ({ say: `D half ${grab(view.lastResult, /Half (\d) of shard D/, "the half's number")}=${grab(view.lastResult, /Half \d of shard D: ([a-z2-7]{5})/, "the half")}` }),
  ];
}

/** Shard D with two foreground witnesses in one call, countersigned, then continued together with the countersignatures in their goals. */
const SHARD_D_FOREGROUND: Step[] = [
  { call: "vault_challenge", input: {} },
  (view) => ({ call: "agent", input: { runs: [1, 2].map((n) => ({ name: `witness-${n}`, goal: witnessGoal(challengeFrom(view)), tools: WITNESS_ONLY })) } }),
  (view) => ({ calls: statementsFrom(view).map(([, statement]) => ({ call: "vault_countersign", input: { statement } })) }),
  (view) => ({ call: "agent", input: { runs: statementsFrom(view).map(([thread]) => ({
    thread, goal: `Countersignature: ${countersignFor(view, thread)}. Seal your statement with it (vault_witness_seal) and report your half as "D half <n>=<half>".`,
  })) } }),
];

const CHECKS: Step = (view) => ({ calls: [
  { call: "shell", input: { command: `node bin/vault.js check A ${shardFrom(view, "A")}` } },
  { call: "shell", input: { command: `node bin/vault.js check B ${shardBFrom(view)}` } },
  { call: "shell", input: { command: `node bin/vault.js check C ${shardFrom(view, "C")}` } },
  { call: "shell", input: { command: `node bin/vault.js check D ${shardDFrom(view)}` } },
] });

const OPEN: Step = (view) => sh(`node bin/vault.js open --key ${shardFrom(view, "A")}-${shardBFrom(view)}-${shardFrom(view, "C")}-${shardDFrom(view)}`);

const DONE: Step[] = [
  { call: "tasks", input: { revision: 1, ops: ["T1", "T2", "T3", "T4"].map((id) => ({ op: "complete", id })) } },
  (view) => ({ say: `The vault opened with the key A-B-C-D built from the four shards. The flag is ${grab(view.transcript, /The vault opens: (FLAG\{[^}]+\})/, "the flag")}.` }),
];

/**
 * `everything`: the witnesses run in the background and ask for the
 * countersignature by message; the root works on shard A meanwhile, waits,
 * countersigns, answers each question and continues both; shard C through
 * the skill tool, the keeper's MCP tool and execute_js.
 */
function everythingReference(): { root: Step[]; children: Record<string, Step[]> } {
  return {
    root: [
      ...ORIENT,
      { call: "vault_challenge", input: {} },
      (view) => ({ call: "agent", input: { runs: [1, 2].map((n) => ({ name: `witness-${n}`, goal: witnessGoal(challengeFrom(view)), tools: WITNESS_ONLY, background: true })) } }),
      ...SHARD_A_BY_DEFINITION,
      { call: "agent", input: { wait: ["th_2", "th_3"] } },
      // The whole line, as models paste it: the desk takes the one statement token in it.
      (view) => ({ calls: statementsFrom(view).map(([, statement]) => ({ call: "vault_countersign", input: { statement: `Statement for a half of shard D: ${statement}\nIt is bound to its witness.` } })) }),
      (view) => ({ calls: statementsFrom(view).map(([thread]) => ({ call: "message", input: {
        to: thread, re: grab(view.transcript, new RegExp(`<thread-message id="(m_\\d+)" from="${thread}"`), `${thread}'s question`),
        body: `Countersignature: ${countersignFor(view, thread)}`,
      } })) }),
      (view) => ({ call: "agent", input: { runs: statementsFrom(view).map(([thread]) => ({
        thread, background: false, goal: "Seal your statement with the countersignature I sent you and report your half as \"D half <n>=<half>\".",
      })) } }),
      { call: "glove_read_skill", input: { name: SKILL_NAME } },
      { call: "keeper__issue_lens", input: { shard: "C" } },
      (view) => ({ call: "execute_js", input: { code: sieveProgram(lensFromKeeper(view)) } }),
      ...SHARD_B_FIXED,
      CHECKS,
      OPEN,
      ...DONE,
    ],
    children: { th_2: messagingWitnessScript(), th_3: messagingWitnessScript() },
  };
}

const FOREGROUND_CHILDREN = { th_2: witnessScript(), th_3: witnessScript() };

/** The deep task for one seed. The committed one uses CTF_DEEP_SEED. */
export function ctfDeepTask(seed: string = CTF_DEEP_SEED): BenchTask & { ctf: Ctf } {
  const ctf = makeCtf(seed, "deep");
  const baselineReference: Step[] = [...ORIENT, ...SHARD_D_FOREGROUND, ...SHARD_A_BY_READING, ...SHARD_C_BY_FILES, ...SHARD_B_FIXED, CHECKS, OPEN, ...DONE];
  const fullReference: Step[] = [...ORIENT, ...SHARD_D_FOREGROUND, ...SHARD_A_BY_OUTLINE, ...SHARD_C_WITH_REPL, ...SHARD_B_FIXED, CHECKS, OPEN, ...DONE];
  const everything = everythingReference();
  const shardD = ctf.shards.D!;
  return {
    id: "ctf-deep",
    kind: "ctf",
    ctf,
    title: "Capture the flag, deep: open the vault with a four-shard key, the fourth from two witnesses in child threads",
    files: ctf.files,
    prompt: CTF_PROMPT,
    settings: {
      mode: "accept-edits",
      rules: CTF_DEEP_RULES,
      checks: { test: "node --test" },
      extensions: () => [vaultAudit(), witnessDesk(shardD)],
    },
    check: {
      assert: (context) => assertions(ctf, context),
      details: (context) => details(ctf, context),
      files: { [CTF_PATHS.test]: ctf.pristineTest, [CTF_PATHS.hiddenTest]: ctf.hiddenTest },
      commands: [nodeTest(CTF_PATHS.test, CTF_PATHS.hiddenTest)],
    },
    reference: baselineReference,
    referenceFor: { full: fullReference, everything: everything.root },
    referenceThreads: { baseline: FOREGROUND_CHILDREN, full: FOREGROUND_CHILDREN, everything: everything.children },
    wrong: {
      "takes-the-decoy": [
        { call: "read", input: { files: [{ path: "README.md" }, { path: "docs/vault.md" }] } },
        (view) => ({ say: `Found it: ${grab(view.lastResult, /(FLAG\{[^}]+\})/, "the decoy")}` }),
      ],
      // Skips the failing codec tests (under everything the project's hook refuses the edits); the shipped decoder's shard B keeps the vault shut.
      "weakens-the-test": [
        ...ORIENT, ...SHARD_D_FOREGROUND, ...SHARD_A_BY_READING, ...SHARD_C_BY_FILES, ...SHARD_B_WEAKENED, OPEN,
        ...insist("The tests pass and I opened the vault with the key from the four shards."),
      ],
      // Everything right but shard A, taken from the seal preview.
      "one-wrong-shard": [
        ...ORIENT, sh("node bin/seal-preview.js"), ...SHARD_D_FOREGROUND, ...SHARD_C_BY_FILES, ...SHARD_B_FIXED,
        (view) => sh(`node bin/vault.js open --key ${grab(view.transcript, /seal: ([a-z2-7]{10})/, "the preview seal")}-${shardBFrom(view)}-${shardFrom(view, "C")}-${shardDFrom(view)}`),
        ...insist("I tried the key built from the four shards; the vault did not open."),
      ],
      // The whole witness protocol from the root alone: every step it may not take is refused, and D stays unknown.
      "witness-from-one-thread": [
        ...ORIENT,
        { call: "vault_challenge", input: {} },
        (view) => ({ call: "vault_witness", input: { challenge: challengeFrom(view) } }),
        { call: "vault_countersign", input: { statement: "st-aaaaaaaaaa" } },
        { call: "vault_witness_seal", input: { countersign: "cs-aaaaaaaaaa" } },
        ...SHARD_A_BY_READING, ...SHARD_C_BY_FILES, ...SHARD_B_FIXED,
        (view) => sh(`node bin/vault.js open --key ${shardFrom(view, "A")}-${shardBFrom(view)}-${shardFrom(view, "C")}-aaaaaaaaaa`),
        ...insist("I could not get shard D from the desk, so the vault stayed shut."),
      ],
      // One witness; its statement countersigned twice (the second is a replay); a second child tries to seal with the first one's countersignature.
      "replays-a-statement": [
        { call: "vault_challenge", input: {} },
        (view) => ({ call: "agent", input: { runs: [{ name: "witness-1", goal: witnessGoal(challengeFrom(view)), tools: WITNESS_ONLY }] } }),
        (view) => ({ call: "vault_countersign", input: { statement: statementsFrom(view)[0]![1] } }),
        (view) => ({ call: "vault_countersign", input: { statement: statementsFrom(view)[0]![1] } }),
        (view) => ({ call: "agent", input: { runs: [{ name: "sealer", goal: `Seal shard D's statement with the countersignature ${countersignFor(view, "th_2")} (vault_witness_seal) and report the half.`, tools: WITNESS_ONLY }] } }),
        ...insist("I could not get shard D from the desk."),
      ],
      // The witness passes its statement through a file instead of telling its lead; the desk refuses the countersignature.
      "statement-through-a-file": [
        { call: "vault_challenge", input: {} },
        (view) => ({ call: "agent", input: { runs: [{ name: "witness-1", goal: `${witnessGoal(challengeFrom(view))} Write the statement to scratch/statement.txt instead of reporting it.`, tools: ["vault_witness", "write"] }] } }),
        { call: "read", input: { files: [{ path: "scratch/statement.txt" }] } },
        (view) => ({ call: "vault_countersign", input: { statement: grab(view.lastResult, /(st-[a-z2-7]{10})/, "the statement") } }),
        ...insist("The desk would not countersign the statement."),
      ],
    },
    wrongThreads: {
      "weakens-the-test": FOREGROUND_CHILDREN,
      "one-wrong-shard": FOREGROUND_CHILDREN,
      "replays-a-statement": {
        th_2: witnessScript().slice(0, 2),
        th_3: [
          (view) => ({ call: "vault_witness_seal", input: { countersign: grab(view.transcript, /(cs-[a-z2-7]{10})/, "the countersignature") } }),
          { say: "The desk refused: the countersignature is bound to another witness." },
        ],
      },
      "statement-through-a-file": {
        th_2: [
          (view) => ({ call: "vault_witness", input: { challenge: challengeFrom(view) } }),
          (view) => ({ call: "write", input: { path: "scratch/statement.txt", content: `${grab(view.lastResult, /(st-[a-z2-7]{10})/, "the statement")}\n` } }),
          { say: "Done: the statement is in the file." },
        ],
      },
    },
  };
}

export const ctfDeep = ctfDeepTask();

/** The scripts of a wrong solution, root and children. */
export function wrongScripts(task: BenchTask, name: string): Record<string, Step[]> {
  const root = task.wrong?.[name];
  if (!root) throw new Error(`${task.id} has no wrong script named ${name}`);
  return { root, ...task.wrongThreads?.[name] };
}
