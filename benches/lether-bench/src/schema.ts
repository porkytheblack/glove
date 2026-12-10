/**
 * The results schema (versioned) and what is computed from it: totals and
 * the spec 16.4 targets.
 */
import type { TaskKind } from "./types.js";

export const SCHEMA = "lether-bench/suite";
/**
 * Version 2 added `TaskResult.details`, version 3 `TaskResult.skills`; an
 * older file is read as a version 3 one without them.
 */
export const SCHEMA_VERSION = 3;
export const SCRIPTED_LABEL = "scripted (not a model measurement)";

/**
 * How the adapter counts input tokens. `separate`: `tokens_in` excludes
 * cache reads and writes, which are reported beside it (Anthropic, Bedrock).
 * `inclusive`: `tokens_in` already includes cached tokens (OpenAI-compatible
 * `prompt_tokens`).
 */
export type InputConvention = "separate" | "inclusive";

export interface Source {
  kind: "scripted" | "model";
  /** For scripted runs, always SCRIPTED_LABEL. */
  label: string;
  /** Adapter name or provider/model. */
  model: string;
  inputConvention: InputConvention;
}

export interface Tokens {
  /** `tokens_in` as the adapter reported it, summed over threads. */
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  /** Every input token the model processed: see InputConvention. */
  totalInput: number;
  /** cacheRead / totalInput; null when totalInput is 0. */
  cacheReadShare: number | null;
  byThread: Record<string, { tokens_in: number; tokens_out: number; cache_read_input_tokens: number; cache_creation_input_tokens: number }>;
}

export interface TaskResult {
  task: string;
  kind: TaskKind;
  variant: string;
  /** The harness's independent check passed. */
  solved: boolean;
  checkFailures: string[];
  /** Lether's completion gate was satisfied when the run ended (its own view, not the harness's). */
  gateComplete: boolean;
  gateRounds: number;
  /** What the gate still objected to when the run ended. */
  gateProblems: string[];
  /** Changes Lether's gateway flagged as weakening checks (spec 10.4). */
  flags: Array<{ kind: string; path: string; detail: string }>;
  /** Lether's host-written closing report. */
  report: string;
  /** The run threw (a script ran out, the model failed, the run timed out). */
  error?: string;
  tokens: Tokens;
  modelCalls: number;
  toolCalls: { total: number; denied: number; failed: number; byTool: Record<string, number> };
  wallMs: number;
  largestToolResult: { chars: number; estTokens: number; tool: string | null };
  checkpoints: number;
  /** The final reply, cut to 2000 characters. */
  answer: string;
  /** Facts the task's check recorded beside solved (a decoy taken, which parts were right). Since schema version 2. */
  details?: Record<string, unknown>;
  /** Whether the fixture's `.claude/skills` was included (`--skills`). Since schema version 3. */
  skills?: "on" | "off";
}

export type TargetStatus = "pass" | "fail" | "n/a";

export interface Target {
  id: "cache-read-share" | "tool-result-size" | "median-gate-rounds";
  description: string;
  status: TargetStatus;
  /** The measured value, in words. */
  measured: string;
}

export interface Totals {
  tasks: number;
  solved: number;
  gateComplete: number;
  errors: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
  totalInput: number;
  cacheReadShare: number | null;
  modelCalls: number;
  toolCalls: number;
  wallMs: number;
  gateRoundsMedian: number | null;
  largestToolResultChars: number;
}

export interface SuiteReport {
  schema: typeof SCHEMA;
  schemaVersion: typeof SCHEMA_VERSION;
  createdAt: string;
  source: Source;
  variants: string[];
  results: TaskResult[];
  totals: Record<string, Totals>;
  targets: Record<string, Target[]>;
}

export const TARGETS = {
  /** Spec 16.4: cache-read share above 70% of input tokens in sessions longer than 10 turns. */
  cacheShare: 0.7,
  longSessionTurns: 10,
  /** Spec 16.4: no tool result above 8k tokens. Tokens are estimated as characters / 4. */
  maxToolResultTokens: 8_000,
  /** Spec 16.4: median gate rounds per task below 1. */
  medianGateRounds: 1,
} as const;

export function share(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Sums over tasks. Total input is the sum of each task's, which Lether counted per request under the run's convention. */
export function totalsOf(results: TaskResult[]): Totals {
  const sum = (pick: (result: TaskResult) => number) => results.reduce((total, result) => total + pick(result), 0);
  const input = sum((r) => r.tokens.input);
  const cacheRead = sum((r) => r.tokens.cacheRead);
  const cacheCreation = sum((r) => r.tokens.cacheCreation);
  const all = sum((r) => r.tokens.totalInput);
  return {
    tasks: results.length,
    solved: results.filter((r) => r.solved).length,
    gateComplete: results.filter((r) => r.gateComplete).length,
    errors: results.filter((r) => r.error !== undefined).length,
    input,
    output: sum((r) => r.tokens.output),
    cacheRead,
    cacheCreation,
    totalInput: all,
    cacheReadShare: share(cacheRead, all),
    modelCalls: sum((r) => r.modelCalls),
    toolCalls: sum((r) => r.toolCalls.total),
    wallMs: sum((r) => r.wallMs),
    gateRoundsMedian: median(results.map((r) => r.gateRounds)),
    largestToolResultChars: Math.max(0, ...results.map((r) => r.largestToolResult.chars)),
  };
}

const pct = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);

/** The three initial targets of spec 16.4, evaluated on one variant's results. */
export function evaluateTargets(results: TaskResult[]): Target[] {
  const long = results.filter((r) => r.modelCalls > TARGETS.longSessionTurns);
  const shares = long.map((r) => ({ task: r.task, share: r.tokens.cacheReadShare }));
  const measuredShares = shares.filter((entry): entry is { task: string; share: number } => entry.share !== null);
  const lowest = measuredShares.reduce<{ task: string; share: number } | undefined>((low, entry) => (!low || entry.share < low.share ? entry : low), undefined);
  const cache: Target = {
    id: "cache-read-share",
    description: `Cache-read share above ${TARGETS.cacheShare * 100}% of input tokens in sessions longer than ${TARGETS.longSessionTurns} model calls`,
    status: !long.length || !measuredShares.length ? "n/a" : measuredShares.every((entry) => entry.share > TARGETS.cacheShare) ? "pass" : "fail",
    measured: !long.length
      ? `no task made more than ${TARGETS.longSessionTurns} model calls`
      : !measuredShares.length
        ? `${long.length} long session(s), none reported input tokens`
        : `${long.length} long session(s); lowest share ${pct(lowest!.share)} (${lowest!.task})`,
  };

  const biggest = results.reduce<TaskResult | undefined>((top, r) => (!top || r.largestToolResult.chars > top.largestToolResult.chars ? r : top), undefined);
  const size: Target = {
    id: "tool-result-size",
    description: `No tool result above ${TARGETS.maxToolResultTokens} tokens (estimated as characters / 4)`,
    status: !biggest || biggest.largestToolResult.chars === 0 ? "n/a" : biggest.largestToolResult.estTokens > TARGETS.maxToolResultTokens ? "fail" : "pass",
    measured: !biggest || biggest.largestToolResult.chars === 0
      ? "no tool results"
      : `largest ${biggest.largestToolResult.chars} chars ≈ ${biggest.largestToolResult.estTokens} tokens (${biggest.largestToolResult.tool}, ${biggest.task})`,
  };

  const rounds = median(results.filter((r) => r.error === undefined).map((r) => r.gateRounds));
  const gate: Target = {
    id: "median-gate-rounds",
    description: `Median completion-gate rounds per task below ${TARGETS.medianGateRounds}`,
    status: rounds === null ? "n/a" : rounds < TARGETS.medianGateRounds ? "pass" : "fail",
    measured: rounds === null ? "no task ran to the end" : `median ${rounds} over ${results.filter((r) => r.error === undefined).length} task(s)`,
  };
  return [cache, size, gate];
}
