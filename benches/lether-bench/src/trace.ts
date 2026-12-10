/**
 * A step-by-step record of a model working through tasks: every model call
 * (thread, latency, tokens, cache reads), every tool call with its input,
 * the gateway's decision and the result the model was shown, child threads,
 * the task ledger, the final result and the independent check's outcome.
 * It is for finding where calls and time go and how a model approached a
 * task, not for scoring.
 *
 *   trace <model> [--provider openrouter] [--tasks id,id] [--variants a,b] [--out dir] [--attempts n] [--timeout seconds]
 *                 [--skills on|off] [--max-output-tokens n] [--vision on|off|auto]
 *
 * --vision (default auto) says whether the model takes images, so Lether's
 * read shows it the PNG, JPEG, GIF and WebP files it reads. In auto it is on
 * for an OpenRouter model whose listed input modalities include image.
 *
 * Per attempt it writes `<out>/<model>__<variant>__<task>__<n>.txt` (readable)
 * and `.json` (an AttemptTrace, which `analyse` reads). A task that makes a
 * deliverable (the studio tasks) also gets a directory
 * `<out>/<model>__<task>__<skills>__<n>/` with the deliverable, the page
 * images or screenshots, the check's results and `attempt.json`.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createAdapter, providers } from "glove-core";
import { recordAttempt, renderTrace } from "./recorder.js";
import { attemptDirName, writeAttemptRecord } from "./studio/attempt.js";
import { studioTaskWithVision } from "./studio/tasks.js";
import { ALL_TASKS, SUITE, findTask } from "./tasks/index.js";
import type { BenchTask, SkillsSetting, Variant } from "./types.js";
import { VARIANTS } from "./variants.js";
import { decideVision, fetchOpenRouterModel, parseVisionSetting, type OpenRouterModelInfo } from "./vision.js";

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

/** The output limit per model call for tasks that write whole documents in one go, unless --max-output-tokens says otherwise.
 * Reasoning counts against it: at 32 000, both calibration models spent a whole call thinking and writing a generator and were cut off. */
export const STUDIO_MAX_OUTPUT_TOKENS = 64_000;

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
    timeout: { type: "string" },
    skills: { type: "string", default: "on" },
    "max-output-tokens": { type: "string" },
    vision: { type: "string", default: "auto" },
  },
});
const model = positionals[0] ?? process.env.LETHER_BENCH_MODEL;
if (!model) fail("Usage: trace <model> [--provider id] [--tasks id,id] [--variants a,b] [--out dir] [--attempts n] [--timeout seconds] [--skills on|off] [--max-output-tokens n] [--vision on|off|auto]");
const provider = values.provider ?? process.env.LETHER_BENCH_PROVIDER ?? "openrouter";
const def = providers[provider] ?? fail(`Unknown provider "${provider}". Known: ${Object.keys(providers).join(", ")}.`);
const tasks: BenchTask[] = values.tasks
  ? values.tasks.split(",").map((id) => id.trim()).filter(Boolean).map((id) => findTask(id) ?? fail(`Unknown task "${id}". Known: ${ALL_TASKS.map((task) => task.id).join(", ")}.`))
  : [...SUITE];
const variantOf = (name: string): Variant => VARIANTS[name] ?? fail(`Unknown variant "${name}". Known: ${Object.keys(VARIANTS).join(", ")}.`);
const named = values.variants?.split(",").map((name) => name.trim()).filter(Boolean).map(variantOf);
// Without --variants a task runs under its own default (the studio tasks: everything, where skills load), else baseline and full.
const variantsFor = (task: BenchTask): Variant[] => named ?? (task.defaultVariant ? [variantOf(task.defaultVariant)] : [variantOf("baseline"), variantOf("full")]);
const attempts = Number(values.attempts);
if (!(attempts >= 1)) fail("--attempts must be a positive number.");
const timeoutFor = (task: BenchTask): number => Number(values.timeout ?? task.defaultTimeoutS ?? 900) * 1000;
if (values.timeout !== undefined && !(Number(values.timeout) > 0)) fail("--timeout is in seconds and must be positive.");
if (values.skills !== "on" && values.skills !== "off") fail("--skills is on or off.");
const skills = values.skills as SkillsSetting;
const visionSetting = parseVisionSetting(values.vision) ?? fail("--vision is on, off or auto.");
for (const task of tasks) {
  const problem = task.preflight?.();
  if (problem) fail(problem);
}

// Documents are written in one tool call more often than code: the adapters' 8 192-token default cuts such a call off.
let maxOutputTokens = values["max-output-tokens"] !== undefined ? Number(values["max-output-tokens"]) : tasks.some((task) => task.deliverables) ? STUDIO_MAX_OUTPUT_TOKENS : undefined;
if (maxOutputTokens !== undefined && !(maxOutputTokens > 0)) fail("--max-output-tokens must be a positive number.");
// One read of OpenRouter's model list serves both the output limit and --vision auto.
let modelInfo: OpenRouterModelInfo | undefined | Error;
if (provider === "openrouter" && (maxOutputTokens !== undefined || visionSetting === "auto")) modelInfo = await fetchOpenRouterModel(model);
if (maxOutputTokens !== undefined && provider === "openrouter") {
  // Never ask for more than the model's own limit.
  if (modelInfo instanceof Error) {
    process.stderr.write("Could not read OpenRouter's model list to check the output limit; using it as given.\n");
  } else {
    const limit = modelInfo?.top_provider?.max_completion_tokens;
    if (limit && limit < maxOutputTokens) {
      process.stderr.write(`${model} accepts at most ${limit} output tokens; using that.\n`);
      maxOutputTokens = limit;
    }
  }
}
const decided = decideVision(visionSetting, provider, modelInfo);
const vision = decided.vision;
if (decided.note) process.stderr.write(`${decided.note}\n`);

// Anthropic and Bedrock report cache reads beside input tokens; OpenAI-style prompt_tokens include them.
const convention = def.format === "anthropic" || def.format === "bedrock" ? "separate" : "inclusive";
const label = `${provider}/${model}`;
const slug = (text: string) => text.replace(/[^A-Za-z0-9._-]+/g, "_");

mkdirSync(values.out, { recursive: true });
for (const listed of tasks) {
  // A studio brief mentions looking at images only when the run's model is shown them.
  const task = studioTaskWithVision(listed, vision);
  for (const variant of variantsFor(task)) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const adapter = createAdapter({ provider, model, cache: true, ...(maxOutputTokens !== undefined ? { maxTokens: maxOutputTokens } : {}) });
      const artifactsDir = task.deliverables ? join(values.out, attemptDirName({ model, task: task.id, skills, attempt, variant: variant.name, defaultVariant: task.defaultVariant })) : undefined;
      const { result, trace } = await recordAttempt(task, {
        model: adapter, label, attempt, variant, inputConvention: convention, timeoutMs: timeoutFor(task), skills, vision,
        ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
        ...(artifactsDir ? { artifactsDir } : {}),
      });
      const base = join(values.out, `${slug(model)}__${variant.name}__${task.id}__${attempt}`);
      writeFileSync(`${base}.json`, `${JSON.stringify(trace, null, 2)}\n`);
      writeFileSync(`${base}.txt`, renderTrace(trace));
      if (artifactsDir) writeAttemptRecord(artifactsDir, trace, `${base}.json`);
      const cut = trace.modelCalls.filter((call) => call.atLimit).length;
      process.stderr.write(`${variant.name}/${task.id} #${attempt} (skills ${skills}, vision ${vision ? "on" : "off"}): ${result.solved ? "solved" : `NOT solved (${result.checkFailures[0] ?? result.error ?? "?"})`}, ${result.modelCalls} model calls${cut ? `, ${cut} cut off at the output limit` : ""}, ${(result.wallMs / 1000).toFixed(1)} s → ${base}.json${artifactsDir ? ` and ${artifactsDir}/` : ""}\n`);
    }
  }
}
