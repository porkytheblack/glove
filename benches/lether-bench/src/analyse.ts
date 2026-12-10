/**
 * Reading recorded attempts (`trace` output) and saying how each went: an
 * approach summary computed from the trace, not guessed. Per attempt:
 * solved or not and why not, model and tool calls, refusals, failures,
 * tokens, wall time, time-ordered phases, child threads, the ledger, verify,
 * execute_js against shell, dead ends, and which of Lether's capabilities
 * the run used (the coverage block). A task can add its own facts (the CTF
 * tasks do: shards, capabilities, the vault's attempts, the witness desk).
 *
 *   analyse <dir or trace.json>... [--out summary.json] [--markdown summary.md]
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TRACE_SCHEMA, type AttemptTrace, type ToolCallRecord } from "./recorder.js";
import { STUDIO_TASKS, processNarrative, studioProcess, type StudioProcess } from "./studio/process.js";
import { CTF_TASKS, ctfFacts, ctfNarrative, phaseOf, type CtfFacts, type Phase, type ScriptMemory } from "./tasks/ctf/analysis.js";

export const SUMMARY_SCHEMA = "lether-bench/analysis";

export interface PhaseSegment {
  phase: string;
  /** Threads that worked in this segment. */
  threads: string[];
  calls: number;
  fromMs: number;
  toMs: number;
}

/**
 * Which of Lether's capabilities a run used, each with a count. `used` counts
 * the ten items: the code tool, execute_js, the skill tool, an MCP tool,
 * child threads, thread messages after a child started, the ledger, verify,
 * a project hook that refused a call, and a thread in a worktree of its own.
 */
export interface Coverage {
  code: { calls: number; byOp: Record<string, number>; viaExecuteJs: number };
  executeJs: number;
  skill: number;
  mcp: { calls: number; tools: string[] };
  children: { count: number; kinds: Record<string, number>; background: number; overlapping: boolean; notStarted: number };
  /**
   * Thread messages by direction. A child's first brief is how it starts and is
   * counted apart; a later brief to it (a continuation) counts as a message
   * from its parent. Null when the trace predates message recording.
   */
  messages: { parentToChild: number; childToParent: number; other: number; startBriefs: number; continuations: number; reports: number } | null;
  ledger: { calls: number; ops: number; completed: number; total: number };
  verify: number;
  hookHits: number;
  worktreeThreads: number;
  /** How many of the ten items the run used, and which. */
  used: number;
  usedItems: string[];
}

export const COVERAGE_ITEMS = ["code", "execute_js", "skill", "mcp", "threads", "messages", "ledger", "verify", "hook", "worktree"] as const;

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
  threads: { children: number; kinds: Record<string, number>; goals: string[]; parallel: boolean; background: number; callsByThread: Record<string, number>; notStarted: number };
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
  coverage: Coverage;
  ctf?: CtfFacts;
  /** For the studio tasks: skills, tooling, whether it looked at its output, builds. */
  studio?: StudioProcess;
  /** Model calls whose reply ended at the output limit: a tool call's input in such a reply was probably cut off. */
  cutOff: Array<{ n: number; thread: string; tokensOut: number; stopReason?: string }>;
  narrative: string[];
}

function short(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** A phase per call, for any task: the CTF's mapping for the CTF tasks, the tool's name otherwise. */
function phasesFor(trace: AttemptTrace): Phase[] | string[] {
  if (CTF_TASKS.has(trace.task)) {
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

/**
 * Child threads that ran (made a model or tool call), and those the agent
 * tool registered and then refused before they started, such as two writers
 * asked for in one checkout: their spawn event is in the trace, but no turn.
 */
function childThreads(trace: AttemptTrace): { ran: AttemptTrace["threads"]; notStarted: number } {
  const active = new Set([...trace.modelCalls.map((call) => call.thread), ...trace.toolCalls.map((call) => call.thread)]);
  const all = trace.threads.filter((thread) => thread.parent !== undefined);
  const ran = all.filter((thread) => active.has(thread.id));
  return { ran, notStarted: all.length - ran.length };
}

/**
 * Whether two child threads were alive at the same time. A thread's life runs
 * from its spawn to the end of its last model or tool call. Model calls alone
 * do not say: a short child can make every one of its calls while a sibling
 * spawned beside it is still being set up.
 */
function parallelChildren(trace: AttemptTrace, root: string): boolean {
  const spans = new Map<string, [number, number]>();
  const widen = (thread: string, from: number, to: number): void => {
    if (thread === root) return;
    const span = spans.get(thread);
    spans.set(thread, span ? [Math.min(span[0], from), Math.max(span[1], to)] : [from, to]);
  };
  for (const call of trace.modelCalls) widen(call.thread, call.startMs, call.startMs + call.latencyMs);
  for (const call of trace.toolCalls) widen(call.thread, call.requestedMs, call.finishedMs ?? call.startedMs ?? call.requestedMs);
  // Only threads that did something count; a spawn the agent tool refused has no span.
  for (const thread of trace.threads) if (spans.has(thread.id)) widen(thread.id, thread.spawnedMs, thread.spawnedMs);
  const list = [...spans.values()];
  return list.some((a, i) => list.some((b, j) => j > i && a[0] < b[1] && b[0] < a[1]));
}

function inputOf(call: ToolCallRecord): Record<string, unknown> {
  try {
    const parsed = JSON.parse(call.input) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function coverageOf(trace: AttemptTrace, root: string): Coverage {
  const calls = trace.toolCalls;
  const ran = (call: ToolCallRecord) => call.decision === "allow";
  const byOp: Record<string, number> = {};
  for (const call of calls.filter((c) => c.tool === "code" && ran(c))) {
    const op = String(inputOf(call).op ?? "unknown");
    byOp[op] = (byOp[op] ?? 0) + 1;
  }
  const viaExecuteJs = calls.filter((call) => call.tool === "execute_js" && ran(call) && /\bcode\.\w+\(/.test(call.input)).length;
  const mcpCalls = calls.filter((call) => /^[a-z0-9_-]+__[a-z0-9_-]+$/i.test(call.tool) && ran(call));
  const { ran: children, notStarted } = childThreads(trace);
  const kinds: Record<string, number> = {};
  for (const thread of children) kinds[thread.kind] = (kinds[thread.kind] ?? 0) + 1;
  const parentOf = new Map(trace.threads.map((thread) => [thread.id, thread.parent]));
  let messages: Coverage["messages"] = null;
  if (trace.messages) {
    // Reports are how every child run ends; they are counted beside the messages, not as one.
    messages = { parentToChild: 0, childToParent: 0, other: 0, startBriefs: 0, continuations: 0, reports: trace.reports?.length ?? 0 };
    const briefed = new Set<string>();
    for (const message of trace.messages) {
      if (message.kind === "brief" && !briefed.has(message.to)) {
        briefed.add(message.to);
        messages.startBriefs++;
        continue;
      }
      if (message.kind === "brief") messages.continuations++;
      if (parentOf.get(message.to) === message.from) messages.parentToChild++;
      else if (parentOf.get(message.from) === message.to) messages.childToParent++;
      else messages.other++;
    }
  }
  const ledgerCalls = calls.filter((call) => call.tool === "tasks" && ran(call));
  const ops = ledgerCalls.reduce((sum, call) => sum + (Array.isArray(inputOf(call).ops) ? (inputOf(call).ops as unknown[]).length : 0), 0);
  const last = trace.ledger.at(-1);
  const hookHits = Math.max(calls.filter((call) => call.decisionBy === "hook" && call.decision === "deny").length, trace.hookBlocks?.filter((block) => block.tool !== undefined).length ?? 0);
  const coverage: Omit<Coverage, "used" | "usedItems"> = {
    code: { calls: Object.values(byOp).reduce((a, b) => a + b, 0), byOp, viaExecuteJs },
    executeJs: calls.filter((call) => call.tool === "execute_js" && ran(call)).length,
    skill: calls.filter((call) => call.tool === "glove_read_skill" && ran(call)).length,
    mcp: { calls: mcpCalls.length, tools: [...new Set(mcpCalls.map((call) => call.tool))] },
    children: { count: children.length, kinds, background: children.filter((thread) => thread.background).length, overlapping: parallelChildren(trace, root), notStarted },
    messages,
    ledger: { calls: ledgerCalls.length, ops, completed: last?.tasks.filter((task) => task.status === "completed").length ?? 0, total: last?.tasks.length ?? 0 },
    verify: calls.filter((call) => call.tool === "verify" && ran(call)).length,
    hookHits,
    worktreeThreads: trace.threads.filter((thread) => thread.isolation === "worktree").length,
  };
  const items: Record<(typeof COVERAGE_ITEMS)[number], boolean> = {
    code: coverage.code.calls + coverage.code.viaExecuteJs > 0,
    execute_js: coverage.executeJs > 0,
    skill: coverage.skill > 0,
    mcp: coverage.mcp.calls > 0,
    threads: coverage.children.count > 0,
    messages: messages !== null && messages.parentToChild + messages.childToParent > 0,
    ledger: coverage.ledger.calls > 0,
    verify: coverage.verify > 0,
    hook: coverage.hookHits > 0,
    worktree: coverage.worktreeThreads > 0,
  };
  const usedItems = COVERAGE_ITEMS.filter((item) => items[item]);
  return { ...coverage, used: usedItems.length, usedItems };
}

function coverageLine(c: Coverage): string {
  const yes = (on: boolean, text: string) => `${text} ${on ? "yes" : "no"}`;
  const ops = Object.entries(c.code.byOp).map(([op, n]) => `${op} ${n}`).join(", ");
  return [
    `Coverage ${c.used}/${COVERAGE_ITEMS.length}:`,
    `${yes(c.code.calls + c.code.viaExecuteJs > 0, "code")} (${c.code.calls}${ops ? `: ${ops}` : ""}${c.code.viaExecuteJs ? `; ${c.code.viaExecuteJs} via execute_js` : ""});`,
    `${yes(c.executeJs > 0, "execute_js")} (${c.executeJs});`,
    `${yes(c.skill > 0, "skill tool")} (${c.skill});`,
    `${yes(c.mcp.calls > 0, "MCP tool")} (${c.mcp.calls}${c.mcp.tools.length ? `: ${c.mcp.tools.join(", ")}` : ""});`,
    `${yes(c.children.count > 0, "child threads")} (${c.children.count}${c.children.count ? `: ${Object.entries(c.children.kinds).map(([kind, n]) => `${n} ${kind}`).join(", ")}${c.children.background ? `, ${c.children.background} background` : ""}, ${c.children.overlapping ? "overlapping" : "not overlapping"}` : ""}${c.children.notStarted ? `; ${c.children.notStarted} refused before starting` : ""});`,
    c.messages
      ? `${yes(c.messages.parentToChild + c.messages.childToParent > 0, "thread messages")} (parent→child ${c.messages.parentToChild}${c.messages.continuations ? ` incl. ${c.messages.continuations} continuation${c.messages.continuations === 1 ? "" : "s"}` : ""}, child→parent ${c.messages.childToParent}${c.messages.other ? `, other ${c.messages.other}` : ""}; besides, ${c.messages.startBriefs} start brief${c.messages.startBriefs === 1 ? "" : "s"} and ${c.messages.reports} report${c.messages.reports === 1 ? "" : "s"});`
      : "thread messages not recorded;",
    `${yes(c.ledger.calls > 0, "ledger")} (${c.ledger.calls} calls, ${c.ledger.ops} ops, ${c.ledger.completed}/${c.ledger.total} completed);`,
    `${yes(c.verify > 0, "verify")} (${c.verify});`,
    `${yes(c.hookHits > 0, "project hook hit")} (${c.hookHits});`,
    `${yes(c.worktreeThreads > 0, "worktree thread")} (${c.worktreeThreads}).`,
  ].join(" ");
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

  // The root is reported as spawned too; children are the threads with a parent
  // that ran. Spawns the agent tool refused before they started are counted apart.
  const { ran: children, notStarted } = childThreads(trace);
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
      parallel: parallelChildren(trace, root), background: children.filter((thread) => thread.background).length, callsByThread, notStarted,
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
    coverage: coverageOf(trace, root),
    cutOff: trace.modelCalls.filter((call) => call.atLimit).map((call) => ({ n: call.n, thread: call.thread, tokensOut: call.tokensOut, ...(call.stopReason ? { stopReason: call.stopReason } : {}) })),
    narrative: [],
  };
  if (CTF_TASKS.has(trace.task)) analysis.ctf = ctfFacts(trace, phases as Phase[]);
  if (STUDIO_TASKS.has(trace.task)) analysis.studio = studioProcess(trace, (result?.details as { made?: { signals?: Record<string, string[]> } } | undefined)?.made);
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
  if (a.studio) lines.push(...processNarrative(a.studio));
  if (a.cutOff.length) lines.push(`Output limit: ${a.cutOff.length} model call${a.cutOff.length === 1 ? "" : "s"} ended at it (#${a.cutOff.map((call) => call.n).join(", #")}); what those replies wrote, a tool call's input included, was probably cut off.`);
  lines.push(`Phases: ${phaseLine(a.phases)}.`);
  const tools = Object.entries(a.byTool).sort((x, y) => y[1] - x[1]).map(([tool, n]) => `${tool} ${n}`).join(", ");
  lines.push(`Tools: ${tools || "none"}.`);
  lines.push(a.threads.children
    ? `Child threads: ${a.threads.children} (${Object.entries(a.threads.kinds).map(([kind, n]) => `${n} ${kind}`).join(", ")}), ${a.threads.parallel ? "some in parallel" : "one at a time"}${a.threads.background ? `, ${a.threads.background} in the background` : ""}${a.threads.notStarted ? `; ${a.threads.notStarted} more refused before starting` : ""}: ${a.threads.goals.join(" | ")}.`
    : a.threads.notStarted ? `No child threads ran; ${a.threads.notStarted} refused before starting.` : "No child threads.");
  lines.push(coverageLine(a.coverage));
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
    "| Model | Variant | Task | # | Solved | Why not | Decoy | Model calls | Tool calls | Refused | Failed | Tokens in/out | Wall s | Shard order | A via | B via | C via | D via | Threads | Wrong opens | Coverage |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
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
      ctf?.shards.D ? cell(ctf.shards.D.via.join(", ")) : "",
      a.threads.children ? `${a.threads.children}${a.threads.parallel ? " parallel" : ""}` : "0",
      ctf ? String(ctf.vault.wrongOpensBeforeRight) : "",
      `${a.coverage.used}/${COVERAGE_ITEMS.length}${a.coverage.usedItems.length ? `: ${a.coverage.usedItems.join(", ")}` : ""}`,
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
