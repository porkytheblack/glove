/**
 * Recording one attempt at a task, for reading and analysing afterwards.
 *
 * Two sources, joined by tool call id:
 * - a wrapper around the model: every request, on which thread (read from
 *   the system prompt the request was sent with), its latency, tokens and
 *   cache figures, the text it wrote and the tool calls it asked for;
 * - Lether's own event stream (`eventsExtension`), observed from outside
 *   through the extension interface: every tool call with its input, the
 *   gateway's decision, its result and duration, on the thread it ran on,
 *   child threads included; threads started, the messages they sent each
 *   other, the reports that reached a parent, hooks that refused a call,
 *   the task ledger, check evidence and weakened-check flags.
 */
import type { ModelAdapter, ModelSource } from "glove-core";
import { eventsExtension, type LetherEvent, type LetherExtension } from "lether";
import { runTask, type RunTaskOptions } from "./harness.js";
import type { TaskResult } from "./schema.js";
import type { BenchTask } from "./types.js";

export const TRACE_SCHEMA = "lether-bench/trace";
export const TRACE_SCHEMA_VERSION = 1;

/** Characters kept of a tool's input and of its result. */
export const TRACE_BOUNDS = { input: 2_000, result: 2_000, text: 2_000, message: 1_000 } as const;

export interface ModelCallRecord {
  /** 1-based, in the order requests were sent. */
  n: number;
  thread: string;
  /** Since the attempt started. */
  startMs: number;
  latencyMs: number;
  tokensIn: number;
  tokensOut: number;
  cacheRead: number;
  cacheCreation: number;
  /** What the model wrote, bounded. */
  text: string;
  toolCalls: Array<{ id: string; tool: string }>;
  error?: string;
  /** Why the model stopped, as the adapter reported it (`stop`, `length`, `tool_calls`, `max_tokens`, ...), when it did. */
  stopReason?: string;
  /**
   * The reply ended at the output limit (output tokens at or above it, or a
   * stop reason of `length`/`max_tokens`): what it wrote, a tool call's input
   * included, was probably cut off.
   */
  atLimit?: boolean;
}

export interface ToolCallRecord {
  id: string;
  thread: string;
  tool: string;
  /** The input as JSON, bounded. */
  input: string;
  requestedMs: number;
  startedMs?: number;
  finishedMs?: number;
  /** allow, deny, or ask (when nothing final was observed). */
  decision: "allow" | "ask" | "deny";
  decisionBy?: string;
  reason?: string;
  rule?: string;
  ok?: boolean;
  status?: "success" | "error" | "aborted";
  durationMs?: number;
  summary?: string;
  /** The result the model was given, bounded. */
  result?: string;
  /** The model call that asked for it. */
  modelCall?: number;
}

export interface ThreadRecord {
  id: string;
  parent?: string;
  kind: string;
  name: string;
  goal: string;
  background: boolean;
  isolation: string;
  spawnedMs: number;
}

export interface MessageRecord {
  atMs: number;
  id: string;
  from: string;
  to: string;
  /** brief (a start or a continuation), note, question, answer, report, cancel. */
  kind: string;
  re?: string;
  expects?: "reply";
  /** Bounded. */
  body: string;
}

export interface ReportRecord {
  atMs: number;
  /** The child the report is from. */
  from: string;
  /** The parent it reached. */
  to: string;
  status: string;
}

export interface HookBlockRecord {
  atMs: number;
  thread?: string;
  hook: string;
  tool?: string;
  reason: string;
}

/** A model request sent again after its transport failed. */
export interface RetryRecord {
  atMs: number;
  thread?: string;
  /** What Lether said: the reason and which attempt follows. */
  text: string;
}

export interface AttemptTrace {
  schema: typeof TRACE_SCHEMA;
  schemaVersion: typeof TRACE_SCHEMA_VERSION;
  task: string;
  variant: string;
  /** provider/model, or the scripted source's name. */
  model: string;
  attempt: number;
  scripted: boolean;
  /** Whether the fixture's `.claude/skills` was included (absent in traces recorded before it was a setting: on). */
  skills?: "on" | "off";
  /** The output limit per model call the adapter was given, when the run set one. */
  maxOutputTokens?: number;
  /** Whether the model was shown the images it read (absent in traces recorded before it was a setting: off). */
  vision?: boolean;
  startedAt: string;
  modelCalls: ModelCallRecord[];
  toolCalls: ToolCallRecord[];
  threads: ThreadRecord[];
  ledger: Array<{ atMs: number; revision: number; tasks: Array<{ id: string; title: string; status: string; owner: string }> }>;
  evidence: Array<{ atMs: number; thread?: string; check: string; passed: boolean; exit: number; summary: string }>;
  flags: Array<{ atMs: number; thread: string; kind: string; path: string; detail: string }>;
  /** Thread messages, briefs included (absent in traces recorded before they were). */
  messages?: MessageRecord[];
  /** Children's reports as they reached their parents. */
  reports?: ReportRecord[];
  /** Calls a hook refused. */
  hookBlocks?: HookBlockRecord[];
  /** Model requests sent again after a transport failure (absent in traces recorded before they were). */
  retries?: RetryRecord[];
  /** Events the stream dropped, if any (it keeps the newest under pressure). */
  droppedEvents: number;
  result?: TaskResult;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…(+${text.length - max})` : text;
}

function json(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}

export interface Recorder {
  /** The model, wrapped. Give this to the run. */
  model(source: ModelSource): ModelSource;
  /** The event observer. Give `[recorder.extension()]` to the run. */
  extension(): LetherExtension;
  /** The finished trace, with the run's result. */
  finish(result: TaskResult | undefined): AttemptTrace;
}

export function createRecorder(meta: { task: string; variant: string; model: string; attempt?: number; scripted?: boolean; skills?: "on" | "off"; maxOutputTokens?: number; vision?: boolean }): Recorder {
  const started = Date.now();
  const sinceStart = (at?: string) => (at ? Date.parse(at) : Date.now()) - started;
  const modelCalls: ModelCallRecord[] = [];
  const toolCalls = new Map<string, ToolCallRecord>();
  const order: string[] = [];
  const threads: ThreadRecord[] = [];
  const ledger: AttemptTrace["ledger"] = [];
  const evidence: AttemptTrace["evidence"] = [];
  const flags: AttemptTrace["flags"] = [];
  const messages: MessageRecord[] = [];
  const reports: ReportRecord[] = [];
  const hookBlocks: HookBlockRecord[] = [];
  const retries: RetryRecord[] = [];
  const callOwner = new Map<string, number>();
  let dropped = 0;
  let rootThread: string | undefined;

  const onEvent = (event: LetherEvent): void => {
    switch (event.type) {
      case "session.started":
        rootThread = event.rootThread;
        return;
      case "tool.requested": {
        if (toolCalls.has(event.call)) return;
        order.push(event.call);
        const owner = callOwner.get(event.call);
        toolCalls.set(event.call, {
          id: event.call, thread: event.thread, tool: event.tool, input: clip(event.input, TRACE_BOUNDS.input),
          requestedMs: sinceStart(event.at), decision: "ask", ...(owner !== undefined ? { modelCall: owner } : {}),
        });
        return;
      }
      case "tool.decision": {
        const call = event.call ? toolCalls.get(event.call) : undefined;
        if (!call) return;
        if (event.decision !== "ask" || call.decision === "ask") {
          call.decision = event.decision;
          call.decisionBy = event.by;
          if (event.reason) call.reason = event.reason;
          if (event.rule) call.rule = event.rule;
        }
        return;
      }
      case "tool.started": {
        const call = toolCalls.get(event.call);
        if (call) call.startedMs = sinceStart(event.at);
        return;
      }
      case "tool.finished": {
        const call = toolCalls.get(event.call);
        if (!call) return;
        call.finishedMs = sinceStart(event.at);
        call.ok = event.ok;
        call.status = event.status;
        call.summary = event.summary;
        call.result = clip(event.preview, TRACE_BOUNDS.result);
        if (event.durationMs !== undefined) call.durationMs = event.durationMs;
        // A call that ran was allowed, whether or not the allow itself was observed.
        if (call.decision === "ask" && !/^Not run:/.test(event.preview)) call.decision = "allow";
        if (call.decision === "ask" && /^Not run:/.test(event.preview)) call.decision = "deny";
        return;
      }
      case "thread.spawned":
        threads.push({
          id: event.thread, ...(event.parent ? { parent: event.parent } : {}), kind: event.kind, name: event.name, goal: event.goal,
          background: event.background, isolation: event.isolation, spawnedMs: sinceStart(event.at),
        });
        return;
      case "ledger.changed":
        ledger.push({ atMs: sinceStart(event.at), revision: event.revision, tasks: event.tasks.map((task) => ({ id: task.id, title: task.title, status: task.status, owner: task.owner })) });
        return;
      case "evidence.recorded":
        evidence.push({ atMs: sinceStart(event.at), ...(event.thread ? { thread: event.thread } : {}), check: event.check, passed: event.passed, exit: event.exit, summary: event.summary });
        return;
      case "flag.raised":
        flags.push({ atMs: sinceStart(event.at), thread: event.thread, kind: event.kind, path: event.path, detail: event.detail });
        return;
      case "thread.message":
        messages.push({
          atMs: sinceStart(event.at), id: event.id, from: event.from, to: event.to, kind: event.kind,
          ...(event.re ? { re: event.re } : {}), ...(event.expects ? { expects: event.expects } : {}), body: clip(event.body, TRACE_BOUNDS.message),
        });
        return;
      case "thread.report":
        reports.push({ atMs: sinceStart(event.at), from: event.from, to: event.thread, status: event.status });
        return;
      case "hook.blocked":
        hookBlocks.push({ atMs: sinceStart(event.at), ...(event.thread ? { thread: event.thread } : {}), hook: event.hook, ...(event.tool ? { tool: event.tool } : {}), reason: event.reason });
        return;
      case "notification":
        if (event.kind === "model-retry") retries.push({ atMs: sinceStart(event.at), ...(event.thread ? { thread: event.thread } : {}), text: event.text });
        return;
      case "dropped":
        dropped += event.count;
        return;
      default:
        return;
    }
  };

  const wrap = (inner: ModelAdapter): ModelAdapter => {
    let system = "";
    return {
      name: inner.name,
      setSystemPrompt(prompt) {
        system = prompt;
        inner.setSystemPrompt(prompt);
      },
      async prompt(request, notify, signal) {
        // Read before the first await: the adapter may be shared by threads, and Glove sets the prompt in the same step.
        const thread = /You are thread (th_\d+)/.exec(system)?.[1] ?? "root";
        const record: ModelCallRecord = {
          n: modelCalls.length + 1, thread, startMs: Date.now() - started, latencyMs: 0,
          tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheCreation: 0, text: "", toolCalls: [],
        };
        modelCalls.push(record);
        const t0 = performance.now();
        try {
          // The stop reason reaches the run only through the adapter's notifications.
          const watch: typeof notify = async (event, data) => {
            const reason = (data as { stop_reason?: unknown } | undefined)?.stop_reason;
            if (typeof reason === "string") record.stopReason = reason;
            return notify(event, data);
          };
          const result = await inner.prompt(request, watch, signal);
          record.latencyMs = Math.round(performance.now() - t0);
          record.tokensIn = result.tokens_in;
          record.tokensOut = result.tokens_out;
          if ((meta.maxOutputTokens !== undefined && result.tokens_out >= meta.maxOutputTokens) || record.stopReason === "length" || record.stopReason === "max_tokens") record.atLimit = true;
          record.cacheRead = result.cache_read_input_tokens ?? 0;
          record.cacheCreation = result.cache_creation_input_tokens ?? 0;
          record.text = clip(result.messages.map((message) => message.text ?? "").filter(Boolean).join("\n"), TRACE_BOUNDS.text);
          for (const message of result.messages) {
            for (const call of message.tool_calls ?? []) {
              const id = call.id ?? "";
              record.toolCalls.push({ id, tool: call.tool_name });
              if (id) callOwner.set(id, record.n);
              const known = toolCalls.get(id);
              if (known) known.modelCall = record.n;
            }
          }
          return result;
        } catch (cause) {
          record.latencyMs = Math.round(performance.now() - t0);
          record.error = cause instanceof Error ? cause.message : String(cause);
          throw cause;
        }
      },
    };
  };

  return {
    model(source) {
      if (typeof source !== "function") {
        const wrapped = wrap(source);
        return wrapped;
      }
      return () => wrap(source());
    },
    extension() {
      const events = eventsExtension({ external: false, historySize: 100 });
      events.on(onEvent);
      return { ...events.extension, name: "bench-trace" };
    },
    finish(result) {
      // The model's own record of which call asked for which tool fills in what the events could not.
      for (const id of order) {
        const call = toolCalls.get(id)!;
        if (call.modelCall === undefined && callOwner.has(id)) call.modelCall = callOwner.get(id)!;
      }
      // The root's system prompt does not name its thread; the session told the events which one it is.
      if (rootThread) for (const call of modelCalls) if (call.thread === "root") call.thread = rootThread;
      return {
        schema: TRACE_SCHEMA,
        schemaVersion: TRACE_SCHEMA_VERSION,
        task: meta.task,
        variant: meta.variant,
        model: meta.model,
        attempt: meta.attempt ?? 1,
        scripted: meta.scripted ?? false,
        skills: meta.skills ?? "on",
        ...(meta.maxOutputTokens !== undefined ? { maxOutputTokens: meta.maxOutputTokens } : {}),
        vision: meta.vision ?? false,
        startedAt: new Date(started).toISOString(),
        modelCalls,
        toolCalls: order.map((id) => toolCalls.get(id)!),
        threads,
        ledger,
        evidence,
        flags,
        messages,
        reports,
        hookBlocks,
        retries,
        droppedEvents: dropped,
        ...(result ? { result } : {}),
      };
    },
  };
}

/** Run one task once with a recorder around it: the result and its trace. */
export async function recordAttempt(task: BenchTask, options: RunTaskOptions & { model: ModelSource; label: string; attempt?: number; scripted?: boolean; maxOutputTokens?: number }): Promise<{ result: TaskResult; trace: AttemptTrace }> {
  const recorder = createRecorder({
    task: task.id, variant: options.variant?.name ?? "baseline", model: options.label,
    ...(options.attempt !== undefined ? { attempt: options.attempt } : {}), ...(options.scripted !== undefined ? { scripted: options.scripted } : {}),
    skills: options.skills ?? "on",
    ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
    vision: options.vision ?? false,
  });
  const { label: _label, attempt: _attempt, scripted: _scripted, maxOutputTokens: _max, ...rest } = options;
  const result = await runTask(task, {
    ...rest,
    // The cap the adapter was given is also Lether's output limit, unless the caller set one.
    ...(rest.outputLimit === undefined && options.maxOutputTokens !== undefined ? { outputLimit: options.maxOutputTokens } : {}),
    model: recorder.model(options.model),
    extensions: () => [...(options.extensions?.() ?? []), recorder.extension()],
  });
  return { result, trace: recorder.finish(result) };
}

/** A readable rendering of a trace: what the model said and called, what came back, in order. */
export function renderTrace(trace: AttemptTrace): string {
  const lines: string[] = [`===== ${trace.variant}/${trace.task} — ${trace.model} — attempt ${trace.attempt}${trace.scripted ? " (scripted, not a model measurement)" : ""}`, `started ${trace.startedAt}; skills ${trace.skills ?? "on"}; vision ${trace.vision ? "on" : "off"}${trace.maxOutputTokens ? `; output limit ${trace.maxOutputTokens} tokens per call` : ""}`];
  const byModelCall = new Map<number, ToolCallRecord[]>();
  for (const call of trace.toolCalls) if (call.modelCall !== undefined) byModelCall.set(call.modelCall, [...(byModelCall.get(call.modelCall) ?? []), call]);
  const one = (text: string, max = 300) => clip(text.replace(/\n/g, "⏎"), max);
  for (const thread of trace.threads) lines.push(`  thread ${thread.id} (${thread.kind}, "${thread.name}") from ${thread.parent ?? "?"} at ${(thread.spawnedMs / 1000).toFixed(1)}s${thread.background ? ", background" : ""}: ${one(thread.goal, 200)}`);
  for (const message of trace.messages ?? []) {
    lines.push(`  message ${message.id} ${message.from}→${message.to} ${message.kind}${message.re ? ` re ${message.re}` : ""}${message.expects ? ", expects reply" : ""} at ${(message.atMs / 1000).toFixed(1)}s: ${one(message.body, 200)}`);
  }
  for (const retry of trace.retries ?? []) lines.push(`  retry on ${retry.thread ?? "?"} at ${(retry.atMs / 1000).toFixed(1)}s: ${one(retry.text, 200)}`);
  for (const block of trace.hookBlocks ?? []) lines.push(`  hook ${block.hook} refused ${block.tool ?? "?"} on ${block.thread ?? "?"} at ${(block.atMs / 1000).toFixed(1)}s: ${one(block.reason, 200)}`);
  for (const call of trace.modelCalls) {
    lines.push(`  #${call.n} [${call.thread}] +${(call.startMs / 1000).toFixed(1)}s model ${call.latencyMs}ms in ${call.tokensIn} out ${call.tokensOut} cache ${call.cacheRead}${call.stopReason ? ` stop ${call.stopReason}` : ""}${call.atLimit ? " AT THE OUTPUT LIMIT (cut off)" : ""}${call.error ? ` ERROR ${call.error}` : ""}`);
    if (call.text) lines.push(`    SAY: ${one(call.text)}`);
    for (const tool of byModelCall.get(call.n) ?? []) {
      lines.push(`    -> ${tool.tool} ${one(tool.input)}`);
      lines.push(`    <- ${tool.tool} [${tool.decision}${tool.decision !== "allow" && tool.decisionBy ? ` by ${tool.decisionBy}` : ""}${tool.ok === false ? ", failed" : ""}${tool.durationMs !== undefined ? `, ${tool.durationMs}ms` : ""}] ${one(tool.result ?? tool.reason ?? "")}`);
    }
  }
  const orphans = trace.toolCalls.filter((call) => call.modelCall === undefined);
  if (orphans.length) lines.push(`  tool calls not matched to a model call: ${orphans.map((call) => `${call.tool}@${call.thread}`).join(", ")}`);
  if (trace.droppedEvents) lines.push(`  WARNING: ${trace.droppedEvents} events were dropped`);
  const result = trace.result;
  if (result) {
    lines.push(`  RESULT solved ${result.solved}; wall ${result.wallMs}ms; model calls ${result.modelCalls}; tool calls ${result.toolCalls.total} (${result.toolCalls.denied} refused, ${result.toolCalls.failed} failed); gate rounds ${result.gateRounds}`);
    if (result.checkFailures.length) lines.push(`  why not: ${result.checkFailures.join("; ")}`);
    if (result.details) lines.push(`  details: ${json(result.details)}`);
    lines.push(`  answer: ${one(result.answer, 600)}`);
  }
  return `${lines.join("\n")}\n`;
}
