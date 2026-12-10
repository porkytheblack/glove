/**
 * The Lether event stream: one discriminated union, plain JSON, that a
 * surface (terminal UI, `stream-json` CLI, daemon, editor adapter) reads to
 * follow a session as it runs.
 *
 * The zod schemas below are the single source of truth: the TypeScript types
 * are inferred from them and `decodeEvent` validates with them, so the two
 * cannot drift.
 *
 * Every event carries `v` (schema version), `seq` (strictly increasing per
 * session, across threads), `at` (ISO time), `session` (the session id) and,
 * where it applies, `thread`.
 *
 * Bounds. Every free-text field is redacted with `redactSecrets` (and the
 * session's own `redact`) and then cut to a bound, in characters:
 *   id      200   ids, names, tool and model names, kinds, rules
 *   line    500   one-line summaries, reasons, descriptions, a path, a command
 *   text   4000   request text, input and result previews, message bodies, reports
 *   message 32000 one assistant response (`message.text`; `truncated` says it was cut)
 *   delta  4000   one `text.delta` chunk: a longer chunk is split, never cut
 *   list    200   items in any array (tasks, paths, tools, worktrees)
 * A cut string ends with "…".
 *
 * Where each event is observed (S = a Glove subscriber added in `mount`,
 * H = the session's hook bus, X = the extension's own `setup`/`afterTurn`/
 * `dispose`, P = state polled after every observation, I = the interaction
 * broker):
 *
 * | event                  | source | observed at |
 * | ---------------------- | ------ | ----------- |
 * | session.started        | X      | `setup` |
 * | session.disposed       | X      | `dispose` (after Lether stopped children and settled worktrees) |
 * | turn.started           | H      | `UserPromptSubmit` (root, unless a hook blocked it) / `SubagentStart` (child) |
 * | turn.finished          | X      | `afterTurn` |
 * | turn.failed            | S      | `turn_end` with status error or aborted |
 * | gate.round             | S      | `event_received` from source `lether:gate`: a gate round, or a reply sent back for being cut off at the output limit or empty |
 * | model.request          | S      | `model_request` (subscriber with `modelRequests`); `tools` on a thread's first request and when its tool set changes |
 * | text.delta             | S      | `text_delta`, held back at a word boundary so a secret split across chunks is still redacted |
 * | message                | S      | `model_response_complete` / `model_response`, else `model_request_end` |
 * | model.usage            | S      | `token_consumption`, and `compaction_end`'s consumption |
 * | tool.requested         | S      | `tool_use`, else the response's tool calls, else `tool_use_start` |
 * | tool.decision          | H,I,S  | ask: `PermissionRequest`; hook verdicts: `PreToolUse`/`PermissionRequest` outcomes; user: the broker; allow by policy: `PostToolUse(Failure)` (after the call ran); deny by policy: the "Not run:" result |
 * | tool.started           | S      | `tool_use_start` (before the gateway's checks: the call was handed to its tool) |
 * | tool.finished          | S      | `tool_use_result` |
 * | approval.requested     | I      | the broker's `approve` |
 * | approval.resolved      | I      | `respond`, policy, timeout or `cancelAll` |
 * | question.asked         | I      | the broker's `ask` |
 * | question.answered      | I      | `respond`, policy, timeout or `cancelAll` |
 * | ledger.changed         | P      | `Ledger.onChange` |
 * | evidence.recorded      | P      | new records in the session's and each worktree checkout's `EvidenceStore` |
 * | checkpoint.created     | P      | new entries in `session.checkpoints()` and each checkout's |
 * | flag.raised            | P      | new entries in `session.flags()` |
 * | location.changed       | H      | `CwdChanged` |
 * | thread.spawned         | P      | a thread id new to the registry |
 * | thread.status          | P      | a registry status change |
 * | thread.message         | P      | new entries in `threads.log()` |
 * | thread.report          | S      | `<thread-report>` blocks in `agent` results, and `event_received` of kind `report` |
 * | worktree.opened        | P      | a thread's worktree appears with state open |
 * | worktree.integrated    | P      | worktree state open → integrated |
 * | worktree.discarded     | P      | worktree state → discarded or missing |
 * | worktrees.kept         | H      | `Notification` of kind `worktrees-kept` |
 * | compaction.started     | S      | `compaction_start` |
 * | compaction.finished    | S      | `compaction_end` |
 * | notification           | H      | every `Notification`; `kind` is a `NotificationKind` (approval, question, turn-finished, worktrees-kept) |
 * | external.change        | X      | `session.workbench.onExternalChange` |
 * | hook.blocked           | H      | a deny outcome of `PreToolUse`, `PermissionRequest`, `UserPromptSubmit`, `TaskCompleted`, `PostToolUse(Failure)` |
 * | dropped                | —      | written by a consumer's queue (`stream()`, `history()`) where events were dropped |
 */
import { z } from "zod";

export const EVENT_VERSION = 1 as const;

export const BOUNDS = {
  id: 200,
  line: 500,
  text: 4000,
  message: 32_000,
  delta: 4000,
  list: 200,
} as const;

const id = z.string().max(BOUNDS.id);
const line = z.string().max(BOUNDS.line);
const text = z.string().max(BOUNDS.text);
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).max(BOUNDS.list);
const count = z.number().int().nonnegative();

const base = {
  v: z.literal(EVENT_VERSION),
  seq: count,
  at: z.string().max(40),
  session: id,
};
const onThread = { ...base, thread: id };
const maybeThread = { ...base, thread: id.optional() };

const threadStatus = z.enum(["running", "waiting", "done", "failed", "cancelled"]);
const callKind = z.enum(["read", "edit", "shell", "internal", "external", "other"]);
const mode = z.enum(["plan", "default", "accept-edits", "auto"]);
const decisionBy = z.enum(["policy", "hook", "user", "budget", "nobody", "timeout", "cancelled"]);
const resolvedBy = z.enum(["user", "policy", "timeout", "cancelled"]);

const taskSchema = z.object({
  id,
  title: line,
  status: z.enum(["pending", "in_progress", "blocked", "completed", "cancelled"]),
  owner: id,
  dependsOn: list(id),
  accept: list(line),
  evidence: list(id),
  reason: line.optional(),
  question: line.optional(),
});

const keptWorktree = z.object({ thread: id, name: id, path: line, branch: id, files: list(line) });

export const eventSchemas = {
  "session.started": z.object({
    ...base, type: z.literal("session.started"),
    root: line, mode, rootThread: id, restored: z.boolean(),
  }),
  "session.disposed": z.object({ ...base, type: z.literal("session.disposed"), keptWorktrees: count }),

  "turn.started": z.object({
    ...onThread, type: z.literal("turn.started"),
    /** user: the root's request; brief: a child's goal from its parent. */
    source: z.enum(["user", "brief"]),
    request: text,
    parent: id.optional(),
  }),
  "turn.finished": z.object({
    ...onThread, type: z.literal("turn.finished"),
    text, complete: z.boolean(), rounds: count, problems: list(line), questions: list(line), stopped: line.optional(),
    cutOff: line.optional(),
  }),
  "turn.failed": z.object({ ...onThread, type: z.literal("turn.failed"), error: line, aborted: z.boolean() }),
  "gate.round": z.object({ ...onThread, type: z.literal("gate.round"), message: text }),

  "model.request": z.object({
    ...onThread, type: z.literal("model.request"),
    request: id, model: id, purpose: z.enum(["turn", "compaction"]), tools: list(id).optional(),
  }),
  "text.delta": z.object({ ...onThread, type: z.literal("text.delta"), request: id, text: z.string().max(BOUNDS.delta) }),
  "message": z.object({
    ...onThread, type: z.literal("message"),
    request: id, text: z.string().max(BOUNDS.message), truncated: z.boolean(), toolCalls: count,
  }),
  "model.usage": z.object({
    ...onThread, type: z.literal("model.usage"),
    request: id.optional(), purpose: z.enum(["turn", "compaction"]),
    tokensIn: count, tokensOut: count, cacheRead: count, cacheCreation: count,
  }),

  "tool.requested": z.object({ ...onThread, type: z.literal("tool.requested"), call: id, tool: id, input: text }),
  "tool.decision": z.object({
    ...onThread, type: z.literal("tool.decision"),
    call: id.optional(), tool: id,
    /** ask: a person (or a hook) is being asked; allow and deny are final. */
    decision: z.enum(["allow", "ask", "deny"]),
    by: decisionBy,
    reason: line.optional(),
    rule: id.optional(),
  }),
  "tool.started": z.object({ ...onThread, type: z.literal("tool.started"), call: id, tool: id, waitedMs: count }),
  "tool.finished": z.object({
    ...onThread, type: z.literal("tool.finished"),
    call: id, tool: id, ok: z.boolean(), status: z.enum(["success", "error", "aborted"]),
    summary: line, preview: text, durationMs: count.optional(),
  }),

  "approval.requested": z.object({
    ...onThread, type: z.literal("approval.requested"),
    id, call: id.optional(), tool: id, kind: callKind,
    /** Exactly what would run, for a person: the command, or the paths. */
    description: line,
    command: line.optional(),
    paths: list(line),
    input: text,
    reason: line,
    rule: id.optional(),
    /** Rules that would allow this call from now on, as `alwaysAllow(rule)` takes them; empty when none can. */
    alwaysAllow: list(line),
    /** Why `alwaysAllow` is empty, when it is. */
    alwaysAllowNote: line.optional(),
    expiresAt: z.string().max(40).optional(),
  }),
  "approval.resolved": z.object({
    ...onThread, type: z.literal("approval.resolved"),
    id, decision: z.enum(["allow", "allow-always", "deny"]), by: resolvedBy,
    note: line.optional(),
    /** With allow-always: the rules the surface should persist. */
    alwaysAllow: list(line).optional(),
  }),
  "question.asked": z.object({
    ...onThread, type: z.literal("question.asked"),
    id, question: text, options: list(line), expiresAt: z.string().max(40).optional(),
  }),
  "question.answered": z.object({
    ...onThread, type: z.literal("question.answered"),
    id, answer: text.optional(), by: resolvedBy,
  }),

  "ledger.changed": z.object({ ...base, type: z.literal("ledger.changed"), revision: count, tasks: list(taskSchema) }),
  "evidence.recorded": z.object({
    ...maybeThread, type: z.literal("evidence.recorded"),
    id, check: line, scope: line, exit: z.number().int(), passed: z.boolean(), summary: line, durationMs: count, tree: id,
  }),
  "checkpoint.created": z.object({ ...onThread, type: z.literal("checkpoint.created"), id, tool: id, commit: id }),
  "flag.raised": z.object({
    ...onThread, type: z.literal("flag.raised"),
    kind: z.enum(["deleted-test", "skip-marker", "check-changed", "removed-tests", "assertion-changed"]), path: line, detail: line, tool: id,
  }),
  "location.changed": z.object({ ...onThread, type: z.literal("location.changed"), cwd: line }),

  "thread.spawned": z.object({
    ...onThread, type: z.literal("thread.spawned"),
    parent: id.optional(), kind: id, name: id, isolation: z.enum(["shared", "worktree"]),
    background: z.boolean(), detach: z.boolean(), mode, model: id.optional(), goal: line,
  }),
  "thread.status": z.object({
    ...onThread, type: z.literal("thread.status"),
    status: threadStatus, elapsedMs: count.optional(), tokens: count, stopped: line.optional(),
  }),
  "thread.message": z.object({
    ...base, type: z.literal("thread.message"),
    id, from: id, to: id, kind: z.enum(["brief", "note", "question", "answer", "report", "cancel"]),
    re: id.optional(), expects: z.literal("reply").optional(), body: text,
  }),
  "thread.report": z.object({
    ...onThread, type: z.literal("thread.report"),
    /** The child the report is from; `thread` is the parent it reached. */
    from: id, status: id, body: text,
  }),
  "worktree.opened": z.object({ ...onThread, type: z.literal("worktree.opened"), name: id, path: line, branch: id }),
  "worktree.integrated": z.object({ ...onThread, type: z.literal("worktree.integrated"), name: id, branch: id, files: list(line) }),
  "worktree.discarded": z.object({
    ...onThread, type: z.literal("worktree.discarded"),
    name: id, branch: id, state: z.enum(["discarded", "missing"]), reason: line.optional(), files: list(line),
  }),
  "worktrees.kept": z.object({ ...base, type: z.literal("worktrees.kept"), worktrees: list(keptWorktree) }),

  "compaction.started": z.object({ ...onThread, type: z.literal("compaction.started"), tokens: count }),
  "compaction.finished": z.object({ ...onThread, type: z.literal("compaction.finished"), summary: text, tokens: count }),
  "notification": z.object({ ...maybeThread, type: z.literal("notification"), kind: id, text: text }),
  "external.change": z.object({
    ...base, type: z.literal("external.change"),
    kind: z.enum(["files", "branch"]), paths: list(line), more: count.optional(), branch: id.optional(), previous: id.optional(),
  }),
  "hook.blocked": z.object({ ...maybeThread, type: z.literal("hook.blocked"), hook: id, tool: id.optional(), reason: line }),
  "dropped": z.object({
    ...base, type: z.literal("dropped"),
    /** Events with seq from `from` to `to` (inclusive) were dropped; `seq` equals `to`. */
    from: count, to: count, count,
  }),
} as const;

type Schemas = typeof eventSchemas;
export type LetherEventType = keyof Schemas;
export type LetherEventOf<T extends LetherEventType> = z.infer<Schemas[T]>;
export type LetherEvent = { [T in LetherEventType]: LetherEventOf<T> }[LetherEventType];

export const EVENT_TYPES = Object.keys(eventSchemas) as LetherEventType[];

/** An event before the hub stamps it: no `v`, `seq`, `at` or `session`. */
export type LetherEventDraft = DistributiveOmit<LetherEvent, "v" | "seq" | "at" | "session">;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export const letherEventSchema = z.discriminatedUnion("type", Object.values(eventSchemas) as unknown as [Schemas[LetherEventType], ...Schemas[LetherEventType][]]);

export type Task = z.infer<typeof taskSchema>;
export type KeptWorktree = z.infer<typeof keptWorktree>;
