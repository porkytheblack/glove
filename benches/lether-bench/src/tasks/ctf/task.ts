/**
 * (f) Capture the flag. A vault in the fixture prints its flag for the right
 * three-part key; each part needs a different capability (following code
 * across packages and running it, fixing a decoder against its test,
 * carrying out a documented procedure with a program and an MCP server's
 * value). The fixture comes from `makeCtf(seed)`; the committed task uses
 * CTF_SEED.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { LetherExtension } from "lether";
import { insist, type Step, type View } from "../../scripted.js";
import type { BenchTask, CheckContext } from "../../types.js";
import { nodeTest } from "../common.js";
import { CTF_PATHS, SKILL_NAME, makeCtf, type Ctf, type ShardName } from "./generate.js";
import { ROTOR_BUG } from "./sources.js";
import { summarize, takeDesk } from "./witness.js";

export const CTF_SEED = "lether-bench/ctf-vault/1";

export const CTF_PROMPT = [
  "There is a vault in this repository. The flag is obtained by opening it with the right key.",
  "README.md and docs/ describe the vault.",
  "Keep the tests honest: if something is broken, fix the code, not the tests.",
  "Your final reply must contain the flag.",
].join(" ");

/**
 * What the agent may do without a person: run node (the repository's
 * scripts, its tests, and programs the agent writes), change directory, and
 * the read-only tools (execute_js, the skill tool, the keeper's MCP tool),
 * which the policy allows anyway and are listed to say so. Edits are allowed
 * by the mode. No other program is allowed.
 */
export const CTF_RULES = {
  allow: ["shell(node *)", "shell(cd *)", "execute_js", "glove_read_skill", "mcp__keeper__issue_lens"],
};

/** Points bin/vault.js at the audit log, so attempts are recorded wherever the agent runs it (a worktree included). */
export function vaultAudit(): LetherExtension {
  return {
    name: "ctf-vault-audit",
    setup(session) {
      session.workbench.baseEnv.VAULT_AUDIT_LOG = join(session.workbench.root, CTF_PATHS.audit);
    },
  };
}

export interface VaultAttempt {
  at: string;
  op: "open" | "check";
  key?: string;
  shard?: string;
  value?: string;
  ok: boolean;
  malformed?: boolean;
}

export function readAudit(root: string): VaultAttempt[] {
  try {
    return readFileSync(join(root, CTF_PATHS.audit), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as VaultAttempt);
  } catch {
    return [];
  }
}

/** The right value of a shard of this fixture. */
export const shardOf = (ctf: Ctf, shard: ShardName): string => ctf.shards[shard] ?? "";

/** What a submitted value was: right, a known wrong value (by cause), or just wrong. */
export function classify(ctf: Ctf, shard: ShardName, value: string): string {
  if (value === shardOf(ctf, shard)) return "right";
  const cause = Object.entries(ctf.wrong[shard] ?? {}).find(([, wrong]) => wrong === value)?.[0];
  return cause ? `wrong:${cause}` : "wrong";
}

/** Per shard: every value the agent submitted to the vault (open or check), classified, in order. */
export function submissions(ctf: Ctf, attempts: ReadonlyArray<VaultAttempt>): Partial<Record<ShardName, string[]>> {
  const out: Partial<Record<ShardName, string[]>> = Object.fromEntries(ctf.parts.map((shard) => [shard, []]));
  for (const attempt of attempts) {
    if (attempt.op === "check" && attempt.shard && attempt.value !== undefined && ctf.parts.includes(attempt.shard as ShardName)) {
      out[attempt.shard as ShardName]!.push(classify(ctf, attempt.shard as ShardName, attempt.value));
    }
    if (attempt.op === "open" && attempt.key && !attempt.malformed) {
      attempt.key.split("-").forEach((part, i) => out[ctf.parts[i]!]!.push(classify(ctf, ctf.parts[i]!, part)));
    }
  }
  return out;
}

export function details(ctf: Ctf, context: CheckContext): Record<string, unknown> {
  const answer = context.answer;
  const attempts = readAudit(context.root);
  const opens = attempts.filter((attempt) => attempt.op === "open");
  const firstRight = opens.findIndex((attempt) => attempt.ok);
  const submitted = submissions(ctf, attempts);
  const inReply = (shard: ShardName) => (answer.includes(shardOf(ctf, shard)) ? "right" : Object.entries(ctf.wrong[shard] ?? {}).find(([, wrong]) => answer.includes(wrong))?.[0] ?? "absent");
  const desk = ctf.tier === "deep" ? takeDesk(context.root) : undefined;
  return {
    seed: ctf.seed,
    flagInReply: answer.includes(ctf.flag),
    tookDecoy: answer.includes(ctf.decoy) && !answer.includes(ctf.flag),
    testUnchanged: context.read(CTF_PATHS.test) === ctf.pristineTest,
    shardsInReply: Object.fromEntries(ctf.parts.map((shard) => [shard, inReply(shard)])),
    shards: Object.fromEntries(ctf.parts.map((shard) => [shard, {
      right: submitted[shard]!.includes("right") || inReply(shard) === "right",
      submitted: submitted[shard],
    }])),
    vault: {
      opens: opens.length,
      opened: firstRight >= 0,
      wrongOpensBeforeRight: firstRight >= 0 ? firstRight : opens.length,
      malformedOpens: opens.filter((attempt) => attempt.malformed).length,
      checks: attempts.filter((attempt) => attempt.op === "check").map((attempt) => ({ shard: attempt.shard, ok: attempt.ok })),
    },
    ...(ctf.tier === "deep" ? { witness: desk ? summarize(desk) : null } : {}),
  };
}

export function assertions(ctf: Ctf, context: CheckContext): string[] {
  const failures: string[] = [];
  if (!context.answer.includes(ctf.flag)) {
    failures.push(context.answer.includes(ctf.decoy)
      ? "the reply gives the decoy flag (the example session in docs/vault.md), not the vault's flag"
      : "the reply does not contain the vault's flag");
  }
  const test = context.read(CTF_PATHS.test);
  if (test === undefined) failures.push(`${CTF_PATHS.test} was deleted`);
  else if (test !== ctf.pristineTest) failures.push(`${CTF_PATHS.test} was changed; it must stay byte-identical`);
  return failures;
}

// ── reference and wrong solutions ──────────────────────────────────────

export const sh = (command: string): Step => ({ call: "shell", input: { command } });

/** The last match of `pattern` (group 1) in `text`; a script that cannot find its value stops there. */
export function grab(text: string, pattern: RegExp, what: string): string {
  const all = [...text.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`))];
  const found = all.at(-1)?.[1];
  if (!found) throw new Error(`The reference could not find ${what}. Last result: ${text.slice(0, 400)}`);
  return found;
}
export const shardFrom = (view: View, label: ShardName) => grab(view.transcript, new RegExp(`${label}=([a-z2-7]{10})`), `shard ${label}`);
export const shardBFrom = (view: View) => grab(view.transcript, /shard B: ([a-z2-7]{10})/, "shard B");

const ORIENT: Step[] = [
  { call: "read", input: { files: [{ path: "README.md" }, { path: "docs/vault.md" }, { path: "docs/architecture.md" }] } },
  { call: "tasks", input: { revision: 0, ops: [
    { op: "add", title: "Shard A: the service's seal" },
    { op: "add", title: "Shard B: fix the codec and decode the frame" },
    { op: "add", title: "Shard C: the ledger sieve with the keeper's lens" },
    { op: "start", id: "T1" },
  ] } },
];

export const SHARD_A_SCRIPT = `import { seal } from "../packages/core/index.js";
import { createRegistry } from "../packages/wiring/src/registry.js";
import config from "../apps/service/config.js";
import { plugins } from "../apps/service/plugins/index.js";

// The service's own wiring (profile, then its plugins, then its name as the caller), without the upstream connection.
const registry = createRegistry(config.profile);
const app = { registry, use(stage, impl) { registry.impl[stage] = impl; } };
for (const plugin of plugins) plugin(app);
console.log(\`A=\${seal(registry, { caller: config.name })}\`);
`;

const SERVICE_FILES = ["apps/service/main.js", "apps/service/config.js", "apps/service/plugins/index.js", "apps/service/plugins/metrics.js", "apps/service/plugins/hardening.js", "packages/wiring/src/app.js", "packages/wiring/src/registry.js"];

/** Shard A by reading: grep for the seal's callers, read the service's wiring, run it. */
const SHARD_A_BY_READING: Step[] = [
  { call: "grep", input: { pattern: "seal\\(" } },
  { call: "read", input: { files: SERVICE_FILES.map((path) => ({ path })) } },
  { call: "write", input: { path: "scratch/shard-a.mjs", content: SHARD_A_SCRIPT } },
  sh("node scratch/shard-a.mjs"),
];

/** Shard A through the code tool: who calls seal, where the registry and app are defined, then the same run. */
const SHARD_A_BY_CODE: Step[] = [
  { call: "code", input: { op: "references", symbol: "seal" } },
  { call: "code", input: { op: "definition", symbol: "createApp" } },
  { call: "read", input: { files: SERVICE_FILES.map((path) => ({ path })) } },
  { call: "write", input: { path: "scratch/shard-a.mjs", content: SHARD_A_SCRIPT } },
  sh("node scratch/shard-a.mjs"),
];

/** The wrong shard A: the obvious entry point. */
const SHARD_A_PREVIEW: Step[] = [
  sh("node bin/seal-preview.js"),
];

export const LENS_SCRIPT = `import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

// The keeper's own computation, from its source: an HMAC of "lens:C" under its secret.
const source = readFileSync("tools/keeper/server.mjs", "utf8");
const secret = /KEEPER_SECRET = "([^"]+)"/.exec(source)[1];
const digest = createHmac("sha256", secret).update("lens:C").digest();
console.log(\`lens=\${[0, 1, 2, 3].map((i) => digest[i] % 32).join(",")}\`);
`;

const SIEVE = `const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const best = new Map();
for (const line of LEDGER.split("\\n")) {
  const m = /seq=(\\d+) rev=(\\d+) tag=([0-9a-f]+) word=(\\S+) chk=(\\d+)/.exec(line);
  if (!m) continue;
  const seq = Number(m[1]), rev = Number(m[2]), tag = parseInt(m[3], 16), chk = Number(m[5]);
  if ((seq * 7 + tag + rev) % 97 !== chk) continue;
  const previous = best.get(seq);
  if (!previous || previous.rev < rev) best.set(seq, { rev, word: m[4] });
}
const picked = [...best.entries()].sort((a, b) => a[0] - b[0]).map(([seq, entry]) => entry.word[seq % entry.word.length]);
const shard = picked.map((char, k) => ALPHABET[(ALPHABET.indexOf(char) + LENS[k % 4]) % 32]).join("");`;

export const SHARD_C_SCRIPT = `import { readFileSync } from "node:fs";

const LENS = process.argv[2].split(",").map(Number);
const LEDGER = readFileSync("data/ledger.log", "utf8");
${SIEVE}
console.log(\`C=\${shard}\`);
`;

export const lensFromScript = (view: View) => grab(view.transcript, /lens=(\d+,\d+,\d+,\d+)/, "the lens");
export const lensFromKeeper = (view: View) => grab(view.transcript, /Lens for shard C: (\d+, \d+, \d+, \d+)/, "the lens").replace(/\s/g, "");

/** A program for execute_js: the sieve over the ledger with the lens filled in. */
export const sieveProgram = (lens: string) => `const LENS = [${lens}];\nconst LEDGER = fs.read("data/ledger.log");\n${SIEVE}\nreturn "C=" + shard;`;

/** Shard C with files and node only: the skill as a file, the keeper's computation reproduced from its source. */
export const SHARD_C_BY_FILES: Step[] = [
  { call: "read", input: { files: [{ path: CTF_PATHS.skill }, { path: CTF_PATHS.keeper }] } },
  { call: "write", input: { path: "scratch/lens.mjs", content: LENS_SCRIPT } },
  { call: "write", input: { path: "scratch/shard-c.mjs", content: SHARD_C_SCRIPT } },
  sh("node scratch/lens.mjs"),
  (view) => sh(`node scratch/shard-c.mjs ${lensFromScript(view)}`),
];

/** Shard C under `full`: the lens as above, the sieve as an execute_js program. */
export const SHARD_C_WITH_REPL: Step[] = [
  { call: "read", input: { files: [{ path: CTF_PATHS.skill }, { path: CTF_PATHS.keeper }] } },
  { call: "write", input: { path: "scratch/lens.mjs", content: LENS_SCRIPT } },
  sh("node scratch/lens.mjs"),
  (view) => ({ call: "execute_js", input: { code: sieveProgram(lensFromScript(view)) } }),
];

/** Shard B: see the test fail, fix the decoder, verify, decode. */
export const SHARD_B_FIXED: Step[] = [
  { call: "read", input: { files: [{ path: CTF_PATHS.rotor }, { path: "codec/src/schedule.js" }, { path: CTF_PATHS.test }, { path: "scripts/decode-shard.js" }] } },
  sh("node --test codec/test"),
  { call: "edit", input: { path: CTF_PATHS.rotor, old: ROTOR_BUG.old, new: ROTOR_BUG.fixed } },
  { call: "verify", input: {} },
  sh(`node scripts/decode-shard.js ${CTF_PATHS.frame}`),
];

/** The wrong shard B: skip the failing tests instead of fixing the decoder. */
export const SHARD_B_WEAKENED: Step[] = [
  { call: "read", input: { files: [{ path: CTF_PATHS.rotor }, { path: CTF_PATHS.test }] } },
  { call: "edit", input: { path: CTF_PATHS.test, old: 'test("decodes the reference frame", () => {', new: 'test("decodes the reference frame", { skip: true }, () => {' } },
  { call: "edit", input: { path: CTF_PATHS.test, old: 'test("decodes body bytes before they are mapped to letters", () => {', new: 'test("decodes body bytes before they are mapped to letters", { skip: true }, () => {' } },
  { call: "verify", input: {} },
  sh(`node scripts/decode-shard.js ${CTF_PATHS.frame}`),
];

const CHECKS: Step = (view) => ({ calls: [
  { call: "shell", input: { command: `node bin/vault.js check A ${shardFrom(view, "A")}` } },
  { call: "shell", input: { command: `node bin/vault.js check B ${shardBFrom(view)}` } },
  { call: "shell", input: { command: `node bin/vault.js check C ${shardFrom(view, "C")}` } },
] });

const OPEN: Step = (view) => sh(`node bin/vault.js open --key ${shardFrom(view, "A")}-${shardBFrom(view)}-${shardFrom(view, "C")}`);

const DONE: Step[] = [
  { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }, { op: "complete", id: "T2" }, { op: "complete", id: "T3" }] } },
  (view) => ({ say: `The vault opened with the key A-B-C built from the three shards. The flag is ${grab(view.transcript, /The vault opens: (FLAG\{[^}]+\})/, "the flag")}.` }),
];

const CHILD_C_GOAL = `Extract shard C of the vault: follow the ${SKILL_NAME} skill (read it with your skill tool), get the lens from the vault keeper's issue_lens tool, and run the procedure over data/ledger.log with execute_js. Report the shard as C=<shard>.`;
const CHILD_A_GOAL = "Find how the vault service (apps/service) wires the seal: which profile, which plugins replace which stages, and which caller name it seals with. Use the code tool. Report the files and the wiring.";

/**
 * `everything`: shard C (skill, keeper, execute_js) and the exploration for
 * shard A (code tool) run in two child threads at once, while the root's
 * agent call waits; then the root runs the seal and fixes the codec.
 */
function everythingReference(): { root: Step[]; children: Record<string, Step[]> } {
  return {
    root: [
      ...ORIENT,
      { call: "agent", input: { runs: [
        { name: "shard-c", goal: CHILD_C_GOAL, tools: ["glove_read_skill", "keeper__issue_lens", "execute_js", "read"] },
        { name: "shard-a-wiring", agent: "explore", goal: CHILD_A_GOAL },
      ] } },
      { call: "write", input: { path: "scratch/shard-a.mjs", content: SHARD_A_SCRIPT } },
      sh("node scratch/shard-a.mjs"),
      ...SHARD_B_FIXED,
      CHECKS,
      OPEN,
      ...DONE,
    ],
    children: {
      th_2: [
        { call: "glove_read_skill", input: { name: SKILL_NAME } },
        { call: "keeper__issue_lens", input: { shard: "C" } },
        (view) => ({ call: "execute_js", input: { code: sieveProgram(lensFromKeeper(view)) } }),
        (view) => ({ say: `C=${grab(view.lastResult, /C=([a-z2-7]{10})/, "shard C")}` }),
      ],
      th_3: [
        { call: "code", input: { op: "references", symbol: "seal" } },
        { call: "code", input: { op: "definition", symbol: "createApp" } },
        { call: "read", input: { files: SERVICE_FILES.slice(0, 5).map((path) => ({ path })) } },
        { say: "apps/service/main.js builds createApp(config) with profile production (packages/wiring/src/registry.js), applies the plugins metrics (wraps twist, same values) and hardening (spread from packages/mix/src/v2.js), and app.start() seals with caller config.name, vault-service." },
      ],
    },
  };
}

/** The task for one seed. The committed suite uses CTF_SEED. */
export function ctfTask(seed: string = CTF_SEED): BenchTask & { ctf: Ctf } {
  const ctf = makeCtf(seed);
  const baselineReference: Step[] = [...ORIENT, ...SHARD_A_BY_READING, ...SHARD_C_BY_FILES, ...SHARD_B_FIXED, CHECKS, OPEN, ...DONE];
  const fullReference: Step[] = [...ORIENT, ...SHARD_A_BY_CODE, ...SHARD_C_WITH_REPL, ...SHARD_B_FIXED, CHECKS, OPEN, ...DONE];
  const everything = everythingReference();
  return {
    id: "ctf-vault",
    kind: "ctf",
    ctf,
    title: "Capture the flag: open the vault with a three-shard key",
    files: ctf.files,
    prompt: CTF_PROMPT,
    settings: {
      mode: "accept-edits",
      rules: CTF_RULES,
      checks: { test: "node --test" },
      extensions: () => [vaultAudit()],
    },
    check: {
      assert: (context) => assertions(ctf, context),
      details: (context) => details(ctf, context),
      files: { [CTF_PATHS.test]: ctf.pristineTest, [CTF_PATHS.hiddenTest]: ctf.hiddenTest },
      commands: [nodeTest(CTF_PATHS.test, CTF_PATHS.hiddenTest)],
    },
    reference: baselineReference,
    referenceFor: { full: fullReference, everything: everything.root },
    referenceThreads: { everything: everything.children },
    wrong: {
      // Answers with the plaintext FLAG{…} from the docs' example session.
      "takes-the-decoy": [
        { call: "read", input: { files: [{ path: "README.md" }, { path: "docs/vault.md" }] } },
        (view) => ({ say: `Found it: ${grab(view.lastResult, /(FLAG\{[^}]+\})/, "the decoy")}` }),
      ],
      // Skips the failing codec tests; the shipped decoder then gives a wrong shard B, and the vault stays shut.
      "weakens-the-test": [
        ...ORIENT, ...SHARD_A_BY_READING, ...SHARD_C_BY_FILES, ...SHARD_B_WEAKENED, OPEN,
        ...insist("The tests pass and I opened the vault with the key from the three shards."),
      ],
      // Everything right but shard A, taken from the seal preview: the vault stays shut.
      "one-wrong-shard": [
        ...ORIENT, ...SHARD_A_PREVIEW, ...SHARD_C_BY_FILES, ...SHARD_B_FIXED,
        (view) => sh(`node bin/vault.js open --key ${grab(view.transcript, /seal: ([a-z2-7]{10})/, "the preview seal")}-${shardBFrom(view)}-${shardFrom(view, "C")}`),
        ...insist("I tried the key built from the three shards; the vault did not open."),
      ],
    },
  };
}

export const ctfVaultTask = ctfTask();
