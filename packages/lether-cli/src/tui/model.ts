/**
 * The view model: pure functions from the folded event `View` to what the
 * screen shows. The interface keeps no state of the agent's own; everything
 * here is derived from events, so a remote stream would drive it the same way.
 */
import type { EventView, events, ThreadView, ToolEntry, TranscriptEntry, UsageTotals } from "lether";
import { argSummary, cacheShare, formatDuration, formatTokens, oneLine, percent } from "./format.js";

type Task = events.Task;

/** A finished line of the transcript: printed once (Ink's `<Static>`), never redrawn. */
export type DisplayItem =
  | { key: string; kind: "entry"; thread: string; entry: TranscriptEntry }
  | { key: string; kind: "note"; tone: "info" | "warn" | "error"; title?: string; text: string }
  | { key: string; kind: "turn"; summary: TurnSummary };

/** True when an entry will not change again. */
export function isSettled(entry: TranscriptEntry): boolean {
  switch (entry.kind) {
    case "assistant": return !entry.streaming;
    case "tool": return entry.status === "done" || entry.status === "failed" || entry.status === "denied" || entry.status === "aborted";
    default: return true;
  }
}

/** Assistant entries with no text (a response that only called tools) are not shown. */
export function isVisible(entry: TranscriptEntry): boolean {
  if (entry.kind === "assistant") return entry.streaming || !!entry.text.trim();
  // The tool's own line already shows the user's answer; other resolutions (timeout, cancelled, policy) are kept.
  if (entry.kind === "notice") return !/^Approval \S+: (allow|allow-always|deny) \(user\)$/.test(entry.text);
  return true;
}

/**
 * Entries after `after` (a seq) that can be printed for good: every one up to
 * the first that may still change, so the printed order is the transcript's.
 * With `flush` (the turn is over), all of them.
 */
export function advance(transcript: ReadonlyArray<TranscriptEntry>, after: number, flush = false): { ready: TranscriptEntry[]; pending: TranscriptEntry[]; last: number } {
  const ready: TranscriptEntry[] = [];
  const pending: TranscriptEntry[] = [];
  let last = after;
  let blocked = false;
  for (const entry of transcript) {
    if (entry.seq <= after) continue;
    if (!blocked && (flush || isSettled(entry))) {
      ready.push(entry);
      last = entry.seq;
    } else {
      blocked = true;
      pending.push(entry);
    }
  }
  return { ready, pending, last };
}

export type ToolTone = "pending" | "ok" | "failed" | "denied";

export function toolTone(entry: ToolEntry): ToolTone {
  switch (entry.status) {
    case "done": return "ok";
    case "failed": case "aborted": return "failed";
    case "denied": return "denied";
    default: return "pending";
  }
}

export const STATUS_WORD: Record<ToolEntry["status"], string> = {
  requested: "requested", waiting: "waiting for approval", running: "running", done: "ok", failed: "failed", denied: "denied", aborted: "aborted",
};

/** The parts of a tool's one-line entry: name, argument summary, status, detail, duration. */
export function toolParts(entry: ToolEntry): { tool: string; args: string; status: string; detail?: string; duration?: string } {
  const detail = entry.status === "denied" ? entry.reason ?? entry.summary
    : entry.status === "failed" || entry.status === "aborted" ? entry.summary
    : entry.status === "done" ? entry.summary
    : entry.status === "waiting" ? entry.reason
    : undefined;
  const args = argSummary(entry.tool, entry.input);
  // Summaries often start by naming the tool again ("read src/a.ts:1-4", "agent: th_2 done").
  let cleanDetail = detail ? oneLine(detail) : undefined;
  for (const prefix of [`${entry.tool}: `, `${entry.tool} `]) {
    if (cleanDetail?.startsWith(prefix)) cleanDetail = cleanDetail.slice(prefix.length);
  }
  return {
    tool: entry.tool,
    args,
    status: STATUS_WORD[entry.status],
    // A summary that only repeats the tool and its argument says nothing.
    ...(cleanDetail && cleanDetail !== `${entry.tool} ${args}` && cleanDetail !== args ? { detail: cleanDetail } : {}),
    ...(entry.durationMs !== undefined ? { duration: formatDuration(entry.durationMs) } : {}),
  };
}

/** What the completion gate made of a turn. */
export interface TurnSummary {
  thread: string;
  complete: boolean;
  rounds: number;
  problems: string[];
  questions: string[];
  stopped?: string;
  /** Checks that passed during the turn: "test passed (E2)". */
  verified: string[];
  /** Checks that failed during the turn. */
  failedChecks: string[];
  failed?: string;
  aborted?: boolean;
}

export function turnSummary(view: EventView, thread: string, sinceSeq: number): TurnSummary | undefined {
  const target = view.threads[thread];
  const last = target?.lastTurn;
  if (!last) return undefined;
  const evidence = view.evidence.filter((item) => item.seq > sinceSeq);
  const label = (item: (typeof evidence)[number]): string => `${item.check}${item.scope && item.scope !== "." ? ` in ${item.scope}` : ""} (${item.id})`;
  return {
    thread,
    complete: last.complete,
    rounds: last.rounds,
    problems: last.problems,
    questions: last.questions,
    ...(last.stopped ? { stopped: last.stopped } : {}),
    verified: evidence.filter((item) => item.passed).map((item) => `${label(item)} passed`),
    failedChecks: evidence.filter((item) => !item.passed).map((item) => `${label(item)} failed, exit ${item.exit}`),
  };
}

/** One line for a turn summary's head. */
export function turnHeadline(summary: TurnSummary): string {
  if (summary.aborted) return "Interrupted.";
  if (summary.failed) return `Turn failed: ${summary.failed}`;
  const rounds = summary.rounds ? ` after ${summary.rounds} gate round${summary.rounds === 1 ? "" : "s"}` : "";
  if (summary.stopped) return `Stopped${rounds}: ${summary.stopped}`;
  if (summary.questions.length) return `Waiting on you${rounds}.`;
  return summary.complete ? `Done${rounds}.` : `Not complete${rounds}.`;
}

/** The thread ids under `id`, depth first, with their depth. */
export function descendants(view: EventView, id: string, depth = 1): Array<{ thread: ThreadView; depth: number }> {
  const out: Array<{ thread: ThreadView; depth: number }> = [];
  for (const child of view.threads[id]?.children ?? []) {
    const thread = view.threads[child];
    if (!thread) continue;
    out.push({ thread, depth });
    out.push(...descendants(view, child, depth + 1));
  }
  return out;
}

export function isActive(thread: ThreadView): boolean {
  return thread.turn === "running" || thread.status === "running" || thread.status === "waiting";
}

/** A one-line description of what a thread is doing now: its newest entry. */
export function lastActivity(thread: ThreadView): string {
  for (let i = thread.transcript.length - 1; i >= 0; i--) {
    const entry = thread.transcript[i]!;
    if (entry.kind === "tool") {
      const parts = toolParts(entry);
      return `${parts.tool} ${parts.args}${entry.status === "running" || entry.status === "waiting" ? ` (${parts.status})` : ""}`.trim();
    }
    if (entry.kind === "assistant" && entry.text.trim()) return oneLine(entry.text);
    if (entry.kind === "user") return `brief: ${oneLine(entry.text)}`;
  }
  return thread.goal ? `goal: ${oneLine(thread.goal)}` : "starting";
}

export function threadLabel(view: EventView, id: string): string {
  const thread = view.threads[id];
  if (!thread || id === view.rootThread) return id === view.rootThread ? "main" : id;
  return thread.name && thread.name !== id ? `${thread.name} (${id})` : id;
}

/** The thread roster: one row per thread, children indented under parents. */
export function threadRows(view: EventView): Array<{ id: string; depth: number; text: string; status: string }> {
  const rootId = view.rootThread ?? view.order[0];
  if (!rootId) return [];
  const rows: Array<{ id: string; depth: number; text: string; status: string }> = [];
  const describe = (thread: ThreadView, depth: number): void => {
    const status = thread.turn === "running" && thread.status !== "running" ? "running" : thread.status === "unknown" ? thread.turn : thread.status;
    const bits = [
      thread.id === rootId ? "main" : `${thread.name}${thread.kind !== "unknown" && thread.kind !== thread.name ? ` [${thread.kind}]` : ""}`,
      status,
      thread.model ?? "",
      `${formatTokens(thread.tokens)} tok`,
      thread.elapsedMs !== undefined ? formatDuration(thread.elapsedMs) : "",
      thread.worktree ? `worktree ${thread.worktree.name}: ${thread.worktree.state}${thread.worktree.files.length ? `, ${thread.worktree.files.length} files` : ""}` : "",
      thread.stopped ? `stopped: ${thread.stopped}` : "",
    ].filter(Boolean);
    rows.push({ id: thread.id, depth, text: bits.join(" · "), status });
  };
  const root = view.threads[rootId];
  if (root) describe(root, 0);
  for (const { thread, depth } of descendants(view, rootId)) describe(thread, depth);
  // Threads the stream named without a known parent.
  for (const id of view.order) if (!rows.some((row) => row.id === id) && view.threads[id]) describe(view.threads[id]!, 1);
  return rows;
}

/** Worktrees that hold work nobody integrated yet. */
export function pendingWorktrees(view: EventView): string[] {
  const open = view.order.map((id) => view.threads[id]).filter((thread): thread is ThreadView => !!thread?.worktree && thread.worktree.state === "open")
    .map((thread) => `${thread.worktree!.name} (${thread.worktree!.branch}) from ${thread.id}: open`);
  const kept = view.keptWorktrees.map((kept) => `${kept.name} (${kept.branch}) kept at ${kept.path}${kept.files.length ? `, ${kept.files.length} files` : ""}`);
  return [...open, ...kept];
}

export const TASK_MARK: Record<Task["status"], string> = {
  pending: "[ ]", in_progress: "[>]", blocked: "[!]", completed: "[x]", cancelled: "[-]",
};

/** One row per task, with what it still needs. */
export function taskRows(tasks: ReadonlyArray<Task>): Array<{ id: string; status: Task["status"]; text: string; needs: string }> {
  return tasks.map((task) => {
    const needs = task.status === "blocked"
      ? [task.reason ? `blocked: ${task.reason}` : "blocked", task.question ? `asks: ${task.question}` : ""].filter(Boolean).join("; ")
      : task.status === "completed" || task.status === "cancelled"
        ? task.status === "cancelled" && task.reason ? `cancelled: ${task.reason}` : task.evidence.length ? `evidence ${task.evidence.join(", ")}` : ""
        : [task.accept.length ? `needs ${task.accept.join("; ")}` : "", task.dependsOn.length ? `after ${task.dependsOn.join(", ")}` : ""].filter(Boolean).join("; ");
    return { id: task.id, status: task.status, text: `${TASK_MARK[task.status]} ${task.id} ${task.title}`, needs: oneLine(needs) };
  });
}

export function usageLine(usage: UsageTotals): string {
  return `${formatTokens(usage.tokensIn)} in · ${formatTokens(usage.tokensOut)} out · cache ${percent(cacheShare(usage))}`;
}

/** The text of `/cost`: per thread, then the total. */
export function costReport(view: EventView): string {
  const lines: string[] = [];
  const ids = [...new Set([...view.order, ...Object.keys(view.usage.byThread)])].filter((id) => view.usage.byThread[id]);
  for (const id of ids) lines.push(`${threadLabel(view, id)}: ${usageLine(view.usage.byThread[id]!)}`);
  const total = view.usage.total;
  lines.push(`total: ${usageLine(total)} (${formatTokens(total.cacheRead)} cache read, ${formatTokens(total.cacheCreation)} cache written)`);
  if (!ids.length) lines.unshift("No model calls yet.");
  return lines.join("\n");
}

/** Where the session is: the working directory, a branch the stream reported, the mode. */
export function locationParts(view: EventView): { cwd?: string; branch?: string; mode?: string } {
  const branch = [...view.external].reverse().find((change) => change.kind === "branch" && change.branch)?.branch;
  const cwd = view.location?.cwd ?? view.root;
  return { ...(cwd ? { cwd } : {}), ...(branch ? { branch } : {}), ...(view.mode ? { mode: view.mode } : {}) };
}

/** The tools running now on the root thread, and running child threads. */
export function runningNow(view: EventView): { tools: string[]; children: Array<{ thread: ThreadView; depth: number }> } {
  const rootId = view.rootThread;
  const root = rootId ? view.threads[rootId] : undefined;
  const tools = (root?.transcript ?? []).filter((entry): entry is ToolEntry & { seq: number } => entry.kind === "tool" && (entry.status === "running" || entry.status === "waiting"))
    .map((entry) => `${entry.tool} ${argSummary(entry.tool, entry.input)}`.trim());
  const children = rootId ? descendants(view, rootId).filter(({ thread }) => isActive(thread)) : [];
  return { tools, children };
}
