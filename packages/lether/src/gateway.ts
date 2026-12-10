/**
 * The tool gateway: every tool call a thread makes passes through here.
 *
 * In order: PreToolUse hooks, the permission policy, a person's approval
 * when the policy asks, a checkpoint before the turn's first change, the
 * tool itself (a throw becomes an error result), redaction and a bound on
 * what goes back to the model, a record of what the call changed, then
 * PostToolUse hooks.
 */
import { getToolJsonSchema, type GloveFoldArgs, type IGloveRunnable, type Tool, type ToolResultData } from "glove-core";
import { z } from "zod";
import { inspectChangeFully } from "./falsegreen.js";
import type { CallDescriptor, CallKind, Decision } from "./permissions.js";
import type { ApproverAnswer, Session } from "./session.js";
import type { LetherThread } from "./threads.js";
import type { NotificationKind } from "./hooks.js";

export interface ToolOutput {
  ok: boolean;
  /** What the model reads. */
  text: string;
  /** The line that stands in for this result once it is old, when the tool knows it best. Wins over `summarize`. */
  summary?: string;
}

/** What `describe` tells the policy about one call. */
export interface CallShape {
  paths?: string[];
  command?: string;
  /** Where the command runs, relative to the checkout root. */
  cwd?: string;
  /** The checkout the command runs in. */
  root?: string;
  /** The tool whose rules apply, when they are not this one's. */
  tool?: string;
  /** The kind of this call, when it is not the tool's: reading a background job's output is internal, not a command. */
  kind?: CallKind;
}

interface LetherToolBase<I> {
  name: string;
  description: string;
  kind: CallKind;
  /**
   * The paths or command a call touches, for the policy. May throw for a path
   * outside the root. `tool` names the tool whose rules apply when they are
   * not this one's: verify runs commands, so shell rules govern it. `kind`
   * overrides the tool's kind for this one call.
   */
  describe?: (input: I) => CallShape;
  run: (input: I, signal?: AbortSignal) => Promise<ToolOutput>;
  /**
   * One line that stands in for the result once it is old ("read src/a.ts:1-200",
   * "ran npm test, exit 0, 312 lines"). Absent: a line the gateway writes from
   * the tool name and the result's first line.
   */
  summarize?: (input: I, output: ToolOutput) => string;
  /**
   * Turn what a model naturally sends into the schema's form before it is
   * validated (`files: ["a.ts"]` for `files: [{ path: "a.ts" }]`). Only for
   * readings that cannot mean anything else. Must not throw.
   */
  normalize?: (input: unknown) => unknown;
  /** The expected shape in one line, added to a validation error. */
  shape?: string;
  /**
   * The JSON Schema offered to the model when it should be simpler than the
   * zod schema's (one flat object for a union of shapes). The zod schema still
   * validates every call.
   */
  advertise?: Record<string, unknown>;
  /** More for the model when the policy refuses a call: the tool that does the job instead, say. */
  refusalHint?: (input: I, reason: string) => string | undefined | Promise<string | undefined>;
}

/**
 * A tool behind the gateway. Its input is described by a zod schema, which
 * validates it, or by a raw JSON Schema (an MCP server's), which is offered
 * to the model as written and leaves validation to the implementation.
 */
export type LetherTool<I> = ZodLetherTool<I> | JsonLetherTool<I>;

/** A tool whose input a zod schema describes and validates. */
export type ZodLetherTool<I> = LetherToolBase<I> & { inputSchema: z.ZodType<I>; jsonSchema?: undefined };

/** A tool whose input a JSON Schema describes; the implementation validates what it is given. */
export type JsonLetherTool<I> = LetherToolBase<I> & { jsonSchema: Record<string, unknown>; inputSchema?: undefined };

export interface GatewayRecord {
  thread: string;
  tool: string;
  decision: Decision;
  ok: boolean;
  durationMs: number;
  /** Characters of the result the model received, hook context included. */
  resultChars: number;
  /** The host made this call itself (a check run to complete a task or pass the gate), not the model. */
  host?: boolean;
}

export interface GatewayOptions {
  maxResultChars?: number;
  /**
   * Asked before each call that passed the policy: a reason means the thread
   * is out of budget and the call is refused with it.
   */
  stopped?: () => string | undefined;
  /** Called when a hook asks to end the turn (`continue: false`), with its reason. */
  halt?: (reason: string) => void;
}

const RANK: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };

/** Calls that change, or may change, files: the ones checkpoints and change records are about. */
const MUTATING: ReadonlySet<CallKind> = new Set(["edit", "shell"]);

/** What a person or surface said with an approval answer, as the model may see it: redacted, at most 500 characters. */
export function approvalNote(answer: ApproverAnswer, redact: (text: string) => string): string | undefined {
  const raw = typeof answer === "boolean" ? undefined : answer.reason?.trim();
  return raw ? bound(redact(raw), 500) : undefined;
}

/**
 * What to do after a declined approval. Told to ask a person only when a
 * person answered: after a policy, a timeout or a cancellation nobody is
 * there to ask.
 */
export function declinedGuidance(answer: ApproverAnswer): string {
  const by = typeof answer === "boolean" ? undefined : answer.answeredBy;
  return by === undefined || by === "user"
    ? "Do not retry it unchanged; ask what they want instead."
    : "Do not retry it unchanged: nobody is there to approve it now. Do the work another way, or leave it and say in your report that it needs approval.";
}

/** `promise`, or undefined once `signal` aborts first: an approver that never answers cannot hold a stopped thread. */
export function unlessAborted<T>(promise: Promise<T> | T, signal: AbortSignal | undefined): Promise<T | undefined> {
  if (!signal) return Promise.resolve(promise);
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    Promise.resolve(promise).then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (cause: unknown) => { signal.removeEventListener("abort", onAbort); reject(cause); },
    );
  });
}

/** `text` in at most `max` characters: its start and its end, with a note of what was cut between them. */
function bound(text: string, max: number): string {
  if (text.length <= max) return text;
  const note = (omitted: number) => `\n… ${omitted} characters omitted; narrow the request to see them …\n`;
  // The note's length depends on the count it states; this one is never shorter than the final one.
  const room = max - note(text.length).length;
  if (room <= 0) return text.slice(0, Math.max(0, max));
  const head = Math.floor(room * 0.6);
  const tail = room - head;
  return `${text.slice(0, head)}${note(text.length - head - tail)}${tail ? text.slice(-tail) : ""}`;
}

function asText(result: ToolResultData): string {
  const body = typeof result.data === "string" ? result.data : result.data === undefined ? "" : JSON.stringify(result.data, null, 2);
  return result.status === "success" ? body : [result.message, body].filter(Boolean).join("\n");
}

/** The first line of a failure, bounded: what stays of its message once the result is old. */
function headline(tool: string, text: string): string {
  const first = text.split("\n").find((line) => line.trim())?.trim() ?? "";
  if (!first) return `${tool} failed.`;
  return first.length > 200 ? `${first.slice(0, 199)}…` : first;
}

/** The summary of a result whose tool did not write its own. */
export function defaultSummary(tool: string, output: ToolOutput): string {
  const lines = output.text.split("\n");
  const first = lines.find((line) => line.trim())?.trim() ?? "";
  return `${tool} ${output.ok ? "returned" : "failed"}: ${first.length > 120 ? `${first.slice(0, 120)}…` : first} (${lines.length} line${lines.length === 1 ? "" : "s"})`;
}

interface SummaryArgs { summary: string }

/**
 * A JSON Schema as a model needs it: without the `$schema` URL, the
 * `additionalProperties: false` zod adds to every object and integer bounds
 * that only restate the language's limits. Validation uses the zod schema.
 */
export function compactSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const walk = (value: unknown, top: boolean): unknown => {
    if (Array.isArray(value)) return value.map((item) => walk(item, false));
    if (!value || typeof value !== "object") return value;
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (top && key === "$schema") continue;
      if (key === "additionalProperties" && item === false) continue;
      if ((key === "maximum" && item === Number.MAX_SAFE_INTEGER) || (key === "minimum" && item === Number.MIN_SAFE_INTEGER)) continue;
      out[key] = key === "properties" ? Object.fromEntries(Object.entries(item as Record<string, unknown>).map(([name, sub]) => [name, walk(sub, false)])) : walk(item, false);
    }
    return out;
  };
  return walk(schema, true) as Record<string, unknown>;
}

/** What was sent at a path of the input, in a few characters. */
function sentAt(input: unknown, path: ReadonlyArray<PropertyKey>): string {
  let value: unknown = input;
  for (const key of path) value = value && typeof value === "object" ? (value as Record<PropertyKey, unknown>)[key as never] : undefined;
  if (value === undefined) return "nothing";
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** A validation failure as the model should read it: which field, what was expected, what was sent. */
export function invalidInput(tool: string, issues: ReadonlyArray<z.core.$ZodIssue>, input: unknown, shape?: string): string {
  const lines = issues.slice(0, 6).map((issue) => {
    const where = issue.path.length ? issue.path.map((key, index) => (typeof key === "number" ? `[${key}]` : `${index ? "." : ""}${String(key)}`)).join("") : "(the input)";
    let expected = issue.message;
    if (issue.code === "invalid_union" && "note" in issue && issue.note === "No matching discriminator") {
      expected = `${String(issue.discriminator ?? "kind")} must be one of the listed values`;
    }
    return `- ${where}: ${expected}; got ${sentAt(input, issue.path)}.`;
  });
  if (issues.length > 6) lines.push(`- and ${issues.length - 6} more.`);
  return [`Invalid input for ${tool}; nothing was run:`, ...lines, ...(shape ? [`Expected: ${shape}`] : [])].join("\n");
}

const generateToolSummary = async (args?: unknown): Promise<string> => (args as SummaryArgs | undefined)?.summary ?? "";

export class Gateway {
  /** One entry per call, in order. */
  readonly records: GatewayRecord[] = [];
  private readonly maxResultChars: number;
  private readonly stopped: (() => string | undefined) | undefined;
  private readonly halt: ((reason: string) => void) | undefined;
  /** Calls the policy refused, by tool and input, to tell a model that repeats one unchanged. */
  private readonly refused = new Set<string>();

  constructor(
    private readonly session: Session,
    private readonly thread: LetherThread,
    options: GatewayOptions = {},
  ) {
    this.maxResultChars = options.maxResultChars ?? 24_000;
    this.stopped = options.stopped;
    this.halt = options.halt;
  }

  /** Fold arguments for a Lether tool, with the gateway around its `run`. */
  fold<I>(tool: LetherTool<I>): GloveFoldArgs<I> {
    // A zod tool is offered as JSON Schema and validated here, not by Glove, so a bad input
    // reaches the model with the field, what was expected and what was sent.
    const schema = tool.inputSchema;
    return {
      name: tool.name,
      description: tool.description,
      jsonSchema: tool.advertise ?? (schema ? compactSchema(z.toJSONSchema(schema) as Record<string, unknown>) : tool.jsonSchema!),
      do: async (raw, _display, _glove, signal) => {
        let input: unknown = raw;
        if (schema) {
          let normalized: unknown = raw;
          try { normalized = tool.normalize ? tool.normalize(raw) : raw; } catch { normalized = raw; }
          const parsed = schema.safeParse(normalized);
          if (!parsed.success) {
            const text = invalidInput(tool.name, parsed.error.issues, normalized, tool.shape);
            return { status: "error", message: headline(tool.name, text), data: text };
          }
          input = parsed.data;
        }
        return this.invoke(
          tool.name,
          tool.kind,
          input,
          (value) => tool.describe?.(value as I) ?? {},
          (value, innerSignal) => tool.run(value as I, innerSignal),
          (value, output) => tool.summarize?.(value as I, output) ?? defaultSummary(tool.name, output),
          signal,
          tool.refusalHint ? (value, reason) => tool.refusalHint!(value as I, reason) : undefined,
        );
      },
      generateToolSummary,
    };
  }

  /**
   * Run one of this thread's tools on the host's own initiative (a check that
   * completes a task, or that the completion gate needs), through the same
   * path as a model's call: hooks, policy, approval, bounded output. The
   * record is marked `host`.
   */
  async runHost<I>(tool: LetherTool<I>, input: I, signal?: AbortSignal): Promise<ToolOutput> {
    const before = this.records.length;
    const result = await this.invoke(
      tool.name, tool.kind, input,
      (value) => tool.describe?.(value as I) ?? {},
      (value, innerSignal) => tool.run(value as I, innerSignal),
      (value, output) => tool.summarize?.(value as I, output) ?? defaultSummary(tool.name, output),
      signal,
    );
    for (const record of this.records.slice(before)) record.host = true;
    const text = typeof result.data === "string" ? result.data : result.message ?? "";
    return { ok: result.status === "success", text };
  }

  /**
   * Put the gateway around every tool the agent has that did not come through
   * `fold` (MCP tools, skills, anything a project mounted). Returns their names.
   * A tool that summarises its own results keeps doing so.
   */
  wrapForeign(agent: IGloveRunnable, own: ReadonlySet<string>, kindOf: (tool: string) => CallKind = () => "other"): string[] {
    const wrapped: string[] = [];
    for (const tool of [...agent.tools] as Tool<unknown>[]) {
      if (own.has(tool.name)) continue;
      const summarise = tool.generateSummary;
      const next: GloveFoldArgs<unknown> = {
        name: tool.name,
        description: tool.description,
        ...(tool.input_schema ? { inputSchema: tool.input_schema } : { jsonSchema: getToolJsonSchema(tool) }),
        do: async (input, _display, _glove, signal) => {
          let inner: ToolResultData | undefined;
          const result = await this.invoke(
            tool.name,
            kindOf(tool.name),
            input,
            () => ({}),
            async (value, innerSignal) => {
              inner = await tool.run(value, undefined as never, innerSignal);
              return { ok: inner.status === "success", text: asText(inner) };
            },
            (_value, output) => defaultSummary(tool.name, output),
            signal,
          );
          // The tool's own summary, from its own arguments, replaces the gateway's.
          if (summarise && inner?.generateSummaryArgs !== undefined) return { ...result, generateSummaryArgs: { foreign: inner.generateSummaryArgs } };
          return result;
        },
        generateToolSummary: async (args?: unknown) => {
          const foreign = (args as { foreign?: unknown } | undefined)?.foreign;
          if (summarise && foreign !== undefined) return this.session.redact(await summarise(foreign));
          return generateToolSummary(args);
        },
      };
      agent.replaceTools([tool.name], [next]);
      wrapped.push(tool.name);
    }
    return wrapped;
  }

  private async invoke(
    name: string,
    kind: CallKind,
    rawInput: unknown,
    describe: (input: unknown) => CallShape,
    run: (input: unknown, signal?: AbortSignal) => Promise<ToolOutput>,
    summarise: (input: unknown, output: ToolOutput) => string,
    signal?: AbortSignal,
    hint?: (input: unknown, reason: string) => string | undefined | Promise<string | undefined>,
  ): Promise<ToolResultData> {
    const started = Date.now();
    const { session, thread } = this;
    const refuse = (decision: Decision, why: string): ToolResultData => {
      // A reason can carry a hook's words, which may quote anything.
      const reason = bound(session.redact(why), this.maxResultChars);
      this.records.push({ thread: thread.id, tool: name, decision, ok: false, durationMs: Date.now() - started, resultChars: reason.length });
      return { status: "error", message: reason, data: reason };
    };

    const before = await session.hooks.emit("PreToolUse", { thread: thread.id, tool: name, input: rawInput }, signal);
    if (before.stop !== undefined) {
      this.halt?.(before.stop);
      return refuse("deny", `Not run: a hook ended the turn: ${before.stop} End your turn now with a report of what you did and what is left.`);
    }
    const input = before.input !== undefined ? before.input : rawInput;

    let call: CallDescriptor;
    try {
      const shape = describe(input);
      call = { ...shape, tool: shape.tool ?? name, kind: shape.kind ?? kind, ...(shape.tool !== undefined && shape.tool !== name ? { via: name } : {}) };
    } catch (cause) {
      return refuse("deny", cause instanceof Error ? cause.message : String(cause));
    }
    let verdict = session.policyFor(thread).decide(call);
    // A hook can tighten the policy, and can spare a prompt, but cannot lift a deny.
    if (before.decision && verdict.decision !== "deny") {
      if (RANK[before.decision] > RANK[verdict.decision] || (before.decision === "allow" && verdict.decision === "ask")) {
        verdict = { decision: before.decision, reason: before.reason ?? `A PreToolUse hook returned ${before.decision}.` };
      }
    }
    if (verdict.decision === "ask") {
      const asked = await session.hooks.emit("PermissionRequest", { thread: thread.id, tool: name, input, reason: verdict.reason }, signal);
      if (asked.decision === "deny") verdict = { decision: "deny", reason: asked.reason ?? "A PermissionRequest hook denied it." };
      else if (asked.decision === "allow") verdict = { decision: "allow", reason: asked.reason ?? "A PermissionRequest hook allowed it." };
      else if (!session.approve) verdict = { decision: "deny", reason: `${verdict.reason} Nobody is present to approve it.` };
      else {
        await session.hooks.emit("Notification", { thread: thread.id, kind: "approval" satisfies NotificationKind, tool: name, input, reason: verdict.reason }, signal);
        const answer = await unlessAborted(session.approve({ thread: thread.id, call, input, verdict }), signal ? AbortSignal.any([signal, session.ending.signal]) : session.ending.signal);
        if (answer === undefined) {
          verdict = { decision: "deny", reason: `${session.ending.signal.aborted ? "The session ended" : "The thread was stopped"} before anyone answered the approval request.` };
        } else {
          const allowed = typeof answer === "boolean" ? answer : answer.allow;
          // A person's or surface's note goes to the model: never a secret, never a wall of text.
          const note = approvalNote(answer, (text) => session.redact(text));
          verdict = allowed
            ? { decision: "allow", reason: note || "Approved." }
            : { decision: "deny", reason: `${note ? `${note}${/[.!?]$/.test(note) ? "" : "."}` : "The user declined this call."} ${declinedGuidance(answer)}` };
        }
      }
    }
    if (verdict.decision === "deny") {
      let extra: string | undefined;
      try { extra = await hint?.(input, verdict.reason); } catch { extra = undefined; }
      // A model that sends a refused call again unchanged gets the same answer: say so plainly.
      let key: string | undefined;
      try { key = `${name}\u0000${JSON.stringify(input)}`; } catch { key = undefined; }
      const again = key !== undefined && this.refused.has(key);
      if (key !== undefined) this.remember(key);
      const subject = "subject" in verdict && typeof verdict.subject === "string" ? verdict.subject : undefined;
      const repeat = again
        ? `\nThis exact call was refused before and will be refused again if sent unchanged.${subject && subject !== call.command ? ` The part refused is \`${subject}\`: run the other parts on their own, without it.` : " Change it, or do the job another way."}`
        : "";
      return refuse("deny", `Not run: ${verdict.reason}${extra ? `\n${extra}` : ""}${repeat}`);
    }
    const out = this.stopped?.();
    if (out) return refuse("deny", `Not run: ${out} End your turn now with a report of what you did and what is left.`);

    const mutating = MUTATING.has(call.kind);
    let treeBefore: string | undefined;
    if (mutating) {
      await session.checkpointBefore(thread.id, name);
      treeBefore = await session.tree().catch(() => undefined);
    }

    let output: ToolOutput;
    try {
      output = await run(input, signal);
    } catch (cause) {
      if (signal?.aborted) {
        this.records.push({ thread: thread.id, tool: name, decision: "allow", ok: false, durationMs: Date.now() - started, resultChars: 0 });
        return { status: "aborted", message: "The call was cancelled.", data: null };
      }
      output = { ok: false, text: cause instanceof Error ? cause.message : String(cause) };
    }
    output = { ok: output.ok, text: session.redact(output.text), ...(output.summary !== undefined ? { summary: output.summary } : {}) };
    if (treeBefore !== undefined) await this.recordChange(name, treeBefore);

    const after = await session.hooks.emit(output.ok ? "PostToolUse" : "PostToolUseFailure", { thread: thread.id, tool: name, input, result: output.text }, signal);
    const notes = [...before.context, ...after.context];
    if (after.decision === "deny") notes.push(`A hook flagged this result: ${after.reason ?? "no reason given"}`);
    if (after.stop !== undefined) {
      this.halt?.(after.stop);
      notes.push(`A hook ended the turn: ${after.stop} End your turn now with a report of what you did and what is left.`);
    }
    // The model receives the result and the hooks' context together: both are redacted,
    // and together they fit the bound, the context taking at most a quarter of it.
    const max = this.maxResultChars;
    const open = "\n\n<hook-context>\n";
    const close = "\n</hook-context>";
    const context = notes.length
      ? `${open}${bound(session.redact(notes.join("\n")), Math.max(0, Math.floor(max / 4) - open.length - close.length))}${close}`
      : "";
    const text = context.length < max ? `${bound(output.text, max - context.length)}${context}` : bound(output.text, max);

    this.records.push({ thread: thread.id, tool: name, decision: "allow", ok: output.ok, durationMs: Date.now() - started, resultChars: text.length });
    let summary: string;
    try {
      summary = session.redact(output.summary ?? summarise(input, output));
    } catch {
      summary = defaultSummary(name, output);
    }
    const generateSummaryArgs: SummaryArgs = { summary };
    if (output.ok) return { status: "success", data: text, generateSummaryArgs };
    // Adapters show a failure as its message followed by its data, and an old
    // result shrinks by having its data replaced with the summary. So the
    // full text goes in data only, and the message is one short headline.
    return { status: "error", message: headline(name, text), data: text, generateSummaryArgs };
  }

  private remember(key: string): void {
    this.refused.add(key);
    // A few hundred refusals is far past any one task; the oldest matter least.
    if (this.refused.size > 256) this.refused.delete(this.refused.values().next().value!);
  }

  /** What a mutating call changed: the files the thread worked on, and changes that weaken checks. */
  private async recordChange(tool: string, before: string): Promise<void> {
    const { session, thread } = this;
    try {
      const after = await session.tree(true);
      if (after === before) return;
      const changes = await session.workbench.changedBetween(before, after);
      session.noteWorked(thread.id, changes.map((line) => line.slice(2)));
      const inspection = await inspectChangeFully(session.workbench, before, after, changes);
      for (const flag of inspection.flags) {
        session.noteFlag({ ...flag, thread: thread.id, tool, at: new Date().toISOString() });
      }
      session.noteTestChange(thread.id, tool, inspection, before);
    } catch {
      // A record that cannot be made must not turn a call that worked into a failure.
    }
  }
}
