/**
 * The record kept beside a studio attempt's deliverable: what was asked, how
 * it went, the check's results and how the agent worked. The gallery and the
 * judge read it.
 */
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { analyseAttempt } from "../analyse.js";
import type { AttemptTrace } from "../recorder.js";
import type { StudioEvaluation } from "./evaluation.js";
import type { StudioProcess } from "./process.js";

export const ATTEMPT_SCHEMA = "lether-bench/studio-attempt";

export interface JudgeScore {
  score: number;
  reason: string;
}

export interface JudgeRecord {
  /** The judge model's id. Its scores are a model's opinion, not a measurement. */
  model: string;
  at: string;
  scores: Record<string, JudgeScore>;
  /** What the call cost, when the provider said. */
  cost?: number;
  tokens?: { input: number; output: number };
  error?: string;
  /** The start of the reply when it could not be read, to see why. */
  reply?: string;
}

export interface AttemptRecord {
  schema: typeof ATTEMPT_SCHEMA;
  task: string;
  model: string;
  variant: string;
  skills: "on" | "off";
  attempt: number;
  scripted: boolean;
  maxOutputTokens?: number;
  /** Whether the model was shown the images it read (absent in records written before it was a setting: off). */
  vision?: boolean;
  startedAt: string;
  /** The trace file, relative to this directory. */
  trace: string;
  solved: boolean;
  acceptable: boolean | null;
  checkFailures: string[];
  error?: string;
  wallMs: number;
  modelCalls: number;
  toolCalls: number;
  tokens: { input: number; output: number; cacheRead: number };
  check?: StudioEvaluation;
  process?: StudioProcess;
  threads: { children: number; kinds: Record<string, number> };
  ledger: { calls: number; tasksAdded: number; completed: number };
  verify: { calls: number; passed: number };
  /** The deliverable as kept, relative to this directory. */
  deliverable: string[];
  judge?: JudgeRecord[];
}

const slug = (text: string) => text.replace(/[^A-Za-z0-9._-]+/g, "_");

/** `<model>__<task>__<skills>__<n>`; a variant other than the task's default is added to the skills part (`on-full`). */
export function attemptDirName(a: { model: string; task: string; skills: string; attempt: number; variant: string; defaultVariant?: string }): string {
  const variant = a.defaultVariant && a.variant !== a.defaultVariant ? `-${a.variant}` : "";
  return `${slug(a.model)}__${a.task}__${a.skills}${variant}__${a.attempt}`;
}

function listFiles(dir: string, base: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listFiles(full, base));
    else out.push(relative(base, full));
  }
  return out.sort();
}

export function buildAttemptRecord(dir: string, trace: AttemptTrace, traceFile: string): AttemptRecord {
  const analysis = analyseAttempt(trace);
  const result = trace.result;
  const details = result?.details as { studio?: StudioEvaluation } | undefined;
  return {
    schema: ATTEMPT_SCHEMA,
    task: trace.task,
    model: trace.model,
    variant: trace.variant,
    skills: trace.skills ?? "on",
    attempt: trace.attempt,
    scripted: trace.scripted,
    ...(trace.maxOutputTokens !== undefined ? { maxOutputTokens: trace.maxOutputTokens } : {}),
    vision: trace.vision ?? false,
    startedAt: trace.startedAt,
    trace: relative(dir, traceFile),
    solved: result?.solved ?? false,
    acceptable: details?.studio?.acceptable ?? null,
    checkFailures: result?.checkFailures ?? [],
    ...(result?.error ? { error: result.error } : {}),
    wallMs: result?.wallMs ?? 0,
    modelCalls: result?.modelCalls ?? trace.modelCalls.length,
    toolCalls: result?.toolCalls.total ?? trace.toolCalls.length,
    tokens: { input: result?.tokens.input ?? 0, output: result?.tokens.output ?? 0, cacheRead: result?.tokens.cacheRead ?? 0 },
    ...(details?.studio ? { check: details.studio } : {}),
    ...(analysis.studio ? { process: analysis.studio } : {}),
    threads: { children: analysis.threads.children, kinds: analysis.threads.kinds },
    ledger: analysis.ledger,
    verify: analysis.verify,
    deliverable: listFiles(join(dir, "deliverable"), dir),
  };
}

export function writeAttemptRecord(dir: string, trace: AttemptTrace, traceFile: string): AttemptRecord {
  const record = buildAttemptRecord(dir, trace, traceFile);
  writeFileSync(join(dir, "attempt.json"), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export function readAttempt(dir: string): AttemptRecord | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(dir, "attempt.json"), "utf8")) as AttemptRecord;
    return parsed.schema === ATTEMPT_SCHEMA ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Every attempt directory directly under `out`. */
export function readAttempts(out: string): Array<{ dir: string; record: AttemptRecord }> {
  if (!existsSync(out)) return [];
  return readdirSync(out).sort().map((name) => join(out, name)).filter((dir) => statSync(dir).isDirectory())
    .map((dir) => ({ dir, record: readAttempt(dir) })).filter((entry): entry is { dir: string; record: AttemptRecord } => Boolean(entry.record));
}
