/**
 * `eventsExtension`: the event stream of a Lether session, observed from the
 * outside through the extension interface only.
 *
 * Three sources feed it: a Glove subscriber on every thread (model requests,
 * streamed text, tool calls and results, usage, compaction, turn ends,
 * events joining a conversation), the session's hook bus (turns starting,
 * permission prompts, hook verdicts, notifications, the working directory),
 * and the session's own records, which are read again after every
 * observation (threads, messages, worktrees, the ledger, evidence,
 * checkpoints, flags). The table in `schema.ts` lists where each event
 * comes from. Nothing here waits on a consumer: a slow reader loses the
 * oldest events, never the agent's time.
 */
import type { SubscriberEventDataMap, ToolCall, Message } from "glove-core";
import type { Evidence } from "../evidence.js";
import type { LetherExtension, TurnResult } from "../extension.js";
import type { HookEvent, HookOutcome, HookPayload } from "../hooks.js";
import type { LedgerTask } from "../ledger.js";
import { describeAcceptance } from "../ledger.js";
import type { Checkpoint, Session } from "../session.js";
import type { LetherThread } from "../threads.js";
import type { ExternalChange } from "../workbench/watcher.js";
import { EventHub, type EventListener, type HubOptions, type StreamOptions } from "./hub.js";
import { BOUNDS, type LetherEvent, type LetherEventDraft, type LetherEventOf, type Task } from "./schema.js";
import { DeltaGuard, makeScrub, scrubList } from "./text.js";

export interface EventsOptions extends HubOptions {
  /** Report files changed outside Lether (`external.change`). Starts a file watcher on the checkout. Default true. */
  external?: boolean;
  /** Quiet time before a batch of outside changes is reported. Default 300 ms. */
  externalDebounceMs?: number;
  /** End every stream when the Lether is disposed. Default true. */
  closeOnDispose?: boolean;
}

/** The events the interaction broker publishes through `emit`. */
export type InteractionDraft = Extract<LetherEventDraft, { type: "approval.requested" | "approval.resolved" | "question.asked" | "question.answered" }>;

/** Where the interaction broker sends its events. `eventsExtension` returns one. */
export interface InteractionEventSink {
  emit(draft: InteractionDraft): LetherEvent | undefined;
  /** The text bound and redaction the stream applies, so the broker's events carry the same. */
  scrub(text: unknown, max: number): string;
}

export interface EventsHandle extends InteractionEventSink {
  extension: LetherExtension;
  /** Called synchronously for every event, in `seq` order. A throw or rejection is caught and ignored. */
  on(listener: EventListener): () => void;
  /** The newest events (bounded), oldest first; a `dropped` marker leads when older ones fell out. */
  history(): LetherEvent[];
  /** Events from now on (or from history with `replay`), with drop-oldest back-pressure. */
  stream(options?: StreamOptions): AsyncIterable<LetherEvent>;
  /** End every stream and stop publishing. */
  close(): void;
  /** The `seq` of the newest event. */
  readonly lastSeq: number;
}

interface CallState {
  call: string;
  tool: string;
  asked: boolean;
  decided: boolean;
}

interface RequestState {
  thread: string;
  guard: DeltaGuard;
  messaged: boolean;
  /** Tool call ids this response asked for, published as tool.requested. */
  calls: Set<string>;
}

interface KnownThread {
  status: string;
  worktree?: string;
  files: string[];
}

const XML: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&apos;": "'" };
const unescapeXml = (text: string): string => text.replace(/&(?:lt|gt|amp|quot|apos);/g, (entity) => XML[entity]!);

const REPORT = /<thread-report id="([^"]+)"[^>]*?status="([^"]+)">\s?([\s\S]*?)(?=\s?<host-notes>|\s?<\/thread-report>|$)/g;

function agentText(messages: ReadonlyArray<Message> | undefined): { text: string; calls: ToolCall[] } {
  const agent = (messages ?? []).filter((message) => message.sender === "agent");
  return {
    text: agent.map((message) => message.text ?? "").filter(Boolean).join("\n"),
    calls: agent.flatMap((message) => message.tool_calls ?? []),
  };
}

function toTask(task: LedgerTask, scrub: (text: unknown, max: number) => string): Task {
  return {
    id: scrub(task.id, BOUNDS.id),
    title: scrub(task.title, BOUNDS.line),
    status: task.status,
    owner: scrub(task.owner, BOUNDS.id),
    dependsOn: scrubList(scrub, task.dependsOn, BOUNDS.id),
    accept: scrubList(scrub, task.accept.map(describeAcceptance)),
    evidence: scrubList(scrub, task.evidence, BOUNDS.id),
    ...(task.reason ? { reason: scrub(task.reason, BOUNDS.line) } : {}),
    ...(task.question ? { question: scrub(task.question, BOUNDS.line) } : {}),
  };
}

export function eventsExtension(options: EventsOptions = {}): EventsHandle {
  const hub = new EventHub(options);
  let session: Session | undefined;
  let scrubber = makeScrub();
  const scrub = (text: unknown, max: number) => scrubber(text, max);
  const idOf = (text: unknown) => scrub(text, BOUNDS.id);
  const cleanups: Array<() => void> = [];

  const current = new Map<string, CallState>();
  const requests = new Map<string, RequestState>();
  const lastRequest = new Map<string, string>();
  const toolSets = new Map<string, string>();
  const requested = new Set<string>();
  const turnOpen = new Map<string, number>();
  const stoppedBy = new Map<string, string>();

  const known = new Map<string, KnownThread>();
  let messageCursor = 0;
  const cursors = new WeakMap<object, number>();

  const publish = (draft: LetherEventDraft): LetherEvent | undefined => hub.publish(draft);

  // ── session records, read again after every observation ───────────────

  const statusOf = (thread: LetherThread): string =>
    thread.depth === 0 && thread.status === "running" && !turnOpen.has(thread.id) ? "waiting" : thread.status;

  const tokensOf = (thread: string): number => {
    const usage = session?.usageOf(thread);
    return usage ? usage.tokens_in + usage.tokens_out : 0;
  };

  const newOnly = <T>(list: ReadonlyArray<T>, each: (item: T) => void): void => {
    const from = cursors.get(list) ?? 0;
    for (let i = from; i < list.length; i++) each(list[i]!);
    cursors.set(list, list.length);
  };

  const sweep = (): void => {
    if (!session || hub.isClosed) return;
    const threads = session.threads.all();
    for (const thread of threads) {
      let entry = known.get(thread.id);
      if (!entry) {
        entry = { status: "", files: [] };
        known.set(thread.id, entry);
        publish({
          type: "thread.spawned", thread: idOf(thread.id), ...(thread.parent ? { parent: idOf(thread.parent) } : {}),
          kind: idOf(thread.agent), name: idOf(thread.name), isolation: thread.isolation ?? "shared",
          background: thread.background === true, detach: thread.detach === true, mode: thread.mode,
          ...(thread.overrides.model ? { model: idOf(thread.overrides.model) } : {}), goal: scrub(thread.goal, BOUNDS.line),
        });
      }
      const status = statusOf(thread);
      if (status !== entry.status) {
        entry.status = status;
        const startedAt = turnOpen.get(thread.id) ?? (thread.startedAt ? Date.parse(thread.startedAt) : undefined);
        const stopped = status === "running" ? undefined : stoppedBy.get(thread.id);
        publish({
          type: "thread.status", thread: idOf(thread.id), status: status as LetherEventOf<"thread.status">["status"],
          ...(startedAt !== undefined && Number.isFinite(startedAt) ? { elapsedMs: Math.max(0, Date.now() - startedAt) } : {}),
          tokens: tokensOf(thread.id), ...(stopped ? { stopped: scrub(stopped, BOUNDS.line) } : {}),
        });
      }
      const tree = thread.worktree;
      if (tree) {
        if (tree.changed?.length) entry.files = tree.changed.map((line) => line.slice(2));
        if (tree.state !== entry.worktree) {
          const previous = entry.worktree;
          entry.worktree = tree.state;
          const files = scrubList(scrub, entry.files);
          if (tree.state === "open") {
            publish({ type: "worktree.opened", thread: idOf(thread.id), name: idOf(tree.name), path: scrub(tree.path, BOUNDS.line), branch: idOf(tree.branch) });
          } else if (tree.state === "integrated") {
            publish({ type: "worktree.integrated", thread: idOf(thread.id), name: idOf(tree.name), branch: idOf(tree.branch), files });
          } else if (previous !== undefined || tree.state === "missing" || tree.state === "discarded") {
            publish({
              type: "worktree.discarded", thread: idOf(thread.id), name: idOf(tree.name), branch: idOf(tree.branch), state: tree.state,
              ...(tree.reason ? { reason: scrub(tree.reason, BOUNDS.line) } : {}), files,
            });
          }
        }
      }
    }
    const log = session.threads.log();
    for (; messageCursor < log.length; messageCursor++) {
      const message = log[messageCursor]!;
      publish({
        type: "thread.message", id: idOf(message.id), from: idOf(message.from), to: idOf(message.to), kind: message.kind,
        ...(message.re ? { re: idOf(message.re) } : {}), ...(message.expects ? { expects: message.expects } : {}),
        body: scrub(message.body, BOUNDS.text),
      });
    }
    const checkouts: Array<{ owner?: string; evidence: ReadonlyArray<Evidence>; checkpoints: ReadonlyArray<Checkpoint> }> = [
      { evidence: session.evidence.all(), checkpoints: session.checkpoints() },
    ];
    for (const thread of threads) {
      const view = session.checkoutOf(thread.id);
      if (view) checkouts.push({ owner: thread.id, evidence: view.evidence.all(), checkpoints: view.checkpoints() });
    }
    for (const checkout of checkouts) {
      newOnly(checkout.evidence, (record) => publish({
        type: "evidence.recorded", ...(checkout.owner ? { thread: idOf(checkout.owner) } : {}),
        id: idOf(record.id), check: scrub(record.check, BOUNDS.line), scope: scrub(record.scope, BOUNDS.line), exit: record.exit,
        passed: record.exit === 0, summary: scrub(record.summary, BOUNDS.line), durationMs: Math.max(0, Math.round(record.durationMs)), tree: idOf(record.tree),
      }));
      newOnly(checkout.checkpoints, (checkpoint) => publish({
        type: "checkpoint.created", thread: idOf(checkpoint.thread), id: idOf(checkpoint.id), tool: idOf(checkpoint.tool), commit: idOf(checkpoint.commit),
      }));
    }
    newOnly(session.flags(), (flag) => publish({
      type: "flag.raised", thread: idOf(flag.thread), kind: flag.kind, path: scrub(flag.path, BOUNDS.line), detail: scrub(flag.detail, BOUNDS.line), tool: idOf(flag.tool),
    }));
  };

  // ── tool calls ─────────────────────────────────────────────────────────

  const toolRequested = (thread: string, call: string | undefined, tool: string, input: unknown): void => {
    if (!call || requested.has(call)) return;
    requested.add(call);
    publish({ type: "tool.requested", thread: idOf(thread), call: idOf(call), tool: idOf(tool), input: scrub(input, BOUNDS.text) });
  };

  const decide = (thread: string, decision: "allow" | "ask" | "deny", by: LetherEventOf<"tool.decision">["by"], reason?: string, rule?: string, tool?: string): void => {
    const state = current.get(thread);
    if (state?.decided) return;
    if (state) {
      if (decision === "ask") {
        if (state.asked) return;
        state.asked = true;
      } else {
        state.decided = true;
      }
    }
    publish({
      type: "tool.decision", thread: idOf(thread), ...(state ? { call: idOf(state.call) } : {}), tool: idOf(state?.tool ?? tool ?? "unknown"),
      decision, by, ...(reason ? { reason: scrub(reason, BOUNDS.line) } : {}), ...(rule ? { rule: idOf(rule) } : {}),
    });
  };

  /** A refusal the gateway wrote, read back for its decision. */
  const refusal = (thread: string, text: string): void => {
    const reason = text.replace(/^Not run:\s*/, "");
    const by = /End your turn now/.test(reason) ? "budget" : /Nobody is present/.test(reason) ? "nobody" : /declined this call/.test(reason) ? "user" : /hook/i.test(reason) ? "hook" : "policy";
    const rule = /Denied by rule (.+?)\.(?:\s|$)/.exec(reason)?.[1];
    decide(thread, "deny", by, reason, rule);
  };

  const reports = (thread: string, text: string): void => {
    REPORT.lastIndex = 0;
    for (const match of text.matchAll(REPORT)) {
      publish({
        type: "thread.report", thread: idOf(thread), from: idOf(match[1]), status: idOf(match[2]),
        body: scrub(unescapeXml(match[3] ?? "").trim(), BOUNDS.text),
      });
    }
  };

  // ── model output ───────────────────────────────────────────────────────

  const requestState = (thread: string, request: string): RequestState => {
    let state = requests.get(request);
    if (!state) {
      state = { thread, guard: new DeltaGuard((text) => scrub(text, Number.MAX_SAFE_INTEGER)), messaged: false, calls: new Set() };
      requests.set(request, state);
    }
    return state;
  };

  const deltas = (thread: string, request: string, text: string): void => {
    for (let at = 0; at < text.length; at += BOUNDS.delta) {
      publish({ type: "text.delta", thread: idOf(thread), request: idOf(request), text: text.slice(at, at + BOUNDS.delta) });
    }
  };

  const finish = (thread: string, request: string, text: string, calls: ReadonlyArray<ToolCall>): void => {
    const state = requestState(thread, request);
    if (state.messaged) return;
    state.messaged = true;
    const rest = state.guard.flush();
    if (rest) deltas(thread, request, rest);
    const redacted = scrub(text, Number.MAX_SAFE_INTEGER);
    if (redacted.trim()) {
      publish({
        type: "message", thread: idOf(thread), request: idOf(request), text: redacted.slice(0, BOUNDS.message),
        truncated: redacted.length > BOUNDS.message, toolCalls: calls.length,
      });
    }
    for (const call of calls) toolRequested(thread, call.id, call.tool_name, call.input_args);
  };

  // ── the subscriber ─────────────────────────────────────────────────────

  const observe = (thread: string, type: keyof SubscriberEventDataMap, raw: unknown): void => {
    switch (type) {
      case "model_request": {
        const data = raw as SubscriberEventDataMap["model_request"];
        requestState(thread, data.request_id);
        lastRequest.set(thread, data.request_id);
        const tools = data.tools.map((tool) => tool.name);
        const signature = tools.join(",");
        const changed = toolSets.get(thread) !== signature;
        toolSets.set(thread, signature);
        publish({
          type: "model.request", thread: idOf(thread), request: idOf(data.request_id), model: idOf(data.model), purpose: data.purpose,
          ...(changed && data.purpose === "turn" ? { tools: scrubList(scrub, tools, BOUNDS.id) } : {}),
        });
        break;
      }
      case "text_delta": {
        const data = raw as SubscriberEventDataMap["text_delta"];
        const request = data.request_id ?? lastRequest.get(thread) ?? "unknown";
        const out = requestState(thread, request).guard.push(data.text);
        if (out) deltas(thread, request, out);
        break;
      }
      case "tool_use": {
        const data = raw as SubscriberEventDataMap["tool_use"];
        if (data.request_id) requestState(thread, data.request_id).calls.add(data.id);
        toolRequested(thread, data.id, data.name, data.input);
        break;
      }
      case "model_response":
      case "model_response_complete": {
        const data = raw as SubscriberEventDataMap["model_response"];
        finish(thread, data.request_id ?? lastRequest.get(thread) ?? "unknown", data.text ?? "", data.tool_calls ?? []);
        break;
      }
      case "model_request_end": {
        const data = raw as SubscriberEventDataMap["model_request_end"];
        if (data.status === "success") {
          const { text, calls } = agentText(data.messages);
          finish(thread, data.request_id, text, calls);
        } else {
          const state = requests.get(data.request_id);
          const rest = state?.guard.flush();
          if (rest) deltas(thread, data.request_id, rest);
        }
        requests.delete(data.request_id);
        break;
      }
      case "tool_use_start": {
        const data = raw as SubscriberEventDataMap["tool_use_start"];
        const call = data.id ?? `${thread}:${data.name}:${hub.lastSeq}`;
        toolRequested(thread, call, data.name, data.input);
        current.set(thread, { call, tool: data.name, asked: false, decided: false });
        publish({ type: "tool.started", thread: idOf(thread), call: idOf(call), tool: idOf(data.name), waitedMs: Math.max(0, Math.round(data.waited_ms)) });
        break;
      }
      case "tool_use_result": {
        const data = raw as SubscriberEventDataMap["tool_use_result"];
        const name = data.name ?? data.tool_name;
        const state = current.get(thread);
        const call = data.id ?? data.call_id ?? (state?.tool === name ? state.call : `${thread}:${name}:${hub.lastSeq}`);
        const result = data.result;
        const body = typeof result.data === "string" ? result.data : result.data === undefined || result.data === null ? "" : result.data;
        const message = result.message ?? "";
        const textOf = typeof body === "string" ? body : JSON.stringify(body) ?? "";
        if (result.status === "error" && /^Not run:/.test(message || textOf)) refusal(thread, message || textOf);
        if (name === "agent") reports(thread, textOf);
        const summary = (result.generateSummaryArgs as { summary?: unknown } | undefined)?.summary;
        const firstLine = (message || textOf).split("\n").find((line) => line.trim()) ?? "";
        publish({
          type: "tool.finished", thread: idOf(thread), call: idOf(call), tool: idOf(name), ok: result.status === "success", status: result.status,
          summary: scrub(typeof summary === "string" && summary ? summary : `${name} ${result.status === "success" ? "returned" : result.status === "aborted" ? "was aborted" : "failed"}: ${firstLine}`, BOUNDS.line),
          preview: scrub(result.status === "success" ? textOf : [message, textOf === message ? "" : textOf].filter(Boolean).join("\n"), BOUNDS.text),
          ...(typeof data.duration_ms === "number" ? { durationMs: Math.max(0, Math.round(data.duration_ms)) } : {}),
        });
        requested.delete(call);
        if (state?.call === call) current.delete(thread);
        break;
      }
      case "token_consumption": {
        const { consumption } = raw as SubscriberEventDataMap["token_consumption"];
        const request = lastRequest.get(thread);
        publish({
          type: "model.usage", thread: idOf(thread), ...(request ? { request: idOf(request) } : {}), purpose: "turn",
          tokensIn: consumption.tokens_in, tokensOut: consumption.tokens_out,
          cacheRead: consumption.cache_read_input_tokens ?? 0, cacheCreation: consumption.cache_creation_input_tokens ?? 0,
        });
        break;
      }
      case "compaction_start": {
        const data = raw as SubscriberEventDataMap["compaction_start"];
        publish({ type: "compaction.started", thread: idOf(thread), tokens: Math.max(0, Math.round(data.current_token_consumption)) });
        break;
      }
      case "compaction_end": {
        const data = raw as SubscriberEventDataMap["compaction_end"];
        publish({
          type: "model.usage", thread: idOf(thread), purpose: "compaction",
          tokensIn: data.consumption.tokens_in, tokensOut: data.consumption.tokens_out,
          cacheRead: data.consumption.cache_read_input_tokens ?? 0, cacheCreation: data.consumption.cache_creation_input_tokens ?? 0,
        });
        publish({
          type: "compaction.finished", thread: idOf(thread), summary: scrub(data.summary_message.text, BOUNDS.text),
          tokens: Math.max(0, Math.round(data.current_token_consumption)),
        });
        break;
      }
      case "turn_end": {
        const data = raw as SubscriberEventDataMap["turn_end"];
        if (data.status === "error" || data.status === "aborted") {
          turnOpen.delete(thread);
          publish({ type: "turn.failed", thread: idOf(thread), error: scrub(data.error ?? data.status, BOUNDS.line), aborted: data.status === "aborted" });
        }
        break;
      }
      case "event_received": {
        const data = raw as SubscriberEventDataMap["event_received"];
        if (data.disposition === "duplicate" || data.disposition === "dropped") break;
        if (data.source === "lether:gate") publish({ type: "gate.round", thread: idOf(thread), message: scrub(data.preview ?? "", BOUNDS.text) });
        else if (data.kind === "report" && data.source.startsWith("thread:")) reports(thread, data.preview ?? "");
        break;
      }
      default:
        break;
    }
  };

  // ── the hook bus ───────────────────────────────────────────────────────

  const text = (value: unknown, max: number = BOUNDS.line) => scrub(value, max);

  const onHook = (event: HookEvent, payload: HookPayload, outcome: HookOutcome): void => {
    const thread = typeof payload.thread === "string" ? payload.thread : undefined;
    const tool = typeof payload.tool === "string" ? payload.tool : undefined;
    const blocked = (reason: string | undefined) => publish({
      type: "hook.blocked", ...(thread ? { thread: idOf(thread) } : {}), hook: event, ...(tool ? { tool: idOf(tool) } : {}),
      reason: text(reason ?? `A ${event} hook denied it.`),
    });
    switch (event) {
      case "UserPromptSubmit":
        if (!thread) break;
        if (outcome.decision === "deny") { blocked(outcome.reason); break; }
        turnOpen.set(thread, Date.now());
        publish({ type: "turn.started", thread: idOf(thread), source: "user", request: text(payload.prompt, BOUNDS.text) });
        break;
      case "SubagentStart":
        if (!thread) break;
        turnOpen.set(thread, Date.now());
        stoppedBy.delete(thread);
        publish({
          type: "turn.started", thread: idOf(thread), source: "brief", request: text(payload.goal, BOUNDS.text),
          ...(typeof payload.parent === "string" ? { parent: idOf(payload.parent) } : {}),
        });
        break;
      case "PreToolUse":
        if (thread && outcome.decision === "deny") {
          blocked(outcome.reason);
          decide(thread, "deny", "hook", outcome.reason);
        }
        break;
      case "PermissionRequest":
        if (!thread) break;
        decide(thread, "ask", "policy", typeof payload.reason === "string" ? payload.reason : undefined, undefined, tool);
        if (outcome.decision === "deny") {
          blocked(outcome.reason);
          decide(thread, "deny", "hook", outcome.reason);
        } else if (outcome.decision === "allow") {
          decide(thread, "allow", "hook", outcome.reason);
        }
        break;
      case "PostToolUse":
      case "PostToolUseFailure":
        // The call ran, so the gateway allowed it; its reason is not visible from here.
        if (thread) decide(thread, "allow", "policy");
        if (outcome.decision === "deny") blocked(outcome.reason);
        break;
      case "TaskCompleted":
        if (outcome.decision === "deny") blocked(outcome.reason);
        break;
      case "CwdChanged":
        if (thread) publish({ type: "location.changed", thread: idOf(thread), cwd: text(payload.cwd) });
        break;
      case "Notification": {
        const kind = typeof payload.kind === "string" ? payload.kind : "notification";
        const body = kind === "approval" ? `${tool ?? "a tool"} waits for approval: ${String(payload.reason ?? "")}`
          : kind === "question" ? String(payload.question ?? "")
          : kind === "turn-finished" ? `turn finished: ${payload.complete ? "complete" : "incomplete"}, ${String(payload.rounds ?? 0)} gate round(s)${payload.stopped ? `, stopped: ${String(payload.stopped)}` : ""}${payload.cutOff ? `, reply cut off at the output limit: ${String(payload.cutOff)}` : ""}`
          : typeof payload.text === "string" ? payload.text : "";
        publish({ type: "notification", ...(thread ? { thread: idOf(thread) } : {}), kind: idOf(kind), text: text(body, BOUNDS.text) });
        if (kind === "worktrees-kept" && Array.isArray(payload.worktrees)) {
          publish({
            type: "worktrees.kept",
            worktrees: (payload.worktrees as Array<{ thread: string; name: string; path: string; branch: string; files?: string[] }>).slice(0, BOUNDS.list).map((kept) => ({
              thread: idOf(kept.thread), name: idOf(kept.name), path: text(kept.path), branch: idOf(kept.branch), files: scrubList(scrub, kept.files),
            })),
          });
        }
        break;
      }
      default:
        break;
    }
  };

  const extension: LetherExtension = {
    name: "events",
    setup(given) {
      session = given;
      hub.session = given.id;
      scrubber = makeScrub((value) => given.redact(value));
      const restored = given.ledger.revision > 0 || given.threads.all().length > 1 || given.checkpoints().length > 0;
      publish({
        type: "session.started", root: text(given.workbench.root), mode: given.policy.mode, rootThread: idOf(given.root.id), restored,
      });
      // Every outcome of every hook, after all handlers ran. The bus has no observer API, so its emit is wrapped on this instance.
      const hooks = given.hooks;
      const original = hooks.emit;
      const wrapped: typeof hooks.emit = async (event, payload, signal) => {
        const outcome = await original.call(hooks, event, payload, signal);
        try {
          sweep();
          onHook(event, { ...payload, event } as HookPayload, outcome);
          sweep();
        } catch {
          // Observing must never change what the hook decided.
        }
        return outcome;
      };
      hooks.emit = wrapped;
      cleanups.push(() => { if (hooks.emit === wrapped) hooks.emit = original; });
      cleanups.push(given.ledger.onChange(() => {
        try {
          sweep();
          publish({ type: "ledger.changed", revision: given.ledger.revision, tasks: given.ledger.tasks.slice(0, BOUNDS.list).map((task) => toTask(task, scrub)) });
        } catch {
          // As above: a ledger change is never refused for a reader.
        }
      }));
      if (given.ledger.revision > 0) {
        publish({ type: "ledger.changed", revision: given.ledger.revision, tasks: given.ledger.tasks.slice(0, BOUNDS.list).map((task) => toTask(task, scrub)) });
      }
      if (options.external !== false) {
        try {
          cleanups.push(given.workbench.onExternalChange((change: ExternalChange) => {
            publish({
              type: "external.change", kind: change.kind, paths: scrubList(scrub, change.paths),
              ...(change.more ? { more: change.more } : {}), ...(change.branch ? { branch: idOf(change.branch) } : {}),
              ...(change.previous ? { previous: idOf(change.previous) } : {}),
            });
          }, { ...(options.externalDebounceMs !== undefined ? { debounceMs: options.externalDebounceMs } : {}) }));
        } catch {
          // The workbench is already disposed: there is nothing to watch.
        }
      }
      sweep();
    },
    mount(builder, thread) {
      builder.addSubscriber({
        modelRequests: true,
        record: async (type, data) => {
          try {
            sweep();
            observe(thread.id, type, data);
            sweep();
          } catch {
            // A subscriber that throws would fail the model call or the tool; observing never may.
          }
        },
      });
    },
    afterTurn(_session, thread, result: TurnResult) {
      try {
        sweep();
        turnOpen.delete(thread.id);
        if (result.stopped) stoppedBy.set(thread.id, result.stopped);
        publish({
          type: "turn.finished", thread: idOf(thread.id), text: text(result.text, BOUNDS.text), complete: result.complete, rounds: result.rounds,
          problems: scrubList(scrub, result.problems), questions: scrubList(scrub, result.questions ?? []),
          ...(result.stopped ? { stopped: text(result.stopped) } : {}),
          ...(result.cutOff ? { cutOff: text(result.cutOff) } : {}),
        });
      } catch {
        // Never fail a turn for a reader.
      }
    },
    dispose() {
      try {
        sweep();
        publish({ type: "session.disposed", keptWorktrees: (session?.threads.all() ?? []).filter((thread) => thread.worktree?.state === "open").length });
      } catch {
        // Disposing goes on regardless.
      }
      for (const cleanup of cleanups.splice(0)) {
        try { cleanup(); } catch { /* already gone */ }
      }
      if (options.closeOnDispose !== false) hub.close();
    },
  };

  return {
    extension,
    on: (listener) => hub.on(listener),
    history: () => hub.historyEvents(),
    stream: (streamOptions) => hub.stream(streamOptions),
    close: () => hub.close(),
    get lastSeq() { return hub.lastSeq; },
    scrub,
    emit(draft) {
      try {
        sweep();
        if (draft.type === "approval.requested") {
          decide(draft.thread, "ask", "policy", draft.reason, draft.rule, draft.tool);
          const state = current.get(draft.thread);
          return publish(state && !draft.call ? { ...draft, call: idOf(state.call) } : draft);
        }
        const event = publish(draft);
        if (draft.type === "approval.resolved") {
          const by = draft.by === "user" ? "user" : draft.by === "policy" ? "policy" : draft.by;
          decide(draft.thread, draft.decision === "deny" ? "deny" : "allow", by, draft.note ?? (draft.decision === "deny" ? "declined" : "approved"));
        }
        return event;
      } catch {
        return undefined;
      }
    },
  };
}
