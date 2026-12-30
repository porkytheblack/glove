import { Effect, Either } from "effect";
import z from "zod";
import { splitAtLastCompaction, abortablePromise, isBlankAgentMessage, keepPermission, takePermission } from "./utils";
import { defaultEventFormatter, escapeXml } from "./events";
import {
  LeadingThought,
  joinReplies,
  placeParts,
  readReply,
  readableReply,
  reasoningLead,
  replyNotes,
  type ReplyOutput,
  type ReplyPart,
  type ReplyReader,
  type ReplyReading,
} from "./reply";
import {
  createdRecordClaims,
  guardRefusal,
  isToolCallRefused,
  recordOwnership,
  resolveToolCallActor,
  type ExternalRecordRef,
  type RecordOwnerStore,
  type RecordOwnershipLookup,
  type ToolAccessKind,
  type ToolCallActor,
  type ToolCallActorSource,
  type ToolCallGuard,
  type ToolRedact,
  type ToolRefusalReason,
} from "./actor";

// call model
// model may return tool call requests or text
// if toolcalls finish calls then make request a second time
// if no tool calls then end the flow

// what we need to keep track, - messages, tooks, tool responses.
//

// ─── Subscriber Events ───────────────────────────────────────────────────────

/**
 * Discriminated union of all events that flow through the subscriber system.
 *
 * **Request events** (emitted by Glove around every model call, only to
 * subscribers that set `modelRequests: true`):
 * - `model_request` — What the model is about to receive: system prompt, messages, tools
 * - `model_request_end` — How that request ended: duration, outcome, response, tokens
 *
 * **Turn events** (emitted by Glove around each turn, inside the turn queue):
 * - `turn_start` — A turn began: a request, queued events waking the agent, or a resumed tool step
 * - `turn_end` — It ended: `success`, `error`, `aborted`, or `suspended` at a deferred permission
 *
 * **Model events** (emitted by ModelAdapter during prompt execution, each
 * tagged with the `request_id` of the request it belongs to):
 * - `text_delta` — Streaming text chunk from the model
 * - `tool_use` — Model is invoking a tool
 * - `model_response` — Complete model response (sync/non-streaming adapters)
 * - `model_response_complete` — Final model response after streaming completes
 * - `model_request_retry` — (emitted by Glove) A request failed on a transient
 *   error and is sent again; what its failed attempt streamed (by `request_id`)
 *   is discarded
 * - `model_response_incomplete` — (emitted by Glove) A reply stopped at the
 *   output token limit, was empty or was declined, and whether the model was
 *   sent back
 *
 * **Terminal events** (emitted by `glove-terminals`, which reads terminals
 * out of the reply before any subscriber gets its text):
 * - `terminal_draft` — A terminal is being written: what there is of it so far
 * - `terminal_dropped` — That draft goes away: refused, cut off, or replaced by a retry
 * - `terminal_opened` — A terminal is ready to use, at its link
 * - `terminal_changed` — It changed: an answer, a change by the agent, or its end
 *
 * **Executor events** (emitted during tool execution):
 * - `tool_use_deferred` — A call to a `deferred` tool was queued until the turn ends
 * - `tool_use_start` — A tool began running, after its permission check and input validation
 * - `tool_use_result` — Result of a tool execution (success, error, or aborted)
 * - `tool_use_refused` — A call was refused: by the permission gate, the actor's access, a guard, the request's tool set, or the tool itself
 *
 * **Context events** (emitted when something outside the loop joins history):
 * - `inbox_injected` — Resolved inbox items were saved to history for the model to read
 *
 * **Observer events** (emitted during context compaction):
 * - `compaction_start` — Context compaction has begun
 * - `compaction_end` — Context compaction has finished
 *
 * **Extension events** (emitted by Glove when hooks, skills, and subagents fire):
 * - `hook_invoked` — A `/name` hook handler is about to run (emitted by Glove)
 * - `skill_invoked` — A skill handler is about to run, user-side `/name` or agent-side `glove_invoke_skill` (emitted by Glove and the skill dispatch tool respectively)
 * - `subagent_invoked` — A subagent's child Glove run is about to start (emitted by Executor — see `SUBAGENT_DISPATCH_TOOL_NAME`)
 * - `subagent_completed` — A subagent's child Glove run has finished (emitted by Executor)
 *
 * The `subagent_invoked` / `subagent_completed` pair brackets every
 * subagent run with **guaranteed 1:1 symmetry** — the Executor fires both
 * events around `glove_invoke_subagent` calls, so a parent abort that
 * cuts the dispatcher's promise chain still produces a matching close
 * bracket. Events emitted by the child Glove between them belong to that
 * subagent (parent subscribers are attached to the child for the duration
 * of the run).
 */
export type SubscriberEvent =
  /**
   * Resolved runtime snapshots (also used by external runtimes). `delivery`
   * names the providers that were read; it is absent for an unfiltered read.
   */
  | { type: "runtime_context"; messages: Array<Message>; delivery?: "iteration" | "request" | "history" }
  /**
   * A model request is about to be sent. `system_prompt`, `messages` and
   * `tools` are exactly what the adapter receives, after tool-result
   * summaries, with runtime context at the tail. The arrays are the request's
   * own: read them, don't change them. `purpose` is "compaction" when the
   * request summarises the conversation.
   */
  | {
      type: "model_request";
      request_id: string;
      model: string;
      purpose: "turn" | "compaction";
      system_prompt: string;
      messages: ReadonlyArray<Message>;
      tools: ReadonlyArray<ModelRequestTool>;
    }
  /** The request with this `request_id` ended. `messages` is the model's response. */
  | {
      type: "model_request_end";
      request_id: string;
      model: string;
      duration_ms: number;
      status: "success" | "error" | "aborted";
      error?: string;
      messages?: ReadonlyArray<Message>;
      tokens_in?: number;
      tokens_out?: number;
      cache_read_input_tokens?: number;
      cache_creation_input_tokens?: number;
    }
  /**
   * A turn began. `trigger` is what started it: `request` (`processRequest`),
   * `events` (queued events waking the agent) or `resume` (`resumeToolCalls`).
   * A subagent's turns arrive between its `subagent_invoked` and
   * `subagent_completed`, so turns can nest.
   */
  | { type: "turn_start"; turn_id: string; trigger: TurnTrigger }
  /**
   * The turn with this `turn_id` ended. `suspended` means it stopped at a
   * deferred permission and `resumeToolCalls` can carry it on.
   */
  | { type: "turn_end"; turn_id: string; trigger: TurnTrigger; status: "success" | "error" | "aborted" | "suspended"; duration_ms: number; error?: string }
  /**
   * Streamed events carry the `request_id` of the model request they belong
   * to (the one `model_request` announced), so a consumer can tell which
   * request a chunk came from and when its first token arrived.
   */
  | {
      type: "text_delta";
      text: string;
      request_id?: string;
      /** The model's reasoning, from an adapter set to include it in the text. Not part of what it says to the person. */
      reasoning?: boolean;
    }
  /**
   * `uid` is Glove's id for the call, the one its `tool_use_start`,
   * `tool_use_deferred` and `tool_use_result` carry. Key on it: `id` is the
   * provider's and some providers reuse theirs from turn to turn.
   */
  | { type: "tool_use"; id: string; name: string; input: unknown; request_id?: string; uid?: string }
  | { type: "model_response"; text: string; tool_calls?: ToolCall[]; stop_reason?: string; tokens_in?: number; tokens_out?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; request_id?: string }
  | { type: "model_response_complete"; text: string; tool_calls?: ToolCall[]; stop_reason?: string; tokens_in?: number; tokens_out?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number; request_id?: string }
  /**
   * A model request failed on a transient error (a dropped connection or
   * stream, a 429 or a 5xx) and Glove sends it again after `delay_ms`.
   * Everything the failed attempt streamed is discarded: its `text_delta`
   * and `tool_use` events all carry this `request_id`, and the retry streams
   * the reply again from the start under a new one. A subscriber that adds
   * up `text_delta` should drop what it collected for `request_id`
   * (`discarded_text` is that text) and remove the tool entries in
   * `discarded_tool_calls`: those calls never run and get no result.
   * Sent to every subscriber.
   */
  | {
      type: "model_request_retry";
      request_id: string;
      /** Which retry this is, from 1. */
      attempt: number;
      /** The most retries the request gets. */
      max_retries: number;
      delay_ms: number;
      error: string;
      discarded_text: string;
      discarded_tool_calls: Array<{ id: string; uid?: string; name: string }>;
    }
  /**
   * The model's reply was incomplete: it stopped at the output token limit
   * (`output_limit`), had no text and no tool calls (`empty`), or the model
   * or a safety filter declined to answer (`declined`). `continued` says
   * Glove sent the model back to go on; false means the turn ends with this
   * reply: the request's budget for that is used up, or the reply was
   * declined, since asking the same again usually gets the same answer. When
   * the reply was cut off inside a tool call, `call_uid` names it: the call
   * does not run, its result tells the model why, and the turn goes on.
   *
   * Nothing of a declined reply enters history, apart from the text a Bedrock
   * guardrail puts in the reply's place: a UI drops what it streamed. Its
   * tool calls do not run, and each gets an error `tool_use_result`.
   * `stop_reason` is the provider's own word for why the reply ended.
   */
  | { type: "model_response_incomplete"; request_id?: string; reason: "output_limit" | "empty" | "declined"; continued: boolean; call_uid?: string; stop_reason?: string }
  /**
   * A tool began running. `tool_use` fires when the model asks for a call,
   * often while it is still streaming; this fires when the call actually
   * starts, after the calls ahead of it in the step. `waited_ms` is the time
   * this call spent on its permission check (including waiting on a person)
   * and input validation. Calls that never run (denied, invalid, unknown,
   * aborted) get a `tool_use_result` without one.
   */
  | { type: "tool_use_start"; id?: string; uid?: string; name: string; input: unknown; waited_ms: number; actor?: ToolCallActor }
  /**
   * A call to a `deferred` tool passed its permission check and input
   * validation and was queued. It runs when the turn ends, which is when its
   * `tool_use_start` and `tool_use_result` arrive: after the model's final
   * response and before `turn_end`. A turn that is aborted or fails drops the
   * call, and its `tool_use_result` is `aborted` without a `tool_use_start`.
   */
  | { type: "tool_use_deferred"; id?: string; uid?: string; name: string; input: unknown }
  /**
   * `id` and `name` are ALIASES of `call_id` and `tool_name`, carrying
   * identical values, and they are the pair to prefer.
   *
   * A tool *call* arrives as `{ id, name }` and its *result* as
   * `{ call_id, tool_name }`. Correlating the two therefore means keying on a
   * different field on each side, and getting it wrong produces a UI where
   * every tool spins forever — the calls are recorded, the results arrive
   * under a key nothing is waiting on, and nothing errors. Hosts have been
   * carrying a comment about this instead of a fix.
   *
   * `call_id`/`tool_name` are still emitted and are not deprecated: they are
   * the field names of the persisted `ToolResult`, which is what a store
   * replays from, so a consumer reading history sees those. Both are on the
   * event so one `case` can handle either source.
   *
   * `duration_ms` was always emitted (it is stamped on the `ToolResult`) and
   * simply missing from this declaration.
   *
   * `uid` and `call_uid` are the same pair for Glove's own id for the call:
   * `uid` as the call's events spell it, `call_uid` as the stored result does.
   */
  | { type: "tool_use_result"; tool_name: string; call_id?: string; call_uid?: string; result: ToolResultData; id?: string; uid?: string; name?: string; duration_ms?: number; deferred?: boolean; actor?: ToolCallActor; redacted?: boolean }
  /**
   * A call did not run, or its tool refused it: the permission gate said no
   * (`permission`), the actor's access dials ruled it out (`access`), the
   * tool was not offered to the request (`unavailable`), or the tool threw
   * `ToolCallRefused` (`tool`). Its `tool_use_result` follows, as an error.
   * A host that acts for someone else turns these into reports to the owner.
   */
  | { type: "tool_use_refused"; id?: string; uid: string; name: string; input: unknown; reason: ToolRefusalReason; message: string; actor?: ToolCallActor }
  | { type: "compaction_start"; current_token_consumption: number }
  | {
      type: "compaction_end";
      current_token_consumption: number;
      summary_message: Message;
      /** Exact provider usage for the compaction model request. */
      consumption: TokenConsumptionCounter;
    }
  | { type: "token_consumption"; consumption: TokenConsumptionCounter }
  | { type: "hook_invoked"; name: string }
  | { type: "skill_invoked"; name: string; source: "user" | "agent"; args?: string }
  /** `call_id` and `call_uid` are the `glove_invoke_subagent` call that ran the subagent. */
  | { type: "subagent_invoked"; name: string; prompt: string; call_id?: string; call_uid?: string }
  | { type: "subagent_completed"; name: string; status: "success" | "error"; message?: string; call_id?: string; call_uid?: string }
  /**
   * Resolved inbox items were saved to history for the model to read: before
   * a request's message (`request`) or at a tool-step boundary (`loop`).
   */
  | { type: "inbox_injected"; ids: string[]; tags: string[]; phase: "request" | "loop" }
  /**
   * **Spontaneous events** (emitted by Glove's event queue):
   * - `event_received` — `emitEvent` accepted, deferred, woke for or dropped an event
   * - `event_injected` — queued events were saved to history; `phase` says where:
   *   at a tool-step boundary (`loop`), before a request's message (`request`),
   *   or as the message that started a turn of their own (`wake`)
   * - `event_dropped` — an event was discarded by the policy or because it expired
   * - `event_wake_failed` — a turn started for events failed
   */
  /** `preview` is the start of the event's text, with media named, for display. */
  | { type: "event_received"; id: string; source: string; kind?: string; disposition: "queued" | "woke" | "deferred" | "dropped" | "duplicate"; preview?: string }
  | { type: "event_injected"; ids: string[]; phase: "loop" | "request" | "wake" }
  | { type: "event_dropped"; id: string; reason: "policy" | "expired" }
  | { type: "event_wake_failed"; ids: string[]; message: string }
  /**
   * The agent is writing a terminal in its reply. `document` is what is
   * complete of it so far, and each event replaces the one before. A draft can
   * still change or go away: nothing in it works yet, and it has no link.
   */
  | { type: "terminal_draft"; draft: string; request_id?: string; document: unknown }
  /**
   * A draft goes away. `refused`: the document can't work, and `message` says
   * why. `cut_off`: the reply ended before the terminal did. `retried`: the
   * model request failed and is sent again.
   */
  | { type: "terminal_dropped"; draft: string; reason: "refused" | "cut_off" | "retried"; message?: string }
  /** A terminal is open. `draft` names the one it takes the place of, when it was written in a reply. */
  | { type: "terminal_opened"; id: string; url: string; draft?: string }
  | { type: "terminal_changed"; id: string; revision: number; status: TerminalStatus };

/** Where a terminal is in its life. Only an open one takes an answer or a change. */
export type TerminalStatus = "open" | "resolved" | "expired" | "cancelled";

/** What started a turn: a request, queued events waking the agent, or a resumed tool step. */
export type TurnTrigger = "request" | "events" | "resume";

/** Extract a single event by its type field. */
export type SubscriberEventOf<T extends SubscriberEvent["type"]> =
  Extract<SubscriberEvent, { type: T }>;

/** Map from event type to its data shape (without the `type` field). */
export type SubscriberEventDataMap = {
  [E in SubscriberEvent as E["type"]]: Omit<E, "type">;
};

/**
 * Function signature for notifying subscribers of events.
 *
 * Model adapters receive this as the `notify` parameter in `prompt()`.
 * Call it to emit streaming events (text_delta, tool_use, model_response_complete).
 *
 * @example
 * ```typescript
 * // Inside a custom ModelAdapter.prompt():
 * await notify("text_delta", { text: chunk });
 * await notify("tool_use", { id: "call_1", name: "get_weather", input: { city: "NYC" } });
 * await notify("model_response_complete", { text: fullText, tool_calls, stop_reason: "end_turn" });
 * ```
 */
export type NotifySubscribersFunction = <T extends SubscriberEvent["type"]>(
  event_name: T,
  event_data: SubscriberEventDataMap[T],
) => Promise<void>;

/**
 * Interface for receiving subscriber events from the Glove pipeline.
 *
 * Implement this to build custom event handlers for logging, analytics,
 * streaming UI updates, or any side effect driven by pipeline events.
 *
 * @example
 * ```typescript
 * const logger: SubscriberAdapter = {
 *   async record(event_type, data) {
 *     switch (event_type) {
 *       case "text_delta":
 *         console.log("Text:", data.text);
 *         break;
 *       case "tool_use":
 *         console.log(`Tool: ${data.name}(${JSON.stringify(data.input)})`);
 *         break;
 *       case "model_response_complete":
 *         console.log("Response complete:", data.text);
 *         break;
 *       case "tool_use_result":
 *         console.log(`Result [${data.result.status}]:`, data.result.data);
 *         break;
 *     }
 *   },
 * };
 * ```
 */
export interface SubscriberAdapter {
  /**
   * Receive `model_request` and `model_request_end`. They carry the whole
   * conversation on every model call, so a subscriber that forwards every
   * event somewhere (a socket, a log) doesn't get them unless it asks.
   */
  modelRequests?: boolean;
  record: <T extends SubscriberEvent["type"]>(
    event_type: T,
    data: SubscriberEventDataMap[T],
  ) => Promise<void>;
}

// ─── Tasks ────────────────────────────────────────────────────────────────────

export type TaskStatus = "pending" | "in_progress" | "completed";

export interface Task {
  id: string;
  content: string;      // imperative: "Run tests"
  activeForm: string;   // continuous: "Running tests"
  status: TaskStatus;
}

// ─── Permissions ──────────────────────────────────────────────────────────────

export type PermissionStatus = "granted" | "denied" | "unset";

// ─── Abort ────────────────────────────────────────────────────────────────────

export class AbortError extends Error {
  constructor(message?: string) {
    super(message ?? "Operation aborted");
    this.name = "AbortError";
  }
}

// ─── Deferred permission ──────────────────────────────────────────────────────

/**
 * Thrown by a permission hand-over that will not decide now: the person
 * decides later, perhaps after the process has restarted. The turn stops at
 * that tool call without a result for it, so `resumeToolCalls` can carry on
 * from it once the decision is known. `data` is the host's own reference,
 * such as an approval id.
 */
export class ToolPermissionDeferred extends Error {
  readonly data?: unknown;
  constructor(message?: string, data?: unknown) {
    super(message ?? "The decision on this tool call was deferred.");
    this.name = "ToolPermissionDeferred";
    this.data = data;
  }
}

/**
 * A turn that stopped at a deferred permission. The results of the calls
 * that ran before it are saved to history; `pending` are the calls left
 * without a result, the deferred one first.
 */
export class TurnSuspended extends Error {
  readonly deferral: ToolPermissionDeferred;
  readonly completed: ReadonlyArray<ToolResult>;
  readonly pending: ReadonlyArray<ToolCall>;
  constructor(deferral: ToolPermissionDeferred, completed: ReadonlyArray<ToolResult>, pending: ReadonlyArray<ToolCall>) {
    super(deferral.message);
    this.name = "TurnSuspended";
    this.deferral = deferral;
    this.completed = completed;
    this.pending = pending;
  }
}

/** True for a ToolPermissionDeferred from any copy of glove-core. */
export function isToolPermissionDeferred(error: unknown): error is ToolPermissionDeferred {
  return error instanceof ToolPermissionDeferred || (error instanceof Error && error.name === "ToolPermissionDeferred");
}

/** True for a TurnSuspended from any copy of glove-core. */
export function isTurnSuspended(error: unknown): error is TurnSuspended {
  return error instanceof TurnSuspended || (error instanceof Error && error.name === "TurnSuspended");
}

// ─── Core types ───────────────────────────────────────────────────────────────

export interface ToolResultData {
  data: unknown,
  status: "error" | "success" | "aborted"
  message?: string
  // contains information that won't be sent to the modal but is required for rendering this from history. e.g for a payment form. as data(viewable by the modal, we might not wanna show the address etc and share that with the model) but maybe we want the user to still view all their details on reload of the chat
  // the renderData property is where data that fits this criteria can live. will need a post renderer
  renderData?: unknown
  // for eager compaction generated summaries
  summary?: string
  // 
  generateSummaryArgs?: unknown
  /**
   * External records this call touched, by the app's own ids: the event it
   * created, the file it shared. Saved with the result and written to the
   * tool call ledger, so a record can be traced to the call and the instance
   * that made it.
   */
  records?: ReadonlyArray<ExternalRecordRef>
}

export interface ToolResult {
  tool_name: string;
  call_id?: string;
  /**
   * Glove's id for the call this answers: the call's `uid`. Match results to
   * calls on this, not on `call_id`, which is the provider's and can be
   * missing or repeat. Absent on results stored before calls had one.
   */
  call_uid?: string;
  result: ToolResultData
  /**
   * Wall-clock time this call took, in ms, measured around the whole attempt
   * — validation, retries and summary generation included, because that is
   * what the user waited for.
   *
   * Optional so nothing that constructs a `ToolResult` by hand has to change.
   * Every result Glove itself emits carries it, which is what a host needs to
   * report per-tool latency without wrapping every tool it folds.
   */
  duration_ms?: number
  /**
   * True on the acknowledgement a `deferred` tool's call is answered with:
   * the call is queued, not run. What it did when the turn ended is in the
   * `deferred_tool_results` of a later message.
   */
  deferred?: boolean
}

export interface Tool<I> {
  name: string;
  description: string;
  /** Zod schema — preferred for tools you author. Validated locally on input. */
  input_schema?: z.ZodType<I>;
  /** Raw JSON Schema — for bridged tools (MCP, OpenAPI). Skips local validation. */
  jsonSchema?: Record<string, unknown>;
  /**
   * Gate the tool behind a permission check.
   *
   * - `boolean` — applies to every invocation regardless of input.
   * - `(input, call) => boolean | Promise<boolean>` — called with the
   *   model-supplied input on every call and awaited; resolve `true` to
   *   require a permission check for THIS call, `false` to skip the check
   *   entirely (e.g. read-only bash commands, or a policy looked up
   *   asynchronously). `call` identifies the call being checked.
   *
   * When the gate is on, the store is consulted via `getPermission(name, input)`
   * and a permission prompt is rendered via
   * `handOver({ renderer: "permission_request", toolName, toolInput, toolCallId, toolCallUid })`.
   * `toolCallUid` is the `uid` the tool's `run` is later given for the same
   * call, so whoever answers the prompt can record something for that call
   * and the tool can find it.
   */
  requiresPermission?: boolean | ((input: I, call?: ToolCallContext) => boolean | Promise<boolean>);
  /**
   * Whether an answer also holds for the same call made again. True without
   * it: a yes lets every later call with this input through, for as long as
   * the store keeps it, and a no refuses them. With `false` each call is
   * asked about, however often it is made. For what must not happen twice on
   * one yes, such as a payment or a message.
   */
  rememberPermission?: boolean;
  /**
   * Whether a call reads records or changes them, for the actor's access
   * dials. When the call's actor carries `access`, Glove refuses every call
   * while `read` is `none`, and a `write` call while `write` is `none`.
   * Undeclared, only the first rule applies: telling a read from a write is
   * then the tool's own job.
   */
  access?: ToolAccessKind | ((input: I, call: ToolCallContext) => ToolAccessKind | Promise<ToolAccessKind>);
  /**
   * Filter what the tool returns before the model sees it: show, redact or
   * omit records the actor may not read in full. Runs on every result the
   * tool's run produced, with the input and the call, `call.actor`
   * included. If it throws, the result is withheld and the model gets an
   * error. What is saved to history and the ledger is what it returns.
   */
  redact?: ToolRedact<I>;
  unAbortable?: boolean;
  /**
   * Run this tool when the turn ends instead of when the model calls it: for
   * actions that must come after the model's reply, such as ending a call or
   * handing the conversation to someone else.
   *
   * The call's permission and input are checked when the model makes it, and
   * the model is told the call is queued, so it can finish its reply. The
   * queued calls then run in order after the final response, before the turn
   * is reported as ended. What each did is saved to history for the next turn
   * to read. A turn that is aborted or fails drops its queued calls.
   *
   * The agent loop, `GloveVoice`, `RealtimeSession` and `RealtimeAgent` all
   * honour it. Any other caller that runs the executor itself runs the tool
   * at once unless it passes a `deferral` to `executeToolStack`.
   */
  deferred?: boolean;
  /**
   * Decide, before each model request, whether this tool is offered. Absent
   * means always. A tool left out of a request is also refused if the model
   * calls it from that request's response.
   */
  include?: (context: ToolSelectionContext) => boolean | Promise<boolean>;
  /**
   * Tools that share one group object are filtered together: its `filter`
   * runs once per model request over the group's tools still in play.
   */
  group?: { readonly filter?: ToolFilter };
  /**
   * Tool implementation.
   * Input is locally validated only when `input_schema` is provided. Raw
   * `jsonSchema` tools must validate in the implementation or bridged service.
   *
   * `signal` is the active request's `AbortSignal` (the same one passed to
   * `Glove.processRequest`). Tools that perform long-running internal work
   * — most notably the subagent dispatcher, which runs a nested agent loop
   * — should forward it into that work so abort propagates all the way
   * down. The executor already wraps `run()` with an abortable race so
   * tools that ignore `signal` still don't block the executor on abort.
   * Tools marked `unAbortable: true` should ignore `signal`.
   *
   * `selection` is the context the calling model request chose its tools
   * with — every call from one response gets the same object. Absent when
   * the tool runs outside the agent loop, and for a `deferred` tool, which
   * runs after the turn's last request.
   *
   * `call` says which call this is. The executor always passes it, to
   * deferred tools too, and passes the same one again when it retries a
   * `run` that threw. Absent only when something calls `run` directly
   * without one.
   */
  run(
    input: I,
    handOver?: (request: unknown) => Promise<unknown>,
    signal?: AbortSignal,
    selection?: ToolSelectionContext,
    call?: ToolCallContext,
  ): Promise<ToolResultData>;
  /**
   * 
   * @param args customly defined args that may be used to generate the summary, e.g read 20 lines from x to y, or fetched data from google.com, something short, this will get passed into the run function to generate one and update the toolresult
   * @returns 
   */
  generateSummary?: (args: unknown) => Promise<string>
}

/** What an id source is told about the call it is asked to name. */
export type ToolCallSeed = Readonly<Pick<ToolCall, "tool_name" | "input_args" | "id">>;

/**
 * Where tool call uids come from. Glove asks once per call, when the model
 * makes it, and does the rest itself: it saves the uid with the call, puts
 * it on the result, the events and the permission request, and hands it to
 * the tool.
 *
 * The value must be a non-empty string, unique among the calls that can
 * meet in one store, and safe to save as plain data. Glove never sends it
 * to a model provider. It may be issued by a database, derived from a run
 * id, or random.
 *
 * Give one as `toolCallIds` (`new Glove({ toolCallIds })`), or implement
 * `newToolCallUid` on the store. Without either, {@link defaultToolCallIds}
 * is used. {@link resolveToolCallIds} states the order.
 */
export interface ToolCallIdAdapter {
  newToolCallUid(call: ToolCallSeed): string | Promise<string>;
}

/** What a tool is told about the call it is running under. */
export interface ToolCallContext {
  /**
   * Glove's id for this call. Unique, and the same value everywhere the call
   * appears: on the stored call (`ToolCall.uid`), its result
   * (`ToolResult.call_uid`), its events, and the permission request
   * (`toolCallUid`). It stays the same when a suspended turn is resumed,
   * in another process too, and when a `run` that threw is retried.
   */
  uid: string;
  /** The model provider's id for the call, when it gave one. Providers may reuse these. */
  id?: string;
  /** The tool name as the model called it. */
  name: string;
  /**
   * A program the agent wrote makes this call, such as code in a REPL. Its
   * arguments can hold what the program read somewhere, which the model
   * neither wrote nor saw.
   */
  program?: true;
  /**
   * Who the call runs for: the acting instance, its parents, who asked, the
   * mesh thread, and the access dials for this tool. Present when the host
   * gave the Glove an `actor`.
   */
  actor?: ToolCallActor;
  /**
   * Whose records these are, to this call, from the record owner store:
   * present when the Glove has `recordOwners` and an actor. Use
   * `recordOwnershipOf(call, refs)`, which also handles its absence.
   */
  ownership?: RecordOwnershipLookup;
}

/** What tool selection sees before a model request. */
export interface ToolSelectionContext {
  /** The messages the request is about to send, runtime context included. */
  messages: ReadonlyArray<Message>;
  /** Every registered tool, before any is left out. */
  tools: ReadonlyArray<Tool<unknown>>;
  signal?: AbortSignal;
}

/**
 * Narrow a set of tools offered to a model request. Receives the tools still
 * in play and returns the ones to keep. Tools are matched by name and keep
 * their registration order; a name that is not in play is ignored.
 */
export type ToolFilter = (
  tools: ReadonlyArray<Tool<unknown>>,
  context: ToolSelectionContext,
) => ReadonlyArray<{ readonly name: string }> | Promise<ReadonlyArray<{ readonly name: string }>>;

/** The tools a filter kept: matched by name, in the order given. */
export async function applyToolFilter<T extends { readonly name: string }>(
  filter: ToolFilter,
  tools: ReadonlyArray<T>,
  context: ToolSelectionContext,
): Promise<Array<T>> {
  const kept = new Set((await filter(tools as unknown as ReadonlyArray<Tool<unknown>>, context)).map((tool) => tool.name));
  return tools.filter((tool) => kept.has(tool.name));
}

/**
 * Adapter helper — returns whichever schema the tool provided, as JSON Schema.
 * Used by model adapters' `formatTools` to serialize tool input schemas.
 */
export function getToolJsonSchema(tool: Tool<any>, options?: { objectRoot?: boolean }): Record<string, unknown> {
  const schema = tool.jsonSchema ?? (tool.input_schema
    ? z.toJSONSchema(tool.input_schema) as Record<string, unknown>
    : { type: "object", properties: {} });
  return options?.objectRoot ? toObjectRootJsonSchema(schema) : schema;
}

/** Provider compatibility: an object-shaped wire superset of a root object union.
 * Local Zod validation and raw-schema tools' existing validation behavior are unchanged. */
export function toObjectRootJsonSchema(schema: Record<string, unknown>): Record<string, unknown> {
  // OpenAI function parameters forbid root unions. Advertise an object-shaped
  // superset on that wire; the executor still validates the original Zod union.
  const variants = schema.anyOf ?? schema.oneOf;
  if (!Array.isArray(variants) || !variants.length || schema.type && schema.type !== "object"
    || !variants.every((variant) => variant && typeof variant === "object" && variant.type === "object")) return schema;
  const common = (schema.properties ?? {}) as Record<string, unknown>;
  const properties: Record<string, unknown> = { ...common };
  const names = new Set(variants.flatMap((variant) => Object.keys(variant.properties ?? {})));
  for (const name of names) {
    const choices = variants.filter((variant) => name in (variant.properties ?? {})).map((variant) => variant.properties[name]);
    const unique = [...new Map(choices.map((choice) => [JSON.stringify(choice), choice])).values()];
    const choice = unique.length === 1 ? unique[0] : { anyOf: unique };
    properties[name] = Object.hasOwn(common, name) ? { allOf: [common[name], choice] } : choice;
  }
  const required = [...new Set([
    ...(schema.required as string[] | undefined ?? []),
    ...(variants[0].required ?? []).filter((name: string) => variants.every((variant) => variant.required?.includes(name))),
  ])];
  const { anyOf: _anyOf, oneOf: _oneOf, ...metadata } = schema;
  return { ...metadata, type: "object", properties, required,
    ...(schema.additionalProperties === undefined && variants.every((variant) => variant.additionalProperties === false && !Object.keys(variant.patternProperties ?? {}).length) ? { additionalProperties: false } : {}) };
}

/** A tool as a `model_request` reports it: what the model is told about it. */
export interface ModelRequestTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

export interface ToolCall {
  tool_name: string;
  input_args: unknown;
  /** The model provider's id. Sent back to the provider with the result; may be missing or repeat. */
  id?: string;
  /**
   * Glove's own id for the call, assigned when the model's response arrives
   * and saved with it. Never sent to a provider. Its result carries the same
   * value as `call_uid`. Absent only on calls stored before this existed;
   * those get one when they run.
   */
  uid?: string;
  /**
   * Opaque, provider-scoped state that an adapter must return unchanged on a
   * later turn. This is transport metadata, not model-visible reasoning.
   * Adapters only read their own key so fallback providers never receive it.
   */
  provider_options?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface ContentPart {
  type: "text" | "image" | "video" | "document";
  /** For text parts */
  text?: string;
  /** Optional human-facing file name. Model adapters may ignore it. */
  name?: string;
  /** For media parts (image, video, document) */
  source?: {
    type: "base64" | "url";
    media_type: string;
    data?: string;
    url?: string;
  };
}

export type InboxItemStatus = "pending" | "resolved" | "consumed";

export interface InboxItem {
  id: string;
  tag: string;
  request: string;
  response: string | null;
  status: InboxItemStatus;
  blocking: boolean;
  created_at: string;
  resolved_at: string | null;
}

export interface Message {
  sender: "user" | "agent";
  /**
   * Framework-supplied state, not a human turn. Wire roles remain adapter-compatible.
   * `host` is a request the application sent the agent itself, such as a note
   * that sends it back to work after checks fail: the model reads it like any
   * request, but no person wrote it.
   */
  framework_context?: "runtime" | "inbox" | "event" | "deferred_tools" | "host";
  /**
   * Model input only, never persisted (runtime snapshots, the blocking-inbox
   * reminder). Adapters keep prompt-cache breakpoints off these messages so
   * the cached prefix is one the next request can actually reuse.
   */
  transient?: boolean;
  /** The `key` of the history-delivered context provider that wrote this message. */
  context_key?: string;
  id?: string;
  text: string;
  /**
   * Stretches of an agent's `text` that aren't for reading, because something
   * else stands in their place (a terminal the agent wrote). The model gets
   * its text whole; {@link replyText} gives what people read.
   */
  reply_parts?: Array<ReplyPart>;
  // in cases where a user is using a hook that will rewrite the existing text, we wanna be able to still know the original message, especially in instances where we need to display it to the user
  pre_modified_text?: string;
  content?: Array<ContentPart>;
  tool_results?: Array<ToolResult>;
  /**
   * What the turn's `deferred` tool calls did when it ended, on the message
   * that reports them (`framework_context: "deferred_tools"`). The model reads
   * that message's `text`; these are the same results for a host or UI, and
   * are never sent as tool results.
   */
  deferred_tool_results?: Array<ToolResult>;
  tool_calls?: Array<ToolCall>;
  is_compaction?: boolean;
  is_compaction_request?: boolean
  /** True when this user message was synthesised by a skill injection rather than authored by a real user. */
  is_skill_injection?: boolean
  /**
   * Provider-emitted reasoning trace, captured separately from `text` so the
   * visible message stays clean. Some reasoning-model APIs (e.g. Xiaomi MiMo)
   * require this to be echoed back on subsequent turns when the assistant turn
   * made tool calls. Adapters that don't recognise the field ignore it.
   */
  reasoning_content?: string
  /**
   * Opaque, provider-scoped response state that must survive conversation
   * persistence and be echoed only by the adapter that produced it.
   */
  provider_options?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

export interface PromptRequest {
  messages: Array<Message>;
  tools?: Array<Tool<unknown>>;
}

export interface ModelPromptResult {
  messages: Array<Message>;
  tokens_in: number;
  tokens_out: number;
  /**
   * Every token of the request's prompt, whether served from the prompt cache
   * or not: how full the context was. Adapters whose `tokens_in` leaves cached
   * tokens out (Anthropic, Bedrock) set it; when it is absent, `tokens_in` is
   * the whole prompt, as OpenAI-compatible providers count it.
   */
  prompt_tokens?: number;
  /**
   * Tokens written to the prompt cache this request (the cache-write premium).
   * Populated by adapters that surface prompt-cache usage (Anthropic, Bedrock,
   * and OpenAI-compatible providers that report `cached_tokens`). Undefined
   * when caching is off or the provider doesn't report it.
   */
  cache_creation_input_tokens?: number;
  /**
   * Tokens served from the prompt cache this request (billed at the reduced
   * cache-read rate). See {@link ModelPromptResult.cache_creation_input_tokens}.
   */
  cache_read_input_tokens?: number;
  /**
   * Why the reply ended, as the provider said it (`end_turn`, `stop`,
   * `tool_calls`, `length`, `max_tokens`, …). When an adapter leaves it out,
   * Glove takes the `stop_reason` of the adapter's `model_response` /
   * `model_response_complete` event.
   */
  stop_reason?: string;
  /**
   * True when the reply stopped because it reached the output token limit
   * (the adapter's `maxTokens`), so it is incomplete. The built-in adapters
   * set it; when it is absent, Glove reads `stop_reason` with
   * {@link isOutputLimitStop}. An adapter whose provider spells this some
   * other way sets it.
   */
  output_limit_reached?: boolean;
  /** Set by Glove: the `request_id` of the model request this result answers. */
  request_id?: string;
}

/**
 * True for a stop reason that means the reply reached the output token
 * limit: `length` (OpenAI-compatible APIs, Gemini's and OpenRouter's
 * included), `max_tokens` (Anthropic, Bedrock), `MAX_TOKENS` (Gemini) and
 * `max_output_tokens` (the OpenAI Responses API's incomplete reason).
 */
export function isOutputLimitStop(stop_reason: string | null | undefined): boolean {
  if (!stop_reason) return false;
  const reason = stop_reason.toLowerCase();
  return reason === "length" || reason === "max_tokens" || reason === "max_output_tokens";
}

/**
 * True for a stop reason that means the model, or the provider's safety
 * filter, declined to answer: `refusal` (Anthropic), `content_filter`
 * (OpenAI-compatible APIs), `content_filtered` and `guardrail_intervened`
 * (Bedrock) and `sensitive` (GLM). An adapter whose provider spells this some
 * other way reports `refusal`.
 */
export function isDeclinedStop(stop_reason: string | null | undefined): boolean {
  if (!stop_reason) return false;
  const reason = stop_reason.toLowerCase();
  return reason === "refusal" || reason.startsWith("content_filter") || reason === "guardrail_intervened" || reason === "sensitive";
}

/** Whether `result` stopped at the output token limit: the adapter's flag, else its stop reason. */
export function outputLimitReached(result: Pick<ModelPromptResult, "stop_reason" | "output_limit_reached">): boolean {
  return result.output_limit_reached ?? isOutputLimitStop(result.stop_reason);
}

/**
 * The whole prompt, for a provider whose input count leaves out the tokens
 * read from or written to its prompt cache (Anthropic, Bedrock): what an
 * adapter reports as {@link ModelPromptResult.prompt_tokens}.
 */
export function wholePrompt(input: number, cacheRead?: number, cacheWrite?: number): number {
  return input + (cacheRead ?? 0) + (cacheWrite ?? 0);
}

// ─── Transient model errors ──────────────────────────────────────────────────

/** How Glove resends a model request that failed on a transient error. */
export interface ModelRetryOptions {
  /** The most times one request is sent again. Default 2; 0 turns retrying off. */
  retries?: number;
  /** The wait before the first retry, doubled for each one after it (up to 30 s). Default 1000 ms. */
  delayMs?: number;
}

const RETRIED_BY_TRANSPORT = Symbol.for("glove.model-error.retried-by-transport");

/**
 * Mark an error that the adapter's own transport has already retried (an
 * SDK with retries of its own, such as the OpenAI, Anthropic and AWS SDKs
 * before a response starts), so Glove does not send the request again on
 * top of that. Returns the error. The built-in adapters mark what their SDK
 * retried; a custom adapter whose transport retries can do the same.
 */
export function markRetriedByTransport<E>(error: E): E {
  if (error && typeof error === "object") {
    try {
      Object.defineProperty(error, RETRIED_BY_TRANSPORT, { value: true, configurable: true });
    } catch {
      // A frozen error stays unmarked and may be retried once more.
    }
  }
  return error;
}

/** True for an error {@link markRetriedByTransport} marked. */
export function isRetriedByTransport(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as Record<symbol, unknown>)[RETRIED_BY_TRANSPORT]);
}

const TRANSIENT_CODES = new Set([
  "ECONNRESET", "ETIMEDOUT", "EPIPE", "ECONNABORTED", "EAI_AGAIN", "ENETUNREACH", "ENETDOWN", "EHOSTUNREACH",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "ERR_STREAM_PREMATURE_CLOSE",
]);
const TRANSIENT_MESSAGES = [
  "fetch failed", "socket hang up", "other side closed", "premature close", "connection reset",
  "network error", "networkerror", "failed to fetch", "load failed", "network connection was lost",
];
/** Error types an API reports inside a stream that broke off (Anthropic, OpenAI-compatible). */
const TRANSIENT_ERROR_TYPES = new Set(["overloaded_error", "api_error", "rate_limit_error", "server_error", "internal_server_error", "service_unavailable"]);
/** AWS exceptions a Bedrock stream can end with. */
const TRANSIENT_ERROR_NAMES = new Set(["ThrottlingException", "ModelStreamErrorException", "ServiceUnavailableException", "InternalServerException"]);

/**
 * The HTTP status an error carries, when it is an error status. A numeric
 * `code` counts: an error event inside a stream (OpenRouter's, for one) puts
 * the upstream status there, and Node's own codes are strings.
 */
function httpStatus(error: Record<string, any>): number | undefined {
  for (const status of [error.status, error.statusCode, error.$metadata?.httpStatusCode, error.response?.status, error.code, error.error?.code]) {
    if (typeof status === "number" && status >= 400 && status <= 599) return status;
  }
  return undefined;
}

/**
 * True when a failed model request is worth sending again: a dropped
 * connection or stream (undici's `fetch failed` / `terminated`, `socket hang
 * up`, ECONNRESET, ETIMEDOUT, EPIPE, …), HTTP 408, 429 or 5xx, or an error
 * event that broke off a stream (`overloaded_error`, `server_error`, AWS
 * throttling and stream exceptions). Never an abort, any other 4xx, or an
 * error the adapter's transport already retried ({@link markRetriedByTransport}).
 * The error and its `cause` chain are read.
 */
export function isTransientModelError(error: unknown): boolean {
  if (!error || typeof error !== "object" || isRetriedByTransport(error)) return false;
  let current: unknown = error;
  for (let depth = 0; current && typeof current === "object" && depth < 6; depth++) {
    const e = current as Record<string, any>;
    if (e.name === "AbortError" || e.name === "APIUserAbortError") return false;
    const status = httpStatus(e);
    if (status !== undefined) return status === 408 || status === 429 || (status >= 500 && status <= 599);
    if (TRANSIENT_ERROR_NAMES.has(e.name) || e.$fault === "server" || e.$retryable) return true;
    if (typeof e.code === "string" && TRANSIENT_CODES.has(e.code)) return true;
    const type = e.error?.error?.type ?? e.error?.type ?? e.type;
    if (typeof type === "string" && TRANSIENT_ERROR_TYPES.has(type)) return true;
    const message = typeof e.message === "string" ? e.message.toLowerCase() : "";
    if (message === "terminated" || TRANSIENT_MESSAGES.some((text) => message.includes(text))) return true;
    current = e.cause;
  }
  return false;
}

function retryDelay(baseMs: number, attempt: number): number {
  const delay = Math.min(Math.max(0, baseMs) * 2 ** attempt, 30_000);
  return Math.round(delay * (0.8 + Math.random() * 0.4));
}

/** Resolve after `ms`, or reject with an AbortError as soon as `signal` aborts. */
function wait(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new AbortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => { clearTimeout(timer); reject(new AbortError()); };
    const timer = setTimeout(() => { signal?.removeEventListener("abort", onAbort); resolve(); }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

// ─── Prompt caching ────────────────────────────────────────────────────────

/**
 * Cache lifetime for an ephemeral prompt-cache breakpoint. Only honoured by
 * providers that expose a TTL knob (Anthropic first-party + Anthropic-compatible
 * proxies, and OpenRouter when routing to Anthropic models). Bedrock uses its
 * own checkpoint TTL and OpenAI/Gemini/DeepSeek cache automatically with no TTL
 * control — `ttl` is ignored there.
 */
export type PromptCacheTTL = "5m" | "1h";

/**
 * Fine-grained prompt-caching options. Pass `true` on a model adapter / factory
 * to enable caching with sensible defaults, or this object to tune it.
 */
export interface PromptCacheOptions {
  /** Cache lifetime. Defaults to "5m". */
  ttl?: PromptCacheTTL;
}

/**
 * Prompt-cache configuration accepted by the model factories and adapters.
 *
 * - `undefined` / `false` (default): caching is not requested. Adapters still
 *   surface any cache usage the provider reports (e.g. OpenAI's automatic
 *   caching), but place no cache breakpoints.
 * - `true`: enable caching with defaults — adapters place cache breakpoints on
 *   the stable prefix (tools + system prompt) and the latest conversation turn.
 * - object: enable caching with the supplied {@link PromptCacheOptions}.
 */
export type PromptCacheConfig = boolean | PromptCacheOptions;

/** Normalized prompt-cache settings used internally by the adapters. */
export interface ResolvedPromptCache {
  enabled: boolean;
  ttl: PromptCacheTTL;
}

/** Normalize a {@link PromptCacheConfig} into {@link ResolvedPromptCache}. */
export function resolvePromptCache(
  config?: PromptCacheConfig,
): ResolvedPromptCache {
  if (config === undefined || config === false) {
    return { enabled: false, ttl: "5m" };
  }
  if (config === true) {
    return { enabled: true, ttl: "5m" };
  }
  return { enabled: true, ttl: config.ttl ?? "5m" };
}

/**
 * Indices of the messages whose last content block should carry a
 * conversation prompt-cache breakpoint.
 *
 * A breakpoint on a transient message caches a prefix no later request
 * contains, so every write is wasted. Instead this returns the last persisted
 * message and, when transient messages sit inside the conversation (context
 * frozen before the request's message), the last persisted message before
 * them: that prefix is exactly what the next request will start with.
 */
export function promptCacheAnchors(messages: ReadonlyArray<Message>): number[] {
  let last = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (!messages[i].transient) { last = i; break; }
  }
  if (last < 0) return [];
  const firstTransient = messages.findIndex((m) => m.transient);
  if (firstTransient < 0 || firstTransient > last) return [last];
  for (let i = firstTransient - 1; i >= 0; i--) {
    if (!messages[i].transient) return [i, last];
  }
  return [last];
}

/**
 * True when the user turn an OpenAI-style adapter will end on carries no
 * transient context. Consecutive user messages merge into that one turn, so
 * request-frozen context before the request's message counts too.
 */
export function latestTurnIsPersisted(messages: ReadonlyArray<Message>): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.sender !== "user" || m.tool_results?.length) return true;
    if (m.transient) return false;
  }
  return true;
}

export interface ModelAdapter {
  name: string;

  prompt(
    request: PromptRequest,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult>;

  setSystemPrompt(systemPrompt: string): void
}

/**
 * A model adapter, or a sync function that returns one. The function is
 * called before every model request — compaction's too — so it can choose a
 * different adapter each time. Whichever adapter a request goes to is given
 * the system prompt just before the call.
 */
export type ModelSource = ModelAdapter | (() => ModelAdapter);

/** When and how the conversation is compacted. */
export interface CompactionConfig {
  /** The most model calls one request may make. Default 120. */
  max_turns?: number;
  /** What the model is asked when it summarises the conversation. */
  compaction_instructions: string;
  /** Tokens consumed before the conversation is compacted. Default 100 000. */
  compaction_context_limit?: number;
}

/**
 * A compaction config, or a sync function that returns one. The function is
 * called each time a setting is read — the turn limit before every model
 * call, the token limit after each response, the instructions when
 * compaction runs.
 */
export type CompactionConfigSource = CompactionConfig | (() => CompactionConfig);

// custom store for holding all data for the context component
export interface StoreAdapter {
  identifier: string;

  getMessages(): Promise<Array<Message>>

  appendMessages(msgs: Array<Message>): Promise<void>

  getTokenCount(): Promise<number>

  addTokens(args: TokenConsumptionCounter): Promise<void>

  /**
   * Optional. Return the cumulative token consumption for the session,
   * including prompt-cache reads/writes when the store tracks them. Lets
   * downstream clients read aggregate usage for billing without replaying the
   * `token_consumption` event stream. `MemoryStore` implements this.
   */
  getTokenConsumption?(): Promise<TokenConsumptionCounter>

  getTurnCount(): Promise<number>

  incrementTurn(): Promise<void>

  resetCounters(): Promise<void> // reset token and turn counts without deleting messages

  /**
   * Optional. How many tokens the context held at the latest model request:
   * its prompt and its reply. Compaction is decided on this, so a store that
   * keeps it lets a later process (a new run of the same conversation) decide
   * before its first request. Without it, the observer keeps the number in
   * memory. `MemoryStore` implements both.
   */
  getContextTokens?(): Promise<number | undefined>
  setContextTokens?(tokens: number): Promise<void>

  // Tasks (optional)
  getTasks?(): Promise<Array<Task>>
  addTasks?(tasks: Array<Task>): Promise<void>
  updateTask?(taskId: string, updates: Partial<Pick<Task, "status" | "content" | "activeForm">>): Promise<void>

  // Permissions (optional)
  //
  // `input` is the model-supplied tool input for this specific call. Stores
  // can decide whether to scope decisions per-input (e.g. exact-match on a
  // canonical form) or treat all calls to a tool uniformly (ignore `input`).
  // The default `MemoryStore` keys decisions on `(toolName, JSON.stringify(input ?? null))`,
  // so distinct inputs prompt independently.
  getPermission?(toolName: string, input?: unknown): Promise<PermissionStatus>
  setPermission?(toolName: string, status: PermissionStatus, input?: unknown): Promise<void>

  // Inbox (optional)
  getInboxItems?(): Promise<Array<InboxItem>>
  addInboxItem?(item: InboxItem): Promise<void>
  updateInboxItem?(itemId: string, updates: Partial<Pick<InboxItem, "status" | "response" | "resolved_at">>): Promise<void>
  getResolvedInboxItems?(): Promise<Array<InboxItem>>

  // subagent store
  // durable means the subagent can continue to get the same store with full message history from past interactions
  createSubAgentStore?(namespace: string, durable?: boolean): Promise<StoreAdapter>

  /**
   * Issue the uid for a tool call. A store that implements this is where
   * tool call ids come from, unless a `ToolCallIdAdapter` was given
   * explicitly (`toolCallIds`). See {@link ToolCallIdAdapter} for what the
   * value has to be. Glove saves the uid with the call through
   * `appendMessages`, so the store need not record it here; it can, if it
   * keeps its own table of calls.
   */
  newToolCallUid?(call: ToolCallSeed): string | Promise<string>
}

export interface TokenConsumptionCounter {
  tokens_in: number
  tokens_out: number
  /**
   * Tokens written to the prompt cache (the cache-write premium). Optional —
   * present only when the model adapter surfaced prompt-cache usage. Forwarded
   * on the `token_consumption` subscriber event and persisted by stores that
   * track it (e.g. `MemoryStore.getTokenConsumption`), so downstream clients
   * can use it for billing / cost attribution.
   */
  cache_creation_input_tokens?: number
  /**
   * Tokens served from the prompt cache (billed at the reduced cache-read
   * rate). See {@link TokenConsumptionCounter.cache_creation_input_tokens}.
   */
  cache_read_input_tokens?: number
}
export class Context {
  store: StoreAdapter;
  constructor(store: StoreAdapter) {
    this.store = store;
  }

  async getMessages() {
    const storedMessages = await this.store.getMessages()
    const afterCompaction = splitAtLastCompaction(storedMessages)
    return afterCompaction
  }

  async appendMessages(msgs: Array<Message>) {
    await this.store.appendMessages(msgs)
  }

  async getTasks(): Promise<Array<Task>> {
    if (!this.store.getTasks) return [];
    return await this.store.getTasks();
  }

  async addTasks(tasks: Array<Task>): Promise<void> {
    if (!this.store.addTasks) return;
    await this.store.addTasks(tasks);
  }

  async updateTask(taskId: string, updates: Partial<Pick<Task, "status" | "content" | "activeForm">>): Promise<void> {
    if (!this.store.updateTask) return;
    await this.store.updateTask(taskId, updates);
  }

  async getInboxItems(): Promise<Array<InboxItem>> {
    if (!this.store.getInboxItems) return [];
    return await this.store.getInboxItems();
  }

  async addInboxItem(item: InboxItem): Promise<void> {
    if (!this.store.addInboxItem) return;
    await this.store.addInboxItem(item);
  }

  async updateInboxItem(itemId: string, updates: Partial<Pick<InboxItem, "status" | "response" | "resolved_at">>): Promise<void> {
    if (!this.store.updateInboxItem) return;
    await this.store.updateInboxItem(itemId, updates);
  }

  async getResolvedInboxItems(): Promise<Array<InboxItem>> {
    if (!this.store.getResolvedInboxItems) return [];
    return await this.store.getResolvedInboxItems();
  }
}

export class PromptMachine {
  context: Context;
  systemPrompt: string;
  subscribers: Array<SubscriberAdapter> = [];
  enableToolResultSummary: boolean = false
  /** The most times a request that failed on a transient error is sent again. 0 turns retrying off. */
  modelRetries: number = 2
  /** The wait before the first retry of a request, doubled for each one after it (up to 30 s). */
  modelRetryDelayMs: number = 1000
  /** Where the uid of each call the model makes comes from. */
  toolCallIds: ToolCallIdAdapter;
  /** Read each reply ahead of the subscribers. See {@link ReplyReader}. */
  replyReaders: ReadonlySet<ReplyReader> = new Set();
  /** Replies that were read and are neither saved nor dropped yet, by `request_id`. */
  private readings = new Map<string, ReplyReading>();
  private source: ModelSource;

  constructor(model: ModelSource, ctx: Context, systemPrompt: string, enableToolResultSummary?: boolean, toolCallIds?: ToolCallIdAdapter) {
    this.context = ctx;
    this.toolCallIds = resolveToolCallIds(toolCallIds, ctx.store);
    this.systemPrompt = systemPrompt;
    this.source = model;
    if (typeof model !== "function") model.setSystemPrompt(systemPrompt);
    this.enableToolResultSummary = enableToolResultSummary ?? false
  }

  /** The adapter a request would go to now: the model function's answer, when one was given. */
  get model(): ModelAdapter {
    return typeof this.source === "function" ? this.source() : this.source;
  }

  /** Replace the model with an adapter, or with a function asked before every request. */
  set model(model: ModelSource) {
    this.source = model;
    if (typeof model !== "function") model.setSystemPrompt(this.systemPrompt);
  }

  /** The model as it was given: the adapter, or the function. */
  get modelSource(): ModelSource {
    return this.source;
  }

  /**
   * Send one request. The adapter is given this machine's system prompt in
   * the same synchronous step as the call: an adapter can be shared — with a
   * subagent, another run, or a model function's other callers — and holds
   * one prompt at a time, which the built-in adapters read before their
   * first await.
   */
  private send(adapter: ModelAdapter, request: PromptRequest, stream: NotifySubscribersFunction, signal?: AbortSignal) {
    adapter.setSystemPrompt(this.systemPrompt);
    return adapter.prompt(request, stream, signal);
  }

  addSubscriber(subscriber: SubscriberAdapter) {
    this.subscribers.push(subscriber);
  }

  removeSubscriber(subscriber: SubscriberAdapter) {
    const idx = this.subscribers.indexOf(subscriber);
    if (idx !== -1) this.subscribers.splice(idx, 1);
  }

  notifySubscribers: NotifySubscribersFunction = async (event_name, event_data) => {
    await Promise.all(
      this.subscribers.map((s) => s.record(event_name, event_data)),
    );
  };

  summarizeOlderToolResults(messages: Array<Message>): Array<Message> {
    let lastUserMessageIdx = -1;

    for (let i = messages.length - 1; i >= 0; i--){
      const message = messages[i]
      if (message.sender == "user" && !message.tool_results &&
          !message.framework_context && !message.is_skill_injection &&
          !message.is_compaction && !message.is_compaction_request) {
        lastUserMessageIdx = i
        break;
      }
    }

    return messages.map((message, i) => {
      if (i > lastUserMessageIdx) return message;
  
      if (message.sender !== "user" || !message.tool_results?.length) return message;

      return {
        ...message,
        tool_results: message.tool_results.map((result) => {
          if (result.result.summary) {
            return {
              ...result,
              result: {
                ...result.result,
                data: result.result.summary
              }
            }
          }
          return result
        })
      }
      
    })
    
  }

  /**
   * Send one request, and send it again when it fails on a transient error
   * ({@link isTransientModelError}): up to `modelRetries` times, waiting
   * `modelRetryDelayMs` before the first retry and twice as long before each
   * one after it. Each attempt is a request of its own, with its own
   * `request_id`; `model_request_retry` tells subscribers that what the
   * failed attempt streamed is discarded. An abort is never retried.
   * `continues` says the reply goes on from one that was cut off.
   */
  async run(messages: Array<Message>, tools?: Array<Tool<unknown>>, signal?: AbortSignal, continues = false): Promise<ModelPromptResult> {
    const prunedMessages = this.enableToolResultSummary ? this.summarizeOlderToolResults(messages) : messages
    const request = { messages: prunedMessages, tools };
    // Retries go to the adapter the request was first sent to.
    const adapter = this.model;
    const retries = Math.max(0, Math.floor(this.modelRetries || 0));
    for (let attempt = 0; ; attempt++) {
      const streamed: StreamedOutput = { text: "", calls: [] };
      const request_id = newRequestId();
      try {
        return await this.attempt(adapter, request, request_id, streamed, signal, continues);
      } catch (error) {
        const aborted = signal?.aborted || (error instanceof Error && error.name === "AbortError");
        const final = aborted || attempt >= retries || !isTransientModelError(error);
        await this.dropReplies(final ? "failed" : "retried");
        if (final) throw error;
        const delay_ms = retryDelay(this.modelRetryDelayMs, attempt);
        // A subscriber's failure must not turn a recoverable request into a failed one.
        await this.notifySubscribers("model_request_retry", {
          request_id,
          attempt: attempt + 1,
          max_retries: retries,
          delay_ms,
          error: error instanceof Error ? error.message : String(error),
          discarded_text: streamed.text,
          discarded_tool_calls: streamed.calls,
        }).catch(() => undefined);
        await wait(delay_ms, signal);
      }
    }
  }

  /** One attempt at a request: what `run` did before requests were retried. */
  private async attempt(
    adapter: ModelAdapter,
    request: PromptRequest,
    request_id: string,
    streamed: StreamedOutput,
    signal: AbortSignal | undefined,
    continues: boolean,
  ): Promise<ModelPromptResult> {
    const prunedMessages = request.messages;
    const tools = request.tools;
    const summarising = prunedMessages.at(-1)?.is_compaction_request === true;
    // A summary is for the model, not something the agent says to the person.
    const reading = summarising ? undefined : readReply(this.replyReaders, { request_id, continues });
    if (reading) this.readings.set(request_id, reading);
    // What the adapter streams says which request it belongs to: a subagent's
    // requests run while its parent's tool call waits, on the same subscribers.
    // A call is given its uid when the adapter first reports it, so the
    // `tool_use` event and the stored call carry the same one.
    const ids = this.toolCallIds;
    const announced = new Map<string, string[]>();
    const emit: NotifySubscribersFunction = (event_name, event_data) =>
      this.notifySubscribers(event_name, STREAMED_EVENTS.has(event_name) ? { ...event_data, request_id } as typeof event_data : event_data);
    // An id source may take time (a store that issues ids). Adapters do not
    // all wait for one event before sending the next, so once an id is being
    // waited for, later events queue behind it and arrive in the order sent.
    let waiting: Promise<void> | undefined;
    let failure: { error: unknown } | undefined;
    const announce = async (call: SubscriberEventDataMap["tool_use"], issued: string | Promise<string>) => {
      let uid: string;
      try {
        uid = toolCallUidFrom(await issued);
      } catch (error) {
        // The adapter may not be listening for this. The request fails with it once the adapter returns.
        failure ??= { error };
        return;
      }
      const uids = announced.get(call.id);
      if (uids) uids.push(uid); else announced.set(call.id, [uid]);
      streamed.calls.push({ id: call.id, uid, name: call.name });
      await emit("tool_use", { ...call, uid });
    };
    const deliver: NotifySubscribersFunction = (event_name, event_data) => {
      // Kept so a retry can say what this attempt streamed, and so a stop
      // reason reported only on the response event still reaches the loop.
      if (event_name === "text_delta") {
        streamed.text += (event_data as SubscriberEventDataMap["text_delta"]).text ?? "";
      } else if (event_name === "model_response" || event_name === "model_response_complete") {
        streamed.stop_reason = (event_data as SubscriberEventDataMap["model_response"]).stop_reason ?? streamed.stop_reason;
      }
      if (event_name !== "tool_use") {
        if (!waiting) return emit(event_name, event_data);
        const sent = waiting.then(() => emit(event_name, event_data));
        waiting = sent.catch(() => undefined);
        return sent;
      }
      const call = event_data as SubscriberEventDataMap["tool_use"];
      let issued: string | Promise<string>;
      try {
        issued = call.uid ?? ids.newToolCallUid({ tool_name: call.name, input_args: call.input, id: call.id });
      } catch (error) {
        issued = Promise.reject(error);
      }
      // The usual case: the id is ready at once and nothing is queued ahead.
      if (!waiting && typeof issued === "string" && issued) {
        const uids = announced.get(call.id);
        if (uids) uids.push(issued); else announced.set(call.id, [issued]);
        streamed.calls.push({ id: call.id, uid: issued, name: call.name });
        return emit("tool_use", { ...call, uid: issued });
      }
      const sent = (waiting ?? Promise.resolve()).then(() => announce(call, issued));
      waiting = sent.catch(() => undefined);
      return sent;
    };
    const reply = reading && new ReplyStream(reading, deliver);
    const stream = reply?.receive ?? deliver;
    const send = async (): Promise<ModelPromptResult> => {
      let result: ModelPromptResult;
      try {
        result = await this.send(adapter, request, stream, signal);
        await reply?.finish(result);
      } catch (error) {
        // Everything this attempt streamed reaches subscribers before anything a retry sends.
        await waiting;
        throw error;
      }
      await waiting;
      if (failure) throw failure.error;
      await identifyToolCalls(result.messages, ids, announced);
      const stop_reason = result.stop_reason ?? streamed.stop_reason;
      return { ...result, request_id, ...(stop_reason !== undefined && { stop_reason }) };
    };
    const observers = this.subscribers.filter((s) => s.modelRequests);
    if (!observers.length) return await send();

    const notify: NotifySubscribersFunction = async (event_name, event_data) => {
      await Promise.all(observers.map((s) => s.record(event_name, event_data)));
    };
    const model = adapter.name;
    await notify("model_request", {
      request_id,
      model,
      purpose: summarising ? "compaction" : "turn",
      system_prompt: this.systemPrompt,
      messages: prunedMessages,
      tools: (tools ?? []).map(requestTool),
    });
    const started = Date.now();
    let result: ModelPromptResult;
    try {
      result = await send();
    } catch (error) {
      const aborted = signal?.aborted || (error instanceof Error && error.name === "AbortError");
      // The model call's own error is the one to surface, not a subscriber's.
      await notify("model_request_end", {
        request_id,
        model,
        duration_ms: Date.now() - started,
        status: aborted ? "aborted" : "error",
        error: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined);
      throw error;
    }
    await notify("model_request_end", {
      request_id,
      model,
      duration_ms: Date.now() - started,
      status: "success",
      messages: result.messages,
      tokens_in: result.tokens_in,
      tokens_out: result.tokens_out,
      ...(result.cache_read_input_tokens != null && { cache_read_input_tokens: result.cache_read_input_tokens }),
      ...(result.cache_creation_input_tokens != null && { cache_creation_input_tokens: result.cache_creation_input_tokens }),
    });
    return result;
  }

  /**
   * Finish reading the reply in `result`, which is about to be saved. Its
   * messages come back with what was taken out marked on them
   * (`reply_parts`). `continued` says the model is sent back to go on with a
   * reply that was cut off; `again` asks for it to be sent back to put
   * something right.
   */
  async settleReply(result: ModelPromptResult, state: { readonly continued: boolean }): Promise<{ messages: Array<Message>; again: boolean }> {
    const reading = result.request_id === undefined ? undefined : this.readings.get(result.request_id);
    if (!reading) return { messages: result.messages, again: false };
    this.readings.delete(result.request_id!);
    const text = replyTextOf(result.messages);
    const lead = reasoningLead(text, leadingReasoning(result.messages));
    const settled = await reading.settle(text.slice(lead.length), state);
    const parts = (settled.parts ?? []).map((part) => ({ ...part, start: part.start + lead.length, end: part.end + lead.length }));
    return { messages: placeParts(result.messages, parts), again: settled.again === true };
  }

  /** Let go of every reply that was read and will not be saved. */
  async dropReplies(reason: "retried" | "failed"): Promise<void> {
    const readings = [...this.readings.values()];
    this.readings.clear();
    // The error that ended the reply is the one to surface.
    for (const reading of readings) await Promise.resolve(reading.drop(reason)).catch(() => undefined);
  }
}

/** The text of a reply, over all its messages. */
function replyTextOf(messages: ReadonlyArray<Message>): string {
  return messages.filter((message) => message.sender === "agent").map((message) => message.text ?? "").join("");
}

function leadingReasoning(messages: ReadonlyArray<Message>): string {
  return messages.find((message) => message.sender === "agent")?.reasoning_content ?? "";
}

/**
 * Passes what an adapter reports about a reply through its reader, so that
 * subscribers get only the text people read. Reasoning goes past the reader:
 * nothing in it counts as something the agent said.
 */
class ReplyStream {
  /** The reply's text so far as subscribers have it, without reasoning. */
  private readable = "";
  /** Reasoning the adapter reported as such. */
  private reasoning = "";
  private readonly front = new LeadingThought();
  private streamed = false;
  private ended = false;

  constructor(private readonly reading: ReplyReading, private readonly deliver: NotifySubscribersFunction) {}

  readonly receive: NotifySubscribersFunction = (event_name, event_data) => {
    if (event_name === "text_delta") {
      const chunk = event_data as SubscriberEventDataMap["text_delta"];
      if (chunk.reasoning) {
        this.reasoning += chunk.text ?? "";
        return this.deliver(event_name, event_data);
      }
      this.streamed = true;
      return this.read(this.front.split(chunk.text ?? ""));
    }
    if (event_name === "model_response" || event_name === "model_response_complete") {
      const response = event_data as SubscriberEventDataMap["model_response"];
      const sent = this.end(response.text ?? "", isOutputLimitStop(response.stop_reason));
      const text = reasoningLead(response.text ?? "", this.reasoning) + this.readable;
      const reported = this.deliver(event_name, { ...event_data, text });
      return Promise.all([sent, reported]).then(() => undefined);
    }
    return this.deliver(event_name, event_data);
  };

  /** For an adapter that reports nothing: the reply is read from what it returned. */
  async finish(result: ModelPromptResult): Promise<void> {
    this.reasoning ||= leadingReasoning(result.messages);
    await this.end(replyTextOf(result.messages), outputLimitReached(result));
  }

  private end(text: string, cutOff: boolean): Promise<void> {
    if (this.ended) return Promise.resolve();
    this.ended = true;
    if (this.streamed) {
      return Promise.all([this.read(this.front.end()), this.pass(this.reading.end({ cutOff }), true)]).then(() => undefined);
    }
    // An adapter that doesn't stream hands over the whole text at once, and
    // reports it once: no chunk of it goes out on its own.
    return this.pass([...this.reading.text(text.slice(reasoningLead(text, this.reasoning).length)), ...this.reading.end({ cutOff })], false);
  }

  private read({ thought, text }: { readonly thought: string; readonly text: string }): Promise<void> {
    const sent = [
      ...(thought ? [this.deliver("text_delta", { text: thought, reasoning: true })] : []),
      ...(text ? [this.pass(this.reading.text(text), true)] : []),
    ];
    return Promise.all(sent).then(() => undefined);
  }

  private pass(outputs: ReadonlyArray<ReplyOutput>, stream: boolean): Promise<void> {
    const sent: Array<Promise<void>> = [];
    for (const output of outputs) {
      if (typeof output !== "string") sent.push(this.deliver(output.type, output.data as never));
      else if (output) {
        this.readable += output;
        if (stream) sent.push(this.deliver("text_delta", { text: output }));
      }
    }
    return Promise.all(sent).then(() => undefined);
  }
}

// Tools are converted once; a request offers the same tool objects again and again.
const requestTools = new WeakMap<Tool<unknown>, ModelRequestTool>();
function requestTool(tool: Tool<unknown>): ModelRequestTool {
  let described = requestTools.get(tool);
  if (!described) {
    described = { name: tool.name, description: tool.description, input_schema: getToolJsonSchema(tool) };
    requestTools.set(tool, described);
  }
  return described;
}

/** What one attempt at a request streamed to subscribers. */
interface StreamedOutput {
  text: string;
  calls: Array<{ id: string; uid?: string; name: string }>;
  stop_reason?: string;
}

/** Events an adapter emits during a request, tagged with its `request_id`. */
const STREAMED_EVENTS: ReadonlySet<string> = new Set(["text_delta", "tool_use", "model_response", "model_response_complete", "terminal_draft"]);

let requestCount = 0;
function newRequestId(): string {
  const random = globalThis.crypto?.randomUUID?.();
  return random ?? `req_${Date.now().toString(36)}_${(requestCount++).toString(36)}`;
}

/**
 * The default source of tool call uids: a random `tc_…` value. It needs no
 * storage and works in a browser and in Node. Used when neither an explicit
 * `toolCallIds` nor the store issues ids.
 */
export const defaultToolCallIds: ToolCallIdAdapter = {
  newToolCallUid() {
    const random = globalThis.crypto?.randomUUID?.();
    return `tc_${random ?? `${Date.now().toString(36)}_${(requestCount++).toString(36)}_${Math.random().toString(36).slice(2)}`}`;
  },
};

/**
 * Which id source applies, in this order:
 *
 * 1. `explicit`, when one was given (`toolCallIds` on Glove, PromptMachine or Executor);
 * 2. the store, when it implements `newToolCallUid`;
 * 3. {@link defaultToolCallIds}.
 */
export function resolveToolCallIds(explicit?: ToolCallIdAdapter, store?: StoreAdapter): ToolCallIdAdapter {
  if (explicit) return explicit;
  if (store?.newToolCallUid) return { newToolCallUid: (call) => store.newToolCallUid!(call) };
  return defaultToolCallIds;
}

function toolCallUidFrom(value: unknown): string {
  if (typeof value !== "string" || !value) {
    throw new Error("A tool call id source returned no id: newToolCallUid must return a non-empty string.");
  }
  return value;
}

/** Ask `ids` for the uid of `call`, and check that it gave one. For runtimes that run tools without the Executor. */
export async function issueToolCallUid(ids: ToolCallIdAdapter, call: ToolCallSeed): Promise<string> {
  return toolCallUidFrom(await ids.newToolCallUid({ tool_name: call.tool_name, input_args: call.input_args, ...(call.id !== undefined ? { id: call.id } : {}) }));
}

/**
 * Give every tool call in `messages` its `uid`, in place, asking `ids` for
 * each new one. A call that has one keeps it. `announced` holds the uids
 * already given out for calls a `tool_use` event reported, by provider id
 * and in order, so the stored call gets the uid its event carried.
 */
export async function identifyToolCalls(messages: ReadonlyArray<Message>, ids: ToolCallIdAdapter, announced?: Map<string, string[]>): Promise<void> {
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) {
      if (call.uid !== undefined) continue;
      call.uid = (call.id !== undefined ? announced?.get(call.id)?.shift() : undefined) ?? await issueToolCallUid(ids, call);
    }
  }
}

/** What a tool is told about `call`. The call must have its `uid` already. */
export function toolCallContext(call: ToolCall): ToolCallContext {
  if (call.uid === undefined) throw new Error(`Tool call "${call.tool_name}" has no uid. Give it one with issueToolCallUid or identifyToolCalls first.`);
  return { uid: call.uid, ...(call.id !== undefined ? { id: call.id } : {}), name: call.tool_name };
}

/**
 * True when `result` answers `call`. Glove's own ids decide when both sides
 * have them; the provider's id is the fallback for history stored before
 * calls had a `uid`.
 */
export function toolResultAnswers(result: Pick<ToolResult, "call_id" | "call_uid">, call: Pick<ToolCall, "id" | "uid">): boolean {
  if (result.call_uid !== undefined && call.uid !== undefined) return result.call_uid === call.uid;
  return result.call_id !== undefined && result.call_id === call.id;
}

// e.g if a tool call is requesting additional info from the user, perharps will create custom tool for this, but the good thing is this does not need to  be hardcoded into the sdk
export type HandOverFunction = (input: unknown) => Promise<unknown>;

/**
 * Tool name of the auto-registered subagent dispatch tool. The Executor
 * recognises calls to this tool name and brackets them with
 * `subagent_invoked` / `subagent_completed` events so subscribers see
 * symmetric brackets even when a subagent run is aborted or errors out.
 */
export const SUBAGENT_DISPATCH_TOOL_NAME = "glove_invoke_subagent";

/**
 * How one pass over the tool stack treats `deferred` tools. With `queue`, a
 * call to one is checked and acknowledged, then handed over instead of run.
 * With `settling`, the stack holds calls queued that way: they run now, and
 * the permission decided when they were queued is not asked for again.
 * With neither, a deferred tool runs like any other.
 */
export interface ToolDeferral {
  queue?: (call: ToolCall) => void;
  settling?: boolean;
}

/** Why a turn's queued calls did not run. */
export type DeferredDropReason = "aborted" | "failed" | "abandoned";

const DEFERRED_DROP_MESSAGES: Record<DeferredDropReason, string> = {
  aborted: "Did not run: the turn it was queued in was aborted before it ended.",
  failed: "Did not run: the turn it was queued in failed before it ended.",
  abandoned: "Did not run: the turn it was queued in was suspended and never resumed.",
};

/**
 * What the model is told when its call to a `deferred` tool is queued. For
 * runtimes that answer tool calls without the Executor.
 */
export function deferredToolAcknowledgement(name: string): string {
  return `Queued: ${name} runs once this turn ends, after your final reply. It has not run yet, and you do not need to call it again.`;
}

const DEFERRED_RESULTS_OPEN = `<deferred_tool_results note="Tool calls queued during the turn above. Each one ran, or was dropped, when that turn ended.">`;
const DEFERRED_RESULTS_CLOSE = "</deferred_tool_results>";

/** True for the message that reports what a turn's deferred tool calls did, with any store. */
export function isDeferredToolResultsMessage(message: Pick<Message, "framework_context" | "text">): boolean {
  if (message.framework_context) return message.framework_context === "deferred_tools";
  // Stores that drop `framework_context` still keep the whole wrapper.
  return message.text.startsWith(`${DEFERRED_RESULTS_OPEN}\n`) && message.text.endsWith(`\n${DEFERRED_RESULTS_CLOSE}`);
}

/**
 * The message that tells the model what its queued calls did. Results are
 * escaped so a tool's output cannot close the tags or pose as framework markup.
 */
export function deferredToolResultsMessage(results: ReadonlyArray<ToolResult>): Message {
  const entries = results.map(({ tool_name, call_id, result }) => {
    const attrs = [
      `tool="${escapeXml(tool_name)}"`,
      ...(call_id ? [`call_id="${escapeXml(call_id)}"`] : []),
      `status="${result.status}"`,
    ].join(" ");
    const data = result.data == null ? "" : typeof result.data === "string" ? result.data : JSON.stringify(result.data);
    const body = [result.message, data].filter(Boolean).join("\n");
    // Element text: quotes stay as they are, so JSON output stays readable.
    const text = body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `<deferred_tool_result ${attrs}>\n${text}\n</deferred_tool_result>`;
  });
  return {
    sender: "user",
    framework_context: "deferred_tools",
    text: [DEFERRED_RESULTS_OPEN, ...entries, DEFERRED_RESULTS_CLOSE].join("\n"),
    deferred_tool_results: [...results],
  };
}

export class Executor {
  tools: Array<Tool<any>> = [];
  toolCallStack: Array<ToolCall> = [];
  subscribers: Array<SubscriberAdapter> = [];
  MAX_RETRIES: number = 3

  private store?: StoreAdapter;
  /** Where the uid comes from for a call that reaches the executor without one. */
  toolCallIds: ToolCallIdAdapter;
  /**
   * Who each call runs for. Asked once per call; the result is the
   * `actor` on the call's context and events, and its `access` is checked
   * before the permission gate.
   */
  actor?: ToolCallActorSource;
  /** Who created each external record; claimed from results, looked up through `call.ownership`. */
  recordOwners?: RecordOwnerStore;
  /** Rules the host applies to every call. See {@link ToolCallGuard}. */
  guards: ReadonlySet<ToolCallGuard> = new Set();
  /**
   * Calls the person has just agreed to, by uid. An unset permission lets
   * such a call run this once and stays unset; a denied one still refuses it.
   */
  approved: ReadonlySet<string> = new Set();

  constructor(MAX_RETRIES?: number, store?: StoreAdapter, toolCallIds?: ToolCallIdAdapter, actor?: ToolCallActorSource, recordOwners?: RecordOwnerStore) {
    this.MAX_RETRIES = MAX_RETRIES ?? 3
    this.store = store;
    this.toolCallIds = resolveToolCallIds(toolCallIds, store);
    this.actor = actor;
    this.recordOwners = recordOwners;
  }

  /** The context a tool is given for `call`: its ids, and its actor when there is one. */
  private async contextFor(call: ToolCall): Promise<ToolCallContext> {
    const context = toolCallContext(call);
    const actor = await resolveToolCallActor(this.actor, {
      tool_name: call.tool_name,
      input_args: call.input_args,
      uid: context.uid,
      ...(call.id !== undefined ? { id: call.id } : {}),
    });
    if (!actor) return context;
    const owners = this.recordOwners;
    if (!owners) return { ...context, actor };
    const ownership: RecordOwnershipLookup = async (refs) => {
      const stamps = await owners.owners(refs);
      return refs.map((_, index) => stamps[index] ? recordOwnership(actor, stamps[index]) : "undetermined");
    };
    return { ...context, actor, ownership };
  }

  /** Keep who created the records a call reports as created. A failed claim leaves them undetermined: less reach, never more. */
  private async claimCreatedRecords(result: ToolResultData, call: ToolCallContext): Promise<void> {
    if (!this.recordOwners) return;
    const claims = createdRecordClaims(result, call);
    if (!claims.length) return;
    try {
      await this.recordOwners.claim(claims);
    } catch {
      // Unclaimed records read as undetermined, which only "all" reaches.
    }
  }

  /** Why the actor's access rules this call out, or undefined when it does not. */
  private async accessRefusal(tool: Tool<any>, input: unknown, call: ToolCallContext): Promise<string | undefined> {
    const access = call.actor?.access;
    if (!access) return undefined;
    if (access.read === "none") return `Refused: you have no access to "${tool.name}".`;
    if (access.write !== "none" || tool.access === undefined) return undefined;
    const kind = typeof tool.access === "function" ? await tool.access(input, call) : tool.access;
    return kind === "write" ? `Refused: you may read with "${tool.name}" but not change anything.` : undefined;
  }

  /** Run the tool's `redact` on a result its run produced. A redaction that throws withholds the result. */
  private async redactResult(tool: Tool<any>, result: ToolResultData, input: unknown, call: ToolCallContext): Promise<ToolResultData> {
    if (!tool.redact) return result;
    try {
      return await tool.redact(result, { input, call });
    } catch (error) {
      return {
        status: "error",
        data: null,
        message: `The result of "${tool.name}" was withheld because filtering it failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  private async checkPermission(tool: Tool<any>, input: unknown, handOver: HandOverFunction | undefined, call: ToolCallContext): Promise<boolean> {
    // Resolve `requiresPermission` against this specific input. Function form
    // lets a single tool gate writes but not reads (e.g. bash) without
    // store-side rules.
    const gate = typeof tool.requiresPermission === "function"
      ? Boolean(await tool.requiresPermission(input, call))
      : Boolean(tool.requiresPermission);
    if (!gate) return true;
    if (!this.store?.getPermission || !this.store?.setPermission) return true;

    const status = await takePermission(this.store, tool, input);
    if (status === "granted") return true;
    if (status === "denied") return false;
    if (this.approved.has(call.uid)) return true;

    // status is "unset" — ask the user via handOver
    if (!handOver) return true;

    const result = await handOver({
      renderer: 'permission_request',
      toolName: tool.name,
      toolInput: input,
      ...(call.id ? { toolCallId: call.id } : {}),
      toolCallUid: call.uid,
    });
    const allowed = Boolean(result);
    await keepPermission(this.store, tool, input, allowed);
    return allowed;
  }

  registerTool(tool: Tool<any>) {
    this.tools.push(tool);
  }

  /**
   * Atomically replace a caller-owned set of tools.
   *
   * The array reference is swapped instead of mutated so a model request that
   * already captured the previous registry can finish against a stable tool
   * surface while the next request sees the refreshed one.
   */
  replaceTools(previousNames: Iterable<string>, nextTools: ReadonlyArray<Tool<any>>) {
    const removed = new Set([...previousNames].map((name) => name.toLowerCase()));
    const nextNames = new Set<string>();
    for (const tool of nextTools) {
      const name = tool.name.toLowerCase();
      if (nextNames.has(name)) {
        throw new Error(`Cannot register duplicate tool "${tool.name}".`);
      }
      nextNames.add(name);
    }

    const firstRemoved = this.tools.findIndex((tool) => removed.has(tool.name.toLowerCase()));
    const retained = this.tools.filter((tool) => !removed.has(tool.name.toLowerCase()));
    const collision = retained.find((tool) => nextNames.has(tool.name.toLowerCase()));
    if (collision) {
      throw new Error(`Cannot replace tool "${collision.name}" because it is owned by another registry.`);
    }

    const insertionIndex = firstRemoved < 0
      ? retained.length
      : this.tools
          .slice(0, firstRemoved)
          .filter((tool) => !removed.has(tool.name.toLowerCase())).length;
    this.tools = [
      ...retained.slice(0, insertionIndex),
      ...nextTools,
      ...retained.slice(insertionIndex),
    ];
  }

  addSubscriber(subscriber: SubscriberAdapter) {
    this.subscribers.push(subscriber);
  }

  removeSubscriber(subscriber: SubscriberAdapter) {
    const idx = this.subscribers.indexOf(subscriber);
    if (idx !== -1) this.subscribers.splice(idx, 1);
  }

  notifySubscribers: NotifySubscribersFunction = async (event_name, event_data) => {
    await Promise.all(
      this.subscribers.map((s) => s.record(event_name, event_data)),
    );
  };

  /**
   * Fire `subagent_completed` for a finished subagent dispatch call. No-op
   * for non-dispatch tools or for malformed inputs (the call without a
   * `name` would never have produced an open-bracket either).
   */
  private maybeCloseSubagentBracket(
    call: ToolCall,
    status: "success" | "error",
    message?: string,
  ) {
    if (call.tool_name !== SUBAGENT_DISPATCH_TOOL_NAME) return;
    const args = call.input_args as { name?: string } | undefined;
    if (!args?.name) return;
    this.notifySubscribers("subagent_completed", {
      name: args.name,
      status,
      message,
      ...(call.id ? { call_id: call.id } : {}),
      ...(call.uid ? { call_uid: call.uid } : {}),
    });
  }

  /** Queue `call` for `executeToolStack`, which gives it a `uid` if it has none. */
  addToolCallToStack(call: ToolCall) {
    this.toolCallStack.push(call);
  }

  /**
   * The implementation each call this executor queued was checked against.
   * Another executor (a resumed turn in a new agent, a restart) has no entry
   * for the call and runs it by name.
   */
  private acknowledgedTools = new WeakMap<ToolCall, Tool<any>>();

  /**
   * Run the queued calls. `offered` names the tools the request that made
   * them was given: a call to any other tool is answered as unknown, so a
   * tool left out of a request cannot be called from its response. Omitted,
   * every registered tool can run. `selection` is that request's selection
   * context, handed to each tool's `run`. `deferral` says what happens to
   * `deferred` tools; without it they run like any other.
   */
  async executeToolStack(handOver?: HandOverFunction, signal?: AbortSignal, offered?: ReadonlyArray<string>, selection?: ToolSelectionContext, deferral?: ToolDeferral) {
    // can send error report back to the agent when it fails

    const toolResults: Array<ToolResult> = [];
    const offeredNames = offered && new Set(offered.map((name) => name.toLowerCase()));
    // Looked up live, so a tool replaced mid-stack runs as its newest version.
    const callable = () => offeredNames
      ? this.tools.filter((t) => offeredNames.has(t.name.toLowerCase()))
      : this.tools;

    // Stamped centrally rather than at each of the seven places a result is
    // pushed: the duration belongs to the call, not to the outcome, and
    // attaching it per-branch is how one branch ends up missing it.
    let startedAt = Date.now();
    // Set per call before its result is emitted.
    let actor: ToolCallActor | undefined;
    let redacted = false;
    const emitResult = () => {
      const latest = toolResults.at(-1)!;
      latest.duration_ms = Date.now() - startedAt;
      // Aliased onto a COPY, not onto `latest`: that object is pushed into the
      // message history and persisted, and the stored shape is `ToolResult` —
      // widening it would put two spellings of the same field into everyone's
      // store. The event is where the two spellings are useful, because it is
      // the only place a consumer has to line results up against `tool_use`
      // (which carries `id`/`name`).
      return this.notifySubscribers("tool_use_result", {
        ...latest, id: latest.call_id, uid: latest.call_uid, name: latest.tool_name,
        ...(actor ? { actor } : {}),
        ...(redacted ? { redacted: true } : {}),
      });
    };
    const refuse = async (call: ToolCall, reason: ToolRefusalReason, message: string) => {
      await this.notifySubscribers("tool_use_refused", {
        ...(call.id ? { id: call.id } : {}),
        uid: call.uid!,
        name: call.tool_name,
        input: call.input_args,
        reason,
        message,
        ...(actor ? { actor } : {}),
      });
    };

    for (const [index, call] of this.toolCallStack.entries()) {
      startedAt = Date.now();
      actor = undefined;
      redacted = false;
      // The model's calls arrive with a uid. One built by hand may not have one yet.
      call.uid ??= await issueToolCallUid(this.toolCallIds, call);
      const tool = callable().find(
        (t) => t.name.toLowerCase() == call.tool_name.toLowerCase(),
      );

      // Skip abortable tools when signal is aborted, but let unAbortable
      // tools through so they run to completion (e.g. checkout form).
      if (signal?.aborted && !tool?.unAbortable) {
        toolResults.push({
          tool_name: call.tool_name,
          call_id: call.id,
          call_uid: call.uid,
          result: {
            status: "aborted",
            message: "Tool execution was aborted by the user.",
            data: null,
          },
        });
        await emitResult();
        continue;
      }

      if (!tool) {
        // Naming the alternatives is the whole value of this message. Without
        // them a model that guessed a plausible name — `ask_user`, `search` —
        // has nothing to correct towards, and the observed behaviour is that
        // it guesses again, several times, before giving up on the capability
        // entirely. The list is what it already has in its tool definitions,
        // but repeating it here is cheap and lands at the moment of the miss.
        const available = callable().map((t) => t.name);
        const near = available.filter(
          (n) => n.includes(call.tool_name) || call.tool_name.includes(n),
        );
        const message =
          `No tool called ${call.tool_name} exists.` +
          (near.length ? ` Did you mean ${near.join(" or ")}?` : "") +
          (available.length ? ` Available tools: ${available.join(", ")}.` : " No tools are registered.");
        // It exists but this request was not given it: hidden or filtered
        // out. The model is told only what it would be told of any unknown
        // name; the host hears it was refused.
        if (offeredNames && this.tools.some((t) => t.name.toLowerCase() == call.tool_name.toLowerCase())) {
          actor = (await this.contextFor(call)).actor;
          await refuse(call, "unavailable", message);
        }
        toolResults.push({
          result: {
            status: "error",
            data: null,
            message,
          },
          tool_name: call.tool_name,
          call_id: call.id,
          call_uid: call.uid,
        });
        await emitResult();

        continue;
      }

      // The queue-time permission was given to one implementation. If the
      // name now resolves to another (`replaceTools` ran in between), that
      // decision does not carry over, and nobody is left to ask.
      const acknowledged = deferral?.settling ? this.acknowledgedTools.get(call) : undefined;
      if (acknowledged && acknowledged !== tool) {
        toolResults.push({
          tool_name: call.tool_name,
          call_id: call.id,
          call_uid: call.uid,
          result: {
            status: "error",
            data: null,
            message: `Did not run: the tool "${call.tool_name}" was replaced after this call was queued, so the check it passed no longer applies.`,
          },
        });
        await emitResult();
        continue;
      }

      // One object for every check and attempt, so a retried run sees the same call.
      const context = await this.contextFor(call);
      actor = context.actor;

      if (!deferral?.settling) {
        const refusal = await this.accessRefusal(tool, call.input_args, context);
        if (refusal) {
          await refuse(call, "access", refusal);
          toolResults.push({
            tool_name: call.tool_name,
            call_id: call.id,
            call_uid: call.uid,
            result: { status: "error", data: null, message: refusal },
          });
          await emitResult();
          continue;
        }

        const guarded = await guardRefusal(this.guards, { tool, input: call.input_args, call: context });
        if (guarded) {
          await refuse(call, "guard", guarded.message);
          toolResults.push({
            tool_name: call.tool_name,
            call_id: call.id,
            call_uid: call.uid,
            result: { status: "error", data: guarded.data ?? null, message: guarded.message },
          });
          await emitResult();
          continue;
        }
      }

      let permitted: boolean;
      try {
        permitted = deferral?.settling || await this.checkPermission(tool, call.input_args, handOver, context);
      } catch (error) {
        if (!isToolPermissionDeferred(error)) throw error;
        // Nothing past this call runs. The ones before it keep their results.
        const pending = this.toolCallStack.slice(index);
        this.toolCallStack = [];
        throw new TurnSuspended(error, toolResults, pending);
      }
      if (!permitted) {
        const message = `Permission denied for tool "${call.tool_name}". The user has not granted permission to run this tool.`;
        await refuse(call, "permission", message);
        toolResults.push({
          tool_name: call.tool_name,
          call_id: call.id,
          call_uid: call.uid,
          result: {
            status: "error",
            message,
            data: null,
          },
        });
        await emitResult();
        continue;
      }

      let validatedInput: unknown = call.input_args;

      if (tool.input_schema) {
        const parsed_input = tool.input_schema.safeParse(call.input_args);

        if (!parsed_input.success) {
          toolResults.push({
            tool_name: call.tool_name,
            call_id: call.id,
            call_uid: call.uid,
            result: {
              status: "error",
              message: "TOOL_INPUT_INVALID",
              data: `Failed to validate the input args provided for the tool:: ${JSON.stringify(z.treeifyError(parsed_input.error))}`,
            },
          });

          await emitResult();

          continue;
        }
        validatedInput = parsed_input.data;
      }

      if (tool.deferred && deferral?.queue) {
        // Checked and validated now, so the model hears of a refusal or a bad
        // input while it can still react. The run waits for the turn's end,
        // and so does the call's `tool_use_result`.
        this.acknowledgedTools.set(call, tool);
        deferral.queue(call);
        toolResults.push({
          tool_name: call.tool_name,
          call_id: call.id,
          call_uid: call.uid,
          result: { status: "success", data: deferredToolAcknowledgement(tool.name) },
          duration_ms: Date.now() - startedAt,
          deferred: true,
        });
        await this.notifySubscribers("tool_use_deferred", {
          ...(call.id ? { id: call.id } : {}),
          uid: call.uid,
          name: call.tool_name,
          input: validatedInput,
        });
        continue;
      }

      // Fire the open-bracket for subagent invocations here — once we've
      // passed all skip conditions and are about to actually run the
      // dispatcher. The matching close-bracket fires below in the result
      // handlers (success, error, and abort), guaranteeing 1:1 symmetry
      // even when the executor's abortablePromise wrapper short-circuits
      // the dispatcher's own promise.
      if (call.tool_name === SUBAGENT_DISPATCH_TOOL_NAME) {
        const args = call.input_args as { name?: string; prompt?: string } | undefined;
        if (args?.name) {
          this.notifySubscribers("subagent_invoked", {
            name: args.name,
            prompt: args.prompt ?? "",
            ...(call.id ? { call_id: call.id } : {}),
            ...(call.uid ? { call_uid: call.uid } : {}),
          });
        }
      }

      // The call runs now: after the calls ahead of it, its permission check
      // and validation. `tool_use` marked when the model asked for it.
      await this.notifySubscribers("tool_use_start", {
        ...(call.id ? { id: call.id } : {}),
        uid: call.uid,
        name: call.tool_name,
        input: validatedInput,
        waited_ms: Date.now() - startedAt,
        ...(actor ? { actor } : {}),
      });

      let toolRunEffect = Effect.tryPromise({
        try: async () => {
          // Only check abort signal for abortable tools
          if (signal?.aborted && !tool.unAbortable) throw new AbortError();
          const result = tool.unAbortable ?
            await tool.run(validatedInput, handOver, signal, selection, context) :
            await abortablePromise(signal, tool.run(validatedInput, handOver, signal, selection, context));

          // add tool result summary to make future tool calls more efficient and less token consuming
          if (tool.generateSummary && result.generateSummaryArgs) {
            result.summary = await tool.generateSummary(result.generateSummaryArgs)
          }
          return result
        },
        catch(e) {
          return e
        }
      })

      let retriedEffect = Effect.retry(toolRunEffect, {
        times: this.MAX_RETRIES,
        // Allow retries for unAbortable tools even when signal is aborted
        // A refusal is the tool's answer, not a failure: asking again changes nothing.
        while: (error) => !isToolCallRefused(error) && (!signal?.aborted || !!tool.unAbortable),
      })
      let toolResult = await Effect.runPromise(Effect.either(retriedEffect))
      if (Either.isRight(toolResult)) await this.claimCreatedRecords(toolResult.right, context);
      if (Either.isRight(toolResult) && tool.redact) {
        toolResult = Either.right(await this.redactResult(tool, toolResult.right, validatedInput, context));
        redacted = true;
      } else if (Either.isLeft(toolResult) && isToolCallRefused(toolResult.left)) {
        await refuse(call, "tool", toolResult.left.message);
      }

      let wasAborted = false;

      Either.match(toolResult, {
        onLeft: (error) => {
          // Detect abort: custom AbortError, native DOMException, or signal already aborted
          const isAbort =
            error instanceof AbortError ||
            (error instanceof Error && error.name === "AbortError") ||
            signal?.aborted;

          if (isAbort) {
            wasAborted = true;
            toolResults.push({
              tool_name: call.tool_name,
              call_id: call.id,
              call_uid: call.uid,
              result: {
                status: "aborted",
                message: "Tool execution was aborted by the user.",
                data: null,
              },
            });
            emitResult();
            this.maybeCloseSubagentBracket(call, "error", "Subagent run aborted by the user.");
            return;
          }

          if (isToolCallRefused(error)) {
            toolResults.push({
              tool_name: call.tool_name,
              call_id: call.id,
              call_uid: call.uid,
              result: { status: "error", data: null, message: error.message },
            });
            emitResult();
            this.maybeCloseSubagentBracket(call, "error", error.message);
            return;
          }

          toolResults.push({
            tool_name: call.tool_name,
            call_id: call.id,
            call_uid: call.uid,
            result: {
              status: "error",
              message:
                `Failed to run tool successfully. Tool Errored out with ${error}, after ${this.MAX_RETRIES}/${this.MAX_RETRIES} retries. ABORT EXECUTION`,
              data: null,
            },
          });

          emitResult();
          this.maybeCloseSubagentBracket(call, "error", `Subagent dispatcher errored: ${error}`);
        },
        onRight: (value: ToolResultData) => {
          toolResults.push({
            tool_name: call.tool_name,
            call_id: call.id,
            call_uid: call.uid,
            result: value,
          });

          emitResult();
          this.maybeCloseSubagentBracket(
            call,
            value.status === "success" ? "success" : "error",
            value.message,
          );
        },
      })

      // Exit the loop if aborted (only for abortable tools)
      if (wasAborted) break;

    }

    this.toolCallStack = [];

    return toolResults;
  }

  /**
   * Answer queued calls that will not run, because their turn did not end
   * normally. Each gets an `aborted` result, reported as `tool_use_result`.
   */
  async dropDeferredCalls(calls: ReadonlyArray<ToolCall>, reason: DeferredDropReason): Promise<Array<ToolResult>> {
    const results: Array<ToolResult> = calls.map((call) => ({
      tool_name: call.tool_name,
      call_id: call.id,
      call_uid: call.uid,
      result: { status: "aborted", message: DEFERRED_DROP_MESSAGES[reason], data: null },
      duration_ms: 0,
    }));
    for (const result of results) {
      await this.notifySubscribers("tool_use_result", { ...result, id: result.call_id, uid: result.call_uid, name: result.tool_name });
    }
    return results;
  }
}

export class Observer {
  ESCAPE_COMPACTION_THRESHOLD = 90 // for model tool calls and results to escape being compacted
  store: StoreAdapter;
  context: Context;
  prompt: PromptMachine;
  subscribers: Array<SubscriberAdapter> = []
  private config: CompactionConfigSource;
  /** Values set on the observer itself, which win over the config. */
  private overrides: Partial<CompactionConfig> = {};

  /**
   * `compaction` is the compaction instructions, with the turn and token
   * limits after them; or a whole {@link CompactionConfigSource} — a config,
   * or a function read each time a setting is needed — which takes the place
   * of those three arguments.
   */
  constructor(
    store: StoreAdapter,
    ctx: Context,
    prmpt: PromptMachine,
    compaction: string | CompactionConfigSource,
    max_turns?: number,
    context_compaction_limit?: number,
    escape_compaction_threshold?:number
  ) {
    this.store = store;
    this.context = ctx;
    this.prompt = prmpt;
    this.config = typeof compaction === "string"
      ? { compaction_instructions: compaction, max_turns, compaction_context_limit: context_compaction_limit }
      : compaction;
    this.ESCAPE_COMPACTION_THRESHOLD = escape_compaction_threshold ?? this.ESCAPE_COMPACTION_THRESHOLD
  }

  private get settings(): Partial<CompactionConfig> {
    return (typeof this.config === "function" ? this.config() : this.config) ?? {};
  }

  /** The most model calls one request may make. */
  get MAX_TURNS(): number {
    return this.overrides.max_turns ?? this.settings.max_turns ?? 120;
  }

  set MAX_TURNS(value: number) {
    this.overrides.max_turns = value;
  }

  /** Tokens consumed before the conversation is compacted. */
  get CONTEXT_COMPACTION_LIMIT(): number {
    return this.overrides.compaction_context_limit ?? this.settings.compaction_context_limit ?? 100_000;
  }

  set CONTEXT_COMPACTION_LIMIT(value: number) {
    this.overrides.compaction_context_limit = value;
  }

  /** What the model is asked when it summarises the conversation. */
  get COMPACTION_INSTRUCTIONS(): string {
    return this.overrides.compaction_instructions ?? this.settings.compaction_instructions ?? "";
  }

  set COMPACTION_INSTRUCTIONS(value: string) {
    this.overrides.compaction_instructions = value;
  }

  addSubscriber(subscriber: SubscriberAdapter) {
    this.subscribers.push(subscriber);
  }

  removeSubscriber(subscriber: SubscriberAdapter) {
    const idx = this.subscribers.indexOf(subscriber);
    if (idx !== -1) this.subscribers.splice(idx, 1);
  }

  notifySubscribers: NotifySubscribersFunction = async (event_name, event_data) => {
    await Promise.all(
      this.subscribers.map((s) => s.record(event_name, event_data)),
    );
  };

  setCompactionInstructions(instruction: string) {
    this.COMPACTION_INSTRUCTIONS = instruction;
  }

  setMaxTurns(new_max: number) {
    this.MAX_TURNS = new_max;
  }

  setContextCompactionLimit(new_compaction_limit: number) {
    this.CONTEXT_COMPACTION_LIMIT = new_compaction_limit;
  }
  async turnComplete() {
    await this.store.incrementTurn();
  }

  async getCurrentTurns() {
    const current_turns = await this.store.getTurnCount();
    return current_turns ?? 0;
  }

  async addTokensConsumed(args: TokenConsumptionCounter) {
    await this.store.addTokens(args)
    await this.notifySubscribers("token_consumption", {
      consumption: args
    })
  }

  /**
   * Tokens consumed since the counters were last reset: every request's whole
   * prompt and reply added up. This is what the conversation cost, not how
   * full its context is; compaction reads {@link getContextTokens}.
   */
  async getCurrentTokenConsumption() {
    const res = await this.store.getTokenCount() 
    return res
  }

  /** How full the context was at the latest model request, in memory when the store doesn't keep it. */
  private contextTokens: number | undefined;

  /**
   * How many tokens the context held at the latest model request: its whole
   * prompt and its reply. Undefined before the conversation's first request
   * that reported usage.
   */
  async getContextTokens(): Promise<number | undefined> {
    if (this.contextTokens === undefined && this.store.getContextTokens) this.contextTokens = await this.store.getContextTokens();
    return this.contextTokens;
  }

  /**
   * Notes how full the context was at a model request, from its usage. A
   * request whose adapter reported no usage leaves the last reading as it was.
   */
  async recordContext(result: Pick<ModelPromptResult, "tokens_in" | "tokens_out" | "prompt_tokens">): Promise<void> {
    const prompt = result.prompt_tokens ?? result.tokens_in ?? 0;
    const tokens = prompt + (result.tokens_out ?? 0);
    if (tokens <= 0) return;
    await this.setContextTokens(tokens);
  }

  private async setContextTokens(tokens: number): Promise<void> {
    this.contextTokens = tokens;
    await this.store.setContextTokens?.(tokens);
  }

  async isCompactionImminent() {
    const tokens = await this.getContextTokens() ?? 0;

    if (tokens >= (this.CONTEXT_COMPACTION_LIMIT * this.ESCAPE_COMPACTION_THRESHOLD)/100) return true;

    return false;
  }

  async tryCompaction(current?: Message) {
    const tokens = await this.getContextTokens() ?? 0;

    if (tokens < this.CONTEXT_COMPACTION_LIMIT) return;

    return this.runCompactionNow(current);
  }

  /**
   * Summarise the conversation and continue from the summary. `current` is the
   * request being worked on when compaction runs partway through one. The
   * model sees nothing from before the summary, so the summary carries the
   * person's request word for word, and the host's note too when the agent is
   * working from one; otherwise only the summary's retelling of them is left,
   * and the model can lose what it was asked.
   */
  async runCompactionNow(current?: Message) {
    const current_token_consumption = await this.getContextTokens() ?? await this.getCurrentTokenConsumption();

    await this.notifySubscribers("compaction_start", {
      current_token_consumption
    })

    const history = await this.context.getMessages()
    const written = await this.writeSummary(history)
    const summaryText = written.text || fallbackSummary(await this.store.getMessages(), history)

    // Preserve pending inbox items across compaction
    const pendingInbox = (await this.context.getInboxItems()).filter(
      (item) => item.status === "pending"
    );
    const blocks = [compactionSummaryText(summaryText)];
    if (pendingInbox.length > 0) {
      const items = pendingInbox.map((item) =>
        frameworkBlock("item", item.request, { tag: item.tag, blocking: item.blocking ? "true" : "false" }));
      blocks.push(frameworkBlock("inbox", items.join("\n"), { status: "pending", note: "Being monitored by external services" }));
    }
    if (current) blocks.push(...await this.requestBlocks(current));

    const summaryMessage: Message = {
      sender: "user",
      text: blocks.join("\n\n"),
      is_compaction: true
    }

    await this.store.resetCounters()
    await this.context.appendMessages([summaryMessage])
    await this.store.addTokens({
      tokens_in: 0,
      tokens_out: written.result.tokens_out
    })
    // Until the next request measures it, the context is about the summary's size.
    await this.setContextTokens(Math.max(1, Math.ceil(summaryMessage.text.length / 4)))
    const result = written.result
    
    await this.notifySubscribers("compaction_end", {
      current_token_consumption: result.tokens_out,
      summary_message: summaryMessage,
      // Compaction is its own model request. Report that request's exact usage
      // rather than making hosts infer it from the cumulative context counter
      // sent with compaction_start. The latter contains usage from earlier
      // requests and billing it again double-counts an entire session.
      consumption: {
        tokens_in: result.tokens_in,
        tokens_out: result.tokens_out,
        ...(result.cache_creation_input_tokens !== undefined
          ? { cache_creation_input_tokens: result.cache_creation_input_tokens }
          : {}),
        ...(result.cache_read_input_tokens !== undefined
          ? { cache_read_input_tokens: result.cache_read_input_tokens }
          : {}),
      }
    })
    
  }

  /**
   * Asks the model for the summary. A summary cut off at the output limit is
   * continued, and an empty one (a reasoning model can spend the whole limit
   * thinking) is asked for again, briefly. A declined one is not: the answer
   * would be the same, and its text is no summary. Returns the text, empty
   * when no attempt wrote one, and the usage of every request added up.
   */
  private async writeSummary(history: Array<Message>): Promise<{ text: string; result: ModelPromptResult }> {
    const request: Message = { sender: "user", text: this.COMPACTION_INSTRUCTIONS, is_compaction_request: true };
    const parts: string[] = [];
    let total: ModelPromptResult = { messages: [], tokens_in: 0, tokens_out: 0 };
    let messages: Array<Message> = [...history, request];
    for (let attempt = 0; attempt < SUMMARY_ATTEMPTS; attempt++) {
      const result = await this.prompt.run(messages);
      total = addUsage(total, result);
      if (isDeclinedStop(result.stop_reason)) break;
      const text = result.messages.filter((m) => m.sender == "agent").map((m) => m.text).join("\n").trim();
      if (text) parts.push(text);
      const cut = outputLimitReached(result);
      if (text && !cut) break;
      messages = [
        ...history,
        request,
        ...(parts.length ? [{ sender: "agent" as const, text: parts.join("\n") }] : []),
        {
          sender: "user",
          is_compaction_request: true,
          text: parts.length
            ? "Your summary stopped at the output limit. Continue it from exactly where it stopped, without repeating anything."
            : "No summary came back. Write the summary now, as plain text, and keep it brief: what the work is, what is done, what is left.",
        },
      ];
    }
    return { text: parts.join("\n"), result: total };
  }

  /**
   * The request being worked on, word for word, for a summary. When `current`
   * is a note the host sent the agent back with, the person's own latest
   * request goes first: it may sit before the last compaction, outside the
   * history the model sees.
   */
  private async requestBlocks(current: Message): Promise<string[]> {
    const note = current.framework_context === "host" && current.text.trim() ? current : undefined;
    const person = note ? latestTrigger(await this.store.getMessages()) : current;
    const blocks: string[] = [];
    if (person?.text.trim()) blocks.push(frameworkBlock("request", person.text, { note: "The request being worked on, word for word" }));
    if (note) blocks.push(frameworkBlock("host-note", note.text, { note: "The note the agent was sent back to work with, word for word" }));
    return blocks;
  }
}

/** How many times compaction asks for a summary before it writes one of its own. */
const SUMMARY_ATTEMPTS = 3;

/** Two requests' usage, added up. */
function addUsage(a: ModelPromptResult, b: ModelPromptResult): ModelPromptResult {
  const sum = (x?: number, y?: number) => (x === undefined && y === undefined ? undefined : (x ?? 0) + (y ?? 0));
  const cacheRead = sum(a.cache_read_input_tokens, b.cache_read_input_tokens);
  const cacheWrite = sum(a.cache_creation_input_tokens, b.cache_creation_input_tokens);
  return {
    messages: b.messages,
    tokens_in: a.tokens_in + (b.tokens_in ?? 0),
    tokens_out: a.tokens_out + (b.tokens_out ?? 0),
    ...(cacheRead !== undefined ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cache_creation_input_tokens: cacheWrite } : {}),
  };
}

/**
 * Text Glove writes into the conversation itself, as an XML element, so the
 * model can tell it from anything a person wrote: `<tag a="1">\nbody\n</tag>`.
 * Attribute values are escaped; the body is kept as written.
 */
export function frameworkBlock(tag: string, body: string, attributes: Readonly<Record<string, string | number | undefined>> = {}): string {
  return `${frameworkTag(tag, attributes)}\n${body}\n</${tag}>`;
}

/** The opening tag of a {@link frameworkBlock}, for content that holds media between the tags. */
export function frameworkTag(tag: string, attributes: Readonly<Record<string, string | number | undefined>> = {}): string {
  const attrs = Object.entries(attributes)
    .filter((entry): entry is [string, string | number] => entry[1] !== undefined)
    .map(([key, value]) => ` ${key}="${String(value).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"`)
    .join("");
  return `<${tag}${attrs}>`;
}

/** A compaction summary as the model reads it. */
export function compactionSummaryText(summary: string): string {
  return frameworkBlock("conversation-summary", summary, { note: "Earlier work in this conversation, summarised. The conversation continues from here." });
}

/** Inbox items that came back, as the agent is told of them. */
export function resolvedInboxText(items: ReadonlyArray<InboxItem>): string {
  return frameworkBlock("inbox", items.map((item) =>
    frameworkBlock("item", `Request: ${item.request}\nResponse: ${item.response ?? ""}`, { tag: item.tag, resolved_at: item.resolved_at ?? undefined })
  ).join("\n"), { status: "resolved", count: items.length });
}

/** Blocking inbox items still out, as the agent is reminded of them. */
export function pendingBlockingInboxText(items: ReadonlyArray<InboxItem>): string {
  return frameworkBlock("inbox", items.map((item) =>
    frameworkBlock("item", item.request, { tag: item.tag, posted: item.created_at })
  ).join("\n"), { status: "pending", blocking: items.length, note: "You cannot proceed with actions that depend on these results" });
}

/** Characters kept of each of the person's requests in a summary Glove writes itself. */
const FALLBACK_REQUEST_CHARS = 2_000;
/** How many of the person's latest requests that summary keeps. */
const FALLBACK_REQUESTS = 10;

/**
 * The summary when the model wrote none: the person's latest requests and the
 * agent's last words before compaction. Much is lost, but not what was asked.
 */
function fallbackSummary(stored: ReadonlyArray<Message>, history: ReadonlyArray<Message>): string {
  const clip = (text: string) => (text.length > FALLBACK_REQUEST_CHARS ? `${text.slice(0, FALLBACK_REQUEST_CHARS)}…` : text);
  const requests = stored
    .filter((m) => m.sender === "user" && !m.tool_results?.length && !m.framework_context && !m.is_compaction && !m.is_compaction_request && m.text.trim())
    .slice(-FALLBACK_REQUESTS)
    .map((m) => `- ${clip(m.text.trim())}`);
  const said = [...history].reverse().find((m) => m.sender === "agent" && m.text.trim())?.text.trim();
  return [
    "The summary could not be written, so this is what Glove kept: read the files again for anything else.",
    ...(requests.length ? ["", "The person's latest requests, oldest first:", ...requests] : []),
    ...(said ? ["", "What the agent last said:", clip(said)] : []),
  ].join("\n");
}

/**
 * Framework seams the agent loop calls at fixed points. Glove supplies them;
 * an `Agent` constructed without them behaves exactly as before.
 */
export interface AgentFrameworkHooks {
  /**
   * Once per request, before the request's message is saved. Returned
   * messages are saved to history first, in order (history-delivered
   * context, events deferred while idle).
   */
  beforeRequest?: (history: ReadonlyArray<Message>, signal?: AbortSignal) => Promise<Array<Message>>;
  /**
   * Once per request: transient context frozen for the whole request. It is
   * placed just before the request's message on every model call, so the
   * prefix stays identical between tool steps.
   */
  frozenContext?: (signal?: AbortSignal) => Promise<Array<Message>>;
  /**
   * At every tool-step boundary, after the tool results are saved. Returned
   * messages (events that arrived mid-loop) are saved once, right after them.
   */
  drainEvents?: (signal?: AbortSignal) => Promise<Array<Message>>;
  /**
   * Before every model call, after each tool's own `include`: narrow the
   * tools the request is offered. Return tools from the ones given.
   */
  filterTools?: (tools: ReadonlyArray<Tool<unknown>>, context: ToolSelectionContext) => Promise<ReadonlyArray<Tool<unknown>>>;
  /**
   * Once per turn that queued calls to `deferred` tools, after the final
   * response and before they run. Resolves when the reply has reached the
   * person (a voice pipeline has finished speaking it). If the turn's signal
   * aborts meanwhile, the queued calls are dropped.
   */
  beforeDeferredCalls?: (signal?: AbortSignal) => Promise<void>;
}

/**
 * Place request-frozen context immediately before the request's message.
 * Matched by reference, then by content, because stores may return copies.
 * If compaction removed the message, the context goes after the summary.
 */
/**
 * The tools of `tools` a request with `context` is offered: each tool's
 * `include`, then each group's filter over its members still in play, then
 * `filter` over what is left. Order is kept; nothing is added.
 */
export async function selectToolsFor(
  tools: ReadonlyArray<Tool<unknown>>,
  context: ToolSelectionContext,
  filter?: (tools: ReadonlyArray<Tool<unknown>>, context: ToolSelectionContext) => Promise<ReadonlyArray<Tool<unknown>>>,
): Promise<Array<Tool<unknown>>> {
  const { signal } = context;
  const included = await Promise.all(tools.map((tool) => tool.include ? tool.include(context) : true));
  if (signal?.aborted) throw new AbortError();
  let selected = tools.filter((_, index) => included[index]);

  const groups = new Map<NonNullable<Tool<unknown>["group"]>, Array<Tool<unknown>>>();
  for (const tool of selected) {
    if (tool.group?.filter) groups.set(tool.group, [...groups.get(tool.group) ?? [], tool]);
  }
  if (groups.size) {
    const dropped = new Set<Tool<unknown>>();
    await Promise.all([...groups].map(async ([group, members]) => {
      const kept = new Set(await applyToolFilter(group.filter!, members, context));
      for (const member of members) if (!kept.has(member)) dropped.add(member);
    }));
    if (signal?.aborted) throw new AbortError();
    selected = selected.filter((tool) => !dropped.has(tool));
  }

  if (!filter) return selected;
  const filtered = [...await filter(selected, context)];
  if (signal?.aborted) throw new AbortError();
  return filtered;
}

/** The tools one model request is offered, and the context they were chosen with. */
interface ToolSelection {
  tools: Array<Tool<unknown>>;
  context: ToolSelectionContext;
}

/**
 * The calls a turn queued, read back from history: every call after the
 * turn's `trigger` whose result is a deferred tool's acknowledgement. Calls
 * and results are matched on Glove's own ids (`toolResultAnswers`), so a
 * provider that repeats its ids from step to step cannot cross them. Calls
 * with neither id can't be matched to their results and are left out.
 */
function queuedCallsSince(messages: ReadonlyArray<Message>, trigger?: Message): Array<ToolCall> {
  const turn = trigger ? messages.slice(messages.lastIndexOf(trigger) + 1) : messages;
  const calls = turn.flatMap((message) => message.tool_calls ?? []);
  // A call with a recorded outcome already ran or was dropped. The slice can
  // reach back past an event-woken turn, whose trigger is not a user message.
  const settled = turn.flatMap((message) => message.deferred_tool_results ?? []);
  const queued: Array<ToolCall> = [];
  for (const message of turn) {
    for (const result of message.tool_results ?? []) {
      if (!result.deferred) continue;
      const call = calls.find((candidate) => !queued.includes(candidate) && toolResultAnswers(result, candidate));
      if (call && !settled.some((outcome) => toolResultAnswers(outcome, call))) queued.push(call);
    }
  }
  return queued;
}

/** The message that started the latest turn a person asked for. */
function latestTrigger(messages: ReadonlyArray<Message>): Message | undefined {
  return [...messages].reverse().find((m) =>
    m.sender === "user" && !m.tool_results?.length && !m.framework_context && !m.is_compaction && !m.is_compaction_request);
}

/** A reply with no text and no tool calls, including one with no message at all. */
function isEmptyReply(messages: ReadonlyArray<Message>): boolean {
  return !messages.some((m) => m.sender === "agent" && !isBlankAgentMessage(m));
}

/**
 * A declined reply as the turn keeps it: without its tool calls, which must
 * not run (Anthropic can refuse after a complete one), and without the text
 * written before the refusal, which is incomplete and would go back to a
 * model that declined it. A Bedrock guardrail's text stays: it is the message
 * the guardrail puts in the reply's place.
 */
function declinedReply(result: ModelPromptResult): ModelPromptResult {
  const replaced = result.stop_reason?.toLowerCase() === "guardrail_intervened";
  const text = replaced ? result.messages.filter((m) => m.sender === "agent").map((m) => m.text).join("") : "";
  return { ...result, messages: [{ sender: "agent", text }] };
}

const CONTINUATION_NOTES = {
  cut: "Your last reply stopped at the output token limit before it was finished. Continue it from exactly where it stopped, without repeating what you already wrote. " +
    "Keep each reply well under the limit: put long content such as files, documents or code into files through your tools, in parts, instead of writing it out in a reply.",
  cutBeforeText: "Your last reply reached the output token limit before any of its text was written, so nothing of it was kept. Reply again, more briefly. " +
    "Put long content such as files, documents or code into files through your tools, in parts, instead of writing it out in a reply.",
  empty: "Your last reply was empty: it had no text and no tool calls. Reply again: answer, or call a tool.",
};

/**
 * The note that sends the model back after an incomplete reply. It is
 * framework input in the events envelope (`source="glove"`), so a UI does
 * not show it as something the person typed.
 */
function continuationNote(reason: "output_limit" | "empty", kept: boolean): Message {
  const content = reason === "empty" ? CONTINUATION_NOTES.empty : kept ? CONTINUATION_NOTES.cut : CONTINUATION_NOTES.cutBeforeText;
  return defaultEventFormatter([{
    id: `glove-${reason}-${newRequestId()}`,
    source: "glove",
    kind: reason === "empty" ? "empty_reply" : "output_limit",
    content,
    receivedAt: new Date().toISOString(),
  }], "loop");
}

/**
 * The turn's result when its reply came in parts (cut off, then
 * continued): the last reply's text with the earlier parts before it, so a
 * host that reads the final message gets the whole answer. History keeps
 * each part as its own message.
 */
function joinReply(parts: ReadonlyArray<Message>, result: ModelPromptResult): ModelPromptResult {
  if (!parts.length) return result;
  const messages = [...result.messages];
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].sender !== "agent") continue;
    messages[i] = { ...messages[i], ...joinReplies([...parts, messages[i]]) };
    return { ...result, messages };
  }
  return { ...result, messages: [...messages, { sender: "agent", ...joinReplies(parts) }] };
}

function insertBeforeTrigger(messages: Array<Message>, trigger: Message | undefined, frozen: Array<Message>): Array<Message> {
  let index = -1;
  for (let i = messages.length - 1; trigger && i >= 0; i--) {
    const m = messages[i];
    if (m === trigger || (m.sender === trigger.sender && !m.tool_results && m.text === trigger.text)) { index = i; break; }
  }
  if (index < 0) index = messages[0]?.is_compaction ? 1 : 0;
  return [...messages.slice(0, index), ...frozen, ...messages.slice(index)];
}

export class Agent {
  store: StoreAdapter;
  executor: Executor;
  context: Context;
  observer: Observer;
  prompt_machine: PromptMachine;
  /** Calls to `deferred` tools the current turn has queued, in call order. */
  private deferredCalls: Array<ToolCall> = [];
  /**
   * The most times one request sends the model back after a reply that
   * stopped at the output token limit or was empty. 0 ends the turn with
   * such a reply, as before.
   */
  maxContinuations: number = 2;

  constructor(
    store: StoreAdapter,
    executor: Executor,
    context: Context,
    observer: Observer,
    prompt_machine: PromptMachine,
    private runtimeContext?: (signal?: AbortSignal) => Promise<Array<Message>>,
    private framework?: AgentFrameworkHooks,
  ) {
    this.store = store;
    this.executor = executor;
    this.context = context;
    this.observer = observer;
    this.prompt_machine = prompt_machine;
  }

  async ask(message: Message, handOver?: HandOverFunction, signal?: AbortSignal, onMessageSaved?: () => Promise<void>) {

    // A suspended turn nobody resumed still holds its queued calls. The
    // conversation is moving on without it, so they will not run. After a
    // restart they are only in history, and are read back to be reported.
    if (!this.deferredCalls.length && (await this.pendingToolCalls()).length) {
      const messages = await this.context.getMessages();
      this.deferredCalls = queuedCallsSince(messages, latestTrigger(messages));
    }
    await this.dropDeferredCalls("abandoned");

    // Inbox: inject resolved items (persisted) and build transient blocking reminder
    await this.injectResolvedInboxItems("request");
    if (this.framework?.beforeRequest) {
      const preamble = await this.framework.beforeRequest(await this.context.getMessages(), signal);
      // Save before honouring an abort: drained events have left the queue,
      // so history is now the only place they exist.
      if (preamble.length) await this.context.appendMessages(preamble);
      if (signal?.aborted) throw new AbortError();
    }
    let pendingBlockingMessage = await this.buildPendingBlockingMessage();
    const frozen = this.framework?.frozenContext ? await this.framework.frozenContext(signal) : [];
    if (signal?.aborted) throw new AbortError();

    await this.context.appendMessages([message]);
    // Event wakes commit their queue receipt only once history owns the message.
    await onMessageSaved?.();

    return this.loop({ trigger: message, frozen, pendingBlockingMessage }, handOver, signal);
  }

  /**
   * The calls from the latest tool step that have no result yet, when only
   * tool results came after that step: what a turn suspended at a deferred
   * permission left behind. Empty when there is nothing to resume, including
   * when the conversation has moved on since.
   */
  async pendingToolCalls(): Promise<ToolCall[]> {
    const messages = await this.context.getMessages();
    let step = -1;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].sender === "agent" && messages[i].tool_calls?.length) { step = i; break; }
    }
    if (step < 0) return [];
    const after = messages.slice(step + 1);
    if (after.some((m) => !m.tool_results?.length)) return [];
    const calls = messages[step].tool_calls ?? [];
    const results = after.flatMap((m) => m.tool_results ?? []);
    // With no id of either kind, results can't be matched to calls: only an untouched step can resume.
    if (calls.some((call) => !call.uid && !call.id)) return after.length ? [] : [...calls];
    return calls.filter((call) => !results.some((result) => toolResultAnswers(result, call)));
  }

  /** The reply whose calls a suspended turn is still waiting on. */
  private async pendingStep(): Promise<Message[]> {
    const steps = (await this.context.getMessages()).filter((message) => message.sender === "agent" && message.tool_calls?.length);
    return steps.slice(-1);
  }

  /**
   * Carry on a turn that stopped at its tool calls (`TurnSuspended`): run the
   * calls that have no result yet, then continue the loop as the turn would
   * have. Permissions are checked as usual, so a host that has the person's
   * decision stores it first (`store.setPermission`). Returns undefined when
   * there is nothing to resume.
   */
  async resumeToolCalls(handOver?: HandOverFunction, signal?: AbortSignal): Promise<ModelPromptResult | undefined> {
    const pending = await this.pendingToolCalls();
    if (!pending.length) return undefined;
    await this.injectResolvedInboxItems("request");
    const pendingBlockingMessage = await this.buildPendingBlockingMessage();
    const frozen = this.framework?.frozenContext ? await this.framework.frozenContext(signal) : [];
    if (signal?.aborted) throw new AbortError();
    const messages = await this.context.getMessages();
    const trigger = latestTrigger(messages);
    // After a restart the queue is gone, but the acknowledgements are in history.
    if (!this.deferredCalls.length) this.deferredCalls = queuedCallsSince(messages, trigger);
    for (const call of pending) this.executor.addToolCallToStack(call);
    return this.loop({ trigger, frozen, pendingBlockingMessage, toolsFirst: true }, handOver, signal);
  }

  /**
   * Run the turn's steps, then settle the calls to `deferred` tools it
   * queued: they run once the turn has its final response, and are dropped
   * when it is aborted or fails. A suspended turn is not over, so its queue
   * waits for `resumeToolCalls`.
   */
  private async loop(
    state: { readonly trigger?: Message; readonly frozen: Array<Message>; pendingBlockingMessage: Message | null; readonly toolsFirst?: boolean },
    handOver?: HandOverFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    let result: ModelPromptResult;
    try {
      result = await this.steps(state, handOver, signal);
    } catch (error) {
      // A reply the turn ended without saving goes away for its readers too.
      await this.prompt_machine.dropReplies("failed");
      if (!isTurnSuspended(error)) {
        const aborted = signal?.aborted || (error instanceof Error && error.name === "AbortError");
        // The turn's own error is the one to surface.
        await this.dropDeferredCalls(aborted ? "aborted" : "failed").catch(() => undefined);
      }
      throw error;
    }
    await this.runDeferredCalls(handOver, signal);
    return result;
  }

  /** Hold a deferred call that has passed its checks until the running turn ends. */
  queueDeferredCall(call: ToolCall): void {
    this.deferredCalls.push(call);
  }

  private async runDeferredCalls(handOver?: HandOverFunction, signal?: AbortSignal): Promise<void> {
    if (!this.deferredCalls.length) return;
    if (this.framework?.beforeDeferredCalls) {
      try {
        await this.framework.beforeDeferredCalls(signal);
      } catch (error) {
        const aborted = signal?.aborted || (error instanceof Error && error.name === "AbortError");
        await this.dropDeferredCalls(aborted ? "aborted" : "failed").catch(() => undefined);
        // The reply was cut short, not the turn: it still has its response.
        if (aborted) return;
        throw error;
      }
    }
    // Interrupted while the reply was being delivered: the calls don't run.
    if (signal?.aborted) return this.dropDeferredCalls("aborted");
    const calls = this.deferredCalls;
    this.deferredCalls = [];
    for (const call of calls) this.executor.addToolCallToStack(call);
    const results = await this.executor.executeToolStack(handOver, signal, undefined, undefined, { settling: true });
    // An abort while one call runs stops the stack: the calls behind it never start.
    if (results.length < calls.length) {
      results.push(...await this.executor.dropDeferredCalls(calls.slice(results.length), "aborted"));
    }
    await this.context.appendMessages([deferredToolResultsMessage(results)]);
  }

  private async dropDeferredCalls(reason: DeferredDropReason): Promise<void> {
    const calls = this.deferredCalls;
    if (!calls.length) return;
    this.deferredCalls = [];
    const results = await this.executor.dropDeferredCalls(calls, reason);
    // Saved so the next turn knows the calls it was told were queued never ran.
    await this.context.appendMessages([deferredToolResultsMessage(results)]);
  }

  /**
   * The tools a model request is offered: each tool's `include`, then each
   * group's filter over its tools still in play, then the framework's filter.
   */
  private async selectTools(messages: ReadonlyArray<Message>, signal?: AbortSignal): Promise<ToolSelection> {
    const registered = [...this.executor.tools];
    const context: ToolSelectionContext = { messages, tools: registered, signal };
    return { tools: await selectToolsFor(registered, context, this.framework?.filterTools), context };
  }

  private async steps(
    state: { readonly trigger?: Message; readonly frozen: Array<Message>; pendingBlockingMessage: Message | null; readonly toolsFirst?: boolean },
    handOver?: HandOverFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    const { trigger, frozen } = state;
    let { pendingBlockingMessage } = state;
    // A resumed turn starts at the tool step it stopped at.
    let toolsFirst = state.toolsFirst ?? false;

    // Per-request turn counter to prevent runaway loops.
    // The observer's session-level counter is still incremented for stats.
    let requestTurns = 0;
    // Times this request sent the model back after an incomplete reply, and
    // the cut-off replies the next one continues, as people read them.
    let continuations = 0;
    let parts: Message[] = [];
    // The next reply goes on from one that was cut off.
    let continues = false;
    // Times a reply's reader sent the model back to put something right.
    let corrections = 0;
    // The step's reply, whose notes the agent gets once its calls have results.
    let noted: Message[] = toolsFirst ? await this.pendingStep() : [];

    while (true) {
      if (signal?.aborted) throw new AbortError();
      // The tools this step's model call was offered; its calls may use only these.
      let offered: ToolSelection | undefined;
      // The call a reply was cut off in: it does not run.
      let cutOff: ToolCall | undefined;

      if (!toolsFirst) {
        let messages = await this.context.getMessages();
        messages = frozen.length ? insertBeforeTrigger(messages, trigger, frozen) : [...messages]

        // Keep framework reminders after complete tool call/result bundles.
        // They do not establish a conversational turn boundary or enter history.
        if (pendingBlockingMessage) {
          messages.push(pendingBlockingMessage)
        }

        const maxTurns = this.observer.MAX_TURNS;
        if (requestTurns >= maxTurns) {
          const errorMsg: Message = {
            sender: "agent",
            text: `Reached the maximum number of turns (${maxTurns}) for this request. Please send a new message to continue.`,
          };
          await this.context.appendMessages([errorMsg]);
          return { messages: [errorMsg], tokens_in: 0, tokens_out: 0 } as ModelPromptResult;
        }

        // Dynamic state belongs at the tail, leaving the system prompt and
        // persisted conversation prefix unchanged. Refresh between tool steps.
        if (this.runtimeContext) messages.push(...await this.runtimeContext(signal));
        if (signal?.aborted) throw new AbortError();

        offered = await this.selectTools(messages, signal);
        let results = await this.prompt_machine.run(
          messages,
          offered.tools,
          signal,
          continues,
        );
        continues = false;

        if (signal?.aborted) throw new AbortError();

        // How full the context is: this request's whole prompt and its reply.
        await this.observer.recordContext(results)
        let should_compact = await this.observer.isCompactionImminent()

        // The model or a safety filter declined: the turn ends here.
        const declined = isDeclinedStop(results.stop_reason);
        const declinedCalls = declined ? results.messages.flatMap((m) => m.tool_calls ?? []) : [];
        if (declined) {
          results = declinedReply(results);
          await this.prompt_machine.dropReplies("failed");
        }

        const messages_with_tool_calls = results.messages.filter(
          (m) => (m.tool_calls?.length ?? 0) > 0,
        );

        const has_tool_calls = messages_with_tool_calls.length != 0 

        // A reply that stopped at the output token limit is incomplete. With
        // tool calls, the last one is where it stopped: its input may be cut
        // short even when it parses (some SDKs parse partial JSON).
        const limited = outputLimitReached(results);
        cutOff = limited ? messages_with_tool_calls.at(-1)?.tool_calls?.at(-1) : undefined;
        // Unparsed JSON would go back to the provider as the call's input, and some reject it.
        if (cutOff && typeof cutOff.input_args === "string") cutOff.input_args = {};
        const incomplete = declined ? "declined" as const
          : has_tool_calls ? undefined
          : limited ? "output_limit" as const
          : isEmptyReply(results.messages) ? "empty" as const : undefined;
        // Not after a declined reply: asking the same again usually gets the same answer.
        const continuing = incomplete !== undefined && incomplete !== "declined" && continuations < Math.max(0, this.maxContinuations);
        // What the reply's readers took out of its text is marked on the messages before they are saved.
        const settled = await this.prompt_machine.settleReply(results, { continued: continuing && incomplete === "output_limit" });
        results = { ...results, messages: settled.messages };
        // A blank assistant message gives the model nothing to go on from, and
        // Anthropic and Bedrock reject one in a later request, also when the
        // turn ends with it.
        const saved = results.messages.filter((m) => !isBlankAgentMessage(m));

        if (should_compact && has_tool_calls) {
          // so that model results with tool calls are fully resolved, and the model has the full information to make decisions
          await this.observer.runCompactionNow(trigger)
        }
        if (saved.length) await this.context.appendMessages(saved);
        await this.observer.addTokensConsumed({
          tokens_in: results.tokens_in ?? 0,
          tokens_out: results.tokens_out ?? 0,
          ...(results.cache_creation_input_tokens != null && {
            cache_creation_input_tokens: results.cache_creation_input_tokens,
          }),
          ...(results.cache_read_input_tokens != null && {
            cache_read_input_tokens: results.cache_read_input_tokens,
          }),
        });
        await this.observer.turnComplete();
        requestTurns++;

        if (messages_with_tool_calls.length == 0) {
          if (incomplete) {
            await this.observer.notifySubscribers("model_response_incomplete", {
              ...(results.request_id ? { request_id: results.request_id } : {}),
              reason: incomplete,
              continued: continuing,
              ...(results.stop_reason ? { stop_reason: results.stop_reason } : {}),
            });
          }
          // Subscribers were told of these calls while the reply streamed.
          for (const call of declinedCalls) {
            await this.answerUnrunCall(call, `This call to ${call.tool_name} did not run: the reply that made it was declined (${results.stop_reason}).`);
          }
          if (continuing) {
            // Send the model back with a note that says what happened. It is
            // saved, so the conversation keeps alternating roles.
            continuations++;
            continues = incomplete === "output_limit";
            const kept = saved.filter((m) => m.sender === "agent" && m.text);
            parts.push(...kept.map(readableReply));
            const notes = replyNotes(kept);
            await this.context.appendMessages([...(notes ? [notes] : []), continuationNote(incomplete, kept.length > 0)]);
            continue;
          }
          const notes = replyNotes(saved);
          if (notes) await this.context.appendMessages([notes]);
          const readable = results.messages.map(readableReply);
          if (settled.again && corrections < Math.max(0, this.maxContinuations)) {
            corrections++;
            // The person has this text already, so it stays part of the answer.
            for (const message of readable) {
              if (message.sender === "agent" && message.text.trim()) parts.push({ ...message, text: `${message.text.trimEnd()}\n\n` });
            }
            continue;
          }
          return joinReply(parts, { ...results, messages: readable });
        }
        // A tool step ends a run of cut-off replies: the answer comes after it.
        parts = [];
        noted = saved;

        if (cutOff) {
          await this.observer.notifySubscribers("model_response_incomplete", {
            ...(results.request_id ? { request_id: results.request_id } : {}),
            reason: "output_limit",
            continued: true,
            ...(cutOff.uid ? { call_uid: cutOff.uid } : {}),
            ...(results.stop_reason ? { stop_reason: results.stop_reason } : {}),
          });
        }
        for (const message of messages_with_tool_calls) {
          for (const tool_call of message.tool_calls ?? []) {
            if (tool_call !== cutOff) this.executor.addToolCallToStack(tool_call);
          }
        }
      }
      toolsFirst = false;
      // A resumed turn made no model call here: select against history as it stands.
      offered ??= await this.selectTools(await this.context.getMessages(), signal);

      // Answered at once, so a turn that suspends below does not leave it to be run on resume.
      const cutOffResults = cutOff ? [await this.answerUnrunCall(cutOff,
        `This call to ${cutOff.tool_name} was cut off at the output token limit before its input was complete, so it did not run. ` +
          "Send large content in smaller parts: split it over several calls (for example, write a file in sections or append to it), each well under the limit.",
      )] : [];
      let tool_results: Array<ToolResult>;
      try {
        tool_results = [
          ...await this.executor.executeToolStack(handOver, signal, offered.tools.map((tool) => tool.name), offered.context, {
            queue: (call) => { this.deferredCalls.push(call); },
          }),
          ...cutOffResults,
        ];
      } catch (error) {
        // The calls that ran before the deferred one keep their results in history.
        const completed = isTurnSuspended(error) ? [...error.completed, ...cutOffResults] : [];
        if (completed.length) {
          await this.context.appendMessages([{ sender: "user", text: "tool results", tool_results: completed }]);
        }
        throw error;
      }

      if (signal?.aborted) throw new AbortError();

      // Append tool_results to context BEFORE compaction so the history
      // always contains matched tool_use / tool_result pairs.  If we
      // compacted first the agent's tool_use message could be summarised
      // away while its tool_results hadn't been stored yet, leaving
      // orphaned IDs that the Anthropic API rejects.
      const toolResultMessage: Message = {
        sender: "user",
        text: "tool results",
        tool_results,
      };
      await this.context.appendMessages([toolResultMessage]);

      // What came of what the reply's readers took out of it. Not sooner: a
      // call has to be followed by its result.
      const notes = replyNotes(noted);
      if (notes) await this.context.appendMessages([notes]);
      noted = [];

      // Things that happened while the tools ran join the loop now, once:
      // inbox items resolved mid-request and spontaneous events.
      if (await this.injectResolvedInboxItems("loop")) {
        pendingBlockingMessage = await this.buildPendingBlockingMessage();
      }
      const events = this.framework?.drainEvents ? await this.framework.drainEvents(signal) : [];
      if (events.length) await this.context.appendMessages(events);

      await this.observer.tryCompaction(trigger);
    }
  }

  /**
   * The result of a call that never runs: the one a reply was cut off in,
   * whose input may be incomplete even when it parsed, or one in a declined
   * reply. Reported to subscribers like any other result.
   */
  private async answerUnrunCall(call: ToolCall, message: string): Promise<ToolResult> {
    const result: ToolResult = {
      tool_name: call.tool_name,
      call_id: call.id,
      call_uid: call.uid,
      result: { status: "error", data: null, message },
      duration_ms: 0,
    };
    const actor = call.uid === undefined ? undefined : await resolveToolCallActor(this.executor.actor, {
      tool_name: call.tool_name,
      input_args: call.input_args,
      uid: call.uid,
      ...(call.id !== undefined ? { id: call.id } : {}),
    });
    await this.executor.notifySubscribers("tool_use_result", {
      ...result, id: result.call_id, uid: result.call_uid, name: result.tool_name,
      ...(actor ? { actor } : {}),
    });
    return result;
  }

  private async injectResolvedInboxItems(phase: "request" | "loop"): Promise<boolean> {
    const resolved = await this.context.getResolvedInboxItems();
    if (resolved.length === 0) return false;

    const inboxMessage: Message = {
      sender: "user",
      framework_context: "inbox",
      text: resolvedInboxText(resolved),
    };

    await this.context.appendMessages([inboxMessage]);

    for (const item of resolved) {
      await this.context.updateInboxItem(item.id, { status: "consumed" });
    }
    await this.observer.notifySubscribers("inbox_injected", {
      ids: resolved.map((item) => item.id),
      tags: resolved.map((item) => item.tag),
      phase,
    });
    return true;
  }

  private async buildPendingBlockingMessage(): Promise<Message | null> {
    const allItems = await this.context.getInboxItems();
    const pendingBlocking = allItems.filter(
      (item) => item.status === "pending" && item.blocking
    );

    if (pendingBlocking.length === 0) return null;

    return {
      sender: "user",
      framework_context: "inbox",
      transient: true,
      text: pendingBlockingInboxText(pendingBlocking),
    };
  }
}
