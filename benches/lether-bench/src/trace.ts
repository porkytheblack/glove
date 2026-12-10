/**
 * A step-by-step record of a model working through tasks: every model call
 * (thread, latency, tokens, cache reads), every tool call with its input,
 * the gateway's decision and the result the model was shown, child threads,
 * the task ledger, the final result and the independent check's outcome.
 * It is for finding where calls and time go and how a model approached a
 * task, not for scoring.
 *
 *   trace <model> [--provider openrouter] [--tasks id,id] [--variants a,b] [--out dir] [--attempts n] [--timeout seconds]
 *
 * Per attempt it writes `<out>/<model>__<variant>__<task>__<n>.txt` (readable)
 * and `.json` (an AttemptTrace, which `analyse` reads).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createAdapter, providers } from "glove-core";
import { recordAttempt, renderTrace } from "./recorder.js";
import { ALL_TASKS, SUITE, findTask } from "./tasks/index.js";
import { VARIANTS } from "./variants.js";

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

const argv = process.argv.slice(2).filter((arg, index) => !(arg === "--" && index === 0));
const { values, positionals } = parseArgs({
  args: argv,
  allowPositionals: true,
  options: {
    provider: { type: "string" },
    tasks: { type: "string" },
    variants: { type: "string" },
    out: { type: "string", default: "results/traces" },
    attempts: { type: "string", default: "1" },
    timeout: { type: "string", default: "900" },
  },
});
const model = positionals[0] ?? process.env.LETHER_BENCH_MODEL;
if (!model) fail("Usage: trace <model> [--provider id] [--tasks id,id] [--variants a,b] [--out dir] [--attempts n] [--timeout seconds]");
const provider = values.provider ?? process.env.LETHER_BENCH_PROVIDER ?? "openrouter";
const def = providers[provider] ?? fail(`Unknown provider "${provider}". Known: ${Object.keys(providers).join(", ")}.`);
const tasks = values.tasks
  ? values.tasks.split(",").map((id) => id.trim()).filter(Boolean).map((id) => findTask(id) ?? fail(`Unknown task "${id}". Known: ${ALL_TASKS.map((task) => task.id).join(", ")}.`))
  : SUITE;
const variants = (values.variants ?? "baseline,full").split(",").map((name) => name.trim()).filter(Boolean)
  .map((name) => VARIANTS[name] ?? fail(`Unknown variant "${name}". Known: ${Object.keys(VARIANTS).join(", ")}.`));
const attempts = Number(values.attempts);
const timeoutMs = Number(values.timeout) * 1000;
if (!(attempts >= 1) || !(timeoutMs > 0)) fail("--attempts and --timeout must be positive numbers.");
// Anthropic and Bedrock report cache reads beside input tokens; OpenAI-style prompt_tokens include them.
const convention = def.format === "anthropic" || def.format === "bedrock" ? "separate" : "inclusive";
const label = `${provider}/${model}`;
const slug = (text: string) => text.replace(/[^A-Za-z0-9._-]+/g, "_");

mkdirSync(values.out, { recursive: true });
for (const variant of variants) {
  for (const task of tasks) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const adapter = createAdapter({ provider, model, cache: true });
      const { result, trace } = await recordAttempt(task, { model: adapter, label, attempt, variant, inputConvention: convention, timeoutMs });
      const base = join(values.out, `${slug(model)}__${variant.name}__${task.id}__${attempt}`);
      writeFileSync(`${base}.json`, `${JSON.stringify(trace, null, 2)}\n`);
      writeFileSync(`${base}.txt`, renderTrace(trace));
      process.stderr.write(`${variant.name}/${task.id} #${attempt}: ${result.solved ? "solved" : `NOT solved (${result.checkFailures[0] ?? result.error ?? "?"})`}, ${result.modelCalls} model calls, ${(result.wallMs / 1000).toFixed(1)} s → ${base}.json\n`);
    }
  }
}
