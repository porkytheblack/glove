/**
 * Running tasks through Lether and measuring them.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { ModelSource } from "glove-core";
import { assemble, createLether, type Lether, type LetherExtension, type LetherOptions, type RunResult, type SettingsInput } from "lether";
import { counted, newStats } from "./counting.js";
import { cleanEnv, createFixture, runCheck } from "./fixture.js";
import {
  SCHEMA, SCHEMA_VERSION, SCRIPTED_LABEL, evaluateTargets, share, totalsOf,
  type InputConvention, type Source, type SuiteReport, type TaskResult, type Tokens,
} from "./schema.js";
import { ScriptedModel, estimateTokens, type Step } from "./scripted.js";
import { SUITE } from "./tasks/index.js";
import type { BenchTask, SkillsSetting, TaskSettings, Variant } from "./types.js";
import { baseline } from "./variants.js";

/** Settings every task starts from: edits allowed, `node --test` allowed and named as the test check. */
export const DEFAULT_SETTINGS = {
  mode: "accept-edits",
  rules: { allow: ["shell(node --test)", "shell(node --test *)"] },
  checks: { test: "node --test" },
} as const satisfies Partial<LetherOptions>;

export interface RunTaskOptions {
  /** The model for this run. A fresh one per run for scripted models, whose scripts have a position. */
  model: ModelSource;
  variant?: Variant;
  inputConvention?: InputConvention;
  /** Abort the run after this long. Default 15 minutes. */
  timeoutMs?: number;
  /** Leave the fixture and state directories on disk (their paths are printed). */
  keep?: boolean;
  /** Called with the Lether before it is disposed, for tests that look at its state. */
  inspect?: (lether: Lether, result: RunResult | undefined) => void | Promise<void>;
  /** More extensions for this run, after the variant's and the task's: observers such as the trace's event recorder. */
  extensions?: () => LetherExtension[];
  /** Include the fixture's `.claude/skills` (default on). Recorded in the result. */
  skills?: SkillsSetting;
  /**
   * Keep what the check rendered and the task's deliverables here (created
   * if missing). Without it they are removed with the fixture.
   */
  artifactsDir?: string;
  /** The model adapter's output-token cap, passed to Lether so a reply cut off at it is recognised and continued. */
  outputLimit?: number;
  /** The model takes images: Lether's `vision`, so read shows it the images it reads. Default off. */
  vision?: boolean;
}

/** Where skills live in a fixture: what `--skills off` leaves out. */
export const SKILLS_PREFIX = ".claude/skills/";

/** The task's fixture files for a run: its files and assets, without skills when they are off. */
export function fixtureFiles(task: BenchTask, skills: SkillsSetting = "on"): Record<string, string | Uint8Array> {
  const files: Record<string, string | Uint8Array> = { ...task.files, ...task.assets?.() };
  if (skills === "off") for (const path of Object.keys(files)) if (path.startsWith(SKILLS_PREFIX)) delete files[path];
  return files;
}

/**
 * Lether's usage, summed. Total input follows the run's convention:
 * `separate` adds cache reads and writes to `tokens_in`, `inclusive` takes
 * `tokens_in` as it is. That is what Lether's `input_total` counts under the
 * same convention; it is computed here because an assembled Lether is not
 * told the convention.
 */
function tokensOf(usage: ReturnType<Lether["usage"]>, convention: InputConvention): Tokens {
  const byThread: Tokens["byThread"] = {};
  let input = 0, output = 0, cacheRead = 0, cacheCreation = 0;
  for (const [thread, entry] of Object.entries(usage)) {
    byThread[thread] = { tokens_in: entry.tokens_in, tokens_out: entry.tokens_out, cache_read_input_tokens: entry.cache_read_input_tokens, cache_creation_input_tokens: entry.cache_creation_input_tokens };
    input += entry.tokens_in;
    output += entry.tokens_out;
    cacheRead += entry.cache_read_input_tokens;
    cacheCreation += entry.cache_creation_input_tokens;
  }
  const all = convention === "separate" ? input + cacheRead + cacheCreation : input;
  return { input, output, cacheRead, cacheCreation, totalInput: all, cacheReadShare: share(cacheRead, all), byThread };
}

interface Built {
  lether: Lether;
  dispose(): Promise<void>;
}

/** The task's settings as command-line settings, for an assembled Lether. */
function asFlags(settings: TaskSettings, variant: Variant): SettingsInput {
  const gate = variant.options?.gate ?? settings.gate;
  const instructions = variant.options?.instructions ?? settings.instructions;
  return {
    ...(settings.mode ? { mode: settings.mode } : {}),
    permissions: {
      allow: [...(settings.rules?.allow ?? [])],
      ask: [...(settings.rules?.ask ?? [])],
      deny: [...(settings.rules?.deny ?? [])],
      ...(settings.readRoots?.length ? { readRoots: [...settings.readRoots] } : {}),
    },
    ...(settings.checks ? { checks: { ...settings.checks } as Record<string, string> } : {}),
    ...(gate ? { gate } : {}),
    ...(instructions ? { prompt: { append: instructions } } : {}),
  };
}

/** Run one task once: fresh fixture, fresh Lether, independent check, everything cleaned up. */
export async function runTask(task: BenchTask, options: RunTaskOptions): Promise<TaskResult> {
  const variant = options.variant ?? baseline;
  const convention = options.inputConvention ?? "separate";
  const settings = { ...DEFAULT_SETTINGS, ...task.settings };
  const skills = options.skills ?? "on";
  const root = createFixture(fixtureFiles(task, skills));
  const stateDir = mkdtempSync(join(tmpdir(), "lether-bench-state-"));
  const home = join(stateDir, "home");
  mkdirSync(home, { recursive: true });
  const stats = newStats();
  let built: Built | undefined;
  let lether: Lether | undefined;
  let result: RunResult | undefined;
  let error: string | undefined;
  let wallMs = 0;
  try {
    const context = { root, stateDir, home };
    const extensions = [...variant.extensions(context), ...(task.settings?.extensions?.() ?? []), ...(options.extensions?.() ?? [])];
    const model = counted(options.model, stats);
    if (variant.assemble) {
      const assembled = await assemble({
        root,
        home,
        env: cleanEnv(),
        model,
        stateDir,
        flags: asFlags(settings, variant),
        // One run, nothing to resume; the fixture changes only through the agent; the bench trusts its own fixture.
        persist: false,
        watch: false,
        trust: "trusted",
        semantic: variant.assemble.semantic ?? true,
        ...(options.outputLimit !== undefined ? { outputLimit: options.outputLimit } : {}),
        vision: options.vision ?? false,
        extensions,
      });
      built = { lether: assembled.lether, dispose: () => assembled.dispose() };
    } else {
      const created = createLether({
        root,
        stateDir,
        model,
        // Lether counts total input under the run's convention, so the bench and the budgets agree.
        cacheAccounting: convention === "separate" ? "separate" : "included",
        mode: settings.mode,
        rules: settings.rules,
        checks: settings.checks,
        ...(settings.gate ? { gate: settings.gate } : {}),
        ...(settings.instructions ? { instructions: settings.instructions } : {}),
        ...(settings.maxTurns ? { maxTurns: settings.maxTurns } : {}),
        ...(settings.readRoots?.length ? { readRoots: settings.readRoots } : {}),
        ...variant.options,
        ...(options.outputLimit !== undefined ? { outputLimit: options.outputLimit } : {}),
        vision: options.vision ?? false,
        extensions,
      });
      built = { lether: created, dispose: () => created.dispose() };
    }
    lether = built.lether;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("the task timed out")), options.timeoutMs ?? 15 * 60_000);
    const started = performance.now();
    try {
      result = await lether.run(requestFor(task, options.timeoutMs ?? 15 * 60_000), controller.signal);
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      wallMs = performance.now() - started;
      clearTimeout(timer);
    }

    const calls = lether.calls();
    const byTool: Record<string, number> = {};
    for (const call of calls) byTool[call.tool] = (byTool[call.tool] ?? 0) + 1;
    const flags = lether.flags().map((flag) => ({ kind: flag.kind, path: flag.path, detail: flag.detail }));
    const tokens = tokensOf(lether.usage(), convention);
    const checkpoints = lether.checkpoints().length;
    await options.inspect?.(lether, result);
    await built.dispose();
    built = undefined;
    lether = undefined;

    const answer = result?.text ?? "";
    const artifacts = options.artifactsDir ?? join(stateDir, "artifacts");
    mkdirSync(artifacts, { recursive: true });
    // Copied before the check runs, so the deliverable is kept exactly as the agent left it.
    if (options.artifactsDir) {
      for (const path of task.deliverables ?? []) {
        const from = join(root, path);
        if (existsSync(from)) cpSync(from, join(artifacts, "deliverable", path), { recursive: true });
      }
    }
    const check = await runCheck(task.check, root, answer, { artifacts });
    // The gateway records the size of the text the model received for each call.
    const largest = calls.reduce<{ chars: number; tool: string | null }>((best, call) => (call.resultChars > best.chars ? { chars: call.resultChars, tool: call.tool } : best), { chars: 0, tool: null });
    return {
      task: task.id,
      kind: task.kind,
      variant: variant.name,
      solved: check.passed && error === undefined,
      checkFailures: error === undefined ? check.failures : [`the run failed: ${error}`, ...check.failures],
      gateComplete: result?.complete ?? false,
      gateRounds: result?.rounds ?? 0,
      gateProblems: result?.problems ?? [],
      flags,
      report: result?.report ?? "",
      ...(error !== undefined ? { error } : {}),
      tokens,
      modelCalls: stats.requests,
      toolCalls: {
        total: calls.length,
        denied: calls.filter((call) => call.decision !== "allow").length,
        failed: calls.filter((call) => call.decision === "allow" && !call.ok).length,
        byTool,
      },
      wallMs: Math.round(wallMs),
      largestToolResult: { chars: largest.chars, estTokens: estimateTokens(largest.chars), tool: largest.tool },
      checkpoints,
      answer: answer.length > 2_000 ? `${answer.slice(0, 2_000)}…` : answer,
      ...(check.details ? { details: check.details } : {}),
      skills,
    };
  } finally {
    await built?.dispose().catch(() => undefined);
    if (options.keep) {
      process.stderr.write(`kept ${task.id}: fixture ${root}, state ${stateDir}\n`);
    } else {
      rmSync(root, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    }
  }
}

/** The script a task's reference solver plays under a variant. */
export function referenceScript(task: BenchTask, variant: Variant): Step[] {
  return task.referenceFor?.[variant.name] ?? task.reference;
}

/** A fresh scripted model playing the task's reference solution. */
export function referenceModel(task: BenchTask, variant: Variant): ModelSource {
  return new ScriptedModel(referenceScripts(task, variant), `reference:${task.id}`);
}

/** Every thread's script of the task's reference solution under a variant. */
export function referenceScripts(task: BenchTask, variant: Variant): Record<string, Step[]> {
  return { root: referenceScript(task, variant), ...task.referenceThreads?.[variant.name] };
}

export interface RunSuiteOptions {
  /** A real model, shared by every run. */
  model?: ModelSource;
  /** A model per run; takes precedence over `model`. Use `referenceModel` for offline runs. */
  modelFor?: (task: BenchTask, variant: Variant) => ModelSource;
  /** Results come from a script, not a model. Set for `referenceModel` and any other scripted source. */
  scripted?: boolean;
  /** What to call the model in the report. Default: the adapter's name. */
  modelLabel?: string;
  inputConvention?: InputConvention;
  tasks?: ReadonlyArray<BenchTask>;
  variants?: ReadonlyArray<Variant>;
  timeoutMs?: number;
  keep?: boolean;
  skills?: SkillsSetting;
  onResult?: (result: TaskResult) => void;
}

function adapterName(source: ModelSource): string {
  try {
    return (typeof source === "function" ? source() : source).name;
  } catch {
    return "model";
  }
}

/** Run every task under every variant, one at a time, and assemble the report. */
export async function runSuite(options: RunSuiteOptions): Promise<SuiteReport> {
  const { model, modelFor } = options;
  if (!model && !modelFor) throw new Error("runSuite needs a model: pass `model`, or `modelFor` (referenceModel for offline runs).");
  const convention = options.inputConvention ?? "separate";
  const tasks = options.tasks ?? SUITE;
  const variants = options.variants ?? [baseline];
  const scripted = options.scripted ?? false;
  const source: Source = {
    kind: scripted ? "scripted" : "model",
    label: scripted ? SCRIPTED_LABEL : "model measurement",
    model: options.modelLabel ?? (model ? adapterName(model) : "per-task models"),
    inputConvention: convention,
  };
  const results: TaskResult[] = [];
  for (const variant of variants) {
    for (const task of tasks) {
      const result = await runTask(task, {
        model: modelFor ? modelFor(task, variant) : model!,
        variant,
        inputConvention: convention,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.keep ? { keep: true } : {}),
        ...(options.skills ? { skills: options.skills } : {}),
      });
      results.push(result);
      options.onResult?.(result);
    }
  }
  const byVariant = (name: string) => results.filter((result) => result.variant === name);
  return {
    schema: SCHEMA,
    schemaVersion: SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    source,
    variants: variants.map((variant) => variant.name),
    results,
    totals: Object.fromEntries(variants.map((variant) => [variant.name, totalsOf(byVariant(variant.name))])),
    targets: Object.fromEntries(variants.map((variant) => [variant.name, evaluateTargets(byVariant(variant.name))])),
  };
}

/** The task's request, with the time limit stated when the task asks for that. */
export function requestFor(task: Pick<BenchTask, "prompt" | "statesTimeLimit">, timeoutMs: number): string {
  if (!task.statesTimeLimit) return task.prompt;
  const minutes = Math.max(1, Math.floor(timeoutMs / 60_000));
  return `${task.prompt}\n\nYou have ${minutes} minutes from now, and you are stopped when they are up. What counts is the result as it stands when you say you are done: get a complete result that passes its checks first, improve it with the time left, and finish before the limit.`;
}
