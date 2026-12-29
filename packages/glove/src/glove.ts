// glove
// closed - tool registering
// open - tools that need to collect information from the user
// allow for resumption - e.g if it's a social login and the user's done logging in
// how do you achieve undos? include something in the do, that can be undone

import z from "zod";
import { AbortError, Agent, AgentFrameworkHooks, applyToolFilter, selectToolsFor, CompactionConfigSource, ContentPart, Context, Executor, HandOverFunction, isTurnSuspended, issueToolCallUid, Message, ModelAdapter, ModelPromptResult, ModelRetryOptions, ModelSource, NotifySubscribersFunction, Observer, PromptMachine, StoreAdapter, SubscriberAdapter, Tool, ToolFilter, ToolCall, ToolCallContext, ToolCallIdAdapter, ToolResultData, ToolSelectionContext, TurnTrigger } from "./core";
import {
  AgentEvent,
  defaultEventFormatter,
  defaultEventPolicy,
  escapeXml,
  EventDisposition,
  EventFormatter,
  EventPolicy,
  EventPolicyState,
  EventQueueAdapter,
  MemoryEventQueue,
} from "./events";
import { MemoryStore } from "./utils";
import {
  guardRefusal,
  resolveToolCallActor,
  type GuardedToolCall,
  type RecordOwnerStore,
  type ToolAccessKind,
  type ToolCallActorSource,
  type ToolCallAuthority,
  type ToolCallGuard,
  type ToolCallGuardRefusal,
  type ToolRedact,
} from "./actor";
import type { ReplyReader } from "./reply";
import { createTaskTool } from "./tools/task-tool";
import { createInboxTool } from "./tools/inbox-tool";
import { DisplayManager, DisplayManagerAdapter } from "./display-manager";
import {
  AgentControls,
  createSkillInvokeTool,
  createSubAgentInvokeTool,
  DefineSkillArgs,
  DefineSubAgentArgs,
  formatSkillMessage,
  HookHandler,
  parseTokens,
  RegisteredSkill,
  RegisteredSubAgent,
  renderSkillToolDescription,
  renderSubAgentToolDescription,
} from "./extensions";


/** Asked before each model request, with one tool's definition: offer it? */
export type ToolInclude = (tool: GloveFoldArgs<any>, context: ToolSelectionContext) => boolean | Promise<boolean>;

/**
 * Choose which of a set of tools each model request is offered. Every
 * mounter takes these two options; with neither, every tool it mounts is
 * offered.
 *
 * Give the same object to each tool of the set (`fold({ ...tool, group })`):
 * tools that share a group are selected together.
 */
export interface ToolGroup {
  /** Pointed at a single definition: asked per tool, before each model request. */
  include?: ToolInclude;
  /** Over the whole set: given the group's tools that passed `include`, return the ones to offer. */
  filter?: ToolFilter;
}

export interface GloveFoldArgs<I> {
  name: string,
  description: string
  /** Zod schema — preferred for tools you author. Validated locally on input. */
  inputSchema?: z.ZodType<I>,
  /** Raw JSON Schema — for bridged tools (MCP, OpenAPI). Skips local validation. */
  jsonSchema?: Record<string, unknown>,
  /**
   * Gate the tool behind a permission check.
   *
   * - `boolean` — applies to every invocation.
   * - `(input, call) => boolean | Promise<boolean>` — called with the
   *   model-supplied input on every call and awaited; resolve `true` to
   *   require a check for this call, `false` to skip it (e.g. read-only
   *   commands). `call` identifies the call being checked.
   *
   * When the gate is on, the store is consulted via `getPermission(name, input)`
   * and a permission prompt is rendered through the display stack. The
   * prompt's input carries `toolCallUid`: the `uid` that `do` is given for
   * the same call.
   */
  requiresPermission?: boolean | ((input: I, call?: ToolCallContext) => boolean | Promise<boolean>),
  /**
   * Whether an answer also holds for the same call made again. True without
   * it: a yes lets every later call with this input through, for as long as
   * the store keeps it, and a no refuses them. With `false` each call is
   * asked about, however often it is made. For what must not happen twice on
   * one yes, such as a payment or a message.
   */
  rememberPermission?: boolean,
  /**
   * Whether a call reads records or changes them, for the actor's access
   * dials (see `ToolCallActor.access`). Glove refuses a `write` call while
   * the call's write dial is `none`, and every call while its read dial is.
   */
  access?: ToolAccessKind | ((input: I, call: ToolCallContext) => ToolAccessKind | Promise<ToolAccessKind>),
  /**
   * Filter what `do` returns before the model sees it, with the input and
   * the call (`call.actor` says who it runs for). Use it to show, redact or
   * omit records that are not the actor's own. A redaction that throws
   * withholds the result.
   */
  redact?: ToolRedact<I>,
  unAbortable?: boolean,
  /**
   * Run `do` when the turn ends instead of when the model calls the tool:
   * for actions that must come after the model's reply, such as ending a
   * call. The call's permission and input are checked at once and the model
   * is told it is queued. Queued calls run in order after the final response,
   * before `processRequest` resolves, and what each did is saved to history.
   * A turn that is aborted or fails drops them. `do` gets no `selection`, and
   * does get its `call`.
   */
  deferred?: boolean,
  /**
   * Decide, before each model request, whether the model is offered this
   * tool. Called with these fold args and the request's messages; absent
   * means always. Runs before the Glove's `filterTools` filters, which can
   * narrow the set further but not bring this tool back. A tool left out of
   * a request is refused if the model calls it anyway.
   */
  include?: (tool: GloveFoldArgs<I>, context: ToolSelectionContext) => boolean | Promise<boolean>,
  /**
   * The set this tool was mounted with. Its `include` is asked about this
   * tool after the tool's own; its `filter` runs once per model request over
   * every tool sharing the group. Mounters set it from their options.
   */
  group?: ToolGroup,
  /**
   * Tool implementation.
   *
   * Arguments:
   * - `input` — parsed and validated by `inputSchema` when provided. With
   *   `jsonSchema` alone, raw model arguments pass through; the implementation
   *   or bridged service is responsible for validation.
   * - `display` — the parent's `DisplayManagerAdapter`.
   * - `glove` — the running `Glove` instance. Use it from tools that need
   *   to fold additional tools at runtime (e.g. the discovery subagent's
   *   activate tool). Most tools ignore it.
   * - `signal` — the active request's `AbortSignal`. Forward into any
   *   long-running internal work (nested agent runs, fetches, ...) so
   *   abort propagates. Tools that ignore it still get the executor's
   *   abortable-promise unwind for free.
   * - `selection` — the context the calling model request chose its tools
   *   with (`{ messages, tools, signal }`), the same object for every call
   *   from one response. Absent outside the agent loop.
   * - `call` — which call this is: `{ uid, id?, name }`. `uid` is Glove's
   *   id for the call, unique and the same on the stored call, its result,
   *   its events and its permission request, so something recorded for this
   *   call elsewhere (an approval, a confirmation) can be matched to it. It
   *   is unchanged when `do` is retried after throwing, and when a
   *   suspended turn is resumed. Present whenever a model's call runs the
   *   tool, deferred tools included.
   */
  do: (
    input: I,
    display: DisplayManagerAdapter,
    glove: IGloveRunnable,
    signal?: AbortSignal,
    selection?: ToolSelectionContext,
    call?: ToolCallContext,
  ) => Promise<ToolResultData>,
  generateToolSummary?: (summaryArgs?: unknown) => Promise<string>
}

/** Read current external state for the model. How it reaches the model is the provider's `delivery`. */
export type RuntimeContextValue = string | ContentPart[] | null | undefined;
export type RuntimeContextProvider = (signal?: AbortSignal) => RuntimeContextValue | Promise<RuntimeContextValue>;

/**
 * - `"iteration"` (default): re-read before every model call, including
 *   between tool steps, and appended transiently at the input tail. Use it
 *   for state a tool can change mid-request (a browser screenshot).
 * - `"request"`: read once per request and frozen transiently just before the
 *   request's message, so the prefix is identical on every tool step.
 * - `"history"`: read once per request and saved to history before the
 *   request's message — only when the value differs from the one this
 *   provider saved last. It then ages into the background like any other
 *   message, and the model can reason over it without a tool call. After
 *   compaction removes it, the next request saves it again. Text only.
 */
export type RuntimeContextDelivery = "iteration" | "request" | "history";

/** How {@link Glove.processRequest} takes a request. */
export interface RequestOptions {
  /** Who the request is from: the person (the default), or the application itself. */
  readonly from?: "person" | "host";
}

/** A request the application sends the agent, stored as framework context. */
function hostMessage(request: string | ContentPart[]): Message {
  if (typeof request === "string") return { sender: "user", text: request, framework_context: "host" };
  const text = request.filter((part) => part.type === "text" && part.text).map((part) => part.text!).join("\n");
  const media = request.filter((part) => part.type !== "text");
  return {
    sender: "user",
    text: text || "[multimodal message]",
    ...(media.length ? { content: request } : {}),
    framework_context: "host",
  };
}

export interface RuntimeContextOptions {
  delivery?: RuntimeContextDelivery;
  /**
   * Stable name for this provider's saved messages. Required for `"history"`:
   * the saved text is wrapped in `<context key="…">`, which is how the last
   * saved value is found again with any store, including after a restart.
   */
  key?: string;
}

/** A call to one of the agent's tools that the host makes itself. See {@link IGloveRunnable.runToolCall}. */
export interface HostToolCall {
  readonly name: string;
  readonly input: unknown;
  /** The call's id, when the host keeps one of its own for it. */
  readonly uid?: string;
}

export interface HostToolCallOptions {
  readonly signal?: AbortSignal;
  /**
   * The call is part of the running turn, made by a model that runs its own
   * loop within one request. A `deferred` tool is then checked and
   * acknowledged now, and runs when Glove ends the turn. Without it, a
   * deferred tool runs at once.
   */
  readonly inTurn?: boolean;
  /**
   * The person has just agreed to this exact call: they pressed a button that
   * said what it does. An unset permission counts as given, for this call
   * only. A denied one still refuses it.
   */
  readonly approved?: boolean;
  /** Who asked for the call, when that isn't who the agent's actor names. */
  readonly authority?: ToolCallAuthority;
  /** Times to run a tool that throws again. The agent's own `maxRetries` when left out; 0 for a call that must happen at most once. */
  readonly retries?: number;
}

/** Work that must finish before any turn starts (a request or an event wake). */
export type TurnPreparer = (signal?: AbortSignal) => void | Promise<void>;

/**
 * Holds a turn's deferred tool calls until the reply has reached the person.
 * `signal` is the turn's. A gate need not watch it: when it aborts, the turn
 * stops waiting for the gate and drops the calls.
 */
export type DeferredToolGate = (signal?: AbortSignal) => void | Promise<void>;

/** `work`, or a rejection as soon as `signal` aborts, whichever comes first. */
function settledOrAborted(work: void | Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return Promise.resolve(work);
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("The turn was aborted.", "AbortError"));
    // Attached first, so a gate that rejects on the same abort is never left unhandled.
    Promise.resolve(work).then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export interface TurnHoldOptions {
  /** Stop waiting for the turns ahead; `holdTurns` rejects. */
  signal?: AbortSignal;
  /** Called for each event queued while the hold is in place. */
  onEvent?: (event: AgentEvent) => void;
}

/** The turn queue, held by a runtime that drives the agent itself. */
export interface TurnHold {
  /**
   * Take the queued events as one message, or null when none wait. `phase`
   * is passed to the formatter: `"request"` for events that waited for the
   * user's next message, `"loop"` (default) for ones that arrived during the
   * hold. Taken events count as delivered; save the message with the
   * conversation.
   */
  takeEvents: (phase?: "loop" | "request") => Promise<Message | null>;
  /**
   * History-delivered context (`delivery: "history"`) whose value differs
   * from the one last saved in the store's visible history: the messages a
   * request would save before its own message. Save them before the user's
   * next turn.
   */
  historyContext: (signal?: AbortSignal) => Promise<Array<Message>>;
  /**
   * Give the queue back. Events left queued go to the event policy. Resolves
   * once the queue is free.
   */
  release: () => Promise<void>;
}

export interface IGloveRunnable {
  /**
   * Run `prepare` at the start of every turn, inside the turn queue: before a
   * request's hooks and skills, and before an event wake. A throw fails that
   * turn. Use it instead of wrapping `processRequest`, which wakes bypass.
   */
  addTurnPreparer: (prepare: TurnPreparer) => () => void
  /**
   * Run the turn preparers, in registration order. Requests and event wakes
   * run them inside the turn queue on their own; runtimes that drive the
   * agent without `processRequest` (a realtime session) call this at their
   * own turn boundaries.
   */
  prepareTurn: (signal?: AbortSignal) => Promise<void>
  /**
   * Hold each turn's `deferred` tool calls until `gate` resolves: for a
   * runtime that is still delivering the reply after the model has finished
   * it (a voice pipeline speaking it). Asked once per turn that queued
   * calls, after the final response. If the turn's signal aborts while a
   * gate waits, the queued calls are dropped. Returns an unregister function.
   */
  addDeferredToolGate?: (gate: DeferredToolGate) => () => void
  /**
   * Apply a rule to every tool call, whichever tool it is for: the guard is
   * asked before the call runs and can refuse it. The model is told why, and
   * `tool_use_refused` reports it with reason `guard`. Returns a function
   * that takes the rule away.
   */
  addToolCallGuard?: (guard: ToolCallGuard) => () => void
  /**
   * What the guards say about a call: a refusal, or undefined to run it. For
   * runtimes that run the agent's tools themselves (a REPL that offers them
   * as functions, a realtime session).
   */
  guardToolCall?: (call: GuardedToolCall) => Promise<ToolCallGuardRefusal | undefined>
  /**
   * Run one of the agent's tools as the host, outside the loop: for a button
   * that carries a call out. It passes every check a call of the model's does
   * (access, guards, permission, input, redaction) and is reported to the
   * subscribers. The result is returned, and saved nowhere. It doesn't wait
   * for a running turn.
   */
  runToolCall?: (call: HostToolCall, options?: HostToolCallOptions) => Promise<ToolResultData>
  /**
   * Compact the conversation if its context was at the compaction limit at
   * the latest model request. Glove's loop does this between tool steps, so a
   * model that runs a whole turn in one request (an agent SDK) never gets
   * there: its adapter calls this from a turn preparer instead.
   */
  compactIfFull?: () => Promise<void>
  /**
   * Deliver an event to the subscribers added with `addSubscriber`. For
   * runtimes that run the agent outside `processRequest` (a realtime session
   * executing tools and transcribing speech), so modules and UIs listening on
   * the agent see that activity as they would a text turn's.
   */
  notifySubscribers: NotifySubscribersFunction
  /**
   * Hold the turn queue for a runtime that drives the agent itself (a
   * realtime call). Waits for the turns ahead, then holds the queue until
   * `release`: requests and event wakes wait behind it, and events emitted
   * meanwhile are queued for the holder (`onEvent`, `takeEvents`) instead of
   * waking the model.
   */
  holdTurns: (options?: TurnHoldOptions) => Promise<TurnHold>
  /** Supply context for the model; `options.delivery` decides when and how. Returns an unregister function. */
  addContextProvider: (provider: RuntimeContextProvider, options?: RuntimeContextOptions) => () => void
  /**
   * Read each of the agent's replies ahead of every subscriber, to take out
   * what isn't for reading. Readers run in the order they were added, each on
   * the text the ones before it left. Returns an unregister function; a reply
   * that has begun is read to its end. See {@link ReplyReader}.
   */
  addReplyReader?: (reader: ReplyReader) => () => void
  /**
   * Resolve current snapshots without saving anything, for external runtimes
   * such as realtime voice. Pass `delivery` to read only those providers.
   */
  getRuntimeContext: (signal?: AbortSignal, delivery?: RuntimeContextDelivery) => Promise<Array<Message>>
  /**
   * Deliver a spontaneous event from a third party. While a turn runs it joins
   * at the next tool-step boundary; while idle the event policy wakes the
   * agent, defers it to the next request, or drops it. Saved to history once.
   */
  emitEvent: (event: AgentEvent) => Promise<EventDisposition>
  /** Tell the event policy a user is present (typing, a live voice session). */
  notifyUserActivity: () => void
  /** Run queued spontaneous events as an awaited turn, without manufacturing a user request.
   * A failure before history saves the event leaves it queued for the next turn.
   * Failed wakes are not automatically retried in a loop. */
  processEvents: (signal?: AbortSignal) => Promise<ModelPromptResult | Message | undefined>
  processRequest: (request: string | ContentPart[], signal?: AbortSignal, options?: RequestOptions) => Promise<ModelPromptResult | Message>
  /** Carry on a turn that stopped at a deferred permission (`TurnSuspended`). Undefined when there is nothing to resume. */
  resumeToolCalls?: (signal?: AbortSignal) => Promise<ModelPromptResult | undefined>
  /**
   * Where this agent's tool call uids come from: the `toolCallIds` it was
   * given, else its store when the store issues ids, else the default.
   * Runtimes that run the agent's tools themselves ask it for each call.
   */
  readonly toolCallIds?: ToolCallIdAdapter
  /** Replace the model with an adapter, or with a sync function called before every model request. */
  setModel: (model: ModelSource) => void
  setSystemPrompt: (prompt: string) => void
  getSystemPrompt: () => string
  /** Swap the display manager for this Glove. Useful for subagents that want to share the parent's display stack mid-run. */
  setDisplayManager: (displayManager: DisplayManagerAdapter) => void
  addSubscriber: (subscriber: SubscriberAdapter) => void
  removeSubscriber: (subscriber: SubscriberAdapter) => void
  /** Fold a tool. Legal at any time, including after build. */
  fold: <I>(args: GloveFoldArgs<I>) => IGloveRunnable
  /** Atomically replace a caller-owned set of tools. Legal after build. */
  replaceTools: (
    previousNames: Iterable<string>,
    nextTools: ReadonlyArray<GloveFoldArgs<unknown>>,
  ) => IGloveRunnable
  /** Register a `/name` hook that can mutate agent state or short-circuit a turn. */
  defineHook: (name: string, handler: HookHandler) => IGloveRunnable
  /** Register a `/name` skill that injects context as a synthetic user message. */
  defineSkill: (args: DefineSkillArgs) => IGloveRunnable
  /** Register a subagent factory the agent can route to via the `glove_invoke_subagent` tool. The factory receives the parent store and controls and returns a fully-built child Glove. The user's `@name` mention in their text reaches the model verbatim and acts as a routing signal. */
  defineSubAgent: (args: DefineSubAgentArgs) => IGloveRunnable
  rebuild: (store?: StoreAdapter)=> IGloveRunnable
  readonly displayManager: DisplayManagerAdapter
  /** The adapter a request would go to now. With a model function, its current answer. */
  readonly model: ModelAdapter
  readonly serverMode: boolean
  /** The StoreAdapter backing this agent's persistence. Exposed for
   *  integrations (e.g. glove-mesh) that need to write resolved inbox
   *  items without going through the model's tool path. */
  readonly store: StoreAdapter
  /**
   * The tools folded into this agent, in registration order.
   *
   * Read-only, and readable WITHOUT running the loop — which is the point.
   * Some runtimes own the agent loop themselves and cannot hand it to Glove:
   * a realtime speech-to-speech model decides its own turn-taking and calls
   * tools from inside the provider's session, so it needs the schemas up
   * front to configure that session, then executes each call through the
   * same `Tool.run` everything else uses. Exposing the registry is what lets
   * a tool be authored once and work in both modes. Same door serves
   * anything else that needs the surface without the loop — exporting it
   * over MCP, generating documentation, auditing permissions.
   *
   * This is every registered tool: per-request selection (each tool's
   * `include`, the builder's `filterTools`) applies only to the loop's
   * model requests.
   */
  readonly tools: ReadonlyArray<Tool<unknown>>
  /**
   * Which of `tools` a model request chosen with `context` would be offered:
   * each tool's `include`, its group's filter, then the `filterTools`
   * filters, which see only `tools`. For surfaces that run tools outside the
   * model's tool list — a REPL exposing tools as functions — so they honour
   * the same selection. `context` is usually the one a tool's `do` receives.
   */
  selectTools?: (tools: ReadonlyArray<Tool<unknown>>, context: ToolSelectionContext) => Promise<Array<Tool<unknown>>>
}


export interface IGloveBuilder {
  addTurnPreparer: (prepare: TurnPreparer) => () => void,
  /** Apply a rule to every tool call. See {@link IGloveRunnable.addToolCallGuard}. */
  addToolCallGuard: (guard: ToolCallGuard) => () => void,
  /** Read each reply ahead of every subscriber. See {@link IGloveRunnable.addReplyReader}. */
  addReplyReader: (reader: ReplyReader) => () => void,
  addContextProvider: (provider: RuntimeContextProvider, options?: RuntimeContextOptions) => () => void,
  fold: <I>(args: GloveFoldArgs<I>) => IGloveBuilder,
  replaceTools: (
    previousNames: Iterable<string>,
    nextTools: ReadonlyArray<GloveFoldArgs<unknown>>,
  ) => IGloveBuilder,
  defineHook: (name: string, handler: HookHandler) => IGloveBuilder,
  defineSkill: (args: DefineSkillArgs) => IGloveBuilder,
  defineSubAgent: (args: DefineSubAgentArgs) => IGloveBuilder,
  setDisplayManager: (displayManager: DisplayManagerAdapter) => IGloveBuilder,
  addSubscriber: (subscriber: SubscriberAdapter) => IGloveBuilder,
  /**
   * Narrow the tools offered to each model request. The filter runs before
   * every model call, after each tool's own `include`, and returns the tools
   * to keep — all registered tools, built-ins included, are candidates.
   * Filters run in the order they were added, each seeing the previous one's
   * result. A tool filtered out of a request is refused if the model calls it.
   */
  filterTools: (filter: ToolFilter) => IGloveBuilder,
  build: (store?: StoreAdapter)=> IGloveRunnable
}

interface GloveConfig {
  store?: StoreAdapter,
  /** The model adapter, or a sync function that returns one — called before every model request. */
  model: ModelSource,
  /** Defaults to a new {@link DisplayManager}. */
  displayManager?: DisplayManagerAdapter,
  systemPrompt: string,
  /**
   * Default false. When true, signals to integrations (e.g. mountMcp) that no
   * UI is present. Drives default permission gating and default discovery
   * ambiguity policy. Treat as the canonical "I am headless" flag.
   */
  serverMode?: boolean,
  /** Times a tool that throws is run again before its call fails. Default 3. */
  maxRetries?: number,
  /**
   * Model requests that fail on a transient error (a dropped connection or
   * stream, HTTP 408, 429 or 5xx) are sent again: this many times (default
   * 2; 0 turns it off), or as `{ retries, delayMs }`. Errors an adapter's
   * SDK already retried are not retried again. Subscribers get
   * `model_request_retry` and drop what the failed attempt streamed.
   */
  modelRetries?: number | ModelRetryOptions,
  /**
   * The most times one request sends the model back when its reply stopped
   * at the output token limit or was empty, with a note saying so. Default
   * 2; 0 ends the turn with such a reply, as before.
   */
  maxContinuations?: number,
  maxConsecutiveErrors?: number,
  /** The compaction config, or a sync function that returns one — called each time a setting is read. */
  compaction_config: CompactionConfigSource,
  enableToolResultSummary?: boolean,
  events?: GloveEventsConfig,
  /**
   * Where tool call uids come from. Without it the store is asked, if it
   * implements `newToolCallUid`; otherwise uids are random (`tc_…`).
   */
  toolCallIds?: ToolCallIdAdapter
  /**
   * Who each tool call runs for: a value, or a function asked once per call.
   * Tools get it as `call.actor`, events carry it, and its `access` dials are
   * checked before the permission gate. Leave it out for a single-player
   * agent.
   */
  actor?: ToolCallActorSource
  /**
   * Where Glove keeps who created each external record. Every record a call
   * reports in `result.records` with `action: "created"` is claimed for the
   * acting instance, and tools ask with `recordOwnershipOf(call, refs)`, so
   * they need not stamp records themselves. Needs `actor`.
   */
  recordOwners?: RecordOwnerStore
}

export interface GloveEventsConfig {
  /** Where events wait. Defaults to an in-memory queue. */
  queue?: EventQueueAdapter,
  /** What an idle agent does with an event. Defaults to {@link defaultEventPolicy}. */
  policy?: EventPolicy,
  /** How queued events become a message. Defaults to escaped `<event>` XML. */
  formatter?: EventFormatter,
  /** How long `notifyUserActivity` counts the user as present. Default 15 000 ms. */
  userActivityWindowMs?: number,
  /** Deferred events wake the agent after this long without a request. Default 60 000 ms; `Infinity` holds them. */
  deferTimeoutMs?: number,
}

interface RegisteredContextProvider {
  delivery: RuntimeContextDelivery
  key?: string
}

const CONTEXT_DELIVERIES = new Set<RuntimeContextDelivery>(["iteration", "request", "history"])

function contextOpenTag(key: string): string {
  return `<context key="${escapeXml(key)}"`
}

/** Most recent saved message for a history-delivered provider, found by its wrapper. */
function lastSavedContext(history: ReadonlyArray<Message>, key: string): Message | undefined {
  const open = contextOpenTag(key)
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i]
    if (message.sender === "user" && message.text?.startsWith(open) &&
        (message.text.length === open.length || message.text[open.length] === ">" || message.text[open.length] === " ")) {
      return message
    }
  }
  return undefined
}

let turnCount = 0
function newTurnId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `turn_${Date.now().toString(36)}_${(turnCount++).toString(36)}`
}

const EVENT_PREVIEW_LIMIT = 280

/** The start of an event's text, with media named, for `event_received`. */
function eventPreview(content: AgentEvent["content"]): string {
  const text = typeof content === "string"
    ? content
    : content.map((part) => part.type === "text" ? part.text ?? "" : `[${part.type}${part.name ? `: ${part.name}` : ""}]`).join(" ")
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > EVENT_PREVIEW_LIMIT ? `${flat.slice(0, EVENT_PREVIEW_LIMIT - 1)}…` : flat
}

function isExpired(event: AgentEvent, now = Date.now()): boolean {
  if (!event.expiresAt) return false
  const at = Date.parse(event.expiresAt)
  return Number.isFinite(at) && at <= now
}

/** Wait for the turns ahead; reject at once if this request is aborted while it waits. */
function waitForTurn(previous: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return previous
  if (signal.aborted) return Promise.reject(signal.reason ?? new AbortError())
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new AbortError())
    signal.addEventListener("abort", onAbort, { once: true })
    previous.then(() => {
      signal.removeEventListener("abort", onAbort)
      resolve()
    })
  })
}

const CONSUMED_EVENT_MEMORY = 1000

/** A tool's own `include`, then its group's: both must offer it. */
function includeFor<I>(args: GloveFoldArgs<I>): Tool<I>["include"] {
  const checks = [args.include, args.group?.include].filter((check) => check !== undefined)
  if (!checks.length) return undefined
  return async (context) => {
    for (const check of checks) if (!await check(args, context)) return false
    return true
  }
}


export class Glove implements IGloveBuilder, IGloveRunnable {

  private _displayManager: DisplayManagerAdapter
  readonly serverMode: boolean
  private _store: StoreAdapter
  private context: Context
  private promptMachine: PromptMachine
  private observer: Observer
  private executor: Executor
  private agent: Agent

  private hooks = new Map<string, HookHandler>()
  private skills = new Map<string, RegisteredSkill>()
  private subAgents = new Map<string, RegisteredSubAgent>()
  private subAgentInvokeTool: Tool<unknown> | null = null
  private skillInvokeTool: Tool<unknown> | null = null
  private taskTool: Tool<unknown> | null = null
  private inboxTool: Tool<unknown> | null = null

  private subscribers: Array<SubscriberAdapter> = []
  private contextProviders = new Map<RuntimeContextProvider, RegisteredContextProvider>()
  private turnPreparers = new Set<TurnPreparer>()
  private deferredToolGates = new Set<DeferredToolGate>()
  /** Shared with the executor, so a guard added before or after build applies either way. */
  private toolCallGuards = new Set<ToolCallGuard>()
  /** Shared with the prompt machine, for the same reason. */
  private replyReaders = new Set<ReplyReader>()
  private toolFilters: Array<ToolFilter> = []
  private turnHolds = new Set<(event: AgentEvent) => void>()
  private compactionConfig: CompactionConfigSource

  // Turns (requests and event wakes) run one at a time, in arrival order.
  private turnTail: Promise<void> = Promise.resolve()
  private pendingTurns = 0

  private eventQueue: EventQueueAdapter
  private eventPolicy: EventPolicy
  private eventFormatter: EventFormatter
  private userActivityWindowMs: number
  private deferTimeoutMs: number
  private lastUserActivity = Number.NEGATIVE_INFINITY
  private consumedEventIds = new Set<string>()
  private wakingEventIds = new Set<string>()
  /** Failed wakes remain queued for an explicit turn or new work, without spinning. */
  private failedWakeEventIds = new Set<string>()
  private deferTimer: ReturnType<typeof setTimeout> | undefined
  private dispatching = false

  private store_defined = false
  private built = false
  /** The id source the config named, kept so a new store does not replace it. */
  private givenToolCallIds: ToolCallIdAdapter | undefined
  private modelRetries: Required<ModelRetryOptions>
  private maxContinuations: number
  private givenActor: ToolCallActorSource | undefined
  private givenRecordOwners: RecordOwnerStore | undefined


  constructor(config: GloveConfig) {
    if (config.store) {
      this._store = config.store
      this.store_defined = true
    } else {
      this._store = new MemoryStore(`glove_${Date.now()}`)
    }
    this._displayManager = config.displayManager ?? new DisplayManager()
    this.serverMode = config.serverMode ?? false
    this.compactionConfig = config.compaction_config
    this.eventQueue = config.events?.queue ?? new MemoryEventQueue()
    this.eventPolicy = config.events?.policy ?? defaultEventPolicy
    this.eventFormatter = config.events?.formatter ?? defaultEventFormatter
    this.userActivityWindowMs = config.events?.userActivityWindowMs ?? 15_000
    this.deferTimeoutMs = config.events?.deferTimeoutMs ?? 60_000

    this.context = new Context(this.store)
    this.givenToolCallIds = config.toolCallIds
    const retry = typeof config.modelRetries === "number" ? { retries: config.modelRetries } : config.modelRetries ?? {}
    this.modelRetries = { retries: retry.retries ?? 2, delayMs: retry.delayMs ?? 1000 }
    this.maxContinuations = config.maxContinuations ?? 2
    this.promptMachine = this.createPromptMachine(config.model, config.systemPrompt, config.enableToolResultSummary)
    this.givenActor = config.actor
    this.givenRecordOwners = config.recordOwners
    this.executor = new Executor(config.maxRetries, this.store, config.toolCallIds, config.actor, config.recordOwners)
    this.executor.guards = this.toolCallGuards
    this.registerTaskTool()
    this.registerInboxTool()

    this.observer = new Observer(this.store, this.context, this.promptMachine, this.compactionConfig)

    this.agent = this.createAgent()

  }

  private createPromptMachine(model: ModelSource, systemPrompt: string, enableToolResultSummary?: boolean): PromptMachine {
    const machine = new PromptMachine(model, this.context, systemPrompt, enableToolResultSummary, this.givenToolCallIds)
    machine.replyReaders = this.replyReaders
    machine.modelRetries = this.modelRetries.retries
    machine.modelRetryDelayMs = this.modelRetries.delayMs
    return machine
  }

  private createAgent(): Agent {
    const framework: AgentFrameworkHooks = {
      beforeRequest: async (history, signal) => [
        ...await this.resolveHistoryContext(history, signal),
        ...await this.drainEvents("request"),
      ],
      frozenContext: (signal) => this.getRuntimeContext(signal, "request"),
      drainEvents: () => this.drainEvents("loop"),
      filterTools: (tools, context) => this.applyToolFilters(tools, context),
      beforeDeferredCalls: async (signal) => {
        for (const gate of [...this.deferredToolGates]) {
          signal?.throwIfAborted()
          await settledOrAborted(gate(signal), signal)
        }
      },
    }
    const agent = new Agent(
      this.store,
      this.executor,
      this.context,
      this.observer,
      this.promptMachine,
      (signal) => this.getRuntimeContext(signal, "iteration"),
      framework,
    )
    agent.maxContinuations = this.maxContinuations
    return agent
  }

  private notifyExtensionEvent: NotifySubscribersFunction = async (event_name, event_data) => {
    await Promise.all(
      this.subscribers.map((s) => s.record(event_name, event_data)),
    );
  };

  addTurnPreparer(prepare: TurnPreparer): () => void {
    this.turnPreparers.add(prepare)
    return () => { this.turnPreparers.delete(prepare) }
  }

  addDeferredToolGate(gate: DeferredToolGate): () => void {
    this.deferredToolGates.add(gate)
    return () => { this.deferredToolGates.delete(gate) }
  }

  addToolCallGuard(guard: ToolCallGuard): () => void {
    this.toolCallGuards.add(guard)
    return () => { this.toolCallGuards.delete(guard) }
  }

  guardToolCall(call: GuardedToolCall): Promise<ToolCallGuardRefusal | undefined> {
    return guardRefusal(this.toolCallGuards, call)
  }

  addReplyReader(reader: ReplyReader): () => void {
    this.replyReaders.add(reader)
    return () => { this.replyReaders.delete(reader) }
  }

  async runToolCall(call: HostToolCall, options: HostToolCallOptions = {}): Promise<ToolResultData> {
    // An executor of its own: the loop's queue may be in use.
    const executor = new Executor(options.retries ?? this.executor.MAX_RETRIES, this.store, this.givenToolCallIds, this.givenActor, this.givenRecordOwners)
    executor.tools = this.executor.tools
    executor.subscribers = this.executor.subscribers
    executor.guards = this.toolCallGuards
    const { authority } = options
    if (authority) {
      executor.actor = async (seed) => ({
        ...(await resolveToolCallActor(this.givenActor, seed) ?? { instanceId: this.store.identifier }),
        authority,
      })
    }
    const queued: ToolCall = { tool_name: call.name, input_args: call.input }
    queued.uid = call.uid ?? await issueToolCallUid(executor.toolCallIds, queued)
    if (options.approved) executor.approved = new Set([queued.uid])
    executor.addToolCallToStack(queued)
    const [answered] = await executor.executeToolStack(this.handOver, options.signal, undefined, undefined,
      options.inTurn ? { queue: (call) => this.agent.queueDeferredCall(call) } : undefined)
    return answered!.result
  }

  async compactIfFull(): Promise<void> {
    await this.observer.tryCompaction()
  }

  async prepareTurn(signal?: AbortSignal): Promise<void> {
    for (const prepare of [...this.turnPreparers]) {
      signal?.throwIfAborted()
      await prepare(signal)
    }
  }

  notifySubscribers: NotifySubscribersFunction = (event_name, event_data) =>
    this.notifyExtensionEvent(event_name, event_data)

  async holdTurns(options: TurnHoldOptions = {}): Promise<TurnHold> {
    if (!this.built) throw new Error("Call build before holdTurns")
    let started!: () => void
    const holding = new Promise<void>((resolve) => { started = resolve })
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    // Rejects only if the signal aborts while waiting for the turns ahead.
    const turn = this.runTurn(async () => {
      started()
      await released
    }, options.signal)
    await Promise.race([holding, turn])
    const listener = options.onEvent
    if (listener) this.turnHolds.add(listener)
    let held = true
    return {
      takeEvents: async (phase = "loop") => {
        if (!held) return null
        const [message] = await this.drainEvents(phase)
        return message ?? null
      },
      historyContext: async (signal) => this.resolveHistoryContext(await this.context.getMessages(), signal),
      release: () => {
        if (held) {
          held = false
          if (listener) this.turnHolds.delete(listener)
          release()
        }
        return turn
      },
    }
  }

  addContextProvider(provider: RuntimeContextProvider, options?: RuntimeContextOptions): () => void {
    const delivery = options?.delivery ?? "iteration"
    if (!CONTEXT_DELIVERIES.has(delivery)) {
      throw new Error(`Unknown context delivery "${delivery}". Use "iteration", "request" or "history".`)
    }
    const key = options?.key
    if (key !== undefined && (typeof key !== "string" || !key.trim())) {
      throw new Error("Context provider key must be a non-empty string.")
    }
    if (delivery === "history") {
      if (!key) throw new Error(`History-delivered context needs a stable key so its saved value can be found again.`)
      for (const [other, registered] of this.contextProviders) {
        if (other !== provider && registered.delivery === "history" && registered.key === key) {
          throw new Error(`A history-delivered context provider with key "${key}" is already registered.`)
        }
      }
    }
    this.contextProviders.set(provider, { delivery, ...(key ? { key } : {}) })
    return () => { this.contextProviders.delete(provider) }
  }

  async getRuntimeContext(signal?: AbortSignal, delivery?: RuntimeContextDelivery): Promise<Array<Message>> {
    const messages: Array<Message> = []
    let read = 0
    for (const [provider, registered] of this.contextProviders) {
      if (delivery && registered.delivery !== delivery) continue
      read++
      signal?.throwIfAborted()
      const value = await provider(signal)
      signal?.throwIfAborted()
      const keyed = registered.key ? { context_key: registered.key } : {}
      if (typeof value === "string" && value) {
        messages.push({ sender: "user", text: value, framework_context: "runtime", transient: true, ...keyed })
      } else if (Array.isArray(value) && value.length) {
        const content = structuredClone(value)
        const text = content.filter(part => part.type === "text").map(part => part.text ?? "").join("\n")
        messages.push({ sender: "user", text, content, framework_context: "runtime", transient: true, ...keyed })
      }
    }
    if (read) {
      // Media is transient model input, not a telemetry payload. Keep text
      // and media kinds observable without persisting bytes or signed URLs.
      const trace = messages.map(message => ({ ...message, ...(message.content ? {
        content: message.content.map(part => part.type === "text" ? part : { type: "text" as const, text: `[${part.type} observation]` }),
      } : {}) }))
      await this.notifyExtensionEvent("runtime_context", { messages: structuredClone(trace), ...(delivery ? { delivery } : {}) })
    }
    return messages
  }

  /**
   * Resolve history-delivered providers and return the messages to save: a
   * provider's value is saved only when it differs from the last one it
   * saved in the visible (post-compaction) history, and a provider that goes
   * empty after saving something saves a cleared marker once.
   */
  private async resolveHistoryContext(history: ReadonlyArray<Message>, signal?: AbortSignal): Promise<Array<Message>> {
    const saved: Array<Message> = []
    let read = 0
    for (const [provider, registered] of this.contextProviders) {
      if (registered.delivery !== "history" || !registered.key) continue
      read++
      signal?.throwIfAborted()
      const value = await provider(signal)
      signal?.throwIfAborted()
      let body: string
      if (typeof value === "string") {
        body = value
      } else if (Array.isArray(value)) {
        if (value.some((part) => part.type !== "text")) {
          throw new Error(`History-delivered context "${registered.key}" must be text; media stays transient (use "iteration" or "request").`)
        }
        body = value.map((part) => part.text ?? "").join("\n")
      } else {
        body = ""
      }
      const open = contextOpenTag(registered.key)
      const previous = lastSavedContext(history, registered.key)
      const text = body.trim()
        ? `${open}>\n${body}\n</context>`
        : previous && !previous.text.startsWith(`${open} status="cleared"`) ? `${open} status="cleared" />` : null
      if (text === null || previous?.text === text) continue
      saved.push({ sender: "user", text, framework_context: "runtime", context_key: registered.key })
    }
    if (read) {
      await this.notifyExtensionEvent("runtime_context", { messages: structuredClone(saved), delivery: "history" })
    }
    return saved
  }

  // ─── Spontaneous events ──────────────────────────────────────────────────

  async emitEvent(event: AgentEvent): Promise<EventDisposition> {
    if (!this.built) throw new Error("Call build before emitEvent")
    if (!event || typeof event.id !== "string" || !event.id.trim()) throw new Error("Event id must be a non-empty string.")
    if (typeof event.source !== "string" || !event.source.trim()) throw new Error("Event source must be a non-empty string.")
    const empty = typeof event.content === "string" ? !event.content.trim() : !Array.isArray(event.content) || event.content.length === 0
    if (empty) throw new Error("Event content must not be empty.")

    const received: AgentEvent = { ...structuredClone(event), receivedAt: event.receivedAt ?? new Date().toISOString() }
    const report = async (disposition: EventDisposition) => {
      await this.notifyExtensionEvent("event_received", {
        id: received.id, source: received.source, ...(received.kind ? { kind: received.kind } : {}), disposition,
        preview: eventPreview(received.content),
      })
      return disposition
    }

    if (this.consumedEventIds.has(received.id) || this.wakingEventIds.has(received.id)) return report("duplicate")
    if (isExpired(received)) {
      await this.notifyExtensionEvent("event_dropped", { id: received.id, reason: "expired" })
      return report("dropped")
    }

    // A turn is running or waiting: the event joins it at the next boundary.
    if (this.pendingTurns > 0) {
      const pushed = await this.eventQueue.push(received)
      // The turn may have finished while the push was in flight; make sure
      // the idle path sees the event rather than leaving it stranded.
      if (pushed && this.pendingTurns === 0) this.dispatchIdleQuietly()
      if (pushed) {
        for (const listener of [...this.turnHolds]) {
          try { listener(received) } catch { /* a holder's listener can't fail the emit */ }
        }
      }
      return report(pushed ? "queued" : "duplicate")
    }

    const queued = (await this.eventQueue.peek()).length
    const decision = this.eventPolicy(received, this.policyState(queued))
    if (decision === "drop") {
      this.rememberConsumed([received.id])
      await this.notifyExtensionEvent("event_dropped", { id: received.id, reason: "policy" })
      return report("dropped")
    }
    if (!await this.eventQueue.push(received)) return report("duplicate")
    if (decision === "wake") {
      this.startWake()
      return report("woke")
    }
    this.armDeferTimer()
    return report("deferred")
  }

  notifyUserActivity(): void {
    this.lastUserActivity = Date.now()
  }

  private policyState(queued: number): EventPolicyState {
    return {
      looping: this.pendingTurns > 0,
      userActive: Date.now() - this.lastUserActivity < this.userActivityWindowMs,
      queued,
    }
  }

  private rememberConsumed(ids: ReadonlyArray<string>) {
    for (const id of ids) {
      this.consumedEventIds.delete(id)
      this.consumedEventIds.add(id)
    }
    while (this.consumedEventIds.size > CONSUMED_EVENT_MEMORY) {
      this.consumedEventIds.delete(this.consumedEventIds.values().next().value!)
    }
  }

  /** Take everything queued, reporting and discarding what expired while it waited. */
  private async takeLiveEvents(): Promise<Array<AgentEvent>> {
    const taken = await this.eventQueue.take()
    for (const event of taken) this.failedWakeEventIds.delete(event.id)
    this.clearDeferTimer()
    const now = Date.now()
    const live: Array<AgentEvent> = []
    for (const event of taken) {
      if (isExpired(event, now)) {
        this.rememberConsumed([event.id])
        await this.notifyExtensionEvent("event_dropped", { id: event.id, reason: "expired" })
      } else {
        live.push(event)
      }
    }
    return live
  }

  private async drainEvents(phase: "loop" | "request"): Promise<Array<Message>> {
    const events = await this.takeLiveEvents()
    if (!events.length) return []
    const ids = events.map((event) => event.id)
    this.rememberConsumed(ids)
    const message = this.eventFormatter(events, phase)
    await this.notifyExtensionEvent("event_injected", { ids, phase })
    return [message]
  }

  /**
   * Background dispatch has no caller to report to. If a custom queue or
   * policy throws here, the events stay queued and the next request drains them.
   */
  private dispatchIdleQuietly() {
    this.dispatchIdle().catch(() => {})
  }

  /** Decide what to do with events waiting while no turn runs. */
  private async dispatchIdle(): Promise<void> {
    if (this.pendingTurns > 0 || this.dispatching || !this.built) return
    this.dispatching = true
    try {
      const now = Date.now()
      const waiting = await this.eventQueue.peek()
      const expired = waiting.filter((event) => isExpired(event, now))
      const live = waiting.filter((event) => !isExpired(event, now))
      const state = this.policyState(waiting.length)
      const decisions = live.map((event) => this.eventPolicy(event, state))
      const dropped = live.filter((_, i) => decisions[i] === "drop")
      const wake = live.some((event, i) => decisions[i] === "wake" && !this.failedWakeEventIds.has(event.id))
      if (expired.length || dropped.length) {
        await this.eventQueue.remove([...expired, ...dropped].map((event) => event.id))
        this.rememberConsumed([...expired, ...dropped].map((event) => event.id))
        for (const event of expired) await this.notifyExtensionEvent("event_dropped", { id: event.id, reason: "expired" })
        for (const event of dropped) await this.notifyExtensionEvent("event_dropped", { id: event.id, reason: "policy" })
      }
      if (live.length === dropped.length) {
        this.clearDeferTimer()
        return
      }
      if (wake) this.startWake()
      else if (live.some((event) => !this.failedWakeEventIds.has(event.id))) this.armDeferTimer()
      else this.clearDeferTimer()
    } finally {
      this.dispatching = false
    }
  }

  /** Start a turn whose message is the queued events. */
  private startWake() {
    this.clearDeferTimer()
    void this.processEvents().catch(() => {})
  }

  async processEvents(signal?: AbortSignal): Promise<ModelPromptResult | Message | undefined> {
    if (!this.built) throw new Error("Call build before processEvents")
    return this.runTurn(async () => {
      signal?.throwIfAborted()
      const events = await this.takeLiveEvents()
      if (!events.length) return
      const ids = events.map((event) => event.id)
      for (const id of ids) this.wakingEventIds.add(id)
      let saved = false
      try {
        return await this.reportTurn("events", async () => {
          await this.prepareTurn(signal)
          signal?.throwIfAborted()
          const message = this.eventFormatter(events, "wake")
          return await this.agent.ask(message, this.handOver, signal, async () => {
            saved = true
            this.rememberConsumed(ids)
            await this.notifyExtensionEvent("event_injected", { ids, phase: "wake" })
          })
        }, signal)
      } catch (error) {
        if (!saved) {
          for (const event of events) {
            await this.eventQueue.push(event)
            this.failedWakeEventIds.add(event.id)
          }
        }
        await this.notifyExtensionEvent("event_wake_failed", {
          ids, message: error instanceof Error ? error.message : String(error),
        })
        throw error
      } finally {
        for (const id of ids) this.wakingEventIds.delete(id)
      }
    }, signal)
  }

  private armDeferTimer() {
    if (this.deferTimer || !Number.isFinite(this.deferTimeoutMs) || this.deferTimeoutMs < 0) return
    this.deferTimer = setTimeout(() => {
      this.deferTimer = undefined
      if (this.pendingTurns > 0) return
      this.eventQueue.peek().then((waiting) => {
        if (waiting.length && this.pendingTurns === 0) this.startWake()
      }).catch(() => {})
    }, this.deferTimeoutMs)
    // Never keep a process alive just to deliver a deferred event.
    ;(this.deferTimer as { unref?: () => void }).unref?.()
  }

  private clearDeferTimer() {
    if (this.deferTimer) clearTimeout(this.deferTimer)
    this.deferTimer = undefined
  }

  /**
   * Run one turn at a time. A turn that arrives while another runs waits for
   * it (and can be aborted while waiting); events left over when the last
   * turn ends go to the idle path. Calling `processRequest` on the same
   * Glove from inside one of its own tools would wait on itself.
   */
  private runTurn<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const contended = this.pendingTurns > 0
    this.pendingTurns++
    const previous = this.turnTail
    let release!: () => void
    this.turnTail = new Promise<void>((resolve) => { release = resolve })
    return (async () => {
      try {
        if (contended) await waitForTurn(previous, signal)
        return await fn()
      } finally {
        this.pendingTurns--
        // The next turn starts only after every turn ahead of it finished,
        // even when this one gave up waiting.
        void previous.then(() => {
          release()
          if (this.pendingTurns === 0) this.dispatchIdleQuietly()
        })
      }
    })()
  }

  // Like the task tool: a store that implements the inbox gets
  // glove_post_to_inbox, bound to this Glove's Context.
  private registerInboxTool() {
    this.inboxTool = null
    if (
      typeof this.store.getInboxItems === "function" &&
      typeof this.store.addInboxItem === "function" &&
      typeof this.store.updateInboxItem === "function" &&
      typeof this.store.getResolvedInboxItems === "function"
    ) {
      this.inboxTool = createInboxTool(this.context) as Tool<unknown>
      this.executor.registerTool(this.inboxTool)
    }
  }

  private registerTaskTool() {
    this.taskTool = null
    if (typeof this.store.getTasks === "function" && typeof this.store.addTasks === "function") {
      this.taskTool = createTaskTool(this.context) as Tool<unknown>
      this.executor.registerTool(this.taskTool)
    }
  }

  private buildTool<I>(args: GloveFoldArgs<I>): Tool<I> {
    if (!args.inputSchema && !args.jsonSchema) {
      throw new Error(`Tool "${args.name}" must provide inputSchema or jsonSchema`);
    }

    const displayManager = this.displayManager;
    const self = this;

    return {
      name: args.name,
      description: args.description,
      input_schema: args.inputSchema,
      jsonSchema: args.jsonSchema,
      requiresPermission: args.requiresPermission,
      rememberPermission: args.rememberPermission,
      access: args.access,
      redact: args.redact as ToolRedact<I> | undefined,
      unAbortable: args.unAbortable,
      deferred: args.deferred,
      include: includeFor(args),
      group: args.group?.filter ? args.group : undefined,
      async run(input: I, _handOver, signal?: AbortSignal, selection?: ToolSelectionContext, call?: ToolCallContext) {
        const result = await args.do(input, displayManager, self, signal, selection, call)

        return result
      },
      generateSummary: args.generateToolSummary
    }
  }

  fold<I>(args: GloveFoldArgs<I>) {
    this.executor.registerTool(this.buildTool(args))
    return this
  }

  filterTools(filter: ToolFilter) {
    this.toolFilters.push(filter)
    return this
  }

  selectTools(tools: ReadonlyArray<Tool<unknown>>, context: ToolSelectionContext): Promise<Array<Tool<unknown>>> {
    return selectToolsFor(tools, context, (selected, ctx) => this.applyToolFilters(selected, ctx))
  }

  private async applyToolFilters(
    tools: ReadonlyArray<Tool<unknown>>,
    context: ToolSelectionContext,
  ): Promise<ReadonlyArray<Tool<unknown>>> {
    let selected = tools
    for (const filter of [...this.toolFilters]) {
      context.signal?.throwIfAborted()
      // Match by name, keep registration order: a filter can only narrow, and
      // a stable order keeps the request's tool prefix cacheable.
      selected = await applyToolFilter(filter, selected, context)
    }
    return selected
  }

  replaceTools(
    previousNames: Iterable<string>,
    nextTools: ReadonlyArray<GloveFoldArgs<unknown>>,
  ) {
    // Build and validate the entire next set before touching the live
    // registry. A wrapper/schema failure therefore leaves the old surface in
    // place rather than exposing a partially refreshed agent.
    const built = nextTools.map((tool) => this.buildTool(tool))
    this.executor.replaceTools(previousNames, built)
    return this
  }

  defineHook(name: string, handler: HookHandler) {
    this.hooks.set(name, handler)
    return this
  }

  defineSkill(args: DefineSkillArgs) {
    const entry: RegisteredSkill = {
      handler: args.handler,
      description: args.description,
      exposeToAgent: args.exposeToAgent ?? false,
    }
    this.skills.set(args.name, entry)

    // If any exposed skill exists, ensure the dispatcher tool is registered
    // and its description reflects the current set of exposed skills.
    const hasExposed = [...this.skills.values()].some((s) => s.exposeToAgent)
    if (hasExposed) {
      if (!this.skillInvokeTool) {
        this.skillInvokeTool = createSkillInvokeTool(
          this.skills,
          () => this.buildAgentControls(),
          this.notifyExtensionEvent,
        ) as Tool<unknown>
        this.executor.registerTool(this.skillInvokeTool)
      } else {
        this.skillInvokeTool.description = renderSkillToolDescription(this.skills)
      }
    }

    return this
  }

  defineSubAgent(args: DefineSubAgentArgs) {
    const entry: RegisteredSubAgent = {
      factory: args.factory,
      description: args.description,
    }
    this.subAgents.set(args.name, entry)

    // Auto-register the dispatch tool the first time a subagent is defined,
    // and refresh its description on subsequent registrations so the model
    // sees the live subagent list.
    if (!this.subAgentInvokeTool) {
      this.subAgentInvokeTool = createSubAgentInvokeTool(
        this.subAgents,
        () => this.buildAgentControls(),
        () => this.subscribers,
      ) as Tool<unknown>
      this.executor.registerTool(this.subAgentInvokeTool)
    } else {
      this.subAgentInvokeTool.description = renderSubAgentToolDescription(this.subAgents)
    }

    return this
  }

  private buildAgentControls(): AgentControls {
    return {
      context: this.context,
      observer: this.observer,
      promptMachine: this.promptMachine,
      executor: this.executor,
      glove: this,
      store: this.store,
      displayManager: this._displayManager,
      forceCompaction: () => this.observer.runCompactionNow(),
    }
  }

  get model(): ModelAdapter {
    return this.promptMachine.model
  }

  get systemPrompt(): string {
    return this.promptMachine.systemPrompt
  }

  get displayManager(): DisplayManagerAdapter {
    return this._displayManager
  }

  get store(): StoreAdapter {
    return this._store
  }

  get toolCallIds(): ToolCallIdAdapter {
    return this.executor.toolCallIds
  }

  get tools(): ReadonlyArray<Tool<unknown>> {
    return this.executor.tools
  }

  /**
   * Swap the display manager. Subagents typically call this to share the
   * parent agent's display stack (passed in via `controls.displayManager`)
   * if they decide mid-flight that they need to render UI in the parent's
   * surface. Builder-form too — chainable from `new Glove(...).setDisplayManager(...)`.
   */
  setDisplayManager(displayManager: DisplayManagerAdapter) {
    this._displayManager = displayManager
    return this
  }

  addSubscriber(subscriber: SubscriberAdapter) {
    this.subscribers.push(subscriber)
    this.promptMachine.addSubscriber(subscriber)
    this.executor.addSubscriber(subscriber)
    this.observer.addSubscriber(subscriber)

    return this
  }

  removeSubscriber(subscriber: SubscriberAdapter) {
    const idx = this.subscribers.indexOf(subscriber)
    if (idx !== -1) this.subscribers.splice(idx, 1)
    this.promptMachine.removeSubscriber(subscriber)
    this.executor.removeSubscriber(subscriber)
    this.observer.removeSubscriber(subscriber)
  }


  build(store?: StoreAdapter): IGloveRunnable {
    this.built = true;

    if (store && !this.store_defined) {
      // Preserve tools registered before build — recreating Executor would
      // otherwise drop them silently (including the auto-registered
      // skill/subagent dispatch tools).
      // The built-in task and inbox tools close over Context, so recreate
      // them for the new store instead of retaining the constructor's
      // temporary store.
      const previousTools = this.executor.tools.filter((tool) => tool !== this.taskTool && tool !== this.inboxTool);
      const maxRetries = this.executor.MAX_RETRIES;
      const model = this.promptMachine.modelSource;
      const systemPrompt = this.promptMachine.systemPrompt;
      const enableToolResultSummary = this.promptMachine.enableToolResultSummary;

      this._store = store;
      this.context = new Context(this.store)
      this.promptMachine = this.createPromptMachine(model, systemPrompt, enableToolResultSummary)
      this.executor = new Executor(maxRetries, this.store, this.givenToolCallIds, this.givenActor, this.givenRecordOwners)
      this.executor.guards = this.toolCallGuards
      this.registerTaskTool()
      this.registerInboxTool()

      this.observer = new Observer(this.store, this.context, this.promptMachine, this.compactionConfig)

      this.agent = this.createAgent()

      for (const tool of previousTools) this.executor.registerTool(tool)

      // Re-attach existing subscribers to the freshly-built components so
      // event subscriptions made before build keep firing.
      for (const sub of this.subscribers) {
        this.promptMachine.addSubscriber(sub)
        this.executor.addSubscriber(sub)
        this.observer.addSubscriber(sub)
      }

      this.store_defined = true
    }


    return this
  }

  rebuild(store?: StoreAdapter) {
    this.build(store)
    return this
  }


  /**
   * Hot-swap the model for this session: an adapter, or a sync function
   * called before every model request. Only safe to call when no request is
   * in progress.
   */
  setModel(model: ModelSource) {
    this.promptMachine.model = model;
  }

  /**
   * Update the system prompt for this session.
   * Only safe to call when no request is in progress.
   */
  setSystemPrompt(prompt: string) {
    this.promptMachine.systemPrompt = prompt;
    // A model function's adapter is given the prompt before each request.
    const model = this.promptMachine.modelSource;
    if (typeof model !== "function") model.setSystemPrompt(prompt);
  }

  getSystemPrompt(): string {
    return this.promptMachine.systemPrompt;
  }

  private handOver: HandOverFunction = async (input: unknown) => {
    const obj = input as Record<string, unknown>;
    const renderer = (typeof obj?.renderer === 'string') ? obj.renderer : 'generic';
    return this.displayManager.pushAndWait({
      renderer,
      input,
    })
  }

  /**
   * Carry on a turn that stopped at a deferred permission: run the tool calls
   * left without a result, then continue the turn. Store the person's decision
   * first (`store.setPermission`) so the call runs or is refused without
   * asking again. Undefined when the latest tool step has nothing pending or
   * the conversation moved on after it.
   */
  async resumeToolCalls(signal?: AbortSignal): Promise<ModelPromptResult | undefined> {
    if (!this.built) throw new Error("Call build before resumeToolCalls");
    return this.runTurn(async () => {
      if (!(await this.agent.pendingToolCalls()).length) return undefined
      return this.reportTurn("resume", async () => {
        await this.prepareTurn(signal)
        return this.agent.resumeToolCalls(this.handOver, signal)
      }, signal)
    }, signal)
  }

  /**
   * Runs one request. With `from: "host"` the request is the application's
   * own (a note that sends the agent back to work, say), not the person's:
   * the model reads it the same, but it is stored as framework context, so
   * whatever looks for what the person asked (compaction, an approval
   * reviewer) passes over it, and its text runs no `/hook` or `/skill`.
   */
  async processRequest(request: string | ContentPart[], signal?: AbortSignal, options: RequestOptions = {}) {
    if (!this.built) throw new Error("Call build before processRequest");
    return this.runTurn(() => this.reportTurn("request", async () => {
      await this.prepareTurn(signal)
      if (options.from === "host") return this.agent.ask(hostMessage(request), this.handOver, signal)
      return this.runRequest(request, signal)
    }, signal), signal)
  }

  /** Bracket a turn with `turn_start` and `turn_end` for subscribers. */
  private async reportTurn<T>(trigger: TurnTrigger, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const turn_id = newTurnId()
    const started = Date.now()
    await this.notifyExtensionEvent("turn_start", { turn_id, trigger })
    let result: T
    try {
      result = await run()
    } catch (error) {
      const status = isTurnSuspended(error) ? "suspended"
        : signal?.aborted || (error instanceof Error && error.name === "AbortError") ? "aborted"
        : "error"
      // The turn's own error is the one to surface, not a subscriber's.
      await this.notifyExtensionEvent("turn_end", {
        turn_id, trigger, status, duration_ms: Date.now() - started,
        ...(status === "error" ? { error: error instanceof Error ? error.message : String(error) } : {}),
      }).catch(() => undefined)
      throw error
    }
    await this.notifyExtensionEvent("turn_end", { turn_id, trigger, status: "success", duration_ms: Date.now() - started })
    return result
  }

  private async runRequest(request: string | ContentPart[], signal?: AbortSignal): Promise<ModelPromptResult | Message> {
    const handOver = this.handOver

    // Pull raw text out of the incoming request so we can scan for tokens.
    let rawText: string;
    let mediaParts: ContentPart[] | undefined;
    if (typeof request === "string") {
      rawText = request;
    } else {
      rawText = request
        .filter((p) => p.type === "text" && p.text)
        .map((p) => p.text!)
        .join("\n");
      mediaParts = request.filter((p) => p.type !== "text");
    }

    // `/hook` and `/skill` directives are parsed and dispatched here.
    // `@mention` tokens are intentionally NOT parsed — they reach the model
    // verbatim and route through the auto-registered `glove_invoke_subagent`
    // tool, mirroring Claude Code's subagent convention.
    const hasDirectives = this.hooks.size > 0 || this.skills.size > 0;

    const parsed = hasDirectives
      ? parseTokens(rawText, {
          hooks: new Set(this.hooks.keys()),
          skills: new Set(this.skills.keys()),
        })
      : { replaced: rawText, hooks: [], skills: [] };

    let workingText = parsed.replaced;
    const controls = this.buildAgentControls();

    // 1. Run hooks in document order.
    for (const name of parsed.hooks) {
      const handler = this.hooks.get(name);
      if (!handler) continue;
      await this.notifyExtensionEvent("hook_invoked", { name });
      const result = await handler({
        name,
        rawText,
        parsedText: workingText,
        controls,
        signal,
      });
      if (!result) continue;
      if (typeof result.rewriteText === "string") {
        workingText = result.rewriteText;
      }
      if (result.shortCircuit) {
        const userMessage = this.buildUserMessage(workingText, mediaParts, request);
        await this.context.appendMessages([userMessage]);
        if ("message" in result.shortCircuit) {
          const m = result.shortCircuit.message;
          await this.context.appendMessages([m]);
          return m;
        }
        // result form
        await this.context.appendMessages(result.shortCircuit.result.messages);
        return result.shortCircuit.result;
      }
    }

    // 2. Materialise skills as synthetic user messages persisted before the
    //    real user message. They show up like any other turn in history.
    for (const name of parsed.skills) {
      const entry = this.skills.get(name);
      if (!entry) continue;
      await this.notifyExtensionEvent("skill_invoked", { name, source: "user" });
      const injection = await entry.handler({
        name,
        parsedText: workingText,
        source: "user",
        controls,
      });
      const skillMessage = formatSkillMessage(name, injection);
      await this.context.appendMessages([skillMessage]);
    }

    // 3. Build the real user message from the placeholder-substituted text
    //    + any original media, then hand off to the agent loop. Any
    //    `@subagent` mentions in the text are visible to the model and
    //    routed through `glove_invoke_subagent`.
    const userMessage = this.buildUserMessage(workingText, mediaParts, request);
    return this.agent.ask(userMessage, handOver, signal)
  }

  private buildUserMessage(
    text: string,
    mediaParts: ContentPart[] | undefined,
    original: string | ContentPart[],
  ): Message {
    if (typeof original === "string") {
      return { sender: "user", text };
    }
    if (!mediaParts || mediaParts.length === 0) {
      return { sender: "user", text };
    }
    const content: ContentPart[] = [];
    if (text.length > 0) content.push({ type: "text", text });
    content.push(...mediaParts);
    return {
      sender: "user",
      text: text.length > 0 ? text : "[multimodal message]",
      content,
    };
  }

  
  
}



