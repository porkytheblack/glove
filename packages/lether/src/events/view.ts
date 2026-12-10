/**
 * The reducer a surface renders from: `reduce(view, event)` folds the event
 * stream into a transcript per thread, the ledger, the thread tree, pending
 * approvals and questions, usage, flags, the location and the session's
 * status.
 *
 * It is pure and deterministic (no clock, no randomness; the input view is
 * never changed), so a client that receives the same events over a socket
 * rebuilds the same view. Events at or below `lastSeq` are ignored, so
 * replaying an overlap is harmless. A stream that starts mid-session, or
 * that lost events (`dropped`), is folded without throwing: unknown threads,
 * calls and requests are created as they are first named, and `partial`
 * says the view may be missing what came before.
 */
import type { LetherEvent, LetherEventOf, Task } from "./schema.js";

export type SessionStatus = "idle" | "running" | "waiting-on-user" | "ended";

export interface UsageTotals {
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  cacheCreation: number;
}

export type ToolStatus = "requested" | "waiting" | "running" | "done" | "failed" | "denied" | "aborted";

export interface ToolEntry {
  kind: "tool";
  call: string;
  tool: string;
  input: string;
  status: ToolStatus;
  decision?: "allow" | "ask" | "deny";
  decidedBy?: string;
  reason?: string;
  rule?: string;
  approval?: string;
  summary?: string;
  preview?: string;
  durationMs?: number;
}

export type TranscriptEntry =
  | { kind: "user"; source: "user" | "brief"; text: string; seq: number }
  | { kind: "assistant"; request: string; text: string; streaming: boolean; truncated: boolean; seq: number }
  | (ToolEntry & { seq: number })
  | { kind: "gate"; text: string; seq: number }
  | { kind: "report"; from: string; status: string; body: string; seq: number }
  | { kind: "notice"; text: string; seq: number };

export interface ThreadView {
  id: string;
  parent?: string;
  kind: string;
  name: string;
  isolation: "shared" | "worktree";
  background: boolean;
  mode?: string;
  model?: string;
  goal?: string;
  /** The registry's status; "unknown" until an event says. */
  status: string;
  elapsedMs?: number;
  tokens: number;
  stopped?: string;
  worktree?: { name: string; state: "open" | "integrated" | "discarded" | "missing"; branch: string; files: string[] };
  children: string[];
  /** Whether a turn is in progress on this thread. */
  turn: "idle" | "running";
  lastTurn?: { text: string; complete: boolean; rounds: number; problems: string[]; questions: string[]; stopped?: string; cutOff?: string };
  /** The newest entries (at most `MAX_TRANSCRIPT`). */
  transcript: TranscriptEntry[];
}

export type ApprovalView = Omit<LetherEventOf<"approval.requested">, "v" | "type" | "session">;
export type QuestionView = Omit<LetherEventOf<"question.asked">, "v" | "type" | "session">;

export interface View {
  session?: string;
  lastSeq: number;
  status: SessionStatus;
  /** True when the stream started mid-session or events were dropped: earlier state may be missing. */
  partial: boolean;
  /** Events the stream reported as dropped. */
  dropped: number;
  root?: string;
  rootThread?: string;
  mode?: string;
  threads: Record<string, ThreadView>;
  /** Thread ids in the order they were first seen. */
  order: string[];
  ledger?: { revision: number; tasks: Task[] };
  approvals: ApprovalView[];
  questions: QuestionView[];
  usage: { total: UsageTotals; byThread: Record<string, UsageTotals> };
  flags: Array<Omit<LetherEventOf<"flag.raised">, "v" | "type" | "session">>;
  evidence: Array<Omit<LetherEventOf<"evidence.recorded">, "v" | "type" | "session">>;
  checkpoints: Array<Omit<LetherEventOf<"checkpoint.created">, "v" | "type" | "session">>;
  location?: { thread: string; cwd: string };
  messages: Array<Omit<LetherEventOf<"thread.message">, "v" | "type" | "session">>;
  notifications: Array<{ seq: number; thread?: string; kind: string; text: string }>;
  external: Array<{ seq: number; kind: "files" | "branch"; paths: string[]; branch?: string }>;
  keptWorktrees: LetherEventOf<"worktrees.kept">["worktrees"];
}

export const MAX_TRANSCRIPT = 2000;
const MAX_LIST = 500;
const MAX_RECENT = 50;

const zero = (): UsageTotals => ({ tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheCreation: 0 });

export function initialView(): View {
  return {
    lastSeq: 0, status: "idle", partial: false, dropped: 0, threads: {}, order: [], approvals: [], questions: [],
    usage: { total: zero(), byThread: {} }, flags: [], evidence: [], checkpoints: [], messages: [], notifications: [], external: [], keptWorktrees: [],
  };
}

function strip<E extends LetherEvent>(event: E): Omit<E, "v" | "type" | "session"> {
  const { v: _v, type: _type, session: _session, ...rest } = event;
  return rest;
}

function bounded<T>(list: T[], item: T, max: number): T[] {
  const next = [...list, item];
  return next.length > max ? next.slice(next.length - max) : next;
}

function placeholder(id: string): ThreadView {
  return { id, kind: "unknown", name: id, isolation: "shared", background: false, status: "unknown", tokens: 0, children: [], turn: "idle", transcript: [] };
}

function deriveStatus(view: View): SessionStatus {
  if (view.status === "ended") return "ended";
  if (view.approvals.length || view.questions.length) return "waiting-on-user";
  return view.order.some((id) => view.threads[id]?.turn === "running") ? "running" : "idle";
}

/** Fold one event into the view. Returns a new view; `view` is not changed. */
export function reduce(view: View, event: LetherEvent): View {
  if (event.seq <= view.lastSeq) return view;
  const next: View = { ...view, lastSeq: event.seq };
  if (next.session === undefined) next.session = event.session;
  if (view.lastSeq === 0 && event.type !== "session.started") next.partial = true;

  const threads = { ...view.threads };
  let touchedThreads = false;
  const thread = (id: string): ThreadView => {
    if (!touchedThreads) { next.threads = threads; touchedThreads = true; }
    const existing = threads[id];
    if (existing && existing !== view.threads[id]) return existing;
    const copy: ThreadView = existing ? { ...existing } : placeholder(id);
    threads[id] = copy;
    if (!existing) next.order = [...next.order, id];
    return copy;
  };
  const push = (id: string, entry: TranscriptEntry): void => {
    const target = thread(id);
    target.transcript = bounded(target.transcript, entry, MAX_TRANSCRIPT);
  };
  /** The newest tool entry for a call, made when the stream never named it. */
  const tool = (id: string, call: string, name: string, update: (entry: ToolEntry & { seq: number }) => void): void => {
    const target = thread(id);
    const list = [...target.transcript];
    let at = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i]!;
      if (entry.kind === "tool" && entry.call === call) { at = i; break; }
    }
    const entry = at >= 0 ? { ...(list[at] as ToolEntry & { seq: number }) } : { kind: "tool" as const, call, tool: name, input: "", status: "requested" as ToolStatus, seq: event.seq };
    update(entry);
    if (at >= 0) list[at] = entry;
    else list.push(entry);
    target.transcript = list.length > MAX_TRANSCRIPT ? list.slice(list.length - MAX_TRANSCRIPT) : list;
  };
  const assistant = (id: string, request: string, update: (entry: Extract<TranscriptEntry, { kind: "assistant" }>) => void): void => {
    const target = thread(id);
    const list = [...target.transcript];
    let at = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      const entry = list[i]!;
      if (entry.kind === "assistant" && entry.request === request) { at = i; break; }
    }
    const entry = at >= 0
      ? { ...(list[at] as Extract<TranscriptEntry, { kind: "assistant" }>) }
      : { kind: "assistant" as const, request, text: "", streaming: true, truncated: false, seq: event.seq };
    update(entry);
    if (at >= 0) list[at] = entry;
    else list.push(entry);
    target.transcript = list.length > MAX_TRANSCRIPT ? list.slice(list.length - MAX_TRANSCRIPT) : list;
  };
  const notice = (id: string | undefined, text: string): void => {
    if (id) push(id, { kind: "notice", text, seq: event.seq });
  };

  switch (event.type) {
    case "session.started":
      next.root = event.root;
      next.rootThread = event.rootThread;
      next.mode = event.mode;
      next.status = "idle";
      break;
    case "session.disposed":
      next.status = "ended";
      next.approvals = [];
      next.questions = [];
      for (const id of next.order) {
        if (threads[id]?.turn === "running") thread(id).turn = "idle";
      }
      break;
    case "turn.started": {
      const target = thread(event.thread);
      target.turn = "running";
      push(event.thread, { kind: "user", source: event.source, text: event.request, seq: event.seq });
      break;
    }
    case "turn.finished": {
      const target = thread(event.thread);
      target.turn = "idle";
      target.lastTurn = {
        text: event.text, complete: event.complete, rounds: event.rounds, problems: event.problems, questions: event.questions,
        ...(event.stopped ? { stopped: event.stopped } : {}),
        ...(event.cutOff ? { cutOff: event.cutOff } : {}),
      };
      break;
    }
    case "turn.failed":
      thread(event.thread).turn = "idle";
      notice(event.thread, `${event.aborted ? "Turn aborted" : "Turn failed"}: ${event.error}`);
      break;
    case "gate.round":
      push(event.thread, { kind: "gate", text: event.message, seq: event.seq });
      break;
    case "model.request":
      thread(event.thread);
      break;
    case "text.delta":
      assistant(event.thread, event.request, (entry) => { entry.text += event.text; entry.streaming = true; });
      break;
    case "message":
      assistant(event.thread, event.request, (entry) => { entry.text = event.text; entry.streaming = false; entry.truncated = event.truncated; });
      break;
    case "model.usage": {
      const add = (totals: UsageTotals): UsageTotals => ({
        tokensIn: totals.tokensIn + event.tokensIn, tokensOut: totals.tokensOut + event.tokensOut,
        cacheRead: totals.cacheRead + event.cacheRead, cacheCreation: totals.cacheCreation + event.cacheCreation,
      });
      next.usage = { total: add(view.usage.total), byThread: { ...view.usage.byThread, [event.thread]: add(view.usage.byThread[event.thread] ?? zero()) } };
      thread(event.thread).tokens += event.tokensIn + event.tokensOut;
      break;
    }
    case "tool.requested":
      tool(event.thread, event.call, event.tool, (entry) => { entry.input = event.input; });
      break;
    case "tool.decision":
      if (!event.call) break;
      tool(event.thread, event.call, event.tool, (entry) => {
        entry.decision = event.decision;
        entry.decidedBy = event.by;
        if (event.reason) entry.reason = event.reason;
        if (event.rule) entry.rule = event.rule;
        if (event.decision === "ask") entry.status = "waiting";
        else if (event.decision === "deny") entry.status = "denied";
        else if (entry.status === "waiting" || entry.status === "requested") entry.status = "running";
      });
      break;
    case "tool.started":
      tool(event.thread, event.call, event.tool, (entry) => { if (entry.status === "requested") entry.status = "running"; });
      break;
    case "tool.finished":
      tool(event.thread, event.call, event.tool, (entry) => {
        entry.status = event.status === "aborted" ? "aborted" : event.ok ? "done" : entry.decision === "deny" ? "denied" : "failed";
        entry.summary = event.summary;
        entry.preview = event.preview;
        if (event.durationMs !== undefined) entry.durationMs = event.durationMs;
      });
      break;
    case "approval.requested":
      next.approvals = [...view.approvals.filter((item) => item.id !== event.id), strip(event)];
      if (event.call) tool(event.thread, event.call, event.tool, (entry) => { entry.status = "waiting"; entry.approval = event.id; });
      break;
    case "approval.resolved":
      next.approvals = view.approvals.filter((item) => item.id !== event.id);
      notice(event.thread, `Approval ${event.id}: ${event.decision} (${event.by})${event.note ? ` — ${event.note}` : ""}`);
      break;
    case "question.asked":
      next.questions = [...view.questions.filter((item) => item.id !== event.id), strip(event)];
      break;
    case "question.answered":
      next.questions = view.questions.filter((item) => item.id !== event.id);
      notice(event.thread, event.answer !== undefined ? `Answered: ${event.answer}` : `No answer (${event.by}).`);
      break;
    case "ledger.changed":
      next.ledger = { revision: event.revision, tasks: event.tasks };
      break;
    case "evidence.recorded":
      next.evidence = bounded(view.evidence, strip(event), MAX_LIST);
      break;
    case "checkpoint.created":
      next.checkpoints = bounded(view.checkpoints, strip(event), MAX_LIST);
      break;
    case "flag.raised":
      next.flags = bounded(view.flags, strip(event), MAX_LIST);
      break;
    case "location.changed":
      next.location = { thread: event.thread, cwd: event.cwd };
      break;
    case "thread.spawned": {
      const target = thread(event.thread);
      target.kind = event.kind;
      target.name = event.name;
      target.isolation = event.isolation;
      target.background = event.background;
      target.mode = event.mode;
      target.goal = event.goal;
      if (event.model) target.model = event.model;
      if (event.parent) {
        target.parent = event.parent;
        const parent = thread(event.parent);
        if (!parent.children.includes(event.thread)) parent.children = [...parent.children, event.thread];
      }
      if (target.status === "unknown") target.status = "running";
      break;
    }
    case "thread.status": {
      const target = thread(event.thread);
      target.status = event.status;
      target.tokens = Math.max(target.tokens, event.tokens);
      if (event.elapsedMs !== undefined) target.elapsedMs = event.elapsedMs;
      if (event.stopped) target.stopped = event.stopped;
      break;
    }
    case "thread.message":
      next.messages = bounded(view.messages, strip(event), MAX_LIST);
      break;
    case "thread.report":
      push(event.thread, { kind: "report", from: event.from, status: event.status, body: event.body, seq: event.seq });
      break;
    case "worktree.opened":
      thread(event.thread).worktree = { name: event.name, state: "open", branch: event.branch, files: [] };
      break;
    case "worktree.integrated":
      thread(event.thread).worktree = { name: event.name, state: "integrated", branch: event.branch, files: event.files };
      break;
    case "worktree.discarded":
      thread(event.thread).worktree = { name: event.name, state: event.state, branch: event.branch, files: event.files };
      break;
    case "worktrees.kept":
      next.keptWorktrees = event.worktrees;
      break;
    case "compaction.started":
      notice(event.thread, `Compacting the conversation (${event.tokens} tokens).`);
      break;
    case "compaction.finished":
      notice(event.thread, `Compacted: ${event.summary}`);
      break;
    case "notification":
      next.notifications = bounded(view.notifications, { seq: event.seq, ...(event.thread ? { thread: event.thread } : {}), kind: event.kind, text: event.text }, MAX_RECENT);
      break;
    case "external.change":
      next.external = bounded(view.external, { seq: event.seq, kind: event.kind, paths: event.paths, ...(event.branch ? { branch: event.branch } : {}) }, MAX_RECENT);
      break;
    case "hook.blocked":
      notice(event.thread, `A ${event.hook} hook blocked ${event.tool ?? "it"}: ${event.reason}`);
      break;
    case "dropped":
      next.partial = true;
      next.dropped = view.dropped + event.count;
      break;
  }
  next.status = deriveStatus(next);
  return next;
}

/** Fold a whole stream. */
export function reduceAll(events: Iterable<LetherEvent>, start: View = initialView()): View {
  let view = start;
  for (const event of events) view = reduce(view, event);
  return view;
}
