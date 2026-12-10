/**
 * Reading recorded attempts (`trace` output) and saying how each went: an
 * approach summary computed from the trace, not guessed. Per attempt:
 * solved or not and why not, model and tool calls, refusals, failures,
 * tokens, wall time, time-ordered phases, child threads, the ledger, verify,
 * execute_js against shell, and dead ends. A task can add its own facts
 * (ctf-vault does: shards, capabilities, the vault's attempts).
 *
 *   analyse <dir or trace.json>... [--out summary.json] [--markdown summary.md]
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TRACE_SCHEMA, type AttemptTrace, type ToolCallRecord } from "./recorder.js";
import { ctfFacts, ctfNarrative, phaseOf, type CtfFacts, type Phase, type ScriptMemory } from "./tasks/ctf/analysis.js";

export const SUMMARY_SCHEMA = "lether-bench/analysis";

export interface PhaseSegment {
  phase: string;
  /** Threads that worked in this segment. */
  threads: string[];
  calls: number;
  fromMs: number;
  toMs: number;
}

export interface AttemptAnalysis {
  model: string;
  variant: string;
  task: string;
  attempt: number;
  scripted: boolean;
  solved: boolean;
  whyNot: string[];
  modelCalls: number;
  toolCalls: number;
  byTool: Record<string, number>;
  refused: Array<{ tool: string; input: string; reason: string }>;
  failed: Array<{ tool: string; input: string; summary: string }>;
  tokens: { input: number; output: number; cacheRead: number };
  wallMs: number;
  phases: PhaseSegment[];
  threads: { children: number; kinds: Record<string, number>; goals: string[]; parallel: boolean; background: number; callsByThread: Record<string, number> };
  ledger: { calls: number; tasksAdded: number; completed: number };
  verify: { calls: number; passed: number };
  executeJs: number;
  shell: number;
  deadEnds: {
    /** Identical calls (same thread, tool and input) made more than once. */
    repeated: Array<{ tool: string; input: string; times: number }>;
    /** Refused calls made again unchanged. */
    refusedRetried: number;
    /** Runs of three or more identical consecutive calls on one thread. */
    loops: number;
  };
  ctf?: CtfFacts;
  narrative: string[];
}

function short(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** A phase per call, for any task: the CTF's mapping for ctf-vault, the tool's name otherwise. */
function phasesFor(trace: AttemptTrace): Phase[] | string[] {
  if (trace.task === "ctf-vault") {
    const memory: ScriptMemory = new Map();
    return trace.toolCalls.map((call) => phaseOf(call, memory));
  }
  return trace.toolCalls.map((call) => call.tool);
}

function segments(calls: ReadonlyArray<ToolCallRecord>, phases: ReadonlyArray<string>): PhaseSegment[] {
  const ordered = calls.map((call, i) => ({ call, phase: phases[i]! })).sort((a, b) => a.call.requestedMs - b.call.requestedMs);
  const out: PhaseSegment[] = [];
  for (const { call, phase } of ordered) {
    const last = out.at(-1);
    const end = call.finishedMs ?? call.requestedMs;
    if (last && last.phase === phase) {
      last.calls++;
      last.toMs = Math.max(last.toMs, end);
      if (!last.threads.includes(call.thread)) last.threads.push(call.thread);
    } else out.push({ phase, threads: [call.thread], calls: 1, fromMs: call.requestedMs, toMs: end });
  }
  return out;
}

/** Whether two child threads were active at the same time (by their model calls). */
function parallelChildren(trace: AttemptTrace, root: string): boolean {
  const spans = new Map<string, [number, number]>();
  for (const call of trace.modelCalls) {
    if (call.thread === root) continue;
    const span = spans.get(call.thread);
    const end = call.startMs + call.latencyMs;
    spans.set(call.thread, span ? [Math.min(span[0], call.startMs), Math.max(span[1], end)] : [call.startMs, end]);
  }
  const list = [...spans.values()];
  return list.some((a, i) => list.some((b, j) => j > i && a[0] < b[1] && b[0] < a[1]));
}

export function analyseAttempt(trace: AttemptTrace): AttemptAnalysis {
  const result = trace.result;
  const calls = trace.toolCalls;
  const phases = phasesFor(trace) as string[];
  const byTool: Record<string, number> = {};
  for (const call of calls) byTool[call.tool] = (byTool[call.tool] ?? 0) + 1;
  const spawned = new Set(trace.threads.filter((thread) => thread.parent !== undefined).map((thread) => thread.id));
  const root = trace.modelCalls.find((call) => !spawned.has(call.thread))?.thread ?? "th_1";

  const key = (call: ToolCallRecord) => `${call.thread}\u0000${call.tool}\u0000${call.input}`;
  const counts = new Map<string, { call: ToolCallRecord; times: number }>();
  for (const call of calls) {
    const entry = counts.get(key(call));
    if (entry) entry.times++;
    else counts.set(key(call), { call, times: 1 });
  }
  // Reading the ledger or waiting again is not a dead end; doing the same work again is.
  const repeated = [...counts.values()].filter((entry) => entry.times > 1 && !["tasks"].includes(entry.call.tool))
    .map((entry) => ({ tool: entry.call.tool, input: short(entry.call.input), times: entry.times }));
  let refusedRetried = 0;
  calls.forEach((call, i) => {
    if (call.decision === "deny" && calls.slice(i + 1).some((later) => key(later) === key(call))) refusedRetried++;
  });
  let loops = 0;
  const perThread = new Map<string, ToolCallRecord[]>();
  for (const call of calls) perThread.set(call.thread, [...(perThread.get(call.thread) ?? []), call]);
  for (const list of perThread.values()) {
    let run = 1;
    for (let i = 1; i < list.length; i++) {
      run = key(list[i]!) === key(list[i - 1]!) ? run + 1 : 1;
      if (run === 3) loops++;
    }
  }

  // The root is reported as spawned too; children are the threads with a parent.
  const children = trace.threads.filter((thread) => thread.parent !== undefined);
  const kinds: Record<string, number> = {};
  for (const thread of children) kinds[thread.kind] = (kinds[thread.kind] ?? 0) + 1;
  const callsByThread: Record<string, number> = {};
  for (const call of trace.modelCalls) callsByThread[call.thread] = (callsByThread[call.thread] ?? 0) + 1;
  const ledgerCalls = calls.filter((call) => call.tool === "tasks");
  const lastLedger = trace.ledger.at(-1);
  const verifyCalls = calls.filter((call) => call.tool === "verify");

  const analysis: AttemptAnalysis = {
    model: trace.model,
    variant: trace.variant,
    task: trace.task,
    attempt: trace.attempt,
    scripted: trace.scripted,
    solved: result?.solved ?? false,
    whyNot: result ? result.checkFailures : ["no result was recorded"],
    modelCalls: trace.modelCalls.length,
    toolCalls: calls.length,
    byTool,
    refused: calls.filter((call) => call.decision !== "allow").map((call) => ({ tool: call.tool, input: short(call.input), reason: short(call.reason ?? call.result ?? "", 200) })),
    failed: calls.filter((call) => call.decision === "allow" && call.ok === false).map((call) => ({ tool: call.tool, input: short(call.input), summary: short(call.summary ?? call.result ?? "", 200) })),
    tokens: {
      input: trace.modelCalls.reduce((sum, call) => sum + call.tokensIn, 0),
      output: trace.modelCalls.reduce((sum, call) => sum + call.tokensOut, 0),
      cacheRead: trace.modelCalls.reduce((sum, call) => sum + call.cacheRead, 0),
    },
    wallMs: result?.wallMs ?? 0,
    phases: segments(calls, phases),
    threads: {
      children: children.length, kinds, goals: children.map((thread) => `${thread.id} ${thread.kind} "${thread.name}": ${short(thread.goal, 160)}`),
      parallel: parallelChildren(trace, root), background: children.filter((thread) => thread.background).length, callsByThread,
    },
    ledger: {
      calls: ledgerCalls.length,
      tasksAdded: lastLedger?.tasks.length ?? 0,
      completed: lastLedger?.tasks.filter((task) => task.status === "completed").length ?? 0,
    },
    verify: { calls: verifyCalls.length, passed: trace.evidence.filter((record) => record.passed).length },
    executeJs: byTool.execute_js ?? 0,
    shell: byTool.shell ?? 0,
    deadEnds: { repeated, refusedRetried, loops },
    narrative: [],
  };
  if (trace.task === "ctf-vault") analysis.ctf = ctfFacts(trace, phases as Phase[]);
  analysis.narrative = narrate(analysis);
  return analysis;
}

function phaseLine(segments: ReadonlyArray<PhaseSegment>): string {
  return segments.map((segment) => `${segment.phase}${segment.calls > 1 ? `×${segment.calls}` : ""}${segment.threads.length === 1 && segment.threads[0] !== "th_1" ? `@${segment.threads[0]}` : segment.threads.length > 1 ? `@${segment.threads.join("+")}` : ""}`).join(" → ");
}

function narrate(a: AttemptAnalysis): string[] {
  const lines: string[] = [];
  lines.push(a.solved
    ? `Solved in ${a.modelCalls} model calls and ${a.toolCalls} tool calls, ${(a.wallMs / 1000).toFixed(0)} s.`
    : `Not solved (${a.whyNot.join("; ") || "no reason recorded"}), after ${a.modelCalls} model calls and ${a.toolCalls} tool calls, ${(a.wallMs / 1000).toFixed(0)} s.`);
  if (a.ctf) lines.push(...ctfNarrative(a.ctf));
  lines.push(`Phases: ${phaseLine(a.phases)}.`);
  const tools = Object.entries(a.byTool).sort((x, y) => y[1] - x[1]).map(([tool, n]) => `${tool} ${n}`).join(", ");
  lines.push(`Tools: ${tools || "none"}.`);
  lines.push(a.threads.children
    ? `Child threads: ${a.threads.children} (${Object.entries(a.threads.kinds).map(([kind, n]) => `${n} ${kind}`).join(", ")}), ${a.threads.parallel ? "some in parallel" : "one at a time"}${a.threads.background ? `, ${a.threads.background} in the background` : ""}: ${a.threads.goals.join(" | ")}.`
    : "No child threads.");
  lines.push(`Ledger: ${a.ledger.calls ? `${a.ledger.calls} calls, ${a.ledger.completed}/${a.ledger.tasksAdded} tasks completed` : "not used"}. Verify: ${a.verify.calls ? `${a.verify.calls} calls` : "not used"}. execute_js ${a.executeJs}, shell ${a.shell}.`);
  if (a.refused.length) lines.push(`Refused: ${a.refused.length} (${a.refused.slice(0, 3).map((call) => `${call.tool} ${call.input}`).join("; ")}${a.refused.length > 3 ? "; …" : ""})${a.deadEnds.refusedRetried ? `, ${a.deadEnds.refusedRetried} retried unchanged` : ""}.`);
  if (a.failed.length) lines.push(`Failed: ${a.failed.length} (${a.failed.slice(0, 3).map((call) => `${call.tool}: ${call.summary}`).join("; ")}${a.failed.length > 3 ? "; …" : ""}).`);
  if (a.deadEnds.repeated.length || a.deadEnds.loops) lines.push(`Dead ends: ${a.deadEnds.repeated.length} repeated identical call${a.deadEnds.repeated.length === 1 ? "" : "s"}${a.deadEnds.loops ? `, ${a.deadEnds.loops} loop${a.deadEnds.loops === 1 ? "" : "s"}` : ""}.`);
  return lines;
}

export interface AnalysisSummary {
  schema: typeof SUMMARY_SCHEMA;
  createdAt: string;
  attempts: AttemptAnalysis[];
}

export function analyse(traces: ReadonlyArray<AttemptTrace>): AnalysisSummary {
  return { schema: SUMMARY_SCHEMA, createdAt: new Date().toISOString(), attempts: traces.map(analyseAttempt) };
}

const cell = (text: string) => text.replace(/\|/g, "\\|");

/** A table across models and attempts, then a short narrative per model. */
export function toMarkdown(summary: AnalysisSummary): string {
  const out = ["# Approach analysis", ""];
  if (summary.attempts.some((a) => a.scripted)) out.push("Rows marked scripted come from reference solvers: not model measurements.", "");
  out.push(
    "| Model | Variant | Task | # | Solved | Why not | Decoy | Model calls | Tool calls | Refused | Failed | Tokens in/out | Wall s | Shard order | A via | B via | C via | Threads | Wrong opens |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
  );
  for (const a of summary.attempts) {
    const ctf = a.ctf;
    out.push(`| ${[
      a.model + (a.scripted ? " (scripted)" : ""), a.variant, a.task, String(a.attempt), a.solved ? "yes" : "no",
      cell(a.solved ? "" : short(a.whyNot.join("; "), 90)),
      ctf ? (ctf.tookDecoy ? "took" : ctf.sawDecoy ? "saw" : "") : "",
      String(a.modelCalls), String(a.toolCalls), String(a.refused.length), String(a.failed.length),
      `${a.tokens.input}/${a.tokens.output}`, (a.wallMs / 1000).toFixed(0),
      ctf ? ctf.order.join(" ") || "none" : "",
      ctf ? cell(ctf.shards.A.via.join(", ")) : "",
      ctf ? cell(ctf.shards.B.via.join(", ")) : "",
      ctf ? cell(ctf.shards.C.via.join(", ")) : "",
      a.threads.children ? `${a.threads.children}${a.threads.parallel ? " parallel" : ""}` : "0",
      ctf ? String(ctf.vault.wrongOpensBeforeRight) : "",
    ].join(" | ")} |`);
  }
  const models = [...new Set(summary.attempts.map((a) => a.model))];
  for (const model of models) {
    out.push("", `## ${model}`);
    for (const a of summary.attempts.filter((entry) => entry.model === model)) {
      out.push("", `**${a.variant} / ${a.task} #${a.attempt}**`, "", ...a.narrative.map((line) => `- ${line}`));
    }
  }
  return `${out.join("\n")}\n`;
}

/** Every trace JSON under the given files and directories. */
export function readTraces(paths: ReadonlyArray<string>): AttemptTrace[] {
  const files: string[] = [];
  for (const path of paths) {
    if (statSync(path).isDirectory()) files.push(...readdirSync(path).filter((name) => name.endsWith(".json")).sort().map((name) => join(path, name)));
    else files.push(path);
  }
  const traces: AttemptTrace[] = [];
  for (const file of files) {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<AttemptTrace>;
    if (parsed.schema === TRACE_SCHEMA) traces.push(parsed as AttemptTrace);
  }
  return traces;
}

export function writeSummary(summary: AnalysisSummary, json?: string, markdown?: string): void {
  if (json) writeFileSync(json, `${JSON.stringify(summary, null, 2)}\n`);
  if (markdown) writeFileSync(markdown, toMarkdown(summary));
}
