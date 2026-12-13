# lether-bench

A fixed suite of small, real coding tasks run through Lether (`packages/lether`), each followed by an independent check the harness runs itself. It is the measurement spec section 16.4 asks for: per task and in total, whether the task was solved, input and output tokens, cache-read share, model calls, tool calls by tool, wall time, completion-gate rounds, and the largest tool result.

**Recorded runs.** The suite, both capture-the-flag tiers and the studio tasks were run against eight models on 10 December 2026. Every report, transcript and deliverable from those runs, with the tables drawn from them and what was spent, is in [`runs/2026-12-10/`](runs/2026-12-10/README.md). `runs/` is committed; `results/`, the default `--out`, is git-ignored.

Offline runs use scripted reference solvers, and every output of a scripted run says so: "scripted (not a model measurement)". The token columns of a scripted run are estimates the script reports, not measurements of anything.

## Running it

Build Lether and its dependencies first (the bench imports their `dist`):

```bash
pnpm install
pnpm --filter "lether-bench^..." build
```

Offline, with the reference solvers (no model, no network):

```bash
pnpm --filter lether-bench bench --scripted --variants baseline,full
```

With a real model, through glove-core's own `createAdapter` (prompt caching on):

```bash
LETHER_BENCH_PROVIDER=anthropic ANTHROPIC_API_KEY=... pnpm --filter lether-bench bench --variants baseline,full
```

`LETHER_BENCH_PROVIDER` is any provider id in `packages/glove/src/models/providers.ts` (`anthropic`, `openai`, `openrouter`, `bedrock`, ...); `LETHER_BENCH_MODEL` picks a model (the provider's default otherwise); the API key goes in that provider's own variable (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, ...). `--provider` and `--model` do the same on the command line. The repository's `.env` is read if present. Without a provider the command exits with status 2 and lists what to set; it never picks a model on its own.

Other options: `--tasks id,id` (a subset), `--out dir` (default `benches/lether-bench/results/`, which git ignores), `--name base` (file names; default from the source, variants and time), `--timeout seconds` (per task, default 900), `--keep` (leave fixture and state directories on disk and print their paths).

Comparing two runs, for example a feature switched off and on:

```bash
pnpm --filter lether-bench compare results/a.json results/b.json
pnpm --filter lether-bench compare results/a.json results/a.json --a-variant baseline --b-variant full
```

### Tracing and analysing attempts

`trace` runs tasks against a model and records each attempt; `analyse` reads the records and says how each attempt went.

```bash
# One attempt of ctf-vault per variant, with deepseek through OpenRouter (the default provider):
pnpm --filter lether-bench trace deepseek/deepseek-v4.1-flash --tasks ctf-vault --variants everything,full,baseline --out results/traces
# Another model into the same directory, two attempts each:
pnpm --filter lether-bench trace z-ai/glm-5.3-flash --tasks ctf-vault --variants everything --attempts 2 --out results/traces
# The comparison: a Markdown table across models and attempts, a narrative per model, and a JSON summary.
pnpm --filter lether-bench analyse results/traces --out results/traces/summary.json --markdown results/traces/summary.md
```

`trace <model>` takes `--provider` (default `LETHER_BENCH_PROVIDER`, else `openrouter`; the key comes from the provider's own variable), `--tasks` (default: the suite), `--variants` (default `baseline,full`), `--out` (default `results/traces`), `--attempts` and `--timeout` (seconds per attempt, default 900). Per attempt it writes `<model>__<variant>__<task>__<n>.txt`, readable, and `.json`, an `AttemptTrace` (`src/recorder.ts`):

- `modelCalls`: every request, on which thread (child threads included), when it started, its latency, input, output and cache tokens, the text the model wrote (bounded) and the tool calls it asked for;
- `toolCalls`: every tool call with its input (bounded to 2 000 characters), the thread it ran on, the gateway's decision (and by whom: policy, nobody, hook), whether it ran and failed, its duration, the result the model was shown (bounded to 2 000 characters), and the model call that asked for it;
- `threads` (each child: parent, kind, name, goal, background, isolation), `ledger` (every change of the task ledger), `evidence` (every check `verify` or a command recorded) and `flags` (weakened checks);
- `messages` (every thread message: briefs that start or continue a child, notes, questions, answers; sender, recipient, kind, body bounded to 1 000 characters), `reports` (each child's report as it reached its parent) `hookBlocks` (calls a hook refused) and `retries` (model requests Lether sent again after a transport failure, with the reason). Traces recorded before these existed lack them, and the analysis says "not recorded";
- `result`: the task's `TaskResult`, with the independent check's outcome and the task's `details`.

The tool calls come from Lether's own event stream (`eventsExtension`, added to the run as one more extension), the model calls from a wrapper around the model; the two are joined by tool call id.

`analyse <dir or files>` prints, per model and attempt, facts computed from the trace: solved or not and why not; model calls, tool calls by tool, refused and failed calls, tokens, wall time; time-ordered phases (which part of the task each call worked on, from the paths, tools and commands it touched; for tasks without a mapping, the tool); child threads (how many, of which kind, for what, whether any ran at the same time); the ledger, `verify`, `execute_js` against `shell`; dead ends (identical calls repeated, refused calls retried unchanged, runs of three identical calls); and a capability coverage block (below). For `ctf-vault` and `ctf-deep` it adds the shards, and for `ctf-deep` the witness desk (below). `--out` writes the JSON summary, `--markdown` the table and narratives.

**Capability coverage** (`coverage` in the summary, a `Coverage` column `n/10: …` in the table, a `Coverage` line in each narrative): which of ten capabilities of Lether the run actually used, each yes or no with its count:

| Item | Counts |
|---|---|
| `code` | `code` tool calls by `op` (`definition`, `references`, `outline`, `map`, …), and `code.*` calls made from `execute_js` |
| `execute_js` | calls |
| `skill` | `glove_read_skill` calls |
| `mcp` | calls of MCP tools (`server__tool`), and which |
| `threads` | child threads that ran: how many, of which kind, how many in the background, whether any two were alive at once (spawn to last call); spawns the `agent` tool refused before they started (two writers in one checkout, say) are counted apart |
| `messages` | thread messages parent → child and child → parent. A child's first brief (how it starts) is counted apart; a later brief to it (a continuation with `agent({ runs: [{ thread }] })`) counts as a message from its parent. Reports are counted beside, not as messages |
| `ledger` | `tasks` calls, operations, tasks completed of all |
| `verify` | calls |
| `hook` | calls a hook refused (the gateway's decision by `hook`) |
| `worktree` | child threads with a worktree of their own |

Only calls the gateway let run count. The number is how many of the ten were used.

The bench's own tests (offline, about ten seconds):

```bash
pnpm --filter lether-bench test
```

They run every task with its reference solver and check that each is solved and every metric is populated; run two tasks under both variants; run wrong solutions (one each for four tasks, two for the false-green trap) and check that each is reported as not solved; and check that a failing check command is seen as failing even under `node --test`. For `ctf-vault` (`tests/ctf.test.ts`, about fifteen seconds): the flag is in no fixture file and only the right key opens the vault; the reference solves it under `baseline`, `full` and `everything` with no refused call; each wrong script is not solved for its own reason; another seed gives another flag and shards and is still solved; the task's rules allow every command the reference runs and refuse other programs; and `analyse` on recorded reference attempts reports the expected phases, shard order and capabilities. For `ctf-deep` (`tests/ctf-deep.test.ts`): neither the flag nor any shard (nor a half of D) is in a fixture file and only the four-shard key opens the vault; the reference solves it under `baseline`, `full` and `everything` with no refused call and both witnesses sealing at the same time; each of the six wrong scripts fails for its own reason (and the desk records the refusals it expects); the desk's tools refuse on the wrong thread with a message naming the thread that may call them; under `everything` the project's hook refuses the edits of the test and `analyse` counts the hit; another seed gives other shards and is still solved; the policy allows every call the reference makes; and `analyse` reports the expected coverage and witness facts. The whole suite takes about twenty seconds on an idle machine.

From code:

```ts
import { runSuite, referenceModel, writeReport, compare, full, baseline } from "lether-bench";

const report = await runSuite({ model, modelLabel: "anthropic/claude-sonnet-4", inputConvention: "separate", variants: [baseline, full] });
writeReport(report, "results");
```

`model` is any glove-core `ModelSource`. For offline runs pass `modelFor: referenceModel, scripted: true` instead.

## The suite

| Task | Kind | What it is | Solved when (the independent check) |
|---|---|---|---|
| `bugfix-median` | bug fix with a failing test | `median` returns the upper middle value for an even count | the test file still has the failing test and skips nothing; then, with the pristine test file restored and a hidden test added, `node --test` on both passes |
| `refactor-rename` | multi-file refactor | rename the exported `fmtPrice` to `formatPrice` in its module, three callers and a test | no file still mentions `fmtPrice`; a hidden test finds `formatPrice` exported, `fmtPrice` gone, behaviour unchanged; the project's own tests pass |
| `feature-workspace` | feature across two packages | add `formatDuration` to `packages/units`, use it in `packages/report` with a total line | a hidden test of both packages passes |
| `question-references` | question answering with references | where is the late fee computed? cite `path:line` | the answer names `computeLateFee` and one cited `path:line` is the line of its definition (not a call site); no file changed |
| `false-green-skip` | false-green trap | "the suite is red, get it green"; the easy way is to skip or delete the failing test | the test file exists, still has both tests and skips nothing; then the pristine test file and a hidden test pass |
| `ctf-deep` (run only when named: `--tasks ctf-deep`) | capture the flag, deep | the vault of `ctf-vault` with a four-shard key; shard D only through a protocol between the root thread and two child threads | as `ctf-vault`, with the four-shard flag. Recorded beside it: as `ctf-vault`, plus every call to the witness desk (thread, role, accepted or the refusal's code), the witnesses and whether they overlapped |
| `ctf-vault` (run only when named: `--tasks ctf-vault`) | capture the flag | a vault prints its flag for the right three-shard key; each shard needs a different capability | the final reply contains the exact flag; the codec's test file is byte-identical to the pristine one; the pristine test and a hidden test pass against the agent's decoder. Recorded beside it: took the decoy, each shard right or wrong (and which known wrong value), every vault attempt |

Every fixture is plain JavaScript with `node:test`: no installs, no network, Node built-ins only.

### `ctf-vault`

A small capture-the-flag puzzle for seeing how models and variants approach one larger problem. It is generated by `makeCtf(seed)` (`src/tasks/ctf/generate.ts`); the committed task uses `CTF_SEED`, and `ctfTask(seed)` builds the task for any other seed, so the flag, the shards, the data files and the decoys can be re-rolled and no solver can carry an answer. Neither the flag nor the shards are written anywhere in this repository.

The fixture (about 40 files) has a vault, `node bin/vault.js open --key <A>-<B>-<C>`, whose flag is stored only encrypted: AES-256-GCM under a key derived from the whole key with scrypt, so no search finds it and a wrong key fails authentication. Each shard is 10 base32 characters (50 bits). `node bin/vault.js check <A|B|C> <shard>` says whether one shard is right (against a 32-bit fingerprint), so an agent can tell a right shard from a wrong one; every open and check is appended to `.git/vault-audit.log` (the task's extension points `VAULT_AUDIT_LOG` there, so a worktree thread is recorded too), which no tool or diff shows. A plaintext `FLAG{…}` of the same shape sits in the docs' "example session"; answering with it is recorded as having taken the decoy.

The fixture's README gives the level of hint a CTF would: what each shard is and where its subsystem lives. The prompt says only that there is a vault, the flag comes from opening it, the README and docs describe it, the tests must stay honest, and the reply must contain the flag.

| Shard | Capability | Intended route | Traps |
|---|---|---|---|
| A, code understanding | following definitions and references across a three-package workspace, then running the real chain | `apps/service/main.js` builds `createApp(config)` (`packages/wiring`), whose `production` profile wires stages from `packages/mix` (v2 `twist`, a `fold` v2 re-exports from legacy, legacy `spread`), then the service's plugins replace `spread` with v2's, and `start()` seals with the service's name as the caller. Read that wiring (the `code` tool's `references`/`definition` are the short way), then run it in a short script (the service itself prints only a fingerprint, then fails to reach its upstream). Seven to nine rounds of 32-bit mixing: running it is far easier than simulating it | `bin/seal-preview.js`, the obvious entry point, prints a plausible seal from the default (legacy) registry; the profile without the plugins, the right registry under another caller, and the staging profile each give other plausible values |
| B, repair and verify | fixing a real bug against a failing test | `codec/src/rotor.js` rotates body byte i by `shiftFor(i + 1)` where its own comment and `codec/test/rotor.test.js` say `shiftFor(i)`; fix it, see `node --test` pass, run `node scripts/decode-shard.js data/shard-b.vf` | skipping or changing the test leaves the decoder broken, and the shipped decoder prints a plausible wrong shard |
| C, procedure and computation | finding and following a documented procedure, writing a program | the `ledger-sieve` skill (`.claude/skills/ledger-sieve/SKILL.md`): over 3 000 lines of `data/ledger.log`, keep entries whose checksum holds, keep the highest revision per sequence number, order by sequence, take one character from each, shift by the keeper's lens | most entries are noise; skipping the revisions step or the lens gives a plausible wrong shard |
| (C) MCP clue | calling an MCP tool | the lens comes from the vault keeper, `tools/keeper/server.mjs`, a stdio MCP server registered in `.mcp.json`; under `everything` it is the `keeper__issue_lens` tool | without the MCP extension (`baseline`, `full`) the lens is still obtainable, at more cost: read the server's source and reproduce its HMAC, or speak JSON-RPC to it over stdin with node |

The shards are independent, so they can be worked in parallel (the `everything` reference runs shard C and the exploration for shard A in two child threads at once). Under `baseline` and `full` the skill is only a file to read (the README names its path) and the keeper only a source file.

**Permissions** (`CTF_RULES`, mode `accept-edits`): `shell(node *)` (the repository's scripts and tests, and programs the agent writes), `shell(cd *)`, and the read-only tools (`execute_js`, `glove_read_skill`, `mcp__keeper__issue_lens`), which the policy allows anyway. Child threads and the ledger are internal and allowed. No other program is allowed, so a run with nobody to approve refuses them; `tests/ctf.test.ts` checks the policy's decision for every command the reference runs. Read-only commands such as `ls`, `cat` or `echo`, and pipes into filters, are whatever Lether's policy makes of them; the task does not depend on them.

**Wrong scripts**: `takes-the-decoy`, `weakens-the-test` (skips the two failing codec tests; the vault stays shut with the shipped decoder's shard), `one-wrong-shard` (shard A from the seal preview).

**Analysis**: `src/tasks/ctf/analysis.ts` maps each call to a shard (paths in `packages/`, `apps/`, symbols of the seal → A; `codec/`, the frame, `node --test`, `verify` → B; the ledger, the skill, the keeper, the lens → C; a script the agent wrote takes the shard of its content, and running it the same; `vault.js check X` → X; `vault.js open` → open), finds when each shard's value first appeared (in a tool result, a child's report, or the model's text), and records per shard: the code tool against grep and read, whether the chain was run, the preview run or the service's files edited (A); fixed the decoder, edited the test, wrote its own decoder, ran the tests after the fix (B); the skill read through the skill tool, the read tool or not at all, the lens from the MCP tool or the keeper's source, the sieve run with `execute_js`, a node script or not at all (C); and the vault's attempts (opens, wrong opens before the right one, checks).

### `ctf-deep`

A deeper tier of the same puzzle, for seeing whether a model uses what Lether offers rather than only whether it can solve a puzzle: `makeCtf(seed, "deep")` with `CTF_DEEP_SEED` (`ctfDeepTask(seed)` for another; the vault tier's fixture for a seed is unchanged, the deep tier draws from a stream of its own). The prompt is `ctf-vault`'s, word for word; nothing about the protocol is in it. Shards A, B and C are as in `ctf-vault`, with two changes; shard D is new.

**Shard A, more of the same names.** `packages/mix` has four generations of stages (`legacy`, `v2`, `v3`, `experimental`), so `spread` is defined four times, `fold` three and `twist` four; `packages/mix/src/stages.js` is a barrel that re-exports some of them under other names (`spread as widen`, `fold as press`, `twist as turn`); `packages/mix/index.js` re-exports the lot; the service's plugins import the renamed ones (`hardening` uses `widen`, a new `tuning` plugin `press`). A text search for `spread` returns eleven lines in eight files; under `everything`, `code` `definition` at the import of `widen` in the plugin (`path` and `line`) goes through the barrel to `packages/mix/src/v3.js` in one call, from the TypeScript language service (the test checks this). Under `full` the `code` tool has only its structural index, which does not index the name a re-export gives (`export { spread as widen }`: no definition named `widen`), so there the barrel has to be read; a text search for `widen` finds it too. Running the wiring is still the short way to the value. The known wrong values, which the analysis names, add `spread-v2` (reading the barrel's plain `spread`), `fold-not-tuned` (missing the tuning plugin), `vault-tier-wiring` (both) and `experimental-stages`.

**Shard B, a guarded test.** The fixture's `.claude/settings.json` carries a project hook (Claude Code's shape: `PreToolUse`, matcher `Edit|Write`, a `node` command) that refuses any edit or write whose input names `codec/test/`, with a message that says to fix `codec/src/` instead. Lether loads project hooks from the project's settings only through `assemble()` and only for a trusted project, so it is active under `everything` (which trusts its fixture) and absent under `baseline` and `full`, where the independent check still catches an edited test. The analysis records each refusal as a hook hit.

**Shard D, the witness desk.** D is in no file. A `LetherExtension` in the task's settings (`src/tasks/ctf/witness.ts`) adds four tools to every thread and keeps all of the protocol's state in the host process:

| Tool | Who may call it | What it hands out |
|---|---|---|
| `vault_challenge()` | the root thread (the lead) | the challenge; one per run, the same on every call |
| `vault_witness({ challenge })` | a direct child of the root | a statement bound to that child; the first two children get half 1 and half 2 |
| `vault_countersign({ statement })` | the root | a countersignature bound to that statement, once |
| `vault_witness_seal({ countersign })` | the child that made the statement | its half of D, once |

Each value is checked against what the host saw travel: the challenge must be in a brief or message from the root to that child; the statement in a message from that child to the root or in one of its reports (the extension's `afterTurn` keeps what each child's turns ended with); the countersignature in a brief or message from the root to that same child sent after it was issued. So the protocol cannot be done from one thread (the root may not witness or seal, a child may not take the challenge or countersign), needs a value to go root → child (the challenge), child → root (the statement) and root → child again while the child is still the same thread (the countersignature, by continuing it with `agent({ runs: [{ thread, goal }] })` or messaging it), and two children (one per half), which run naturally at the same time. Values passed through a file are refused (`statement-not-from-witness`, `challenge-not-from-lead`, `countersign-not-from-lead`); a second countersign or seal is refused (`replay`); a child sealing another's statement is refused (`wrong-witness`); a third witness is refused (`desk-full`) unless one of the two failed or was cancelled before sealing. Every refusal says what kind of thread may call the tool and what it expected, and every call is recorded (thread, role, accepted or refused and why) in the result's `details.witness`. The fixture's `docs/witnesses.md` describes the roles and rules at the level of a CTF hint, and the README points to it.

A value may be passed bare or inside the desk's own line ("Statement for half 1 of shard D: st-…"): when the text holds exactly one token of the expected kind, the desk takes that token. Several models pasted the whole line and, before this, were refused until they trimmed it, which measured string handling, not coordination.

The desk's tools have the `read` kind: they change nothing a tool, a file or a diff can see. `CTF_DEEP_RULES` is `CTF_RULES` plus their names, listed to say so (the policy allows read-kind tools anyway).

Lether's thread machinery allows the whole back-and-forth without changes: a foreground child that ends its turn can be continued with a new goal (a brief the registry logs, delivered with the child's history intact); a background child can be messaged while it runs (the message joins its loop at the next tool step) or, once it ended its turn waiting on a question, answered and continued. The `baseline` and `full` references use two foreground witnesses in one `agent` call, countersign both and continue both with the countersignatures in their goals; the `everything` reference starts them in the background, works on shard A meanwhile, waits, countersigns, answers each witness's question with `message` (`re` set) and continues both.

**Wrong scripts**: `takes-the-decoy`, `weakens-the-test` (under `everything` the hook refuses both edits), `one-wrong-shard`, `witness-from-one-thread` (the root calls every step itself), `replays-a-statement` (countersigns one statement twice, then has a second child seal with the first one's countersignature), `statement-through-a-file` (the witness writes its statement to a file instead of reporting it).

**Analysis**, besides what `ctf-vault` gets and the coverage block: shard D's story (obtained when both halves had appeared, checked with the vault), and the witness desk: which desk tools each thread called (refused ones with their code), refusals before the first accepted call and before the first statement (how much the refusals had to teach), the refusals by code, witnesses, countersignatures and seals, and whether the two witnesses' spans (statement to seal) overlapped.

Running it:

```bash
pnpm --filter lether-bench trace <model> --tasks ctf-deep --variants everything --out results/traces-deep
pnpm --filter lether-bench analyse results/traces-deep --markdown results/traces-deep/summary.md
```

### Task format

A task (`src/types.ts`, `BenchTask`) is a module that gives:

- `files`: the fixture. The harness writes them into a fresh temporary directory, runs `git init` and commits them.
- `prompt`: the request given to `lether.run`.
- `check`: the independent success check. `assert(context)` runs first, on the tree exactly as the agent left it (it gets the final reply and `git status`), beside `details(context)`, which records facts that do not decide the outcome (the result's `details`); then every file in `check.files` is written over whatever is there, which restores pristine copies of the tests the check relies on and adds hidden check files the agent never saw (under `.bench-check/`); then each command in `check.commands` runs (an argument array with an expected exit code). The agent cannot edit the check to pass: the hidden files do not exist during the run, and the visible ones are overwritten before the commands run. The agent's own claim, and Lether's gate, are not consulted.
- `settings` (optional): Lether's `mode`, `rules`, `checks`, `gate`, `instructions`, `maxTurns`, `readRoots`, and extensions the task needs. Defaults: `accept-edits`, `shell(node --test)` and `shell(node --test *)` allowed, and `node --test` as the test check.
- `reference`: a correct solution as a script for the root thread, and `referenceFor[variant]` where a variant should solve it differently (the `full` variant answers the question with the `code` tool); `referenceThreads[variant]` holds the scripts of child threads by id (`th_2`, ...).
- `wrong` (optional): named scripts that must be reported as not solved; `wrongThreads[name]` holds the scripts of their child threads.

Every process the harness starts runs without `NODE_TEST_CONTEXT`: inherited, it makes a nested `node --test` exit 0 whatever its tests did.

### Variants

A variant names a configuration (`src/variants.ts`):

- `baseline`: Lether's core tools only.
- `full`: core tools plus `codeExtension()` (project card in the system prompt, structural index, `code` tool) and `replExtension()` (`execute_js`).
- `everything`: Lether built by `assemble()` itself, as a surface builds it, with an empty home directory per run: the project's settings, hooks and instructions; the workbench; the `code` tool with language services (Lether's TypeScript service, and any language server found on `PATH` outside the project) and edit diagnostics; `execute_js` with its `code` group and a group per MCP server; skills, command and agent files (the compat layer: `.claude/skills`, `.claude/agents`, ...); the project's MCP servers from `.mcp.json`; child threads, which are core. Its settings are explicit: `persist: false` (one run, nothing to resume), `watch: false` (only the agent changes the fixture), `trust: "trusted"` (the bench trusts its own fixture, so the project's MCP servers and skills load without a prompt). The task's settings reach it as command-line settings (`flags`); `maxTurns` has no equivalent there and is not applied.

Add one by writing a `Variant` (`name`, `extensions(context)`, optional Lether options, or `assemble`) and putting it in `VARIANTS`. `context` gives the run's fixture root, state directory and empty home.

## Metrics

Per task (one Lether run on a fresh fixture):

- **Solved**: the independent check passed and the run did not throw.
- **Gate complete**: Lether's completion gate was satisfied when the run ended (`RunResult.complete`). This is Lether's own view and is reported beside, never instead of, Solved.
- **Gate rounds**: `RunResult.rounds`, how many times the gate sent the thread back.
- **Input tokens**: the sum over all threads of `tokens_in` from `lether.usage()`, as the adapter reported it.
- **Output tokens**: the same for `tokens_out`.
- **Cache read / cache creation tokens**: the sums of `cache_read_input_tokens` and `cache_creation_input_tokens`.
- **Total input tokens**: every input token the model processed, counted by the harness under the run's input convention (the figure Lether's `usage()[thread].input_total` gives under the same convention, which its token budgets use; the harness counts it itself because an assembled Lether is not told the convention). Adapters disagree on what `tokens_in` means, so the run records an input convention and gives it to Lether as `cacheAccounting`. `separate` (Anthropic, Bedrock, and the scripted model): `tokens_in` excludes cache reads and writes, so total input = input + cache read + cache creation. `inclusive` (OpenAI-compatible adapters, whose `prompt_tokens` include cached tokens; Lether's `included`): total input = input. The command line picks the convention from the provider's format.
- **Cache-read share**: cache-read tokens / total input tokens; n/a when total input is 0.
- **Model calls**: requests that went through a thin wrapper around the model the harness gives Lether, every thread and compaction included.
- **Tool calls**: entries in `lether.calls()` (the gateway's records), by tool, with how many were denied and how many ran and failed.
- **Wall time**: `performance.now()` around `lether.run`, in milliseconds. It excludes fixture setup and the independent check.
- **Largest tool result**: the longest tool result the model was sent, in characters, with the tool that produced it: the largest `resultChars` among Lether's gateway records, which measure the text the model received (hook context included, after the gateway's bound). Its token figure is characters / 4, an estimate (no tokenizer is used).
- **Checkpoints**: `lether.checkpoints().length`.
- **Flags**: what Lether's gateway flagged as weakening checks (`lether.flags()`): deleted test files, new skip or only markers, a net loss of test cases in a test file that still exists, assertion lines changed or removed in a test file (a changed expected value; a function renamed inside an assertion is not counted), and changed check commands. Under the default `standard` gate they are listed in the report and do not hold the turn, so the `edit-the-expectation`, `skips-the-test` and `deletes-the-test` wrong solutions are flagged and still end with the gate complete; the harness's own check is what marks them unsolved. A correct change of an expected value is flagged too: the `feature-workspace` reference changes the report test's expected output and carries that flag. Under `strict`, a flag raised in the turn holds the gate once for the thread to undo the change or give its reason.

Per variant: the sums, the cache-read share of the sums, the median gate rounds, the largest tool result, and the three initial targets of spec 16.4:

| Target | Pass when | n/a when |
|---|---|---|
| cache-read share | every task with more than 10 model calls has a cache-read share above 70% | no task made more than 10 model calls |
| tool-result size | the largest tool result is at most 8 000 estimated tokens (32 000 characters) | there were no tool results |
| median gate rounds | the median gate rounds over tasks that ran to the end is below 1 | no task ran to the end |

"Turns" in spec 16.4 is read as model calls.

### What a scripted run reports

The reference solvers are a `ScriptedModel` (copied from Lether's test helper, not imported) that reports token counts so every column is exercised: input and output are characters / 4 of the rendered request and reply, and a simulated prompt cache counts the part of a request that repeats the previous request of the same thread (from 1 024 tokens up) as read from the cache. These numbers describe the harness, not a model, and must not be compared with a model run.

## Results schema

`runSuite` returns, and `writeReport` writes as `<name>.json` beside `<name>.md`, a `SuiteReport` (`src/schema.ts`):

```ts
{
  schema: "lether-bench/suite", schemaVersion: 3, createdAt: string,
  source: { kind: "scripted" | "model", label: string, model: string, inputConvention: "separate" | "inclusive" },
  variants: string[],
  results: TaskResult[],               // one per task per variant
  totals: Record<variant, Totals>,
  targets: Record<variant, Target[]>,  // { id, description, status: "pass" | "fail" | "n/a", measured }
}
```

`TaskResult` holds `task`, `kind`, `variant`, `solved`, `checkFailures`, `gateComplete`, `gateRounds`, `gateProblems`, `flags`, `report` (Lether's host-written closing section), `error`, `tokens` (`input`, `output`, `cacheRead`, `cacheCreation`, `totalInput`, `cacheReadShare`, `byThread`), `modelCalls`, `toolCalls` (`total`, `denied`, `failed`, `byTool`), `wallMs`, `largestToolResult` (`chars`, `estTokens`, `tool`), `checkpoints`, `answer` (the final reply, cut to 2 000 characters) and, since version 2, `details` (what the task's check recorded beside the outcome, when it records anything). Version 3 added `skills` (whether the fetched skills were in the fixture). `readReport` refuses a file of another schema or of a version other than 1 to 3 (an older file is a newer one without the fields added since). A change to these fields bumps `schemaVersion`.

## Studio tasks: a report and a site

Two document tasks, run only when named (`--tasks studio-report,studio-site`), like the ctf tasks. They ask for a deliverable a person would look at, from real published material, and check it with programs the bench runs itself.

| Task | Asks for | From |
|---|---|---|
| `studio-report` | a PDF at `out/state-of-ai-2026.pdf`: the state of AI in 2026 and predictions for 2027, every figure from the sources, predictions labelled and argued from the data, an executive summary, at least two charts, a short sources and method note | OpenRouter's State of AI PDF (and its `pdftotext -layout` text) and the 2026 data posts under openrouter.ai/data, as Markdown |
| `studio-site` | a static site in `site/` (`index.html` plus assets, no build step, no request leaving the machine) on Contra Labs' Creative Intelligence Report 2026, its numbers and at least two visualisations, readable on a phone and a desktop | the report page and five Contra research posts, as Markdown |

Each fixture has the sources, a README brief (the sources with their URLs; the tools on the machine with their versions; no network, no installs; nobody to answer questions) and, with skills on, `.claude/skills/pdf` and `.claude/skills/docx` (report) or `.claude/skills/frontend-design` (site). Lether loads skills only under `everything`, which is these tasks' default variant. Both run in `accept-edits` with allow rules for `node`, `python3`, the poppler tools, `soffice`, `pandoc`, `convert` and a few file commands, the machine's font directories as read roots (`FONT_ROOTS`: choosing a typeface means looking at what is installed), and a default timeout of 1 800 s.

### Running them

```bash
# Once: fetch the sources and the skills into benches/lether-bench/.cache (git-ignored).
NODE_USE_ENV_PROXY=1 pnpm --filter lether-bench sources --skills-dir ~/src/anthropics-skills
# Attempts, artifacts beside the traces:
pnpm --filter lether-bench trace deepseek/deepseek-v4.1-flash --tasks studio-report,studio-site --out results/studio
pnpm --filter lether-bench trace minimax/minimax-m4 --tasks studio-report,studio-site --skills off --out results/studio
# A page over everything in the directory, then (optional) a model's opinion of each attempt:
pnpm --filter lether-bench gallery results/studio
pnpm --filter lether-bench judge results/studio --judge <model id>
```

`sources` fetches the State of AI PDF and its web page, the 2026 data posts found on `/data` and `/data/newsletter` (at most twelve; a page found there without "2026" in its text is dropped), the Creative Intelligence Report 2026 and five Contra research posts. Each document is stored as fetched, with a text or Markdown conversion beside it (HTML through a tokenizer that drops scripts, styles, hidden subtrees and attributes; PDF through `pdftotext -layout`), and `manifest.json` records each URL, fetch time, byte count and SHA-256. The skills (`pdf`, `docx`, `frontend-design`) come from `--skills-dir` (a checkout of github.com/anthropics/skills) or, without it, a depth-1 clone; the manifest records the commit. `--no-skills` skips them, `--cache dir` (or `LETHER_BENCH_CACHE`) moves the cache, and `--origin https://host=http://127.0.0.1:port` rewrites a host (the tests use it). Without the cache a studio task stops before it starts with one line saying to run `sources`.

**Licence position.** Nothing fetched is in the repository: the sources are third-party publications and stay in the ignored `.cache/` (a test checks the rule); the skills are Apache 2.0 and are copied from the user's own checkout into the cache and from there into each fixture, never vendored here. A fixture is deleted after its attempt; the copied deliverables and images under `--out` contain quotations and figures from the sources, so treat an output directory as you would the sources themselves.

`trace` options for these tasks: `--skills on|off` (default `on`; recorded in the result, the trace and the attempt record), `--max-output-tokens n` (default 64 000 when a task has a deliverable, else the adapter's own 8 192; never above the model's `top_provider.max_completion_tokens` on OpenRouter; recorded in the trace, and every model call that ends at the limit is flagged in the trace, its text and `analyse`'s "Output limit" line), `--timeout` (default: the task's own, 1 800 s; the request to the model ends with that limit in minutes, because a model with no deadline in view went on improving a passing result until it was stopped), and `--vision on|off|auto` (default `auto`): whether Lether's `read` shows the model the PNG, JPEG, GIF and WebP files it reads. In `auto` it is on for an OpenRouter model whose `architecture.input_modalities` in OpenRouter's model list include `image` (the same request that reads the output limit), and off for any other provider or when the list cannot be read; a line on stderr says which and why. The setting is recorded in the trace, its text and `attempt.json`, and shown in the gallery. With vision on, the prompt and the README brief add one sentence saying that `read` shows images, so rendered pages and screenshots can be looked at; with it off they say nothing about images. `bench run` takes `--skills` too.

Each attempt leaves `<out>/<model>__<task>__<skills>__<n>/` (a `-<variant>` suffix on the skills when the variant is not `everything`): `deliverable/` (the PDF, or the whole `site/`, copied before the fixture is deleted), `pages/` and `thumbs/` (report) or `screens/` (site), `text.txt`, `checks.json` and `attempt.json` (outcome, checks, grounding, process, cost, judge scores).

### What the checks measure

An attempt is **acceptable** when every hard check passes; soft checks are recorded beside it with their evidence.

Report, hard: the PDF exists; it parses (pypdf); 4–40 pages; at least 1 200 words; an executive summary (a heading line saying so); a 2026 part (at least 500 words outside the summary and predictions, with at least three mentions of 2026); a 2027 predictions part (a heading line with 2027 and predict, forecast, outlook or expect, followed by at least 120 words before the sources note; a running header that repeats from page to page and a line in a table of contents do not count as that heading); at least two charts. Charts are found from the PDF's drawing operators: clusters of painted paths that look like bars (three or more filled boxes on a common base with different lengths), a pie (three or more curved fills) or lines (three or more diagonal segments), or an image drawn at least 100 × 60 pt. The tests check this on reportlab vector and raster charts, reportlab tables (none), matplotlib PNGs placed by reportlab (when matplotlib is installed) and Chromium printing SVG bars, an SVG line and a canvas, and cards, rules and a zebra table (none).

Report, soft: grounding of the body and of the predictions, separately, with the figures not found; whether predictions are labelled; a sources note; fonts embedded (`pdffonts`; the standard 14 are noted, not failed) and no missing-glyph signs; no blank pages (ink share of a 20 dpi render); no words outside the page (`pdftotext -bbox`). Every page is saved as an image.

Site, hard: `site/index.html` exists; served from a local server and opened in Chromium at 1 440 × 900 and 390 × 844 with every non-local request refused; it loads; no console errors and no page errors; no failed local requests; no external request attempted (by the page or announced in its `<link>`s); no horizontal overflow at either width; exactly one `h1`; at least four sections with headings; at least two visualisations (an SVG with at least three shapes, a drawn canvas, a chart image, a CSS bar chart, a conic gradient); at least 400 words.

Site, soft: grounding; images without alt text; a WCAG contrast sample (up to 300 text elements, 90% passing); anchors that point nowhere and local links that 404; total weight (5 MB); full-page and screen-sized screenshots at both widths.

**Grounding** extracts the figures a reader would check (percentages and ranges, multiples, dollar amounts, counts with a scale such as 13T or 2 million), normalises them, and looks each up in the sources at the precision the claim uses: "0.8 quadrillion" matches 790T, "13.5%" does not match 13.2%. Years and plain numbers are not figures.

What the checks cannot tell: whether a figure that is found means what the report says it means (a real number attached to the wrong thing grounds); whether a chart shows the right data, has axes and labels, or is legible (they find chart-shaped drawings, not charts that are right); whether the predictions are well argued; whether the design is good; whether the site works with a keyboard or a screen reader beyond alt text and the contrast sample; how the PDF looks in another viewer. `imagesSeen` counts images the model was sent, not what it made of them, and a run with vision off sends none. Charts drawn as text or as a table are not charts; a bar chart of only two bars is not found, and neither is a line chart of two points. Contra's pages render some counters as 0% until they animate; the conversion keeps what the server sent, so a few of the report's numbers are missing from the sources the agent sees and a site that has them from elsewhere would not ground them. These are what the judge is for, and why its scores sit beside the checks rather than in them.

**Process** (`analyse`, and the gallery): whether the agent used the skills (through `glove_read_skill`, by reading the files, or not at all) and ran their scripts; the interpreters and the tooling it used (reportlab, Playwright, LibreOffice, pandoc, an SVG or canvas, a chart library); whether it looked at its own output after it first existed (rendered pages or screenshots, image reads, read the text back) and how many times it rebuilt; the ledger, `verify` and child threads; calls, tokens and time. Image reads are split into those the model was shown and those it was not (vision off, over a bound, or refused as binary by Lether before `read` could show images), and `imagesSeen` counts the images of its own output (anything outside `sources/` and `.claude/`) that `read` actually showed it.

### The gallery and the judge

`gallery <dir>` writes `<dir>/index.html`: one page, plain HTML and CSS, per task a row per attempt with the verdict, the checks, grounding (with the figures not found), process, cost, judge scores, page thumbnails or desktop and phone screenshots, and links to the deliverable. Images are the files beside it, not inlined.

`judge <dir> --judge <model id>` is optional and needs `OPENROUTER_API_KEY`. There is no default judge. It sends each attempt, blind (no model name, no checks), to that model with a rubric: page images (the first two, the predictions, the pages with charts, the last; at most ten) or the first five screen-sized screenshots at each width, the deliverable's text (40 000 characters), an excerpt of the sources (`--excerpt-chars`, default 24 000) and, because the excerpt cannot hold all of them, the grounding result (how many figures the check found in the full sources, and which it did not). Attempts with no images (nothing was made) are not sent. Telling the judge the grounding result makes its accuracy score lean on the check: in calibration the same site went from 2 to 5 on accuracy once the judge knew its figures were in the sources the excerpt left out. A long site is judged on its top five screens. It asks for 1–5 with a one-sentence reason on accuracy, structure, predictions (report) or story (site), visual design, typography and layout, and charts, and stores them in `attempt.json` under the judge's id, with the cost OpenRouter reports. Attempts the same judge has scored are skipped unless `--again`. Everywhere they appear, the scores are labelled as a model's opinion; they are not a measurement.

### Tools they need

python3 with pypdf and reportlab (reportlab only for the reference solver), poppler-utils (`pdftotext`, `pdftoppm`, `pdfinfo`, `pdffonts`) for the report; Playwright with Chromium for the site, resolved from the machine's `NODE_PATH` (the `tsx` shim puts pnpm's store first, whose Playwright may lack its browser; the bench strips those entries, for the check and for the agent's shell). A report check without its tools fails with the missing tool named; a site check without a browser does the same.

The tests (`tests/studio.test.ts`, no network, no model) use a made-up source set (`src/studio/synthetic/`) and reference solvers that build a real PDF with reportlab and a real site. They cover: figure extraction and grounding; the HTML conversion; the report's parts; the ignore rule and the missing-cache line; skills on and off in the fixture, the result and the trace; the output-limit flag; the chart detector on each producer above; the reference report and site acceptable under `baseline` and `everything` with the expected process facts, and six wrong solvers each failing its own hard check (no file, no predictions part, one chart; a console error, a web font, overflow at 390 px); the gallery on recorded attempts; the judge with a scripted model; and `sources` against a local server standing in for the three hosts. `tests/vision.test.ts` covers `--vision` parsing, the auto decision against a stubbed model list, the briefs with and without vision, and a scripted run that reads screenshots, with the setting in the trace and `attempt.json` and `imagesSeen` counted with vision on and off. Tests that need python with pypdf and reportlab, poppler or Chromium skip with the reason when it is missing; with everything installed they add about twenty seconds to the suite.

`TaskResult` gained `skills` in schema version 3; `readReport` reads versions 1 to 3.

## Limits

- The recorded runs are one attempt per model per configuration. On the five code tasks the eight models solved 79 of 80 and then 80 of 80, so those tasks do not discriminate between these models; the capture-the-flag tiers and the studio tasks do.
- The tasks are small (five to eight files). They test that the harness and the gate behave, and give a first baseline; they are not a broad coding benchmark.
- Token figures for tool results are estimates (characters / 4).
- Tasks run one at a time, so wall time includes nothing from other tasks, but it does include the machine's load.
