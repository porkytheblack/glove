# Glove API Reference

For dynamic goals, shared facts and agent-backed form preparation, read [memory-and-workflows.md](memory-and-workflows.md#goals-facts-and-form-preparation). Goals are in `glove-memory/goals`; evidence is in `glove-facts`.

## HTTP files and host keystore

Mount `fetchFiles(options)` from `glove-env-fetch` and `secret(options)` from
`glove-env-secret` in a working environment's `stdlib`. Scripts import
`request`, `download`, `upload` from `env:fetch`, and `list`, `has`, `ref`,
`get`, `set`, `remove` from `env:secret`. Request bodies support text, JSON,
VFS files, forms and multipart; responses are VFS paths plus status/metadata.

Read the [host setup and lifecycle guide](https://github.com/porkytheblack/glove/blob/main/packages/glove-working-environment/HTTP-AND-SECRETS.md)
and the [fetch options/security reference](https://github.com/porkytheblack/glove/blob/main/packages/glove-env-fetch/README.md)
before configuring network grants or credential aliases. Read the
[keystore contract](https://github.com/porkytheblack/glove/blob/main/packages/glove-env-secret/README.md) before implementing
persistence. Reveal/writes default off; references grant no access. Full script
signatures are mounted at `/std/fetch/index.d.ts` and `/std/secret/index.d.ts`,
with executable examples in `/skills/http-files.md` and `/skills/secret-references.md`.

## glove-core

### Glove Class (Builder)

```typescript
import { Glove } from "glove-core";

const agent = new Glove({
  store?: StoreAdapter,                   // Optional — defaults to a fresh MemoryStore. Can also be supplied later to .build(store).
  model: ModelAdapter | (() => ModelAdapter), // Required — LLM provider, or a sync function asked before every model request
  displayManager?: DisplayManagerAdapter, // Optional — defaults to a new DisplayManager
  systemPrompt: string,                   // Required — system instructions
  serverMode?: boolean,                   // Canonical "I am headless" flag — drives default permission gating + MCP discovery policy. Default: false.
  maxRetries?: number,                    // Tool retry limit (default: 3)
  modelRetries?: number | { retries?, delayMs? }, // Resend a model request that failed on a transient error (dropped connection
                                          // or stream, 408, 429, 5xx). Default 2, after 1 s then 2 s; 0 = off. → model_request_retry
  maxContinuations?: number,              // Send the model back when its reply hit the output token limit or was empty.
                                          // Default 2 per request; 0 = end the turn with it. → model_response_incomplete
  maxConsecutiveErrors?: number,          // Accepted, never read: no effect
  compaction_config: {                    // Required — or a sync function returning this, read each time a setting is used
    compaction_instructions: string,      // Summarization prompt
    max_turns?: number,                   // Turn limit (default: 120)
    compaction_context_limit?: number,    // How full the context may get: the latest request's prompt + reply (default: 100k)
  },
  toolCallIds?: ToolCallIdAdapter,        // Where tool call uids come from (else store.newToolCallUid, else random)
  actor?: ToolCallActor | ((call) => ToolCallActor | undefined), // Who each call runs for → call.actor (multiplayer)
  recordOwners?: RecordOwnerStore,        // Who created each record: records a successful call lists in result.records
                                          // with action "created" are claimed for the acting instance (first claim wins).
                                          // Needs actor. MemoryRecordOwnerStore for development.
  events?: {                              // Spontaneous events (glove-core >=4.4), all optional
    queue?: EventQueueAdapter,            // where events wait; default MemoryEventQueue (push/peek/take/remove)
    policy?: EventPolicy,                 // (event, { looping, userActive, queued }) => "wake" | "defer" | "drop"
    formatter?: EventFormatter,           // (events, phase) => Message; default escaped <events><event …> XML
    userActivityWindowMs?: number,        // how long notifyUserActivity() counts the user as present (15 000)
    deferTimeoutMs?: number,              // deferred events wake the agent after this (60 000; Infinity holds them)
  },
})
  .fold<I>(toolArgs)            // Register tool (chainable; ALSO callable post-build on the IGloveRunnable)
  .defineHook(name, handler)    // Register `/name` hook
  .defineSkill(args)            // Register `/name` skill
  .defineSubAgent(args)         // Register a subagent the model routes to via glove_invoke_subagent
  .setDisplayManager(dm)        // Swap the display manager (chainable, also callable post-build)
  .filterTools((tools, { messages, signal }) => tools.filter(...))
                                // Narrow the tools offered to each model request (chainable; filters compose in order,
                                // run after each tool's `include`, match by name and keep registration order)
  .addSubscriber(subscriber)    // Add event subscriber (chainable)
  .addContextProvider(fn)       // Transient live state at the model-input tail; returns an unregister function
  .addTurnPreparer(fn)          // Work before every turn (processRequest runs it first); returns an unregister function
  .build(store?);               // Returns IGloveRunnable. Optional store argument supersedes the constructor's store
                                // (used by subagent factories that derive a store via parentStore.createSubAgentStore).

await agent.processRequest("Hello", abortSignal?);  // Also accepts ContentPart[]. Turns queue: one runs at a time.
await agent.processRequest(note, abortSignal?, { from: "host" }); // Your app's own request (e.g. "the checks failed: …"), not the person's:
                                                    // the model reads it, compaction and approval reviewers don't take it for what
                                                    // the person asked, and its text runs no /hook or /skill
agent.addContextProvider(provider, { delivery?, key? }); // "iteration" (default) | "request" | "history" (needs key)
await agent.getRuntimeContext(signal?, delivery?);       // resolve snapshots without saving (voice, tracing)
await agent.emitEvent({ id, source, kind?, content, whenIdle?, expiresAt?, metadata? }); // → "queued" | "woke" | "deferred" | "dropped" | "duplicate"
agent.notifyUserActivity();                              // the user is present; the default policy defers instead of waking
agent.addTurnPreparer(async (signal) => { … });          // runs inside the turn queue before every request AND event wake; a throw fails that turn
agent.addReplyReader?.(reader);                          // take a part of each reply out before any subscriber hears of it (on the builder too)
agent.addToolCallGuard?.(({ tool, input, call }) => refusal | undefined); // a rule for every tool call, after access, before permission (on the builder too)
await agent.runToolCall?.({ name, input, uid? }, { approved?, authority?, retries?, signal? }); // your code runs one of the agent's tools, through every check
                                                         // see terminals-caches-vault.md, "Between the model and the tools"
agent.setModel(newModelAdapter);  // Hot-swap model at runtime — an adapter, or a function like `model` above
agent.fold({ ... });              // Legal post-build — adds tools mid-session (used by the MCP discovery subagent)
agent.rebuild(store?);            // Alias for build(store?) when re-binding to a new store post-construction

// For runtimes that drive the agent without processRequest (realtime sessions):
await agent.prepareTurn(signal?);                 // run the turn preparers at your own turn boundary
await agent.getRuntimeContext(signal?, delivery?); // resolve the context providers, one delivery at a time
await agent.notifySubscribers("text_delta", { text });   // deliver an event to the agent's subscribers
const hold = await agent.holdTurns({ onEvent });  // hold the turn queue: events queue for you instead of waking the model
await hold.takeEvents("loop");                    // queued events as one message (null when none); save it with the conversation
await hold.historyContext();                      // "history" context that changed since it was last saved; save it before the user's turn
await hold.release();                             // requests and wakes resume; leftover events go to the event policy
```

### Model and compaction config as functions

`model` and `compaction_config` take the value, or a sync function with no arguments that returns it:

```typescript
const agent = new Glove({
  model: () => (session.plan === "pro" ? sonnet : haiku),
  compaction_config: () => ({
    compaction_instructions: "Summarise the work so far.",
    compaction_context_limit: session.contextBudget,
  }),
  systemPrompt,
}).build();
```

- **`model`** is called before every model request: each turn, each step between tools, and compaction's summary request. The adapter it returns is given the system prompt before the request, since it may differ from the last one. `glove.model` returns its current answer, and `setModel` takes either form.
- **`compaction_config`** is called each time a setting is read: the turn limit before every model call, the token limit after each response and tool step, and the instructions when compaction runs. `observer.setMaxTurns()` and the other setters still win over it.
- The function isn't called at construction. `build(store)` and `rebuild` keep it.

**Sharing an adapter.** An adapter holds one system prompt, so Glove gives it the prompt immediately before every request, a static model included. Gloves with different prompts — a parent and its subagents, or concurrent runs — can share one adapter instance, even mid-request. That relies on one rule for custom adapters, which the built-in ones follow: read the system prompt synchronously when `prompt()` is called, before the first `await`.

The runnable returned by `build()` exposes `model`, `displayManager`, and `serverMode` as read-only fields so subagents and dynamically-folded tools (e.g. MCP discovery) can inherit them.

### GloveFoldArgs<I>

```typescript
{
  name: string,
  description: string,
  inputSchema?: z.ZodType<I>,             // Optional. Provide either inputSchema (Zod, validated locally) or jsonSchema (raw, passthrough).
  jsonSchema?: Record<string, unknown>,   // Raw JSON Schema. When set, executor skips local Zod validation. Used by bridgeMcpTool.
  requiresPermission?: boolean | ((input: I) => boolean | Promise<boolean>),  // boolean gates every call; function form gates per-input (return true to require check, false to skip)
  rememberPermission?: boolean,           // Default true: an answer also holds for the same call made again. false: ask about every call (payments, messages)
  unAbortable?: boolean,                  // When true, tool runs to completion even if abort signal fires (e.g. voice barge-in)
  deferred?: boolean,                     // When true, `do` runs when the turn ends, not when the model calls it (e.g. end a call). See "Deferred tools"
  access?: "read" | "write",              // What a call does, for the actor's access dials. See "Who a call runs for" in tools-and-display.md
  redact?: (result: ToolResultData, context: { input: I, call: ToolCallContext }) => ToolResultData | Promise<ToolResultData>,
                                          // Filter every result before the model sees it; a throw withholds the result
  include?: (tool: GloveFoldArgs<I>, context: { messages, signal? }) => boolean | Promise<boolean>,
                                          // Offer the tool to this model request? Checked before every model call; absent = always.
                                          // Runs before filterTools. A tool left out of a request is refused if the model calls it.
  group?: ToolGroup,                      // The set this tool was mounted with ({ include?, filter? }); see "Choosing tools per request".
  do: (
    input: I,
    display: DisplayManagerAdapter,
    glove: IGloveRunnable,
    signal?: AbortSignal,
    selection?: ToolSelectionContext,
    call?: ToolCallContext,               // { uid, id?, name, actor? } — which call this run is for, and who for. See "Tool call identity"
  ) => Promise<ToolResultData>,
  generateToolSummary?: (summaryArgs?: unknown) => Promise<string>,
  // ^ `glove` is the running Glove instance — used by subagent-folded tools (e.g. discovermcp's `activate`)
  //   to fold bridged tools onto the main agent and inherit its model/displayManager.
  // ^ `signal` is the active request's AbortSignal. Forward it into long-running internal work so abort
  //   propagates. Tools that ignore it still get the executor's abortable-promise unwind for free; tools
  //   marked `unAbortable: true` should ignore signal entirely.
  // ^ `selection` is the `{ messages, tools, signal }` the calling model request chose its tools with —
  //   the same object for every call from one response; absent when the tool runs outside the agent loop.
  //   REPL mounts use it to work out their function scope once per request.
  // ^ `generateToolSummary` is called by the Executor when `do()` returns `generateSummaryArgs`. Returned
  //   string lands on `result.summary` and replaces `result.data` in older context when the Glove was
  //   constructed with `enableToolResultSummary: true`. See "Tool result summaries" further down.
}
```

### Choosing tools per request

Before every model call — between tool steps too — Glove decides which registered tools the request is offered:

1. **`include`, pointed at a single definition.** A tool's own `include(tool, ctx)`, then its group's `include(tool, ctx)`; both must return true.
2. **Group `filter`, over a set.** Tools folded with the same `group` object are filtered together: `filter(tools, ctx)` runs once over the group's tools that passed `include` and returns the ones to keep.
3. **`filterTools`, over everything.** The builder's filters run last, in the order added, over every tool still in play (built-ins included).

`ctx` is `{ messages, tools, signal }` — the request's messages and every registered tool. Filters can only narrow: returned tools are matched by name and keep registration order. With no `include` or `filter` anywhere, every tool is offered. A tool left out of a request is refused if the model calls it from that request's response; an `include` or filter that throws fails the request.

`glove.selectTools(tools, ctx)` runs the same three steps over a list you give it, registered or not: use it to hold tools reached another way (from a REPL, say) to the agent's choice for the request. Group filters see only the given tools of their group. A tool's `do` receives the request's `ctx` as its fifth argument.

**Tool mounters** take the same two options and pass them as one group for everything they mount:

```typescript
await mountMcp(glove, { adapter, entries, include: (tool, { messages }) => !tool.name.startsWith("billing__") });
useResourcesCurator(glove, adapter, { tools: { deny: ["remove"] }, filter: (tools) => readOnly ? tools.filter(isRead) : tools });
mountWorkingEnvironment(glove, { env, filter: (tools) => tools.filter((t) => !mutating.has(t.name)) });
```

These support them: `mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp` (one group across all its servers, reloaded and later-activated), `mountMcpToolSet` (`group`), glove-memory's `use*` helpers, `useFacts` (4th argument), `mountWorkingEnvironment`, and glove-react (`include` per `ToolConfig`, `filterTools` on `useGlove` / `GloveClient`). Static, fold-time options are separate and still apply first: glove-memory's `tools: { allow, deny }`, glove-mcp's `filterTools(def, entry)`.

**REPL mounts** (`mountJs`, `mountPy`, `mountLisp`, and the script surface of `mountBrowser` / `mountSandbox`) apply `include` / `filter` to the registered **functions**, not to their tools: they decide what enters the REPL's scope for each request. `include(fn, ctx)` is asked per `ToolFn`, `filter(fns, ctx)` over those that passed; neither means every registered function. `execute_js` and the discovery tools stay offered (narrow those with `filterTools`).

```typescript
mountJs(glove, {
  session,
  include: (fn, { messages }) => fn.readOnlyHint !== false || userApprovedWrites(messages),
  filter: (fns) => fns.filter((fn) => fn.server !== "billing"),
});
```

The scope is worked out once per model request, from the same context the request's tools were chosen with, so a program and the discovery calls in one response see the same functions. `fns()` / `servers()` / `search()` / `describe()` (and `list_functions` and the other discovery tools) list only what is in scope; calling anything else fails with "… is not available in this request", including through a reference kept from an earlier program. A scoped mount primes progressive discovery: `discovery: "full"` throws, `"auto"` resolves to progressive. Lisp resources are not scoped. On `mountBrowser` / `mountSandbox` with `surface: "tools"`, each operation is its own tool, so `include` / `filter` (still given the operation as a `ToolFn`) choose which operation tools are offered. Outside the mounters, `createFnScope(list, { include, filter })` from `glove-scratchpad/fns` builds the resolver the sessions' `execute(code, { scope })` takes.

### DisplayManager

```typescript
import { DisplayManager } from "glove-core";

const dm = new DisplayManager();
dm.subscribe((stack) => { /* stack changed */ });  // Returns unsubscribe fn

// Non-blocking — returns slot ID
const slotId = await dm.pushAndForget({ renderer?: string, input: data });

// Blocking — returns resolved value
const result = await dm.pushAndWait({ renderer?: string, input: data });

dm.resolve(slotId, value);     // Unblock pushAndWait
dm.reject(slotId, error);      // Reject pushAndWait
dm.removeSlot(slotId);         // Remove from stack
await dm.clearStack();         // Clear all slots
```

### StoreAdapter Interface

```typescript
interface TokenConsumptionCounter {
  tokens_in: number;
  tokens_out: number;
}

interface StoreAdapter {
  identifier: string;
  getMessages(): Promise<Message[]>;
  appendMessages(msgs: Message[]): Promise<void>;
  getTokenCount(): Promise<number>;                 // Tokens spent: a single sum of in + out. For billing, not compaction
  addTokens(args: TokenConsumptionCounter): Promise<void>;  // Takes the split counter
  getTurnCount(): Promise<number>;
  incrementTurn(): Promise<void>;
  resetCounters(): Promise<void>;  // Reset token/turn counts without deleting messages
  // Optional — how full the context was at the latest request, so a new process knows before its first one:
  getContextTokens?(): Promise<number | undefined>;
  setContextTokens?(tokens: number): Promise<void>;
  // Optional — enables built-in task tool when present:
  getTasks?(): Promise<Task[]>;
  addTasks?(tasks: Task[]): Promise<void>;
  updateTask?(taskId: string, updates: Partial<Pick<Task, "status" | "content" | "activeForm">>): Promise<void>;
  // Optional — enables permission system (input-aware):
  // The Executor passes the model-supplied tool input on every gated call.
  // Stores can scope decisions per-(name, input) or ignore input and treat
  // all calls to a tool uniformly. The default MemoryStore exact-matches via
  // permissionKey(name, input).
  getPermission?(toolName: string, input?: unknown): Promise<PermissionStatus>;
  setPermission?(toolName: string, status: PermissionStatus, input?: unknown): Promise<void>;
  // Optional — enables built-in inbox tool when present:
  getInboxItems?(): Promise<InboxItem[]>;
  addInboxItem?(item: InboxItem): Promise<void>;
  updateInboxItem?(itemId: string, updates: Partial<Pick<InboxItem, "status" | "response" | "resolved_at">>): Promise<void>;
  getResolvedInboxItems?(): Promise<InboxItem[]>;
  // Optional — enables subagent factories to derive isolated child stores:
  // durable: false (default) → fresh per call. durable: true → cached for the namespace.
  createSubAgentStore?(namespace: string, durable?: boolean): Promise<StoreAdapter>;
}
```

**Implementations**:
- `MemoryStore` (glove-core) — default; implements every optional surface including `createSubAgentStore`. `Glove` constructs one automatically when no `store` is passed.
- `MemoryStore` (glove-react) — separate, simpler React-side implementation; lacks `createSubAgentStore`.
- `createRemoteStore` (glove-react) — delegates messages/tokens/etc. to user-provided async actions.
- `SqliteStore` (glove-sqlite) — **deprecated**.

### MemoryStore (glove-core)

```typescript
import { MemoryStore } from "glove-core";

const store = new MemoryStore("session-id");

// Sub-store: durable false → fresh per call; durable true → cached for namespace.
const childStore = await store.createSubAgentStore("researcher", false);
```

Used as the default `StoreAdapter` when `Glove` is constructed without a `store`. Implements messages, tokens (`tokens_in` + `tokens_out`), turns, tasks, permissions, inbox, and `createSubAgentStore`. Process-local — data is lost on restart.

Permission decisions are keyed on `(toolName, input)` via the exported `permissionKey(name, input)` helper — distinct inputs prompt independently and identical inputs hit the cached decision, unless the tool sets `rememberPermission: false`. A runtime that runs an agent's tools itself uses `takePermission(store, tool, input)` before asking and `keepPermission(store, tool, input, allowed)` after.

```typescript
import { permissionKey } from "glove-core";

permissionKey("bash", { cmd: "ls" });        // "bash::{\"cmd\":\"ls\"}"
permissionKey("bash", { cmd: "rm -rf /" });  // different key → independent prompt
permissionKey("read_file");                  // "read_file::null" (omitted input is its own bucket)
```

Custom stores that want fuzzier matching (regex on a command, prefix on a path) should canonicalise `input` themselves rather than reusing this helper.

### SqliteStore (deprecated)

```typescript
import { SqliteStore } from "glove-sqlite";

const store = new SqliteStore({ dbPath: ":memory:", sessionId: "abc123" });
// Additional methods: getName(), setName(), getWorkingDir(), setWorkingDir(), close()
// Static: SqliteStore.listSessions(dbPath)
// Static: SqliteStore.resolveInboxItem(dbPath, itemId, response) — resolve inbox item from external process
```

`@deprecated` — use `MemoryStore` from `glove-core` for prototyping or implement `StoreAdapter` against your own backend for production.

### ModelAdapter Interface

```typescript
interface ModelAdapter {
  name: string;
  prompt(request: PromptRequest, notify: NotifySubscribersFunction, signal?: AbortSignal): Promise<ModelPromptResult>;
  setSystemPrompt(systemPrompt: string): void;
}
```

**Built-in adapters**: `AnthropicAdapter`, `OpenAICompatAdapter`, `OpenRouterAdapter`, `MimoAdapter`, `BedrockAdapter`

### createAdapter (Provider Factory)

```typescript
import { createAdapter, getAvailableProviders } from "glove-core/models/providers";

const model = createAdapter({
  provider: "anthropic",         // openai | anthropic | openrouter | vercel | gemini | minimax | kimi | glm | mimo | ollama | lmstudio | bedrock
  model?: "claude-sonnet-5-6",
  apiKey?: string,               // Defaults to env var
  maxTokens?: number,
  stream?: boolean,              // Default: true
  baseURL?: string,              // Override provider's default base URL
  timeout?: number,              // Request timeout in ms (default 600_000 — 10m)
  // ─── Reasoning (OpenAI-compat path) ────────────────────────────────────
  reasoning?: boolean | OpenAICompatReasoningOptions,
  reasoningEffort?: "minimal" | "low" | "medium" | "high",  // legacy; folded into reasoning
  includeReasoningInText?: boolean,                          // legacy; folded into reasoning
  // ─── Bedrock-only ──────────────────────────────────────────────────────
  region?: string, accessKeyId?: string, secretAccessKey?: string, sessionToken?: string,
});

const available = getAvailableProviders();
// [{ id, name, available, models, defaultModel }]
```

### OpenAICompatAdapter Reasoning

OpenAI-compat reasoning models (DeepSeek-R1 / V4, Qwen3-Thinking,
GLM-4.5 / 4.6, Kimi K2, MiniMax M2.5, OpenRouter, GPT-5 / o-series)
emit a reasoning trace under `reasoning_content` (DeepSeek convention,
most upstreams) or `reasoning` (OpenRouter's normalized field). The
adapter captures either onto `Message.reasoning_content` and echoes it
back on tool-calling turns (required by DeepSeek V4 and MiMo).

```typescript
import {
  OpenAICompatAdapter,
  type OpenAICompatReasoningOptions,
  type ReasoningEffort,
} from "glove-core/models/openai-compat";

interface OpenAICompatReasoningOptions {
  /** Wrap reasoning in <think>…</think> and prepend to visible text. Default false. */
  includeInText?: boolean;
  /**
   * Echo Message.reasoning_content back on subsequent assistant turns that
   * produced tool_calls. Required by DeepSeek V4 and MiMo. Default true when
   * reasoning is enabled. Set false for DeepSeek-R1 specifically.
   */
  echo?: boolean;
  /** Sent as top-level `reasoning_effort` field. */
  effort?: ReasoningEffort;  // "minimal" | "low" | "medium" | "high"
  /** OpenRouter-style `reasoning` object. Sent verbatim. */
  reasoningObject?: {
    effort?: "low" | "medium" | "high";
    max_tokens?: number;
    exclude?: boolean;
    enabled?: boolean;
  };
  /** Anthropic-style `thinking` object. For OpenAI shims that forward thinking. */
  thinking?: { type: "enabled" | "disabled"; budget_tokens?: number };
  /** Escape hatch — merged into request body. For Qwen3 dashscope's `enable_thinking`, etc. */
  extraBody?: Record<string, unknown>;
}

// Sensible defaults: capture + echo on tool turns.
new OpenAICompatAdapter({ baseURL, apiKey, model, reasoning: true });

// Hint thinking depth.
new OpenAICompatAdapter({ baseURL, apiKey, model, reasoning: { effort: "high" } });

// OpenRouter unified shape.
new OpenAICompatAdapter({
  baseURL: "https://openrouter.ai/api/v1", apiKey, model,
  reasoning: { reasoningObject: { effort: "high", max_tokens: 2000 } },
});

// Qwen3 dashscope.
new OpenAICompatAdapter({
  baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1", apiKey, model,
  reasoning: { extraBody: { enable_thinking: true, thinking_budget: 1024 } },
});
```

The MiMo provider has its own `MimoAdapter` with the round-trip
baked-in — use `createAdapter({ provider: "mimo", ... })` for it.

### SubscriberAdapter & Typed Events

```typescript
// Discriminated union of all subscriber events
type SubscriberEvent =
  // Only to subscribers that set modelRequests: true
  | { type: "model_request"; request_id: string; model: string; purpose: "turn" | "compaction"; system_prompt: string; messages: ReadonlyArray<Message>; tools: ReadonlyArray<ModelRequestTool> }
  | { type: "model_request_end"; request_id: string; model: string; duration_ms: number; status: "success" | "error" | "aborted"; error?: string; messages?: ReadonlyArray<Message>; tokens_in?: number; tokens_out?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
  // Turns (glove-core >= 4.8): requests, event wakes and resumed tool steps
  | { type: "turn_start"; turn_id: string; trigger: "request" | "events" | "resume" }
  | { type: "turn_end"; turn_id: string; trigger: "request" | "events" | "resume"; status: "success" | "error" | "aborted" | "suspended"; duration_ms: number; error?: string }
  // Streamed events carry the request_id of their model request (>= 4.8)
  | { type: "text_delta"; text: string; request_id?: string; reasoning?: boolean } // reasoning: true is thought, not part of the reply
  | { type: "model_request_retry"; request_id: string; attempt: number; max_retries: number; delay_ms: number; error: string; discarded_text: string; discarded_tool_calls: Array<{ id: string; uid?: string; name: string }> }
  | { type: "model_response_incomplete"; request_id?: string; reason: "output_limit" | "empty" | "declined"; continued: boolean; call_uid?: string; stop_reason?: string }
  | { type: "tool_use"; id: string; name: string; input: unknown; request_id?: string }
  | { type: "model_response"; text: string; tool_calls?: ToolCall[]; stop_reason?: string; tokens_in?: number; tokens_out?: number; request_id?: string }
  | { type: "model_response_complete"; text: string; tool_calls?: ToolCall[]; stop_reason?: string; tokens_in?: number; tokens_out?: number; request_id?: string }
  | { type: "tool_use_start"; id?: string; uid?: string; name: string; input: unknown; waited_ms: number; actor?: ToolCallActor }
  | { type: "tool_use_deferred"; id?: string; name: string; input: unknown }
  | { type: "tool_use_result"; tool_name: string; call_id?: string; call_uid?: string; result: ToolResultData; id?: string; uid?: string; name?: string; duration_ms?: number; actor?: ToolCallActor; redacted?: boolean }
  | { type: "tool_use_refused"; id?: string; uid: string; name: string; input: unknown; reason: "permission" | "access" | "unavailable" | "guard" | "tool"; message: string; actor?: ToolCallActor }
  | { type: "compaction_start"; current_token_consumption: number }
  | { type: "compaction_end"; current_token_consumption: number; summary_message: Message }
  | { type: "token_consumption"; consumption: TokenConsumptionCounter }
  | { type: "hook_invoked"; name: string }
  | { type: "skill_invoked"; name: string; source: "user" | "agent"; args?: string }
  | { type: "subagent_invoked"; name: string; prompt: string; call_id?: string }
  | { type: "subagent_completed"; name: string; status: "success" | "error"; message?: string; call_id?: string }
  | { type: "inbox_injected"; ids: string[]; tags: string[]; phase: "request" | "loop" }
  // Emitted by glove-terminals
  | { type: "terminal_draft"; draft: string; request_id?: string; document: unknown }
  | { type: "terminal_dropped"; draft: string; reason: "refused" | "cut_off" | "retried"; message?: string }
  | { type: "terminal_opened"; id: string; url: string; draft?: string }
  | { type: "terminal_changed"; id: string; revision: number; status: "open" | "resolved" | "expired" | "cancelled" };

// Mapped type: extracts data shape (minus "type") for each event
type SubscriberEventDataMap = { [E in SubscriberEvent as E["type"]]: Omit<E, "type"> };

// Type-safe notify callback — passed to ModelAdapter.prompt()
type NotifySubscribersFunction = <T extends SubscriberEvent["type"]>(
  event_name: T, data: SubscriberEventDataMap[T]
) => Promise<void>;

// Interface for event receivers
interface SubscriberAdapter {
  modelRequests?: boolean; // opt in to model_request / model_request_end
  record: <T extends SubscriberEvent["type"]>(
    event_type: T, data: SubscriberEventDataMap[T]
  ) => Promise<void>;
}
```

**Events emitted:**

| Event | Emitted by | Data | Description |
|-------|-----------|------|-------------|
| `model_request` | Core (PromptMachine) | `{ request_id, model, purpose, system_prompt, messages, tools }` | A model call is about to be sent, exactly as the adapter gets it (runtime context at the tail). Only to subscribers with `modelRequests: true`; the arrays are shared, don't mutate them |
| `model_request_end` | Core (PromptMachine) | `{ request_id, model, duration_ms, status, error?, messages?, tokens_in?, tokens_out?, cache_* }` | That call ended: success, error or aborted, with the response |
| `turn_start` | Core (Glove) | `{ turn_id, trigger }` | A turn began: `request` (`processRequest`), `events` (an event wake) or `resume` (`resumeToolCalls`). A subagent's turns arrive inside its parent's |
| `turn_end` | Core (Glove) | `{ turn_id, trigger, status, duration_ms, error? }` | It ended: `success`, `error`, `aborted`, or `suspended` at a deferred permission |
| `text_delta` | Adapter (streaming) | `{ text: string, request_id?, reasoning? }` | Incremental text fragment. Core adds `request_id`. `reasoning: true` marks the model's thought, from an adapter set to include it: don't show it as the reply or speak it |
| `tool_use` | Adapter (streaming) | `{ id, name, input, request_id? }` | The model asked for a call (often mid-stream, before it runs). Core adds `request_id` |
| `model_response` | Adapter (non-streaming) | `{ text, tool_calls?, stop_reason?, tokens_in?, tokens_out? }` | Complete non-streaming response |
| `model_response_complete` | Adapter (streaming) | `{ text, tool_calls?, stop_reason?, tokens_in?, tokens_out? }` | Final aggregated streaming response |
| `model_request_retry` | Core (PromptMachine) | `{ request_id, attempt, max_retries, delay_ms, error, discarded_text, discarded_tool_calls }` | A request failed on a transient error and is sent again under a new `request_id`. Drop what you collected for this one (`discarded_text`) and the `discarded_tool_calls`: they never run and get no result |
| `model_response_incomplete` | Core (Agent) | `{ request_id?, reason, continued, call_uid?, stop_reason? }` | The reply stopped at the output token limit (`output_limit`), was `empty`, or was `declined` by the model or a safety filter (`refusal`, `content_filter`, …). `continued`: the model was sent back to go on; never after a declined reply, of which nothing is kept and no tool call runs. `call_uid`: the cut fell inside that tool call, which does not run and gets an error result |
| `tool_use_start` | Core (Executor) | `{ id?, uid?, name, input, waited_ms, actor? }` | The call started running, after the calls ahead of it, its permission check and validation. `waited_ms` covers the permission check (including a person deciding) and validation. Calls that never run get no start |
| `tool_use_deferred` | Core (Executor) | `{ id?, name, input }` | A call to a `deferred` tool was checked and queued. Its `tool_use_start` and `tool_use_result` arrive when it runs: after the final response, before `turn_end` |
| `tool_use_result` | Core (Executor) | `{ tool_name, call_id?, call_uid?, result, id?, uid?, name?, duration_ms?, actor?, redacted? }` | Tool execution finished. `call_uid` / `uid` is Glove's id for the call, also on `tool_use`, `tool_use_start` and `tool_use_deferred` as `uid` |
| `tool_use_refused` | Core (Executor) | `{ id?, uid, name, input, reason, message, actor? }` | A call did not run, or its tool refused it. `reason`: `permission` (gate said no), `access` (actor's dials), `unavailable` (not offered to this request), `tool` (threw `ToolCallRefused`). Feed it to a host to tell the owner |
| `compaction_start` | Core (Observer) | `{ current_token_consumption }` | Compaction begun |
| `compaction_end` | Core (Observer) | `{ current_token_consumption, summary_message }` | Compaction finished |
| `token_consumption` | Core (Observer) | `{ consumption: { tokens_in, tokens_out } }` | Token counter update — fires after each model turn alongside `store.addTokens` |
| `hook_invoked` | Core (Glove) | `{ name }` | A `/name` hook handler is about to run |
| `skill_invoked` | Core (Glove or skill dispatch tool) | `{ name, source: "user" | "agent", args? }` | A skill handler is about to run. `source: "user"` fires from `Glove.processRequest`; `source: "agent"` fires from inside `glove_invoke_skill` |
| `subagent_invoked` | Core (Executor, not the dispatcher) | `{ name, prompt, call_id? }` | Open bracket — fires before a `glove_invoke_subagent` call runs |
| `subagent_completed` | Core (Executor, not the dispatcher) | `{ name, status: "success" | "error", message?, call_id? }` | Close bracket — fires after the dispatcher resolves OR on abort/error. **Guaranteed 1:1 with `subagent_invoked`** |
| `runtime_context` | Core (Glove) | `{ messages, delivery? }` | Resolved context snapshots (media replaced by placeholders). `delivery: "history"` carries what was saved this request |
| `event_received` | Core (Glove) | `{ id, source, kind?, disposition, preview? }` | `emitEvent` queued, woke for, deferred, dropped or de-duplicated an event. `preview` is the start of its text, media named |
| `inbox_injected` | Core (Agent) | `{ ids, tags, phase: "request" \| "loop" }` | Resolved inbox items saved to history: before a request's message or at a tool-step boundary |
| `event_injected` | Core (Glove) | `{ ids, phase: "loop" \| "request" \| "wake" }` | Events saved to history: at a tool-step boundary, before a request's message, or as the message of a turn of their own |
| `event_dropped` | Core (Glove) | `{ id, reason: "policy" \| "expired" }` | Discarded by the policy or because `expiresAt` passed |
| `event_wake_failed` | Core (Glove) | `{ ids, message }` | A turn started for events failed |

**Custom adapter event contract:**
- Non-streaming: emit `model_response` once per prompt call
- Streaming: emit `text_delta` per chunk, `tool_use` per tool call, `model_response_complete` once at end
- Use `?? undefined` to coerce null `stop_reason` from provider SDKs
- Never emit `model_request`, `model_request_end`, `model_request_retry`, `model_response_incomplete`, `turn_start`, `turn_end`, `tool_use_start`, `tool_use_deferred`, `tool_use_result`, `tool_use_refused`, `inbox_injected`, `compaction_start`, `compaction_end`, `token_consumption`, `hook_invoked`, `skill_invoked`, `subagent_invoked`, or `subagent_completed` — those are framework-only
- Don't set `request_id` yourself: core tags what the adapter streams with the request it belongs to

#### Subagent bracket symmetry

The `Executor` (not the dispatcher) brackets every `glove_invoke_subagent` call. Even if the parent agent is aborted mid-run and the dispatcher's promise short-circuits, the executor's abort handler still fires `subagent_completed` with `status: "error"` and `message: "Subagent run aborted by the user."`. Subscribers can rely on every `subagent_invoked` having a matching `subagent_completed`. Events the child Glove emits between them belong to that subagent — parent subscribers are attached to the child for the duration of the run.

### Message

```typescript
interface Message {
  sender: "user" | "agent";
  id?: string;
  text: string;
  /** Set when a hook rewrites a user message via `rewriteText` — preserves the user's raw input. */
  pre_modified_text?: string;
  content?: ContentPart[];
  tool_results?: ToolResult[];
  tool_calls?: ToolCall[];
  is_compaction?: boolean;          // true for compaction summary messages
  is_compaction_request?: boolean;  // internal marker on the synthetic compaction prompt
  is_skill_injection?: boolean;     // true for synthetic user messages from /skill invocations
  /**
   * Provider-emitted reasoning trace, captured by the OpenAI-compat adapter
   * (`reasoning: true | {...}`) and the MiMo adapter. DeepSeek V4 and MiMo
   * require this to be echoed back on subsequent tool-calling turns; the
   * OpenAI-compat formatter handles the round-trip when echo is on.
   */
  reasoning_content?: string;
}
```

### Core Types

```typescript
interface ToolCall { tool_name: string; input_args: unknown; id?: string; uid?: string; }
interface ToolResult { tool_name: string; call_id?: string; call_uid?: string; result: ToolResultData; }
interface ToolCallContext {                                             // handed to do / requiresPermission / redact
  uid: string; id?: string; name: string;
  actor?: ToolCallActor;                   // set when the Glove has `actor`
  ownership?: RecordOwnershipLookup;       // set when the Glove has `actor` and `recordOwners`
}
// Record ownership (multiplayer):
interface RecordRef { app?: string; id: string; }
interface RecordClaim extends RecordRef { stamp: RecordStamp; }
interface RecordOwnerStore {
  claim(claims: RecordClaim[], scope?: string): void | Promise<void>;
  owners(refs: RecordRef[], scope?: string): (RecordStamp | undefined)[] | Promise<(RecordStamp | undefined)[]>;
}
class MemoryRecordOwnerStore implements RecordOwnerStore {} // first claim wins; recordKey(ref, scope) is its key
// "mine" | "others" | "undetermined" per ref. No actor → all "mine". Unclaimed → falls back to stamps (from recordStamp(call)).
recordOwnershipOf(call, refs: RecordRef[], stamps?): Promise<RecordOwnership[]>;
// Claims are made before redact; a failed claim is swallowed and leaves the record "undetermined" (only "all" reaches it).
// Foundry: defineApplication({ recordOwners }), FileRecordOwnerStore({ file }), claims scoped by workspace.
// id / call_id: the provider's id (sent back to it; may repeat across turns, may be absent).
// uid / call_uid: issued by the id source (random tc_… by default), unique, never sent to a provider, saved with the call.
interface ToolCallIdAdapter { newToolCallUid(call: { tool_name; input_args; id? }): string | Promise<string>; }
// Source order: GloveConfig.toolCallIds → store.newToolCallUid?() → defaultToolCallIds. Resolved source: agent.toolCallIds.
// toolResultAnswers(result, call): match by uid when both have one, else by provider id.
interface Task { id: string; content: string; activeForm: string; status: "pending" | "in_progress" | "completed"; }
type PermissionStatus = "granted" | "denied" | "unset";

type InboxItemStatus = "pending" | "resolved" | "consumed";
interface InboxItem {
  id: string;
  tag: string;
  request: string;
  response: string | null;
  status: InboxItemStatus;
  blocking: boolean;
  created_at: string;
  resolved_at: string | null;
}
```

### ToolResultData

```typescript
interface ToolResultData {
  status: "success" | "error";
  data: unknown;          // Sent to the AI model
  message?: string;       // Error message (for status: "error")
  renderData?: unknown;   // Client-only — NOT sent to model, used by renderResult
  records?: { app?: string; id: string; action?: "created" | "read" | "updated" | "deleted" }[];
                          // External records the call touched; "created" ones are claimed when the Glove has recordOwners
}
```

**Note:** Model adapters (Anthropic, OpenAI-compat) explicitly destructure and only send `data`, `status`, and `message` to the API. `renderData` is preserved in the store for client-side rendering but never reaches the AI.

### Built-in Task Tool

Auto-registered when store has `getTasks` and `addTasks`:

```typescript
import { createTaskTool } from "glove-core";
const taskTool = createTaskTool(context); // name: "glove_update_tasks"
```

### Built-in Inbox Tool

Auto-registered when store has `getInboxItems`, `addInboxItem`, `updateInboxItem`, and `getResolvedInboxItems`:

```typescript
import { createInboxTool } from "glove-core";
const inboxTool = createInboxTool(context); // name: "glove_post_to_inbox"
// Input: { tag: string, request: string, blocking?: boolean }
```

### AbortError

```typescript
import { AbortError } from "glove-core";
try { await agent.processRequest("Hello", signal); }
catch (err) { if (err instanceof AbortError) { /* cancelled */ } }
```

### Extensions: Hooks, Skills & Subagents

Three builder methods on `Glove` (and on the `IGloveBuilder` / `IGloveRunnable` interfaces):

```typescript
glove.defineHook(name: string, handler: HookHandler): this;
glove.defineSkill(args: DefineSkillArgs): this;
glove.defineSubAgent(args: DefineSubAgentArgs): this;
```

All three are chainable and legal post-`build()`, like `fold`. `defineSkill` takes an object form mirroring `fold(GloveFoldArgs)`:

```typescript
interface DefineSkillArgs extends SkillOptions {
  name: string;
  handler: SkillHandler;
}
```

#### Handler types

```typescript
type HookHandler = (ctx: HookContext) => Promise<HookResult | void>;

interface HookContext {
  name: string;
  rawText: string;
  parsedText: string;        // text with bound directives replaced by [invoked_extension__<type>_<name>] placeholders
  controls: AgentControls;
  signal?: AbortSignal;
}

interface HookResult {
  rewriteText?: string;
  shortCircuit?: { message: Message } | { result: ModelPromptResult };
}

type SkillHandler = (ctx: SkillContext) => Promise<string | ContentPart[]>;

interface SkillContext {
  name: string;
  parsedText: string;        // when source = "user": user text with bound directives replaced by their placeholders. when source = "agent": same as args ?? "".
  args?: string;             // model-supplied when source = "agent". undefined when user-invoked.
  source: "user" | "agent";
  controls: AgentControls;
}

interface SkillOptions {
  description?: string;       // shown to the agent in glove_invoke_skill
  exposeToAgent?: boolean;    // default false
}

interface RegisteredSkill {
  handler: SkillHandler;
  description?: string;
  exposeToAgent: boolean;
}

interface SubAgentFactoryContext {
  name: string;
  prompt: string;
  parentStore: StoreAdapter;
  parentControls: AgentControls;
}

type SubAgentFactory = (
  ctx: SubAgentFactoryContext,
) => Promise<IGloveRunnable> | IGloveRunnable;

interface SubAgentOptions {
  description?: string;       // shown to the agent in the invoke-subagent tool listing
}

interface DefineSubAgentArgs extends SubAgentOptions {
  name: string;
  factory: SubAgentFactory;
}

interface RegisteredSubAgent {
  factory: SubAgentFactory;
  description?: string;
}

interface AgentControls {
  context: Context;
  observer: Observer;
  promptMachine: PromptMachine;
  executor: Executor;
  glove: IGloveRunnable;
  store: StoreAdapter;                  // direct access to the agent's StoreAdapter
  displayManager: DisplayManagerAdapter; // direct access to the agent's display stack
  forceCompaction: () => Promise<void>;  // calls Observer.runCompactionNow()
}
```

#### Token parsing

```typescript
import { parseTokens, formatSkillMessage } from "glove-core";

interface ParsedTokens {
  /**
   * The original text with each bound `/name` directive replaced by a
   * non-triggerable placeholder of the form `[invoked_extension__<type>_<name>]`
   * (where `<type>` is `hook` or `skill`). Unbound `/name` tokens — including
   * filesystem-like paths such as `/usr/local` — are left untouched.
   */
  replaced: string;
  hooks: string[];
  skills: string[];
}

interface ExtensionRegistries {
  hooks: ReadonlySet<string>;
  skills: ReadonlySet<string>;
}

function parseTokens(text: string, registries: ExtensionRegistries): ParsedTokens;
function formatSkillMessage(name: string, injection: string | ContentPart[]): Message;
```

The regex is `(^|\s)\/([A-Za-z][\w-]*(?::[A-Za-z][\w-]*)?)(?=\s|$)`. Only `/name` directives are parsed; a name may carry one namespace (`/plugin:name`, for a skill or hook registered as `plugin:name`). A token only binds when its name appears in the hook or skill registry; unbound tokens are left in `replaced`. Bound directives are **substituted with placeholders** (`[invoked_extension__hook_<name>]` / `[invoked_extension__skill_<name>]`) — the placeholder is non-triggerable, so a future re-parse of the same text doesn't re-fire the extension. `@mention` tokens are intentionally NOT parsed — they reach the model verbatim and route through the `glove_invoke_subagent` tool. `formatSkillMessage` produces the synthetic user message used by `processRequest` and sets `is_skill_injection: true`.

#### Subagent dispatch tool name

```typescript
import { SUBAGENT_DISPATCH_TOOL_NAME } from "glove-core";
// "glove_invoke_subagent" — the tool name the Executor recognises so it can fire
// the subagent_invoked / subagent_completed bracket events around each call.
```

#### Built-in agent tools

When any skill is registered with `exposeToAgent: true`, `glove_invoke_skill` is auto-registered on the executor:

```typescript
import { createSkillInvokeTool, renderSkillToolDescription } from "glove-core";

// Tool input
{ name: string, args?: string }

// Tool result on success (string handler return)
{ status: "success", data: { skill: string, content: string } }

// Tool result on success (ContentPart[] handler return) — text parts join into data,
// the full part list is preserved on renderData for client renderers (mirrors the
// MCP-bridge convention; renderData is stripped by adapters before being sent to the model).
{
  status: "success",
  data: { skill: string, content: string },         // text join, or "[non-text skill content]"
  renderData: { skill: string, parts: ContentPart[] }
}

// Tool result on unknown / unexposed name
{ status: "error", message: 'Skill "..." is not available. Use one of: ...', data: null }
```

The tool description (built by `renderSkillToolDescription`) lists every exposed skill with its `description`. Glove rebuilds the description in place each time a new exposed skill is defined, so post-`build()` registrations are immediately visible to the model.

When any subagent is registered, `glove_invoke_subagent` is auto-registered on the executor (mirrors Claude Code's subagent dispatch):

```typescript
import { createSubAgentInvokeTool, renderSubAgentToolDescription } from "glove-core";

// Tool input
{ name: string, prompt: string }

// Tool result on success
{ status: "success", data: { subagent: string, content: string } }

// Unknown name
{ status: "error", message: 'Subagent "..." is not registered. Use one of: ...', data: null }

// Factory threw
{ status: "error", message: 'Subagent "..." factory threw: ...', data: null }

// Child run threw
{ status: "error", message: 'Subagent "..." failed: ...', data: null }
```

The dispatcher invokes the registered factory with `{ name, prompt, parentStore, parentControls }`, attaches the parent's subscribers to the returned child Glove, calls `child.processRequest(prompt, signal)` (forwarding the parent's abort signal), and detaches the subscribers afterward. The child's final agent text becomes `data.content`. The `subagent_invoked` / `subagent_completed` bracket events are NOT fired by the dispatcher — they fire from the `Executor`, which guarantees 1:1 symmetry even when an abort short-circuits the dispatcher's promise.

#### Observer additions

- `Observer.runCompactionNow()` — same body as `tryCompaction()` minus the token-threshold guard. Called by `AgentControls.forceCompaction`.
- `Observer.ESCAPE_COMPACTION_THRESHOLD` (default `90`, percent) — controls when `Agent.ask` runs an early compaction to keep `tool_use` / `tool_result` pairs from being split across the boundary. Configurable via the `Observer` constructor's 7th argument.
- `Observer.isCompactionImminent()` — `true` when the context (the latest request's prompt and reply, `Observer.getContextTokens()`) is at or above `(CONTEXT_COMPACTION_LIMIT * ESCAPE_COMPACTION_THRESHOLD) / 100`. `Agent.ask` checks this before each turn and pre-emptively compacts when the model produced tool calls so pairs stay together.
- `Observer.addTokensConsumed(args: TokenConsumptionCounter)` — called per turn; persists via `store.addTokens(args)` and emits `token_consumption` to subscribers.

#### Message fields added

- `Message.is_skill_injection?: boolean` — set on the synthetic user message produced by a `/skill` invocation so transcript renderers can distinguish injected context from real user turns.
- `Message.pre_modified_text?: string` — populated when a hook rewrites the user message via `rewriteText`; preserves the user's raw input so frontends can render it alongside the rewritten version.

---

## glove-react

### GloveClient

```typescript
import { GloveClient } from "glove-react";

const client = new GloveClient({
  endpoint?: string,                       // Chat endpoint URL
  createModel?: () => ModelAdapter,        // Custom model factory (overrides endpoint)
  createStore?: (sessionId: string) => StoreAdapter,  // Custom store factory
  getSessionId?: () => Promise<string>,    // Async function to fetch session ID from backend
  createSessionId?: () => string | Promise<string>,  // Mint a new session ID for newConversation() (e.g. create the row on your backend). Defaults to a generated glove_<uuid>.
  persistSession?: boolean | { storageKey?: string },  // Persist active session ID to localStorage so reloads resume the conversation. Off by default.
  systemPrompt?: string,
  tools?: ToolConfig[],
  compaction?: CompactionConfig,
  subscribers?: SubscriberAdapter[],
});
```

### GloveProvider

```tsx
import { GloveProvider } from "glove-react";
<GloveProvider client={gloveClient}>{children}</GloveProvider>
```

### useGlove

```typescript
const {
  busy, isCompacting, sessionReady, sessionId,
  timeline, streamingText, tasks, inbox, slots, stats,
  newConversation, switchConversation,
  sendMessage, abort, renderSlot, renderToolResult, resolveSlot, rejectSlot,
} = useGlove(config?: UseGloveConfig);
```

`UseGloveConfig` fields (all optional overrides): `endpoint`, `sessionId`, `getSessionId`, `persistSession`, `onSessionChange`, `store`, `model`, `systemPrompt`, `tools`, `compaction`, `subscribers`

**Zero-config sessions**: with no `sessionId` / `getSessionId` / `store`, `useGlove()` generates a fresh `glove_<uuid>` automatically (it no longer throws).

**`getSessionId`**: Async function `() => Promise<string>` that fetches the session ID from your backend. When configured, store creation is deferred until the ID resolves. Hook-level `getSessionId` overrides client-level.

**`sessionId` is reactive**: passing a different value later switches the conversation in place (store swap + timeline rehydration) — equivalent to `switchConversation(id)`. No `key=` remount needed.

**`persistSession`** (`boolean | { storageKey?: string }`): opt-in localStorage persistence of the active session ID so reloads resume the conversation (pair with a persistent store). Falls back to `GloveClient.persistSession`.

**`onSessionChange(sessionId)`**: fires whenever the active session resolves or changes (initial async resolution, `newConversation()`, `switchConversation()`, or a `sessionId` prop change).

**`newConversation(id?)`** → `Promise<string>`: start a fresh conversation in place — mints an id (explicit arg → `GloveClient.createSessionId` → generated uuid), aborts in-flight work, resets the timeline, rebuilds the store/agent. Returns the new id. Throws when an explicit `store` was passed (the store owns the session).

**`switchConversation(id)`** → `void`: switch to an existing session in place. Throws when an explicit `store` was passed.

**`generateSessionId()`** (exported from `glove-react`): mint an id with the `glove_<uuid>` shape (e.g. server-side).

### GloveHandle

The interface consumed by `<Render>`, returned by `useGlove()`:

```typescript
interface GloveHandle {
  timeline: TimelineEntry[];
  streamingText: string;
  busy: boolean;
  sessionReady: boolean;
  sessionId: string;
  newConversation: (sessionId?: string) => Promise<string>;
  switchConversation: (sessionId: string) => void;
  slots: EnhancedSlot[];
  sendMessage: (text: string, images?: { data: string; media_type: string }[]) => void;
  abort: () => void;
  renderSlot: (slot: EnhancedSlot) => ReactNode;
  renderToolResult: (entry: ToolEntry) => ReactNode;
  resolveSlot: (slotId: string, value: unknown) => void;
  rejectSlot: (slotId: string, reason?: string) => void;
}
```

### ToolConfig

```typescript
interface ToolConfig<I = any> {
  name: string;
  description: string;
  inputSchema?: z.ZodType<I>;            // Optional — provide this OR jsonSchema
  jsonSchema?: Record<string, unknown>;  // Raw JSON Schema alternative — executor skips Zod validation
  do: (input: I, display: ToolDisplay, glove?: IGloveRunnable, signal?: AbortSignal,
       selection?: ToolSelectionContext, call?: ToolCallContext) => Promise<ToolResultData>;
  render?: (props: SlotRenderProps) => ReactNode;
  renderResult?: (props: ToolResultRenderProps) => ReactNode;
  displayStrategy?: SlotDisplayStrategy;
  requiresPermission?: boolean | ((input: I) => boolean | Promise<boolean>);  // function form gates per-input
  rememberPermission?: boolean;            // false: ask about every call, not only once per input
  unAbortable?: boolean;
}
```

**`inputSchema` vs `jsonSchema`:** Pass exactly one. `inputSchema` is validated locally before `do()`. `jsonSchema` is forwarded raw and the executor skips validation — used by `bridgeMcpTool` so the MCP server's schema is the source of truth.

### defineTool

Type-safe tool definition helper with colocated renderers. Preferred over raw `ToolConfig` for tools with display UI.

```typescript
import { defineTool } from "glove-react";

const tool = defineTool<I, D, R>({
  name: string,
  description: string,
  inputSchema: I,                          // z.ZodType — tool input schema
  displayPropsSchema?: D,                  // z.ZodType — display props schema (recommended for tools with UI)
  resolveSchema?: R,                       // z.ZodType — resolve value schema (default: z.ZodVoid)
  displayStrategy?: SlotDisplayStrategy,
  requiresPermission?: boolean | ((input: z.infer<I>) => boolean | Promise<boolean>),  // function form gates per-input
  rememberPermission?: boolean,            // false: ask about every call, not only once per input
  unAbortable?: boolean,                   // Tool runs to completion even if abort signal fires
  do(input: z.infer<I>, display: TypedDisplay<z.infer<D>, z.infer<R>>): Promise<ToolResultData>,
  render?({ props, resolve, reject }): ReactNode,
  renderResult?({ data, output, status }): ReactNode,
});
```

**Notes:**
- Returns a `ToolConfig` — compatible with `GloveClient.tools` and `useGlove` config
- `do()` receives a `TypedDisplay` with typed `pushAndWait`/`pushAndForget`
- `render()` receives typed `props` (from displayPropsSchema) and typed `resolve` (from resolveSchema)
- `renderResult()` receives `renderData` from the tool result for history rendering
- Raw return values from `do()` are auto-wrapped into `{ status: "success", data: value }`
- `displayPropsSchema` is optional but recommended — use raw `ToolConfig` for tools without display

### Deferred tools

`deferred: true` on a tool (`fold`, `defineTool`, `ToolConfig`) runs its `do` when the turn ends instead of when the model calls it. Use it for actions that must come after the reply: ending a call, handing off, closing a session.

```typescript
glove.fold({
  name: "end_call",
  description: "End the call. Call it, then say goodbye: it runs after your reply.",
  inputSchema: z.object({ reason: z.string() }),
  deferred: true,
  async do({ reason }) {
    await room.disconnect(reason);
    return { status: "success", data: "The call ended." };
  },
});
```

- **At call time**: permission and input are checked as usual (a refusal or bad input reaches the model). A call that passes is queued and answered with an acknowledgement — a `ToolResult` with `deferred: true`. The loop carries on.
- **At turn end**: queued calls run in call order, after the final response, before `turn_end` and before `processRequest` resolves. Permission is not asked again; `do` gets no `selection`. A failing call does not fail the turn.
- **History**: what each call did is saved as a `framework_context: "deferred_tools"` message — escaped text for the model, `deferred_tool_results: ToolResult[]` for hosts. `isDeferredToolResultsMessage(message)` recognises it even when a store drops `framework_context`.
- **Aborted or failed turn**: queued calls are dropped (`tool_use_result` with status `aborted`, no start) and the saved message says they did not run. A barge-in during the goodbye therefore cancels `end_call`.
- **Suspended turn** (`TurnSuspended`): the queue waits for `resumeToolCalls`, across a restart too. If a new request arrives instead, the calls are dropped.
- **Events**: `tool_use_deferred` when queued; `tool_use_start` + `tool_use_result` when it runs — one result per call id.
- **Reply delivered** (`addDeferredToolGate`): the loop ends when the model has written the reply, which can be before the person has it. `const remove = agent.addDeferredToolGate?.(async (signal) => { await stream.flushed({ signal }) })` holds queued calls until the gate resolves. Gates run once per turn, after the final reply, only when something is queued. Abort while a gate waits → calls dropped, the turn still returns its reply. A gate that throws otherwise drops the calls and fails the turn.
- **Voice and realtime** all honour `deferred`; nothing to wire:

| Runtime | The queued call runs | Dropped when | Record |
|---|---|---|---|
| `GloveVoice` (glove-voice) | after the reply's speech has finished playing (it registers its own gate) | barge-in, `stop()` | saved to the store by the loop |
| `RealtimeSession` (glove-realtime) | when the model's reply to the acknowledgement is over: no response in flight, nothing spoken, no other tool running | the person speaks over the reply, `stop()` | saved to the store + injected into the live model silently |
| `RealtimeAgent` (glove-voice-s2s) | when the speech after the acknowledgement stops; after `deferredToolReplyMs` (5000) if the model stays silent | caller `interrupted`, `stop()` | injected silently; nothing is written to the store |

- A deferred tool may stop its own session (`session.stop()`, `rt.stop()`): stop drops calls still queued but does not abort the one that called it.
- **Server-side sockets**: the provider finishes *sending* audio before the caller finishes *hearing* it. If the transport buffers audio (phone bridge), wait for that buffer inside `do`. WebRTC and `GloveVoice` already wait for real playback.
- **Custom executors**: `Executor.executeToolStack(handOver, signal, offered, selection, deferral?)` runs a deferred tool at once unless given `{ queue }` (collect instead of run); `{ settling: true }` runs collected calls without re-asking permission. `deferredToolAcknowledgement(name)` and `deferredToolResultsMessage(results)` (`glove-core/core`) build the acknowledgement and the report.
- **Describe it to the model**: say in the tool description that it runs after the reply ("Call it, then say goodbye"). A model that expects it to act at once skips the goodbye.
- **Do not defer** a tool whose result the model needs to answer: during the turn it returns only the acknowledgement. Deferral is for effects (end call, hand off, sign out, archive/shut down the agent), not information.
- Not a deferred *permission* (`TurnSuspended`): that delays the decision, this delays the run.

### unAbortable Tools

When `unAbortable: true` is set on a tool, glove-core guarantees the tool runs to completion even if the abort signal fires (e.g. from voice barge-in or manual `interrupt()`). This is essential for tools that perform mutations the user has already committed to, like checkout forms.

**How it works (two layers):**

1. **Core layer** (`Agent.executeTools`): When the abort signal fires, abortable tools are skipped with `{ status: "aborted" }`. But if `tool.unAbortable` is `true`, the tool executes normally — no `abortablePromise` wrapper, retries still allowed.

2. **Voice layer** (`GloveVoice.interrupt`): Before clearing display slots, checks `displayManager.resolverStore.size > 0`. If a `pushAndWait` resolver is pending (the form is open), barge-in is suppressed entirely — `interrupt()` is never called. This prevents the abort signal from firing in the first place.

**Important distinction:** `pushAndWait` alone does NOT make a tool survive barge-in. It only suppresses the barge-in trigger at the voice layer. If `interrupt()` is called through other means (e.g. programmatically), only `unAbortable: true` guarantees the tool runs to completion. Use both together for full protection.

```typescript
const checkout = defineTool({
  name: "checkout",
  unAbortable: true,           // Survives abort signals
  displayStrategy: "hide-on-complete",
  async do(input, display) {
    const result = await display.pushAndWait({ items });  // Resolver suppresses voice barge-in
    if (!result) return "Cancelled";
    // Mutation happens here — safe because unAbortable guarantees completion
    cartOps.clear();
    return "Order placed!";
  },
});
```

### TypedDisplay

Typed display adapter provided to `defineTool`'s `do()` function:

```typescript
interface TypedDisplay<D, R = void> {
  pushAndWait: (input: D) => Promise<R>;
  pushAndForget: (input: D) => Promise<string>;
}
```

### ToolDisplay

Untyped display adapter provided to raw `ToolConfig`'s `do()` function:

```typescript
interface ToolDisplay {
  pushAndWait: <I, O = unknown>(slot: { renderer?: string; input: I }) => Promise<O>;
  pushAndForget: <I>(slot: { renderer?: string; input: I }) => Promise<string>;
}
```

### SlotRenderProps

```typescript
interface SlotRenderProps<T = any> {
  data: T;
  resolve: (value: unknown) => void;
  reject: (reason?: string) => void;
}
```

### ToolResultRenderProps

```typescript
interface ToolResultRenderProps<T = any> {
  data: T;            // The renderData from ToolResultData
  output?: string;    // The string output of the tool
  status: "success" | "error";
}
```

### SlotDisplayStrategy

```typescript
type SlotDisplayStrategy = "stay" | "hide-on-complete" | "hide-on-new";
```

| Strategy | Behavior |
|----------|----------|
| `"stay"` | Slot always visible (default) |
| `"hide-on-complete"` | Hidden when slot is resolved/rejected |
| `"hide-on-new"` | Hidden when a newer slot from the same tool appears |

### EnhancedSlot

```typescript
interface EnhancedSlot extends Slot<unknown> {
  toolName: string;
  toolCallId: string;
  createdAt: number;
  displayStrategy: SlotDisplayStrategy;
  status: "pending" | "resolved" | "rejected";
}
```

### TimelineEntry / ToolEntry

```typescript
type TimelineEntry =
  | { kind: "user"; text: string; images?: string[] }
  | { kind: "agent_text"; text: string }
  | { kind: "tool"; id: string; name: string; input: unknown; status: "running" | "success" | "error"; output?: string; renderData?: unknown };

type ToolEntry = Extract<TimelineEntry, { kind: "tool" }>;
```

### Render Component

Headless render component for chat UIs:

```tsx
import { Render } from "glove-react";

interface RenderProps {
  glove: GloveHandle;                                              // Required
  strategy?: RenderStrategy;                                       // Default: "interleaved"
  renderMessage?: (props: MessageRenderProps) => ReactNode;
  renderToolStatus?: (props: ToolStatusRenderProps) => ReactNode;  // Default: hidden
  renderStreaming?: (props: StreamingRenderProps) => ReactNode;
  renderInput?: (props: InputRenderProps) => ReactNode;
  renderSlotContainer?: (props: SlotContainerRenderProps) => ReactNode;
  voice?: VoiceRenderHandle;                                       // Optional — auto-renders transcript/status
  renderTranscript?: (props: TranscriptRenderProps) => ReactNode;  // Optional custom transcript renderer
  renderVoiceStatus?: (props: VoiceStatusRenderProps) => ReactNode; // Optional custom voice status renderer
  as?: keyof JSX.IntrinsicElements;                                // Default: "div"
  className?: string;
  style?: CSSProperties;
}
```

**Render prop interfaces:**

```typescript
interface MessageRenderProps {
  entry: Extract<TimelineEntry, { kind: "user" | "agent_text" }>;
  index: number;
  isLast: boolean;
}

interface ToolStatusRenderProps {
  entry: ToolEntry;
  index: number;
  hasSlot: boolean;   // true if this tool has an active or result slot
}

interface StreamingRenderProps { text: string; }

interface InputRenderProps {
  send: (text: string, images?: { data: string; media_type: string }[]) => void;
  busy: boolean;
  abort: () => void;
}

interface SlotContainerRenderProps {
  slots: EnhancedSlot[];
  renderSlot: (slot: EnhancedSlot) => ReactNode;
}

type RenderStrategy = "interleaved" | "slots-before" | "slots-after" | "slots-only";
```

**Features:**
- Automatic slot visibility filtering based on `displayStrategy`
- Automatic `renderResult` rendering for completed tools with `renderData`
- Interleaving: slots appear inline next to their tool call entry
- Sensible defaults for all render props (messages as divs, hidden tool status, basic input form)

### MemoryStore (glove-react)

```typescript
import { MemoryStore } from "glove-react";
const store = new MemoryStore("session-id");
```

The React-side `MemoryStore` is a separate, simpler implementation than the one in `glove-core`. It stores messages, tokens, turns, tasks, inbox, and permissions in memory but does NOT implement `createSubAgentStore`. For server-side or subagent-aware usage, prefer `MemoryStore` from `glove-core`.

### createRemoteStore

```typescript
import { createRemoteStore, type RemoteStoreActions } from "glove-react";

const store = createRemoteStore("session-id", {
  getMessages: async (sid) => fetch(`/api/${sid}/messages`).then(r => r.json()),
  appendMessages: async (sid, msgs) =>
    fetch(`/api/${sid}/messages`, { method: "POST", body: JSON.stringify(msgs) }),
  // Optional async actions, all curried with sessionId:
  // getTokenCount?(sid)
  // addTokens?(sid, args: TokenConsumptionCounter)   // TAKES THE SPLIT COUNTER, NOT A SINGLE NUMBER
  // getTurnCount?(sid), incrementTurn?(sid), resetCounters?(sid)
  // getTasks?(sid), addTasks?(sid, tasks), updateTask?(sid, taskId, updates)
  // getPermission?(sid, toolName, input?), setPermission?(sid, toolName, status, input?)
  //   ↑ input is the model-supplied tool input — use it to scope decisions per-input.
  //     In-memory fallback keys on (toolName, JSON.stringify(input ?? null)) via permissionKey().
  // getInboxItems?(sid), addInboxItem?(sid, item),
  // updateInboxItem?(sid, itemId, updates), getResolvedInboxItems?(sid)
});
```

`RemoteStoreActions.addTokens` receives `(sessionId, args: TokenConsumptionCounter)`. The fallback in-memory accumulator sums `args.tokens_in + args.tokens_out`. `createRemoteStore` does NOT implement `createSubAgentStore` — subagents folded onto an agent backed by this store will use the `MemoryStore` fallback inside their factories.

### createRemoteModel

```typescript
import { createRemoteModel } from "glove-react";
const model = createRemoteModel("custom", {
  prompt: async (request, signal?) => { /* return { message, tokens_in, tokens_out, stop_reason? } */ },
  promptStream?: async function*(request, signal?) { /* yield RemoteStreamEvent */ },
});
```

### createEndpointModel

```typescript
import { createEndpointModel } from "glove-react";
const model = createEndpointModel("/api/chat"); // SSE-based, compatible with glove-next
```

### parseSSEStream

```typescript
import { parseSSEStream } from "glove-react";
for await (const event of parseSSEStream(response)) { /* RemoteStreamEvent */ }
```

---

## glove-next

### createChatHandler

```typescript
import { createChatHandler } from "glove-next";

export const POST = createChatHandler({
  provider: string,    // "openai" | "anthropic" | "openrouter" | "vercel" | "gemini" | "minimax" | "kimi" | "glm"
  model?: string,      // Defaults to provider default
  apiKey?: string,     // Defaults to env var
  maxTokens?: number,
});
```

Returns `(req: Request) => Promise<Response>` — compatible with Next.js App Router route handlers.

**SSE Protocol**: Streams `RemoteStreamEvent` objects as `data:` lines:

```typescript
type RemoteStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "done"; message: Message; tokens_in: number; tokens_out: number;
      stop_reason?: string }; // send it from your own backend too: without it a cut-off or declined reply looks finished
```

---

## glove-voice

### GloveVoice Class

```typescript
import { GloveVoice } from "glove-voice";

const voice = new GloveVoice(gloveRunnable, {
  stt: STTAdapter,                    // Required — streaming STT adapter
  createTTS: () => TTSAdapter,        // Required — factory, called per turn
  turnMode?: "vad" | "manual" | "stt", // Default: "vad". "stt" = the STT provider ends turns
                                      //   (Scribe v3 Live commitStrategy "turn_prediction");
                                      //   VAD only gates audio + barge-in. Needs stt.detectsTurns.
  sttTurnTimeoutMs?: number,          // "stt" mode: fallback commit after VAD speech end. Default: 2500
  sttKeepAliveMs?: number,            // One mic frame to STT this often while the gate is closed, so the provider's
                                      //   idle timeout (Scribe: 15s) doesn't close the session. Default: 8000 when the
                                      //   adapter labels speakers (a reconnect restarts speaker ids), else 0
  speakers?: boolean | {              // Speaker awareness; on by default when stt.speakers.enabled (diarize: true)
    label?: "auto" | "always" | "never", // "auto": label the agent's lines once a 2nd speaker is heard
    waitMs?: number,                  // Wait for settled labels after a final. Default: 350
    names?: Record<string, string>,   // Provider id → name, e.g. { speaker_0: "Sarah" }
    format?: (turns: LabeledSpeakerTurn[], plainText: string) => string,
  },
  vad?: VADAdapter,                   // Override default VAD ("vad" and "stt" modes)
  vadConfig?: VADConfig,              // Built-in VAD config (only used if no custom vad)
  speechGating?: boolean,             // Default: true in "vad" and "stt" modes — only stream confirmed speech to STT
  speechGatePrerollMs?: number,       // Default: 800 — pre-roll flushed when a speech segment opens
  micConstraints?: MediaTrackConstraints,  // Extra getUserMedia constraints (browser only)
  audio?: AudioIO,                    // Platform audio backends — pass createNativeAudioIO() on React Native
  sampleRate?: number,                // Default: 16000
  startMuted?: boolean,               // Default: false (true when turnMode="manual")
});

// Events
voice.on("mode", (mode: VoiceMode) => { });
voice.on("transcript", (text: string, partial: boolean) => { });
voice.on("response", (text: string) => { });
voice.on("error", (err: Error) => { });
voice.on("audio_chunk", (pcm: Int16Array) => { });  // Raw mic PCM — emitted even when muted

// Lifecycle
await voice.start();       // Request mic, connect STT, begin listening
await voice.stop();        // Stop everything, release resources
voice.interrupt();         // Barge-in: abort request, stop TTS, return to listening
voice.commitTurn();        // Manual turn commit: flush utterance to STT

// Narration — speak text through TTS without involving the model
await voice.narrate("Here is your order summary.");  // Resolves when audio finishes

// Speakers — only when the STT adapter labels them (ElevenLabsSTTAdapter({ diarize: true }))
voice.speakers;                          // SpeakerInfo[]: { id, label, name?, talkMs, words, turns, share, lastSpokeAt }
voice.dominantSpeaker(windowMs?);        // SpeakerInfo | null — most of the talking, overall or in the window
voice.nameSpeaker("Speaker A", "Sarah"); // boolean — label or provider id; lines become "[Sarah] ..."
// Events: "speakers" (SpeakerInfo[]), "speaker_turns" (LabeledSpeakerTurn[], plainText)
// The agent reads "[Speaker A] ..." lines once a second speaker is heard, plus a transient
// <voice-speakers> context note (request delivery). The "transcript" event stays plain.
// glove.fold(createNameSpeakerTool((speaker, name) => voice.nameSpeaker(speaker, name)))
// SpeakerTracker (exported) does the labelling/stats and works standalone:
//   observe(turns) record(turns) merge(from,to) name(idOrLabel,name) list() dominant(windowMs?)
//   labelTurns(turns) format(turns) describe()

// Mic control — gate audio forwarding to STT/VAD
voice.mute();              // Stop forwarding audio to STT/VAD (audio_chunk still emitted)
voice.unmute();            // Resume forwarding audio to STT/VAD

// Properties
voice.currentMode;         // VoiceMode
voice.isActive;            // boolean
voice.isMuted;             // boolean
```

### Types

```typescript
type VoiceMode = "idle" | "listening" | "thinking" | "speaking";
type TurnMode = "vad" | "manual" | "stt";
type TTSFactory = () => TTSAdapter;
type GetTokenFn = () => Promise<string>;
```

### Adapter Contracts

```typescript
// STT — Streaming speech-to-text
interface STTAdapter extends EventEmitter<STTAdapterEvents> {
  connect(): Promise<void>;
  sendAudio(pcm: Int16Array): void;
  flushUtterance(): void;
  disconnect(): void;
  readonly isConnected: boolean;
  readonly currentPartial: string;
  readonly detectsTurns?: boolean;   // provider commits on its own; required by turnMode "stt"
  readonly speakers?: SpeakerSource; // diarization: { enabled, forFinal(): { draft, settled }, subscribe({ segment, merged }) }
  readonly turnProbability?: number | null; // provider end-of-turn probability (Scribe v3 Live); feed ProviderTurnDetector
}
// Events: partial(text), final(text), error(Error), close()

// TTS — Streaming text-to-speech
interface TTSAdapter extends EventEmitter<TTSAdapterEvents> {
  open(): Promise<void>;
  sendText(text: string): void;
  flush(): void;
  destroy(): void;
  readonly isReady: boolean;
}
// Events: audio_chunk(Uint8Array), done(), error(Error)

// VAD — Voice activity detection
interface VADAdapter extends EventEmitter<VADAdapterEvents> {
  process(pcm: Int16Array): void;
  reset(): void;
  readonly isSpeaking: boolean;
  readonly supportsRealStart?: boolean;  // true → distinguishes tentative vs confirmed speech
}
// Events: speech_start(), speech_end(), speech_prob(prob: number),
//         speech_real_start(), vad_misfire()   // last two only when supportsRealStart

// AudioIO — platform mic capture + PCM playback (browser default; glove-voice-native for RN)
interface AudioIO {
  createCapture(sampleRate: number, constraints?: unknown): AudioCaptureAdapter;
  createPlayer(sampleRate: number): AudioPlayerAdapter;
}
```

### ElevenLabs Adapters

```typescript
import { createElevenLabsAdapters } from "glove-voice";

const { stt, createTTS } = createElevenLabsAdapters({
  getSTTToken: GetTokenFn,           // Fetches token from your server
  getTTSToken: GetTokenFn,           // Fetches token from your server
  voiceId: string,                   // ElevenLabs voice ID
  baseUrl?: string,                  // Default: "https://api.elevenlabs.io"; data residency or a proxy. Tokens must
                                     // come from it too: createElevenLabsSTTToken(key, { baseUrl }). Also on stt / tts alone.
  stt?: {                            // Override STT options
    model?: string,                  // Default: "scribe_v3_live" ("scribe_v2_realtime" still works)
    language?: string | null,        // Default: "en"; null = auto-detect
    commitStrategy?: "manual" | "vad" | "turn_prediction", // Default: "manual" ("vad" if vadSilenceThreshold > 0)
    vadSilenceThreshold?: number,    // Default: 0 (we manage VAD ourselves)
    diarize?: boolean,               // v3 Live: live speaker labels → stt.scribe "diarized"
    multilangMode?: boolean,         // v3 Live: mid-sentence language switching
    secondaryLanguages?: string[],
    keyterms?: string[],
    includeTimestamps?: boolean,     // word timings on stt.scribe "committed"
    includeLanguageDetection?: boolean,
    noVerbatim?: boolean,
    filterBackgroundAudio?: boolean, // not with diarize
    previousText?: string,           // context sent with the first chunk (<50 chars)
    keepaliveIntervalMs?: number,
    extraParams?: Record<string, string | number | boolean | string[]>,
    maxReconnects?: number,          // Default: 3
  },
  tts?: {                            // Override TTS options
    model?: string,                  // Default: "eleven_turbo_v2_5"
    outputFormat?: string,           // Default: "pcm_16000"
    voiceSettings?: { stability?: number; similarityBoost?: number; speed?: number },
  },
});
```

Scribe-only events are on `adapter.scribe` (the adapter itself keeps the plain
`STTAdapter` events): `diarized` (`{ segmentIndex, text, words, turns: [{ speakerId, text, start, end }] }`,
speaker IDs already follow merges), `speakers_merged` (`{ from, to }`), `turn_probability`
(number, sent under every commit strategy on v3 Live), `committed` (`{ text, segmentIndex?, languageCode?, words? }`),
`session_started` and `warning`. `adapter.resolveSpeaker(id)` follows merges for any ID.

`adapter.turnProbability` (`number | null`) is the latest end-of-turn probability for the current
partial: `null` before the first partial of an utterance, after a commit, and on `scribe_v2_realtime`.
`adapter.detectsTurns` is true when `commitStrategy` is `"turn_prediction"` or `"vad"`.

### Batch transcription (Scribe v3)

```typescript
import { transcribeWithElevenLabs } from "glove-voice/server"; // server only — sends the API key

const t = await transcribeWithElevenLabs({
  apiKey: string,
  audio?: Blob | ArrayBuffer | ArrayBufferView, filename?: string, mimeType?: string,
  sourceUrl?: string, cloudStorageUrl?: string,   // exactly one of audio / sourceUrl / cloudStorageUrl
  model?: string,                    // Default: "scribe_v3"
  languageCode?, diarize?, numSpeakers?, diarizationThreshold?, tagAudioEvents?,
  timestampsGranularity?, keyterms?, noVerbatim?, temperature?, seed?, useMultiChannel?,
  extra?: Record<string, ...>,       // any other form field, e.g. numbers_format
  disableLogging?, baseUrl?, signal?,
});
// → { text, languageCode, languageProbability, words, turns: [{ speakerId, text, start, end }], transcriptionId, raw }
// useMultiChannel: text/words/turns are merged across channels in spoken order (speakers named
// "channel_0", ... when channels reuse speaker ids) and `channels` holds each channel's transcript.
```

### SileroVADAdapter

```typescript
// MUST use dynamic import — separate entry point to avoid WASM in SSR bundle
const { SileroVADAdapter } = await import("glove-voice/silero-vad");

const vad = new SileroVADAdapter({
  positiveSpeechThreshold?: number,  // Default: 0.5 (Silero's recommended operating point)
  negativeSpeechThreshold?: number,  // Default: 0.35 (lower = needs more silence)
  minSpeechMs?: number,              // Default: 250 — shorter → vad_misfire (audio discarded when gated)
  wasm?: { type: "cdn" } | { type: "local"; path: string },
});
await vad.init();
// Emits speech_real_start / vad_misfire / speech_prob (supportsRealStart = true), so
// GloveVoice gates STT audio and barge-in on CONFIRMED speech only.
```

### Built-in VAD (energy-based + adaptive noise floor)

```typescript
import { VAD } from "glove-voice";
const vad = new VAD({
  threshold?: number,       // Default: 0.01 — base RMS (floor when adaptive)
  silenceMs?: number,       // Default: 1200 (GloveVoice overrides to 1600)
  minSpeechMs?: number,     // Default: 96 — rejects short noise bursts
  adaptive?: boolean,       // Default: true — raise threshold above the ambient noise floor
});
// Legacy chunk-count options silentFrames / speechFrames still honored (take precedence when set).
```

### Turn detectors (semantic endpointing)

For engines that own the commit (layered-voice, server-voice). `GloveVoice` does not use them —
with `GloveVoice`, use `turnMode: "stt"` to let the STT provider end turns.

```typescript
import {
  HeuristicTurnDetector, RemoteTurnDetector, ProviderTurnDetector,
  type TurnDetectorAdapter, type TurnDecision, type TurnProbabilitySource,
} from "glove-voice";
import { LiveKitEouScorer } from "glove-voice/server";

interface TurnDetectorAdapter {
  // Called at a VAD end-of-speech boundary. Hold holdMs more, cancel if the speaker resumes, then commit.
  decide(transcript: string, context?: { role: "user" | "assistant"; content: string }[]):
    TurnDecision | Promise<TurnDecision>;   // { holdMs, reason }
}

new HeuristicTurnDetector({
  questionHoldMs?, statementHoldMs?, unfinishedHoldMs?, dictationHoldMs?,   // 0 / 600 / 900 / 2000
});

new RemoteTurnDetector({
  url: string,            // POST { transcript, context } → { probability } (e.g. backed by LiveKitEouScorer)
  minHoldMs?: number,     // Default: 400 — hold when P ≈ 1
  maxHoldMs?: number,     // Default: 2800 — hold when P ≈ 0
  curve?: number,         // Default: 1.5 — holdMs = min + (max-min)·(1-P)^curve
  fallback?: TurnDetectorAdapter,  // Default: HeuristicTurnDetector (also floors dictation)
  timeoutMs?: number,     // Default: 350
});

interface TurnProbabilitySource { readonly turnProbability?: number | null }  // ElevenLabsSTTAdapter implements it

new ProviderTurnDetector({
  source: TurnProbabilitySource,   // e.g. an ElevenLabsSTTAdapter on scribe_v3_live
  inner?: TurnDetectorAdapter,     // Default: HeuristicTurnDetector
  doneAt?: number,                 // Default: 0.9 — P ≥ doneAt → hold at most doneHoldMs (dictation kept)
  doneHoldMs?: number,             // Default: 400
  unfinishedBelow?: number,        // Default: 0.2 — P < this → hold at least unfinishedHoldMs
  unfinishedHoldMs?: number,       // Default: 1500
});
// No probability (null / not v3 Live) → the inner decision unchanged. Commits stay with the caller,
// so the STT adapter can stay on commitStrategy "manual".

const scorer = new LiveKitEouScorer({ transformers });   // server only; @huggingface/transformers is optional
const p = await scorer.probability([{ role: "user", content: partial }]);
```

### glove-voice-native (React Native / Expo)

```typescript
import { createNativeAudioIO, withNativeAudio } from "glove-voice-native";
import { SileroVADNativeAdapter } from "glove-voice-native/silero-vad";

const vad = new SileroVADNativeAdapter({ /* same options as browser Silero */ });
await vad.init();  // Silero v5 on onnxruntime-react-native; downloads + caches model (expo-file-system)

const voice = useGloveVoice({
  runnable,
  voice: withNativeAudio({ stt, createTTS, vad }),  // == { ..., audio: createNativeAudioIO() }
});
```

- `createNativeAudioIO(opts?)` → `AudioIO`; `withNativeAudio(config, opts?)` returns the config with it attached.
- `NativeAudioCapture` (react-native-audio-api `AudioRecorder`; iOS `playAndRecord` + `voiceChat` → OS echo cancellation), `NativeAudioPlayer` (streaming PCM).
- Native modules → Expo dev client / prebuild, NOT Expo Go. Mic permission via `react-native-audio-api`'s config plugin. `onnxruntime-react-native` + `expo-file-system` are optional (energy VAD is the zero-native-dep fallback).

### createVoiceTokenHandler (glove-next)

```typescript
import { createVoiceTokenHandler } from "glove-next";

export const GET = createVoiceTokenHandler({
  provider: "elevenlabs" | "deepgram" | "cartesia",
  type?: "stt" | "tts",       // Required for elevenlabs
  baseUrl?: string,            // elevenlabs: API host (default "https://api.elevenlabs.io")
  apiKey?: string,             // Defaults to env var
});
```

### useGloveVoice (glove-react/voice)

```typescript
import { useGloveVoice } from "glove-react/voice";

const voice = useGloveVoice({
  runnable: IGloveRunnable | null,   // From useGlove().runnable
  voice: GloveVoiceConfig,           // STT, TTS factory, turn mode, VAD
});

// Returns:
voice.mode;          // VoiceMode
voice.transcript;    // string — partial transcript while speaking
voice.enabled;       // boolean — true after start(), false after stop() or pipeline death
voice.isActive;      // boolean
voice.isMuted;       // boolean — whether mic audio is muted (reflects startMuted on start)
voice.error;         // Error | null
voice.start();       // () => Promise<void>
voice.stop();        // () => Promise<void>
voice.interrupt();   // () => void
voice.commitTurn();  // () => void
voice.mute();        // () => void — stop forwarding mic to STT/VAD
voice.unmute();      // () => void — resume forwarding mic to STT/VAD
voice.narrate(text); // (text: string) => Promise<void> — speak without model
voice.speakers;      // SpeakerInfo[] — people heard on the mic (needs stt diarize: true)
voice.dominantSpeaker(windowMs?); // SpeakerInfo | null
voice.nameSpeaker(idOrLabel, name); // boolean
```

### useGlovePTT (glove-react/voice)

High-level push-to-talk hook. Encapsulates pipeline lifecycle, keyboard binding, click-vs-hold discrimination, and min-duration enforcement.

```typescript
import { useGlovePTT } from "glove-react/voice";

const ptt = useGlovePTT({
  runnable: IGloveRunnable | null,    // From useGlove().runnable
  voice: Omit<GloveVoiceConfig, "turnMode">,  // turnMode forced to "manual"; keep the STT adapter
                                      //   on commitStrategy "manual" (Scribe would split a hold)
  hotkey?: string | false,            // Default: "Space" — auto-guards INPUT/TEXTAREA/SELECT
  holdThreshold?: number,             // Default: 300ms — click-vs-hold discrimination
  minRecordingMs?: number,            // Default: 350ms — min audio before committing
});

// Returns:
ptt.enabled;       // boolean — pipeline active
ptt.recording;     // boolean — user currently holding
ptt.processing;    // boolean — STT finalizing after short recording
ptt.mode;          // VoiceMode
ptt.transcript;    // string — partial transcript
ptt.error;         // Error | null
ptt.toggle();      // () => Promise<void> — enable/disable pipeline
ptt.interrupt();   // () => void — barge-in
ptt.bind;          // { onPointerDown, onPointerUp, onPointerLeave } — spread onto button
ptt.voice;         // UseGloveVoiceReturn — underlying voice hook for advanced use
```

### VoicePTTButton (glove-react/voice)

Headless push-to-talk button component with render prop:

```tsx
import { VoicePTTButton } from "glove-react/voice";

<VoicePTTButton ptt={pttReturn} className="..." style={...}>
  {({ enabled, recording, processing, mode }) => (
    <button className={recording ? "active" : ""}>
      <MicIcon />
    </button>
  )}
</VoicePTTButton>
```

Wraps `ptt.bind` with `role="button"`, `tabIndex`, `aria-label`, `aria-pressed`, and touch safety (`touchAction: "none"`).

### Render Voice Props

```typescript
// voice prop on <Render>
interface VoiceRenderHandle {
  mode: VoiceMode;
  transcript: string;
  recording?: boolean;
}

// Custom renderers
interface TranscriptRenderProps { transcript: string; mode: VoiceMode; }
interface VoiceStatusRenderProps { mode: VoiceMode; recording?: boolean; }
```

```tsx
<Render
  glove={glove}
  voice={ptt}                              // or useGloveVoice() return
  renderTranscript={({ transcript }) => ...}  // optional
  renderVoiceStatus={({ mode }) => ...}       // optional
/>
```

---

## glove-voice-s2s

Run a Glove agent on a speech-to-speech provider. `RealtimeAgent` hosts the agent's tools; device adapters own browser audio, transport adapters exchange PCM. GPT-Live support starts in 0.4.0.

### s2sDrivenModel

The config-carrying model slot. The agent definition is the single source of truth; `RealtimeAgent` derives the provider session from it.

```typescript
import { s2sDrivenModel, type CreateS2SAdapterArgs } from "glove-voice-s2s";

s2sDrivenModel(label?: string): ModelAdapter                                   // bare slot (adapter passed explicitly)
s2sDrivenModel(config: CreateS2SAdapterArgs & { label?: string; textModel?: ModelSource }): S2SDrivenModel
// textModel serves the agent's own loop: its text turns, and what GPT-Live hands over with delegation: "client".
// Without it the slot can't run a turn, and processRequest fails.

// Common factory fields (provider-specific options form a discriminated union):
{
  provider?: "openai" | "openai-webrtc" | "openai-live" | "gemini",
  apiKey?: string,
  model?: string,                     // defaults: gpt-realtime-2.1 / gpt-live-1.2 / models/gemini-live-1
  voice?: string,                     // defaults: "marin" / "Puck"
  // Typed turn-taking knobs, per provider:
  turnDetection?: OpenAITurnDetection,          // { type: "semantic_vad", eagerness? } | { type: "server_vad", threshold?, silence_duration_ms?, prefix_padding_ms? }
  realtimeInput?: GeminiRealtimeInputConfig,    // { automaticActivityDetection: { startOfSpeechSensitivity?, endOfSpeechSensitivity?, prefixPaddingMs?, silenceDurationMs? } }
}
// Responsive preset used by the room examples: server_vad, silence_duration_ms 450, prefix_padding_ms 300.
```

`createS2SAdapter(args): S2SAdapter` accepts the same configuration. Explicit args win over `S2S_PROVIDER`, `S2S_MODEL`, and `S2S_VOICE`; without a provider, an OpenAI key selects `openai`, then a Gemini key selects `gemini`. Auth precedence is `getToken` → `apiKey` → provider environment key. `S2S_TURN_DETECTION` applies to `openai`; `S2S_BACKEND_MODEL` applies to `openai-live`; `S2S_API_VERSION` selects the Gemini API version. Other fields require typed options, not invented environment variables.

### OpenAILiveAdapter — GPT-Live server transport

```typescript
import { OpenAILiveAdapter, createS2SAdapter } from "glove-voice-s2s";

const adapter = createS2SAdapter({
  provider: "openai-live",            // required to select the Live protocol
  model: "gpt-live-1.2",                // default voice model
  backendModel: "gpt-6-luna",        // default Responses model for tools/reasoning
  voice: "marin",                     // default; fixed at startup
  sampleRate: 24000,                   // 16000 | 24000, both input and output
  instructions: "Speak briefly; delegate lookups before answering.",
  // delegation: "responses" (default) | "client": the agent's own loop does the thinking, see below
  // delegationInstructions, acknowledgementDelayMs: "client" only
  // backendInstructions: overrides the agent prompt on the backend; this, backendModel and parallelToolCalls are "responses" only
  // parallelToolCalls: false by default; true waits for all results before continuation
  // apiKey or getToken: otherwise OPENAI_API_KEY (server only)
});
// Direct construction requires getToken:
const direct = new OpenAILiveAdapter({ getToken: () => process.env.OPENAI_API_KEY! });
```

`OpenAILiveConfig` also accepts `url`, `connectTimeoutMs`, `closeTimeoutMs` (both default 15000), and `socketFactory(url, headers)` returning a `WebSocketLike` or promise. The default transport lazily loads `ws` and authenticates with an Authorization header at `/v1/live/sessions`. It is not browser WebRTC and cannot use `createOpenAIRealtimeToken` as a Live handshake.

Responses delegation maps function calls to the usual `tool_call`/`sendToolResult` contract. Voice `instructions` and `backendInstructions` are independent; both fall back to the Glove session instructions when no override is supplied. `refreshSession()` updates backend tools/instructions; voice instruction refreshes append, and a voice change requires a new session.

With `delegation: "client"` the adapter has `capabilities.delegation: "host"`, calls no tools, emits `delegation({ id })` and takes `answerDelegation(id, text, { speak?: boolean })` (`speak: false` is kept in mind and not told). The id comes without the request, and possibly before the caller's last words. `RealtimeAgent` handles all of it: it runs a turn of the agent's loop per request on the slot's `textModel`, and throws in its constructor when there is none.

`capabilities` is `{ transcripts: "continuous", speechLifecycle: "host" }`. Supply continuous, paced mono PCM including silence. Transcript fragments preserve `{ role: "user" | "assistant", delta, startMs, endMs }`; there are no final turns or provider speech-stop events. `host: true` on `RealtimeAgent` supplies all of that (see below); otherwise hosts call `notifyPlaybackState(speaking)` from actual playback and own avatar utterance segmentation. Missing packets do not establish a semantic turn boundary.

`interrupt()` emits `interrupted`, drops subsequent audio, and appends a stop-speaking instruction. The host explicitly calls `resumeOutput()` to flush stale audio and unmute, or `host: true` does; tool work continues. What is dropped meanwhile arrives as `audio_muted` and must not be played. Do not send Realtime audio commits or `response.cancel`.

`injectText`/`rt.inject` maps `respond: false` to thinking and `respond: true` to commentary; system-role adapter injections append instructions. Appends are split at Unicode boundaries into at most 500 UTF-8 bytes, so long updates are non-atomic. `disconnect()`/`rt.stop()` waits for `session.closed`; timeout or transport loss rejects with final usage unconfirmed. Usage is cumulative `{ seconds, final }`, never a sum of snapshots; Live voice duration and the Responses backend are billed separately.

### RealtimeAgent

```typescript
import { RealtimeAgent } from "glove-voice-s2s";

const rt = new RealtimeAgent({
  agent,                    // built Glove — prompt + tools configure the session
  adapter?,                 // explicit S2SAdapter wins; else derived from the agent's s2sDrivenModel config
  excludeTools?: string[],  // e.g. ["glove_mesh_broadcast", "glove_mesh_acknowledge"]
  host?: boolean | S2SHostOptions, // default off (voiceCall: on). Does what the adapter leaves to its host:
                            // agent_speech_* from a playback clock, resumeOutput() after an interruption,
                            // whole user_said/agent_said from continuous fragments, silence in input gaps.
                            // { pauseMs: 700, utteranceGapMs: 1000, resumeAfterMs: 400, resumeWithinMs: 5000, silenceAfterMs: 500 | false }
                            // Leave off if your host reports its own playback; both would tell everything twice.
                            // On when the voice model hands requests over (delegation: "client").
  transcript?: boolean,     // save both sides to the store. Default: on with delegation: "client", else off
  delegationPrompt?: string,// what the agent's model is told with each request; default DELEGATED_REQUEST
});
await rt.start();           // opens the provider session, exposes tools
await rt.stop();
rt.sendAudio(pcm);          // caller mic in — Int16Array at rt.adapter.inputFormat.sampleRate
rt.inject(text, { respond?: boolean });  // typed lines / worker results into the live session
rt.exposedTools;            // names surfaced to the voice model
rt.delegates;               // true with delegation: "client". Then also:
await rt.save(messages);    // add to the conversation; waits while a delegated turn runs. Use it instead of the store
await rt.settled();         // every request is worked on and saved. After stop(), before you let go of the agent
rt.cancelDelegations();     // give up on them

// Events (rt.on):
//   user_said(text) · agent_said(text) · agent_delta(text) · tool_started(name, input) · tool_finished(name, output) · error(err)
//   transcript({ role, delta, startMs, endMs }) · usage({ seconds, final }) — continuous providers
//   delegation_started(ids) · delegation_finished({ ids, reply?, error? }) — delegation: "client"
// Provider session events (rt.adapter.on):
//   audio(pcm: Int16Array, format: S2SAudioFormat)  — use the emitted rate, including Live's 16/24 kHz
//   interrupted()                                    — flush playback; cancellation/truncation semantics are provider-specific
//   agent_speech_started() / agent_speech_stopped()
// rt.adapter.interrupt() — make a client-detected barge-in official.
```

Adapters: `OpenAIRealtimeSocketAdapter` (`openai`, WS), `OpenAIRealtimeAdapter` (`openai-webrtc`, browser device), `OpenAILiveAdapter` (`openai-live`, server WS), `GeminiLiveAdapter` (`gemini`, WS), or `createS2SAdapter(args)`. Conformance: `runConformance` / `CONFORMANCE_CASES`; continuous providers use fragment checks instead of final-turn checks. Conformance does not prove live provider access or audible behavior.

`RealtimeAgent` executes tools through `Tool.run`, outside the Glove Executor: exclude permission-gated and blocking display tools. (With `delegation: "client"` they run in the Executor, and such a tool holds the turn until somebody answers.) Forward its events explicitly for persistence/observability. Await `stop()` for final usage; tool results from a stopped session are not injected into a restarted session. Foundry work requiring durable execution must delegate through the Foundry client and instance/conversation boundary.

---

## glove-realtime

The whole agent on a realtime multimodal model. Adapters own the provider's half; `RealtimeSession` owns Glove's half.

```typescript
import {
  RealtimeSession, realtimeModel, createRealtimeAdapter,
  OpenAIRealtimeAdapter, GeminiLiveAdapter, OpenAILiveAdapter, ElevenLabsRealtimeAdapter,
} from "glove-realtime";

realtimeModel(config?: CreateRealtimeAdapterArgs & { label?: string }): RealtimeModel   // model slot carrying the config
createRealtimeAdapter(args?: CreateRealtimeAdapterArgs): RealtimeAdapter
// args: { provider?: "openai" | "openai-live" | "gemini" | "elevenlabs", apiKey?, getToken?, model?, voice?, ...that adapter's config }
// env: REALTIME_PROVIDER, REALTIME_MODEL, REALTIME_VOICE, OPENAI_API_KEY / GEMINI_API_KEY / ELEVENLABS_API_KEY
// elevenlabs config: model ("eleven_realtime_v1_mini" | "eleven_realtime_v1_max"), language, turnDetection
//   ({ type?: "semantic_vad" | "server_vad", eagerness?, create_response?, interrupt_response?, ... }), pacing,
//   temperature, maxDurationSeconds, maxResponseOutputTokens, toolResponseTimeoutSecs, truncation,
//   conversationEditing, getClientSecret(session), clientSecretTtlSeconds, url, apiUrl

new RealtimeSession({
  agent: IGloveRunnable,
  adapter?: RealtimeAdapter,              // default: from realtimeModel on the agent
  instructions?: string,                  // default: agent.getSystemPrompt()
  output?: "audio" | "text",
  voice?: string,
  excludeTools?: string[],
  nonBlockingTools?: string[],
  permissions?: "display" | "deny" | "allow" | ((r: { tool: string; input: unknown }) => boolean | Promise<boolean>),
  maxToolRetries?: number,                // default 0
  persist?: boolean,                      // default true
  history?: { maxItems?, maxChars?, maxToolChars? } | false,   // seed fresh sessions from the store
  compaction?: { contextLimit?, instructions?, model?: ModelAdapter, keepRecent? } | false,
  reconnect?: { attempts?, backoffMs?, maxBackoffMs? } | false,
  maxDurationMs?: number,
  resumeHandle?: string,
  beforeTurn?: () => void | Promise<void>,   // after agent.prepareTurn(); for work not registered on the agent
  events?: boolean,                          // default true: hold the agent's turn queue so emitEvent events join the call
})

session.start({ resumeHandle? }) / stop(reason?)
session.say(text): Promise<void> // prepares and refreshes context before sending typed input
session.notifyUserSpeech(speaking): Promise<void> // host input boundaries for continuous providers
session.sendAudio(pcm) · sendImage(data, mime?) · sendVideoFrame(data, mime?) · sendMedia(media)
session.inject({ kind: "context" | "instruction" | "user", text, respond?, key?, persist? })
session.respond(instructions?) · interrupt() · resumeOutput() · notifyPlayback(speaking)
session.refreshContext(force?) · refreshSession() · compact(): Promise<boolean>
session.addSubscriber(s) / removeSubscriber(s)
session.state · resumeHandle · tools · exposedTools · adapter

// events: state, event (raw RealtimeEvent), user_delta, user_said, agent_delta, agent_said, audio(pcm, format),
//   interrupted, user_speech_started/stopped, agent_speech_started/stopped, tool_started, tool_finished,
//   transcript({ type, role, text, startMs, endMs }), context_refreshed, compacted, resumable(handle), usage, ended(reason), error
```

`RealtimeAdapter`: `capabilities` (input/output modalities, tool update mode, supersede, history seed, compaction apply/summarize, resumption, transcripts, speechLifecycle), `open(spec)`, `close()`, `subscribe(listener)`, `sendAudio/sendText/sendMedia`, `setTools`, `setInstructions`, `inject`, `sendToolResult`, `respond`, `interrupt` (must always emit `interrupted`), `compact`, optional `summarize`, `resumeOutput` and `notifyPlayback`. Extend `AdapterBase` for the listener set.

---

## glove-voice-avatar

Live avatars as a rendering layer over the S2S stack: PCM in, a talking face on a WebRTC surface. The mic path stays yours — echo/passthrough avatars have no perception.

### AvatarAdapter contract

```typescript
interface AvatarAdapter extends EventEmitter<AvatarEvents> {
  connect(): Promise<void>;            // resolves once a client could attach; fires view_ready
  disconnect(): Promise<void>;
  readonly view: AvatarView | null;    // { kind: "webrtc-room", url, provider } | { kind: "sdk-session", sessionToken, provider }
  sendAudio(pcm: Int16Array, format: S2SAudioFormat): void;
  endUtterance(): void;                // flush — the utterance finished cleanly
  interrupt(): void;                   // ALWAYS safe, drops buffered tail (conformance-enforced)
  readonly isConnected: boolean;
}
// Events: connected · disconnected · view_ready(view) · utterance_done · error(err)
```

`attachAvatar(rt, avatar)` → `Promise<() => void>` — connects (unless already) and bridges `audio`→`sendAudio`, `agent_speech_stopped`→`endUtterance`, `interrupted`→`interrupt`. `runAvatarConformance(makeContext)` — the 6-case behavioural suite.

### TavusEchoAdapter

```typescript
new TavusEchoAdapter({
  apiKey, faceId,                     // required
  palId?, palName?,                   // omit palId → ensureEchoPal() reuses/creates a MINIMAL echo PAL (silent open — no second voice)
  greeting?,                          // default "" — absent greeting makes Tavus speak a stock one in ITS OWN voice
  chunkMs?,                           // default 400
  sendInteraction,                    // REQUIRED courier: Tavus interactions travel ONLY over the Daily data channel
})
// view: { kind: "webrtc-room", url: <Daily room> }. disconnect() ends the conversation (and the meter).
```

### AnamPassthroughAdapter

```typescript
new AnamPassthroughAdapter({
  apiKey, avatarId,                   // required
  avatarModel?,                       // default "cara-4"
  maxSessionLengthSeconds?,           // default 3600 — but Anam's PLAN cap wins (see below)
  silenceBeforeSessionEndSeconds?,    // default 7200 (max) — the avatar hears nothing by design; silence-ending would kill healthy calls
  chunkMs?,
  sendCommand,                        // REQUIRED courier: passthrough audio input lives on the BROWSER SDK
})
// view: { kind: "sdk-session", sessionToken } — browser boots @anam-ai/js-sdk:
//   createClient(sessionToken, { disableInputAudio: true }); streamToVideoElement(id);
//   stream = client.createAgentAudioInputStream({ encoding: "pcm_s16le", sampleRate: 16000, channels: 1 });
// Courier commands → SDK: { type: "audio_chunk", audio } → stream.sendAudioChunk
//                        { type: "end_sequence" } → stream.endSequence()
//                        { type: "interrupt" } → client.interruptPersona() + stream.endSequence()
```

**Anam plan cap:** conversations are force-ended at 3/5/10 min (Free/Starter/Explorer; unlimited Growth+) with `SERVER_CLOSED_CONNECTION` — routine, not an error. Renew: `disconnect()` + `connect()` mints a fresh session; the client re-attaches from the new `view`. `examples/avatar-rooms` automates this (`avatar_refresh` → `avatar_view` round trip over its duct).

---

## glove-voice-livekit

LiveKit as an adapter: the room transport for realtime agents, and avatars that join YOUR LiveKit room as participants. Server-side (`@livekit/rtc-node`).

### LiveKitTransport + attachRealtime

```typescript
import { LiveKitTransport, attachRealtime, mintParticipantToken } from "glove-voice-livekit";

const transport = new LiveKitTransport({
  url, token,                          // token via mintParticipantToken({ apiKey, apiSecret }, { roomName, identity, name?, ttl? })
  publishAgentAudio?: boolean,         // default true; FALSE when an avatar renders the voice (it publishes on the agent's behalf)
  publishRate?,                        // default 24000
});
await transport.connect();
const detach = attachRealtime(rt, transport, { agentAudio?: boolean });  // mics→model, model→track, interrupted→clear()
transport.sendData(msg);               // reliable JSON on the data channel
transport.clear();                     // server-authoritative barge-in flush (AudioSource.clearQueue)
transport.avatarWire(avatarIdentity);  // the datastream leg for an avatar adapter
// Events: connected · disconnected · participant_connected(identity) · participant_disconnected(identity)
//         audio(pcm, sampleRate, identity) · data(msg, identity) · error(err)
// Avatar participants (attribute lk.publish_on_behalf) are EXCLUDED from audio events — the agent must not hear itself.
// attachRealtime feeds every remote participant into one model input and drops `identity`: the model hears speakers unlabelled.
```

### LiveKit avatars

```typescript
import { TavusLiveKitAvatar, TAVUS_AVATAR_IDENTITY, mintAvatarToken } from "glove-voice-livekit";

const avatar = new TavusLiveKitAvatar({
  apiKey, faceId, palId?,              // Tavus (AnamLiveKitAvatar: apiKey, avatarId, maxSessionLengthSeconds?, silenceBeforeSessionEndSeconds?)
  livekitUrl,
  avatarToken: await mintAvatarToken(creds, { roomName, identity: TAVUS_AVATAR_IDENTITY, onBehalfOf: "agent" }),
  wire: transport.avatarWire(TAVUS_AVATAR_IDENTITY),
});
await attachAvatar(rt, avatar);        // same bridge — these implement the glove-voice-avatar contract
```

Protocol (matches LiveKit Agents' plugins — a glove agent is indistinguishable from a LiveKit agent to the avatar worker): the worker joins the room under its identity (token kind `agent`, attribute `lk.publish_on_behalf`), agent PCM flows over the `lk.audio_stream` byte stream (attrs `sample_rate`/`num_channels`; one stream per utterance, close = flush), barge-in is the `lk.clear_buffer` RPC, playback progress comes back as `lk.playback_started`/`lk.playback_finished` RPCs (`utterance_done`). Constants exported; `AvatarWire` is injectable so conformance runs credential-free. Renewal: a provider ending the session shows as the worker leaving the room — `disconnect()` + `connect()` re-invites it (see the Anam plan cap above; `examples/livekit-rooms` automates with a debounce).

---

## Browser-Safe Import Paths

`glove-core` no longer includes native deps — `SqliteStore` (and its `better-sqlite3` dependency) has been extracted to the separate `glove-sqlite` package. The `glove-core` barrel is now browser-safe. Subpath imports are still available:

| Import | Content | Browser-safe |
|--------|---------|-------------|
| `glove-core` | Everything (barrel) | Yes |
| `glove-core/core` | Core types, Agent, PromptMachine, Executor, Observer | Yes |
| `glove-core/glove` | Glove builder class | Yes |
| `glove-core/display-manager` | DisplayManager | Yes |
| `glove-core/tools/task-tool` | Task tool factory | Yes |
| `glove-core/tools/inbox-tool` | Inbox tool factory | Yes |
| `glove-core/models/anthropic` | AnthropicAdapter | No |
| `glove-core/models/openai-compat` | OpenAICompatAdapter | No |
| `glove-core/models/providers` | Provider factory | No |
| `glove-sqlite` | SqliteStore (native better-sqlite3) | No |

---

## glove-mcp

Bearer-token bridge between Glove agents and MCP servers. Discovery subagent, opt-in OAuth helpers at `glove-mcp/oauth`.

### McpCatalogueEntry

```ts
interface McpCatalogueEntry {
  id: string;                              // namespace prefix + activation key
  name: string;                            // discovery match
  description: string;                     // discovery match
  url: string;                             // HTTP transport only in v1
  tags?: string[];                         // discovery match
  excludeTools?: string[];                 // tool names (un-namespaced) NOT to mount from this server
  metadata?: Record<string, unknown>;
}
```

`excludeTools` is applied at the connection (`connectMcp`), so a listed tool is dropped from EVERY mount path — boot reload, `discovermcp` activate, and any `glove-scratchpad` bridge (`mcpResources`/`fnsFromMcp`) over the same connection. `connectMcp` also takes `excludeTools?: string[]` and `filterTools?: (tool) => boolean` directly (for the scratchpad connect-it-yourself path). `includeTool(tool, { excludeTools, filterTools })` is the exported pure drop predicate. Only the listing is filtered — `conn.raw` / `conn.callTool` are untouched.

### McpAdapter

Per-conversation, mirrors `StoreAdapter`. Auth seams are `getAccessToken` (the framework wraps the returned string as `Authorization: Bearer …`) and `getAuthHeaders` (full header map for non-bearer servers, e.g. `x-api-key`; wins when both are defined). With neither, connections carry no auth headers.

```ts
interface McpAdapter {
  identifier: string;
  getActive(): Promise<string[]>;
  activate(id: string): Promise<void>;
  deactivate(id: string): Promise<void>;          // v1: doesn't unfold tools — refresh session for that
  getAccessToken?(id: string): Promise<string>;
  getAuthHeaders?(id: string): Promise<Record<string, string>>;
}
```

### mountMcp

```ts
function mountMcp(glove: IGloveRunnable, config: MountMcpConfig): Promise<void>;

interface MountMcpConfig {
  adapter: McpAdapter;
  entries: McpCatalogueEntry[];
  ambiguityPolicy?: DiscoveryAmbiguityPolicy;  // default: serverMode → auto-pick-best, else interactive
  subagentModel?: ModelAdapter;                // default: glove.model
  subagentSystemPrompt?: string;               // default: built-in per-policy prompt
  clientInfo?: { name: string; version: string };
  filterTools?: (tool: McpToolDef, entry: McpCatalogueEntry) => boolean;  // catalogue-wide drop; runs on top of entry.excludeTools
  wrapTool?: McpToolWrapper;                    // transform each bridged tool before folding
}
```

Behavior: reload all `adapter.getActive()` ids, then call `glove.defineSubAgent(discoverySubAgent({...}))` so the model can route discovery tasks via `glove_invoke_subagent({ name: "discovermcp", prompt: "..." })`. Fails open — a single bad reload logs and continues.

### Discovery

```ts
type DiscoveryAmbiguityPolicy =
  | { type: "interactive" }       // pushAndWait via mcp_picker renderer
  | { type: "auto-pick-best" }    // deterministic; default in serverMode
  | { type: "defer-to-main" };    // returns candidates as text, main agent decides

function discoverySubAgent(config: DiscoverySubAgentConfig): DefineSubAgentArgs;

interface DiscoverySubAgentConfig {
  adapter: McpAdapter;
  entries: McpCatalogueEntry[];
  ambiguityPolicy: DiscoveryAmbiguityPolicy;
  /** Default: inherited from the parent glove at invocation time. */
  subagentModel?: ModelAdapter;
  /** Default: built-in per-policy prompt. */
  subagentSystemPrompt?: string;
  /** Forwarded to connectMcp during activation. */
  clientInfo?: { name: string; version: string };
}
```

`discoverySubAgent` returns a `DefineSubAgentArgs` with `name: "discovermcp"`. Pass it directly to `glove.defineSubAgent(...)`. `mountMcp` does this for you.

The factory builds a child Glove on each invocation, asking the parent store for a non-durable sub-store via `parentStore.createSubAgentStore?.("discovermcp", false)` (falling back to a private `DiscoveryMemoryStore` when sub-stores aren't supported), inheriting the main agent's model / displayManager / serverMode, and folding `list_capabilities`, `activate`, `deactivate`, and (under `interactive`) `ask_user`. The `activate` tool reaches back to the parent glove (via the `glove` argument on its `do`) to fold bridged tools onto the main agent.

### connectMcp

```ts
function connectMcp(config: ConnectMcpConfig): Promise<McpServerConnection>;

interface ConnectMcpConfig {
  namespace: string;
  url: string;                    // or transport: { kind: "stdio", command, args?, cwd?, environment?, stderr?(text) }
  auth?: ConnectMcpAuth;          // typically bearer(token); read once, when the connection is opened
  fetch?: McpFetch;               // (url, init) => Promise<Response>; makes every request to a server at a url
  clientInfo?: { name: string; version: string };
}

interface ConnectMcpAuth {
  headers: () => Promise<Record<string, string>>;
}

interface McpServerConnection {
  readonly namespace: string;
  listTools(): Promise<McpToolDef[]>;       // every page
  callTool(name: string, args: unknown, options?: { signal?: AbortSignal }): Promise<McpCallToolResult>;   // a stopped call is stopped at the server too
  close(): Promise<void>;                   // also ends the session at the server
  raw: Client;                    // SDK client for resources/prompts
}

interface McpToolDef {
  name: string;
  description?: string;
  inputSchema: Record<string, unknown>;
  outputSchema?: Record<string, unknown>;   // structured-result schema (MCP 2025-06-18+); absent on older servers
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
}

interface McpCallToolResult {
  content: Array<{ type: string; text?: string; [k: string]: unknown }>;
  structuredContent?: unknown;              // structured payload (MCP 2025-06-18+); preferred over text when present
  isError?: boolean;
}
```

### bridgeMcpTool

```ts
function bridgeMcpTool(
  connection: McpServerConnection,
  tool: McpToolDef,
  serverMode: boolean,
): GloveFoldArgs<unknown>;

const MCP_NAMESPACE_SEP = "__";   // tool name separator

function mcpToolResult(name: string, result: McpCallToolResult): ToolResultData;   // what the bridge makes of an answer

function jsonSchemaToShape(schema: unknown, depth?: number): string | undefined;
```

- Names: `${connection.namespace}__${tool.name}`.
- `jsonSchema: tool.inputSchema` (raw forwarded; executor skips Zod validation).
- Description: when `tool.outputSchema` is present (MCP 2025-06-18+), a compact `Returns: <shape>` line (via `jsonSchemaToShape`) is appended — the only model-facing channel for the return shape on the plain bridged path, since tool-call wire formats are input-only.
- `requiresPermission`: `serverMode === true` → always false; else true unless `tool.annotations.readOnlyHint === true`.
- `do`: maps `result.isError` → `{ status: "error", message: textOrFallback, data: null, renderData: result.content }`. 401 → `{ status: "error", message: "auth_expired", data: null }`. Otherwise success with `data` = `result.structuredContent` (JSON-stringified) when present, else every part of the content: texts and embedded text files as they are, and a note of kind and size for a picture, a sound or another file; `renderData` = full `content[]`. The turn's signal is passed on to the server.

`jsonSchemaToShape(schema)` renders a JSON Schema into the compact TS-like result-shape string (`{ id: string, count: number, status: "open"|"closed" }[]`) — the declared counterpart to glove-scratchpad's value-sampling `deriveShape`, so both sources render one shape vocabulary. Returns `undefined` for a shapeless node.

### bearer / headers / adapterAuth

```ts
type BearerToken = string | (() => Promise<string> | string);
function bearer(token: BearerToken): ConnectMcpAuth;

type CustomHeaders =
  | Record<string, string>
  | (() => Promise<Record<string, string>> | Record<string, string>);
function headers(custom: CustomHeaders): ConnectMcpAuth;

function adapterAuth(adapter: McpAdapter, id: string): ConnectMcpAuth | undefined;
```

`bearer` wraps a token (or thunk) as a `ConnectMcpAuth` returning `Authorization: Bearer …` headers. `headers` wraps a header map (or thunk) verbatim — for non-bearer servers (e.g. `{ "x-api-key": … }`). `adapterAuth` resolves an entry's auth from the adapter's seams: `getAuthHeaders` first, then `getAccessToken` via `bearer`, else `undefined` (no auth). Most consumers don't call these — `mountMcp` and discovery use `adapterAuth(adapter, id)` internally.

### UnauthorizedError

Re-exported from the MCP SDK. Thrown by `connectMcp` if the SDK rejects credentials. Useful for `instanceof` branches in custom flows.

### extractText

```ts
function extractText(result: Message | ModelPromptResult): string;
```

Local helper for pulling agent text out of a Glove response. Used internally by the discovery subagent.

---

## glove-mcp/oauth

Opt-in subpath. Reference implementation of "acquire and persist OAuth tokens for an MCP server." Consumers can use any of these pieces (or none).

### OAuthStore + states

```ts
interface OAuthProviderState {
  clientInformation: OAuthClientInformationMixed | null;
  tokens: OAuthTokens | null;
  codeVerifier: string | null;
}

interface OAuthStore {
  get(key: string): Promise<OAuthProviderState>;     // missing keys → empty state, never null
  set(key: string, state: OAuthProviderState): Promise<void>;
  delete(key: string): Promise<void>;
  clear?(): Promise<void>;
}

function emptyOAuthState(): OAuthProviderState;
```

`OAuthClientInformationMixed`, `OAuthTokens` are re-exported from `@modelcontextprotocol/sdk/shared/auth.js`.

### FsOAuthStore

```ts
class FsOAuthStore implements OAuthStore {
  constructor(path: string);                          // single JSON file, mode 0600, atomic writes
}
```

Holds state for any number of MCP servers in one file, keyed by `key` (typically `McpCatalogueEntry.id`). Swap for a DB-backed implementation in production.

### MemoryOAuthStore

```ts
class MemoryOAuthStore implements OAuthStore {}
```

In-process only. For tests and one-shot scripts.

### McpOAuthProvider

```ts
class McpOAuthProvider implements OAuthClientProvider {
  constructor(opts: McpOAuthProviderOptions);
  reset(): Promise<void>;                            // wipes this key's state
}

interface McpOAuthProviderOptions {
  store: OAuthStore;
  key: string;
  redirectUrl: string;
  clientMetadata: OAuthClientMetadata;
  onAuthorizeUrl: (url: URL) => void | Promise<void>;
}
```

The SDK calls each `OAuthClientProvider` method; this implementation round-trips through the store. In `onAuthorizeUrl` a web app redirects the browser, a CLI prints the address, and an agent-runtime provider throws to fail loudly. The address comes from the server, so never put it into a shell command. Its `state` has to come back with the code. The flow itself is the SDK's `auth(provider, { serverUrl, authorizationCode? })`: see [examples.md — OAuth token acquisition](examples.md).

### buildClientMetadata

```ts
function buildClientMetadata(opts: BuildClientMetadataOptions): OAuthClientMetadata;

interface BuildClientMetadataOptions {
  redirectUrl: string;
  scope?: string;
  tokenEndpointAuthMethod?: "none" | "client_secret_basic" | "client_secret_post";
  clientName?: string;                               // default MCP_CLIENT_NAME
}
```

### MCP_DEFAULT_CLIENT_INFO

```ts
const MCP_DEFAULT_CLIENT_INFO = { name: "Glove MCP", version: "0.1.0" };
```

---

## Core changes that landed alongside glove-mcp

These are framework-level changes in `glove-core` that consumers of any package should know about.

### Tool / GloveFoldArgs — `jsonSchema` alternative

```ts
interface Tool<I> {
  name: string;
  description: string;
  input_schema?: z.ZodType<I>;
  jsonSchema?: Record<string, unknown>;
  /**
   * Permission gate. boolean applies to every call; (input) => boolean runs
   * per-call to decide whether THIS input needs a check. When the gate is
   * on, the Executor consults the store via getPermission(name, input).
   */
  requiresPermission?: boolean | ((input: I) => boolean | Promise<boolean>);
  rememberPermission?: boolean;  // false: an answer counts for one call only
  unAbortable?: boolean;
  run(
    input: I,
    handOver?: (request: unknown) => Promise<unknown>,
    signal?: AbortSignal,
  ): Promise<ToolResultData>;
  generateSummary?: (args: unknown) => Promise<string>;
}

interface GloveFoldArgs<I> {
  name: string;
  description: string;
  inputSchema?: z.ZodType<I>;
  jsonSchema?: Record<string, unknown>;
  requiresPermission?: boolean | ((input: I) => boolean | Promise<boolean>);  // see Tool<I> for semantics
  rememberPermission?: boolean;
  unAbortable?: boolean;
  do: (
    input: I,
    display: DisplayManagerAdapter,
    glove: IGloveRunnable,
    signal?: AbortSignal,
  ) => Promise<ToolResultData>;
  generateToolSummary?: (summaryArgs?: unknown) => Promise<string>;
  // `glove` is the running instance (used by tools that fold further tools at runtime, e.g. discovermcp's `activate`).
  // `signal` is the active request's AbortSignal — forward it into long-running internal work.
  // `generateToolSummary` produces a compact string from the `generateSummaryArgs` returned by `do()`.
  //   Lands on result.summary; swapped in for result.data in older context when the Glove was constructed
  //   with `enableToolResultSummary: true`. See "Tool result summaries" further down.
}
```

Pass exactly one of `inputSchema` / `jsonSchema`. The executor only runs Zod `safeParse` when `input_schema` is set; `jsonSchema`-only tools forward `call.input_args` straight to `run`. The subagent dispatcher (`glove_invoke_subagent`) explicitly forwards `signal` into the child's `processRequest` so a parent-side abort propagates into the child's `Agent.ask` loop.

`getToolJsonSchema(tool)` — adapter helper that returns whichever schema the tool provided as JSON Schema.

### Glove.fold — legal post-build

```ts
class Glove implements IGloveBuilder, IGloveRunnable {
  fold<I>(args: GloveFoldArgs<I>): this;   // legal at any time, including after build()
  // ...
}

interface IGloveRunnable {
  processRequest(request: string | ContentPart[], signal?: AbortSignal, options?: { from?: "person" | "host" }): Promise<ModelPromptResult | Message>;
  setModel(model: ModelSource): void;    // ModelAdapter | (() => ModelAdapter)
  setSystemPrompt(prompt: string): void;
  getSystemPrompt(): string;
  /** Swap the display manager for this Glove. Useful for subagents that want to share the parent's display stack mid-run. */
  setDisplayManager(displayManager: DisplayManagerAdapter): void;
  addSubscriber(subscriber: SubscriberAdapter): void;
  removeSubscriber(subscriber: SubscriberAdapter): void;
  /** Transient live state appended at the model-input tail; returns an unregister function. */
  addContextProvider(provider: RuntimeContextProvider): () => void;
  getRuntimeContext(signal?: AbortSignal): Promise<Message[]>;
  /** Work before every turn (goals, forms register here). processRequest runs preparers first; a throw stops the turn. */
  addTurnPreparer(preparer: (signal?: AbortSignal) => void | Promise<void>): () => void;
  /** Run the turn preparers. For runtimes that don't call processRequest. */
  prepareTurn(signal?: AbortSignal): Promise<void>;
  /** Deliver an event to the subscribers added with addSubscriber. For runtimes that run the agent outside processRequest. */
  notifySubscribers: NotifySubscribersFunction;
  /** Hold the turn queue for a runtime that drives the agent itself; events queue for the holder instead of waking the model. */
  holdTurns(options?: { signal?: AbortSignal; onEvent?: (event: AgentEvent) => void }): Promise<TurnHold>;
  fold<I>(args: GloveFoldArgs<I>): IGloveRunnable;
  defineHook(name: string, handler: HookHandler): IGloveRunnable;
  defineSkill(args: DefineSkillArgs): IGloveRunnable;
  defineSubAgent(args: DefineSubAgentArgs): IGloveRunnable;
  /** Re-bind to a new store post-construction. Equivalent to .build(store). */
  rebuild(store?: StoreAdapter): IGloveRunnable;
  readonly displayManager: DisplayManagerAdapter;
  readonly model: ModelAdapter;          // the adapter a request would go to now (a model function's current answer)
  readonly serverMode: boolean;
}
```

The `built` throw was removed. Tools that need to register more tools at runtime (e.g. the `discovermcp` subagent's `activate`) read `glove` from `do(input, display, glove, signal?)` and call `glove.fold(...)`.

### Tool result summaries

Per-tool compression of older tool results. Off by default — opt in by passing `enableToolResultSummary: true` to `new Glove({...})` and supplying `generateToolSummary` on the tools you want to shrink. The fields involved:

```ts
interface ToolResultData {
  status: "success" | "error" | "aborted";
  data: unknown;                 // sent to the model
  message?: string;
  renderData?: unknown;          // client-only, stripped by model adapters
  summary?: string;              // populated by the Executor from generateSummary(args)
  generateSummaryArgs?: unknown; // opaque payload the tool's do() hands to its summary handler
}

interface GloveFoldArgs<I> {
  // ...all existing fields...
  generateToolSummary?: (summaryArgs?: unknown) => Promise<string>;
}

interface Tool<I> {
  // ...all existing fields...
  generateSummary?: (args: unknown) => Promise<string>;
}
```

Flow:

1. The tool's `do()` returns a `ToolResultData` with `generateSummaryArgs` set to whatever its summary handler needs.
2. After `do()` resolves, `Executor` checks `tool.generateSummary && result.generateSummaryArgs` — if both, it awaits `tool.generateSummary(result.generateSummaryArgs)` and assigns the returned string to `result.summary`. Both `data` and `summary` are stored on the result.
3. On every call to `PromptMachine.run`, when the `Glove` was constructed with `enableToolResultSummary: true`, the messages array is passed through `summarizeOlderToolResults` before being sent to the model. That method finds the index of the latest non-tool user message (i.e. a `Message` with `sender: "user"` and no `tool_results`). For every message with `tool_results` at or before that index, it returns a shallow copy where each result's `data` is replaced with its `summary` (when `summary` is a non-empty string). Tool results from the current turn are untouched.

Concrete example — a `read_file` tool:

```ts
const readFile: GloveFoldArgs<{ path: string; from?: number; to?: number }> = {
  name: "read_file",
  description: "Read a slice of a file.",
  inputSchema: z.object({ path: z.string(), from: z.number().optional(), to: z.number().optional() }),
  async do(input) {
    const slice = await fs.readFile(input.path, "utf8");
    return {
      status: "success",
      data: slice,
      generateSummaryArgs: { path: input.path, from: input.from, to: input.to, lineCount: slice.split("\n").length },
    };
  },
  async generateToolSummary(args) {
    const { path, from, to, lineCount } = args as { path: string; from?: number; to?: number; lineCount: number };
    const range = from != null || to != null ? ` lines ${from ?? 1}-${to ?? "EOF"}` : "";
    return `Read ${path}${range} (${lineCount} lines).`;
  },
};
```

Older `read_file` results in context arrive at the model as `"Read src/lib/auth.ts lines 40-120 (81 lines)."` while the current turn keeps the full slice.

Behavioural details:

- Off by default — set `enableToolResultSummary: true` on `GloveConfig` to enable.
- Tools that omit `generateToolSummary`, or omit `generateSummaryArgs` on a particular call, leave `summary` unset. The pruner only substitutes when `summary` is truthy, so partially-instrumented tool catalogues still work.
- The store keeps full `data` and `summary` on every result — only the messages handed to the model adapter are rewritten. Transcript renderers, history snapshots, and analytics all see the full record.
- Carried through `Glove.rebuild(store?)` — the new `PromptMachine` is constructed with the same `enableToolResultSummary` flag.
- Composes with compaction: tool summaries shrink the per-turn payload going to the model, delaying the point at which the Observer needs to compact. Compaction still fires when the instrumented context eventually grows past `CONTEXT_COMPACTION_LIMIT`.

`PromptMachine` constructor signature picks up an optional fourth arg: `new PromptMachine(model, ctx, systemPrompt, enableToolResultSummary?: boolean)`. Default is `false`.

### GloveConfig — serverMode

```ts
interface GloveConfig {
  store: StoreAdapter;
  model: ModelSource;                    // ModelAdapter | (() => ModelAdapter)
  displayManager: DisplayManagerAdapter;
  systemPrompt: string;
  serverMode?: boolean;                  // new — canonical "I am headless" flag
  maxRetries?: number;
  modelRetries?: number | ModelRetryOptions;
  maxContinuations?: number;
  maxConsecutiveErrors?: number;         // accepted, never read
  compaction_config: CompactionConfigSource; // CompactionConfig | (() => CompactionConfig)
  enableToolResultSummary?: boolean;     // opt-in older-tool-result compression. See "Tool result summaries".
}
```

Drives default permission-gating on bridged MCP tools (always-off in serverMode) and default discovery ambiguity policy (`auto-pick-best` in serverMode, `interactive` otherwise). Treat as the canonical headless flag for any future server-vs-UI behavioral splits.

---

## glove-memory

Storage-agnostic memory layer. Five sibling subsystems (entity / episodic / resources / context / forms) with reader / curator tool surfaces and BYO storage adapters. Reference `InMemory*` adapters for dev/test. Draft v0.1 — companion storage backends (`glove-memory-sqlite`, `glove-memory-postgres`) not yet released.

### Subpath exports

| Import | Contents |
|--------|----------|
| `glove-memory` | Barrel — re-exports core / entity / episodic / resources / context / forms plus tool helpers and in-memory adapters |
| `glove-memory/core` | Shared types — `Provenance`, `Link`, `EmbeddingAdapter`, `MemorySchema`, errors |
| `glove-memory/entity` | `EntityMemoryAdapter`, `MemoryNode`, `MemoryEdge`, query DSL |
| `glove-memory/episodic` | `EpisodicMemoryAdapter`, `Episode`, semantic-search opts |
| `glove-memory/resources` | `ResourceFsAdapter`, `ResourceFile`, POSIX path helpers |
| `glove-memory/context` | `ContextAdapter`, `ContextEntry`, default markdown rendering |
| `glove-memory/forms` | `defineForm`, `FormAdapter`, `FormRegistry`, `FormRunner`, compiler / evaluator / projection |
| `glove-memory/tools` | Auto-registered read/write tool factories and `useMemory*` / `useEpisodic*` / `useResources*` / `useContext` / `useFormRunner` helpers |
| `glove-memory/in-memory` | Reference in-process adapters |

### MemorySchema

Shared ontology object passed to every adapter. Schema lives in code only — package does not persist or migrate it.

```ts
import { MemorySchema } from "glove-memory/core";

class MemorySchema {
  defineNodeClass<P>(def: NodeClassDef<P>): this;
  defineRelationship<P>(def: RelationshipDef<P>): this;
  defineEpisodeKind<P>(def: EpisodeKindDef<P>): this;
  defineResourceRoot(def: ResourceRootDef): this;

  // Lookups
  getNodeClass(name: string): NodeClassDef<any> | undefined;
  requireNodeClass(name: string): NodeClassDef<any>;
  getRelationship(type: string): RelationshipDef<any> | undefined;
  requireRelationship(type: string): RelationshipDef<any>;
  getEpisodeKind(name: string): EpisodeKindDef<any> | undefined;
  getResourceRoot(path: string): ResourceRootDef | undefined;

  // Listings (used by tool descriptions)
  listNodeClasses(): NodeClassDef<any>[];
  listRelationships(): RelationshipDef<any>[];
  listEpisodeKinds(): EpisodeKindDef<any>[];
  listResourceRoots(): ResourceRootDef[];
}

interface NodeClassDef<P = unknown> {
  name: string;
  schema: z.ZodType<P>;
  /** Multi-set: any matching set folds the write into the same node. */
  identityKeys?: Array<Array<keyof P & string>>;
  /** Indexed for fuzzy / contains search. */
  searchableProperties?: Array<keyof P & string>;
}

interface RelationshipDef<P = unknown> {
  type: string;
  from: string;                     // node class name
  to: string;                       // node class name
  propertiesSchema?: z.ZodType<P>;
  /** When true, multiple edges of this type can exist between the same pair. Default false. */
  multi?: boolean;
}

interface EpisodeKindDef<P = unknown> {
  name: string;
  description?: string;
  propertiesSchema?: z.ZodType<P>;
}

interface ResourceRootDef {
  path: string;                     // absolute POSIX path
  description?: string;
  /** Default true. False skips embedding lifecycle for files under this root. */
  semanticSearch?: boolean;
}
```

### Provenance + Link

```ts
import type { Provenance, Link } from "glove-memory/core";
import { ProvenanceSchema, LinkSchema } from "glove-memory/core";

interface Provenance {
  source: string;     // "conversation:<id>/turn:<n>", "manual", "import:<kind>:<id>"
  actor: string;      // "curator-run-xyz", "user:don", "system"
  timestamp: string;  // ISO 8601
  note?: string;
}

interface Link {
  kind: "entity" | "episode" | "resource";
  id: string;
  relation?: string;
}
```

Provenance is required on every write and append-only per record. Link targets are not validated by adapters — that's the orchestrator's job.

### EmbeddingAdapter

```ts
interface EmbeddingAdapter {
  /** Adapters must reject `setEmbedding` with mismatched-dimension vectors. */
  dimensions: number;
  /** Returned vectors match input order. */
  embed(texts: string[]): Promise<number[][]>;
}
```

Out-of-band lifecycle: writes mark records `embeddingStatus: "missing" | "stale"` and return immediately; an external loop calls `findEpisodesNeedingEmbedding` / `findFilesNeedingEmbedding` → `embed` → `setEmbedding`.

This lifecycle is a **generic background-indexing seam**, not embedding-specific. A BYO adapter sets `supportsSemanticSearch: true`, implements `searchEpisodes`, and lets a background worker build any index (vectors, SQLite FTS5, Postgres `tsvector`, BM25, Meilisearch, Tantivy) off `findEpisodesNeedingEmbedding` → `setEmbedding` (which commits the index artifact and marks the row `fresh`). `find` / `timeline` read the primary store and stay current; only `searchEpisodes` waits on the worker. See the `glove-memory` README "Custom adapter with a background-built index" for the full contract (honor `opts.filter`, return `{ episode, score, distance }` sorted by score, strip `provenance`, normalize relevance to [0,1] before the recency blend).

### Error hierarchy

All extend `MemoryError extends Error` with a `code: string`.

```ts
class MemoryError extends Error { code: string }
class MemoryNotFoundError extends MemoryError {}              // code: "not_found"

class MemorySchemaError extends MemoryError {}                // codes:
type MemorySchemaErrorCode =
  | "unknown_class" | "unknown_relationship" | "unknown_kind"
  | "unknown_resource_root" | "schema_mismatch";

class MemoryQueryError extends MemoryError { operator?: string }   // codes:
type MemoryQueryErrorCode = "invalid_query" | "operator_not_supported";

class MemoryWriteError extends MemoryError { matchedIds?: string[] }   // codes:
type MemoryWriteErrorCode =
  | "validation_failed" | "provenance_required" | "identity_ambiguous";
// matchedIds set on identity_ambiguous — orchestrator merges those then retries.

class EpisodicMemoryError extends MemoryError {}              // codes:
type EpisodicMemoryErrorCode =
  | "embedding_unavailable" | "semantic_search_unsupported" | "invalid_time_range";

class ResourceFsError extends MemoryError {}                  // codes:
type ResourceFsErrorCode =
  | "path_not_found" | "path_already_exists" | "not_a_directory" | "not_a_file"
  | "directory_not_empty" | "edit_string_not_unique" | "edit_string_not_found"
  | "body_not_editable" | "binary_not_supported" | "semantic_search_unsupported"
  | "invalid_path" | "invalid_range";

class ContextError extends MemoryError {}                     // codes:
type ContextErrorCode =
  | "entry_not_found" | "invalid_section" | "expired" | "render_failed";
```

### EntityMemoryAdapter

```ts
import type { EntityMemoryAdapter } from "glove-memory/entity";

interface EntityMemoryAdapter {
  identifier: string;
  schema: MemorySchema;

  // Nodes
  addNode(className: string, props: unknown, provenance: Provenance): Promise<NodeWriteResult>;
  getNode(id: string): Promise<MemoryNode | null>;
  updateNode(id: string, props: Record<string, unknown>, provenance: Provenance): Promise<void>;
  mergeNodes(keepId: string, mergeId: string, provenance: Provenance): Promise<void>;

  // Edges
  connect(
    fromId: string, toId: string, relType: string,
    props: unknown | undefined, provenance: Provenance,
  ): Promise<EdgeWriteResult>;
  disconnect(edgeId: string, provenance: Provenance): Promise<void>;

  // Query
  findNodes(className: string, where: NodeFilter, opts?: FindNodesOpts): Promise<MemoryNode[]>;
  getNodeWithNeighbours(id: string): Promise<NodeWithNeighbours | null>;
  query(spec: QuerySpec): Promise<QueryResult>;
}

interface FindNodesOpts {
  /** When true, string `eq` filters opportunistically run as fuzzy on `searchableProperties`. */
  fuzzy?: boolean;
  limit?: number;
  offset?: number;
}

interface MemoryNode {
  id: string;
  className: string;
  props: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  provenance: Provenance[];
}

interface MemoryEdge {
  id: string;
  fromId: string;
  toId: string;
  type: string;
  props?: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  provenance: Provenance[];
}

interface NodeWriteResult {
  id: string;
  /** False when the write matched an existing node via identity keys. */
  created: boolean;
  /** Present if dedup folded this write into an existing node. */
  mergedInto?: string;
}

interface EdgeWriteResult {
  id: string;
  /** False when an existing (fromId, toId, type) edge was updated rather than created. */
  created: boolean;
}

interface NodeWithNeighbours {
  node: MemoryNode;
  neighbours: NodeNeighbour[];
}

interface NodeNeighbour {
  edgeId: string;
  edgeType: string;
  direction: "out" | "in";
  nodeId: string;
  className: string;
  edgeProps?: Record<string, unknown>;
}
```

Identity behaviour: `addNode` matches against `identityKeys` deterministically — no fuzzy on the write path. If any identity key set matches an existing node, returns `created: false`. If two distinct existing nodes match different identity sets in the same write, throws `MemoryWriteError("identity_ambiguous", ..., matchedIds)` — the orchestrator merges first then retries.

### Query DSL

```ts
import type { QuerySpec, NodeFilter, FilterOp, ExpandSpec, QueryResult } from "glove-memory/entity";
import { FilterOpSchema, NodeFilterSchema, ExpandSpecSchema, QuerySpecSchema, FILTER_OP_KEYS } from "glove-memory/entity";

type FilterOp =
  | { eq: unknown } | { neq: unknown } | { in: unknown[] } | { not_in: unknown[] }
  | { exists: boolean } | { fuzzy: string } | { contains: string }
  | { starts_with: string } | { ends_with: string }
  | { gt: number | string } | { gte: number | string }
  | { lt: number | string } | { lte: number | string }
  | { between: [unknown, unknown] };

type NodeFilter = { [propertyName: string]: FilterOp | FilterOp[] };

interface ExpandSpec {
  [relationshipType: string]: {
    select?: string[];
    where?: NodeFilter;
    expand?: ExpandSpec;
    limit?: number;
    orderBy?: string;
  };
}

interface QuerySpec {
  from: string;                // root node class
  where?: NodeFilter;
  expand?: ExpandSpec;
  select?: string[];           // root property allowlist
  orderBy?: string;            // "propertyName:asc" | "propertyName:desc"
  limit?: number;
  offset?: number;
}

interface QueryResult { rows: QueryRow[] }
interface QueryRow {
  id: string;
  className: string;
  props: Record<string, unknown>;
  expanded?: Record<string, QueryRow[]>;
}
```

The operator set is closed. Adapters that can't implement an operator throw `MemoryQueryError("operator_not_supported", message, op)` rather than degrading silently.

### EpisodicMemoryAdapter

```ts
import type { EpisodicMemoryAdapter } from "glove-memory/episodic";

interface EpisodicMemoryAdapter {
  identifier: string;
  schema: MemorySchema;
  /** Drives whether `glove_episodic_search` is registered by `useEpisodicReader`. */
  supportsSemanticSearch: boolean;

  recordEpisode(ep: EpisodeInput, provenance: Provenance): Promise<{ id: string }>;
  getEpisode(id: string): Promise<Episode | null>;
  updateEpisode(id: string, patch: EpisodePatch, provenance: Provenance): Promise<void>;
  deleteEpisode(id: string, provenance: Provenance): Promise<void>;

  findEpisodes(spec: EpisodeQuerySpec): Promise<Episode[]>;
  episodesForEntity(entityId: string, opts?: EpisodeListOpts): Promise<Episode[]>;
  episodesBetween(start: string, end: string, opts?: EpisodeListOpts): Promise<Episode[]>;

  /** Bulk participant rewrite — used by orchestrators to reconcile after entity merge. */
  replaceParticipantId(oldId: string, newId: string, provenance: Provenance): Promise<{ updated: number }>;

  // Background-index lifecycle (index type is the adapter's choice — vectors, FTS, BM25, …).
  // `findEpisodesNeedingEmbedding` = the worker's dirty queue; `setEmbedding` = commit artifact + mark fresh.
  findEpisodesNeedingEmbedding(opts?: { limit?: number }): Promise<Array<{ id: string; content: string }>>;
  setEmbedding(id: string, vector: number[]): Promise<void>;

  // Backend-agnostic content search. Only callable/registered when supportsSemanticSearch === true.
  searchEpisodes?(query: string, opts?: SemanticSearchOpts): Promise<EpisodeSearchResult[]>;
}

interface Episode {
  id: string;
  occurredAt: string | { start: string; end: string };
  content: string;
  kind: string;                       // registered episode kind
  participants: Array<{ entityId: string; role?: string }>;
  properties?: Record<string, unknown>;
  embeddingStatus: "missing" | "fresh" | "stale";
  createdAt: string;
  updatedAt: string;
  provenance: Provenance[];
}

type EpisodeInput = Omit<Episode,
  "id" | "createdAt" | "updatedAt" | "provenance" | "embeddingStatus">;

type EpisodePatch = Partial<
  Pick<Episode, "content" | "kind" | "participants" | "properties" | "occurredAt">
>;

interface EpisodeQuerySpec {
  where?: {
    kind?: string | string[];
    participantIds?: string[];        // matches if any participant ID is in the set
    properties?: NodeFilter;          // reuses entity-side closed operator set
  };
  timeRange?: { start?: string; end?: string };
  orderBy?:
    | "occurredAt:asc" | "occurredAt:desc"
    | "createdAt:asc"  | "createdAt:desc";
  limit?: number;
  offset?: number;
}

interface EpisodeListOpts {
  limit?: number;
  offset?: number;
  orderBy?: "occurredAt:asc" | "occurredAt:desc";
  kind?: string | string[];
}

interface SemanticSearchOpts {
  limit?: number;
  filter?: {
    participantIds?: string[];
    kind?: string | string[];
    timeRange?: { start?: string; end?: string };
  };
  /** 0 = pure semantic, 1 = pure recency. Default 0.2. */
  recencyWeight?: number;
}

interface EpisodeSearchResult {
  episode: Episode;
  /** Blended semantic + recency score (higher is better). */
  score: number;
  /** Raw embedding distance, for debugging. */
  distance: number;
}

// helpers
function occurredAtStart(occurredAt: Episode["occurredAt"]): Date;
function occurredAtEnd(occurredAt: Episode["occurredAt"]): Date;
```

In-memory adapter detail: `updateEpisode` flips `embeddingStatus: "stale"` only when `content` changes — kind / participant / property / occurredAt patches don't re-embed. The recency blend uses `recencyScore = exp(-ln(2) * ageMs / halfLifeMs)` with `halfLifeMs = 30 days`.

### ResourceFsAdapter

```ts
import type { ResourceFsAdapter } from "glove-memory/resources";

interface ResourceFsAdapter {
  identifier: string;
  schema: MemorySchema;
  supportsSemanticSearch: boolean;

  // Read
  list(path: string, opts?: { recursive?: boolean; limit?: number }): Promise<DirectoryEntry[]>;
  /** Default range [1, 50]; pass [start, -1] for start-to-EOF. */
  read(path: string, opts?: { range?: [number, number] }): Promise<ResourceFile>;
  stat(path: string): Promise<ResourceStat | null>;
  exists(path: string): Promise<boolean>;

  // Search
  grep(spec: GrepSpec): Promise<GrepMatch[]>;
  glob(pattern: string, opts?: { path?: string; limit?: number }): Promise<string[]>;
  searchSemantic?(query: string, opts?: ResourceSemanticSearchOpts): Promise<SemanticMatch[]>;

  // Write
  write(path: string, body: ResourceBody, metadata: ResourceMetadata, provenance: Provenance): Promise<void>;
  /** Throws if `oldStr` matches zero or more than once. */
  edit(path: string, oldStr: string, newStr: string, provenance: Provenance): Promise<void>;
  mkdir(path: string, provenance: Provenance): Promise<void>;
  move(fromPath: string, toPath: string, provenance: Provenance): Promise<void>;
  remove(path: string, recursive: boolean, provenance: Provenance): Promise<void>;
  setMetadata(path: string, patch: Partial<ResourceMetadata>, provenance: Provenance): Promise<void>;

  // Reverse linking + bulk rewrite
  linksFor(targetKind: "entity" | "episode" | "resource", targetId: string): Promise<string[]>;
  replaceLinkTarget(
    fromKind: "entity" | "episode" | "resource",
    fromId: string, toId: string, provenance: Provenance,
  ): Promise<{ updated: number }>;

  // Embedding lifecycle (only when supportsSemanticSearch === true)
  findFilesNeedingEmbedding?(opts?: { limit?: number }): Promise<Array<{ path: string; content: string }>>;
  setEmbedding?(path: string, vector: number[]): Promise<void>;
}

type ResourceBody =
  | { type: "text"; text: string }
  | { type: "markdown"; text: string }
  | { type: "url"; url: string; cachedText?: string };

interface ResourceMetadata {
  summary?: string;
  tags: string[];
  links: Link[];
  [key: string]: unknown;             // free-form consumer fields
}

interface ResourceFile {
  path: string;
  body: ResourceBody;
  metadata: ResourceMetadata;
  embeddingStatus: "missing" | "fresh" | "stale";
  createdAt: string;
  updatedAt: string;
  provenance: Provenance[];
}

interface DirectoryEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
  // file-only
  contentType?: "text" | "markdown" | "url";
  size?: number;
  summary?: string;
  tags?: string[];
  updatedAt?: string;
}

interface ResourceStat {
  path: string;
  kind: "file" | "directory";
  size?: number;
  contentType?: "text" | "markdown" | "url";
  metadata?: ResourceMetadata;
  createdAt: string;
  updatedAt: string;
}

interface GrepSpec {
  query: string;
  regex?: boolean;                    // default false (literal substring)
  caseSensitive?: boolean;            // default false
  path?: string;                      // restrict to subtree, default "/"
  contentTypes?: Array<"text" | "markdown" | "url">;
  contextLines?: number;              // default 2
  limit?: number;
}

interface GrepMatch {
  path: string;
  line: number;
  text: string;
  context?: { before: string[]; after: string[] };
}

interface SemanticMatch {
  path: string;
  summary?: string;
  score: number;
  distance: number;
}

interface ResourceSemanticSearchOpts {
  limit?: number;
  path?: string;                      // restrict to subtree
  contentTypes?: Array<"text" | "markdown" | "url">;
  /** 0 = pure semantic, 1 = pure recency. Default 0 (no recency bias for resources). */
  recencyWeight?: number;
}

// path helpers
function normalisePath(input: string): string;
function parentDir(path: string): string;
function basename(path: string): string;
function isWithin(parent: string, child: string): boolean;
function matchGlob(pattern: string, path: string): boolean;

// content helpers
function searchableText(body: ResourceBody): string | null;
function bodySize(body: ResourceBody): number | undefined;
```

Both curator and user can write directly via this adapter — provenance disambiguates them.

### ContextAdapter

```ts
import type { ContextAdapter } from "glove-memory/context";

interface ContextAdapter {
  identifier: string;
  schema: MemorySchema;

  // Read
  list(section?: string): Promise<ContextEntry[]>;
  get(id: string): Promise<ContextEntry | null>;
  /** Markdown block to append as transient runtime context. Pinned entries by default; expired entries silently filtered. */
  render(opts?: ContextRenderOpts): Promise<string>;

  // Write
  set(entry: ContextEntryInput, provenance: Provenance): Promise<{ id: string }>;
  update(id: string, patch: ContextEntryPatch, provenance: Provenance): Promise<void>;
  unset(id: string, provenance: Provenance): Promise<void>;
  /** Bulk replace all entries in a section — common "user updated their preferences pane" flow. */
  setSection(
    section: string,
    entries: Array<Omit<ContextEntryInput, "section">>,
    provenance: Provenance,
  ): Promise<void>;
  unsetSection(section: string, provenance: Provenance): Promise<void>;
}

interface ContextEntry {
  id: string;
  section: string;          // free-form: "identity", "preferences", "glossary", "current_task", ...
  title?: string;
  content: string;          // markdown body
  pinned: boolean;          // true = always injected at turn start; false = read on demand
  expiresAt?: string;       // optional ISO 8601; expired entries filtered from render/list
  links?: Link[];
  createdAt: string;
  updatedAt: string;
  provenance: Provenance[];
}

type ContextEntryInput = Omit<ContextEntry, "id" | "createdAt" | "updatedAt" | "provenance">;
type ContextEntryPatch = Partial<Omit<ContextEntry, "id" | "createdAt" | "updatedAt" | "provenance">>;

interface ContextRenderOpts {
  /** Default false. */
  includeUnpinned?: boolean;
  /** Default: all sections. */
  sections?: string[];
}

// Zod schemas
const ContextEntryInputSchema: z.ZodType<ContextEntryInput>;
const ContextEntryPatchSchema: z.ZodType<ContextEntryPatch>;
```

### FormAdapter

```ts
interface FormAdapter {
  identifier: string;
  schema: MemorySchema;

  createInstance(input: FormInstanceInput, provenance: Provenance): Promise<FormInstance>;
  getInstance(id: string): Promise<FormInstance | null>;
  findInstances(q: {
    subject?: string; defId?: string; status?: FormInstanceStatus; limit?: number;
  }): Promise<FormInstance[]>;

  /** Atomic + compare-and-set. Throws FormConflictError on a stale ifVersion. */
  commitInstance(
    id: string,
    commit: FormInstanceCommit,
    opts: { ifVersion: number },
    provenance: Provenance,
  ): Promise<FormInstance>;

  /** Deliberately outside the CAS envelope — at-least-once bookkeeping. */
  recordDispatch(
    id: string, idempotencyKey: string, state: DispatchState, provenance: Provenance,
  ): Promise<void>;

  resolveCheckpoint(
    id: string,
    checkpointId: string,
    outcome: { ok: boolean; values?: Record<string, unknown>; error?: string },
    provenance: Provenance,
  ): Promise<FormInstance>;
}
```

Four invariants an implementation must hold: `entries` appends rather than replaces; `version` is compare-and-set; a commit is all-or-nothing; reads hand back snapshots. Everything else — storage engine, indexing, retention, how atomicity is achieved — is the implementer's choice.

### Form storage types

```ts
interface FormInstance {
  id: string;
  defId: string;
  defVersion: number;              // pinned at start; drift → stale or migrate
  subject: string;                 // conversation / user / matter id
  status: "active" | "awaiting" | "complete" | "abandoned" | "stale";
  entries: Record<string, FieldHistory>;
  revisionSeq: number;             // monotonic source of FormEntry.seq
  occurrences: Record<string, number>;   // rising-edge counters per hook id
  dispatches: Record<string, DispatchState>;
  blockedOn?: string;
  openStepOverride?: string;       // where a { jump } effect lands
  closedReason?: string;
  version: number;                 // optimistic concurrency
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

/** Append-only log per field; the cursor is the only thing that moves. */
interface FieldHistory {
  revisions: FormEntry[];          // oldest first
  cursor: number;                  // index in force; -1 = none
}

interface FormEntry {
  value: unknown;                  // as supplied; parsed on read
  at: string;
  provenance: Provenance;
  error?: string;                  // set when it last failed its schema
  retracted?: boolean;             // this revision withdraws rather than supplies
  seq: number;                     // instance-wide order
}

interface FormEntryCommit {
  append?: FormEntry[];            // goes on the end of the existing log
  cursor?: number;                 // absolute; clamped to [-1, len-1]
}
```

### Form effects and hooks

```ts
type FormEffect<V> =
  | { patch: Partial<V> }          // derived values; commits like any other write
  | { fail: string }               // blocking checkpoint rejects; surfaced to the agent
  | { jump: string }               // open a step — forward, or back to a finished one
  | { complete: true }
  | { terminate: string };         // stop collecting; closedReason = the string

/** One effect, several, or none. Several is what a routing trigger needs. */
type FormExecutorResult<V> = FormEffect<V> | FormEffect<V>[] | void;

type FormExecutor<V> = (ctx: FormExecutorContext<V>) => Promise<FormExecutorResult<V>>;

interface FormExecutorContext<V> {
  values: V;                       // live + valid only; never held
  state: FormState;                // stepComplete / checkpointFired / complete
  instance: FormInstance;
  hookId: string;                  // field:email | step:identity | checkpoint:cp | form
  idempotencyKey: string;          // `${instanceId}:${hookId}:${occurrence}`
  memory: FormMemoryBridge;        // upsertNode / connect / recordEpisode / writeResource / setContext
  display?: DisplayManagerAdapter;
  signal?: AbortSignal;
}
```

Order within one commit: `field.onFill` → `field.onSkip` → `step.onComplete` → `checkpoint.run` → `form.onComplete`. Rising edges only; with `onComplete(run, { rerunOnChange: true })` the last one also runs when an answer changes while the form stays complete.

`{ jump }` at a step that already completed is a **revisit** — the step reopens, its answers stay `filled` but come back `ask: true`, `FormView.revisiting` is set, and tier 0 renders `back at step N/M "Title" — go through it again`. The override is stored as `FormInstance.openStepOverride` and released by the next write into that step. A jump naming an unknown step is ignored.

### Form projection (what the agent reads)

```ts
interface FormFieldView {
  id: string;
  label: string;
  description?: string;            // `ask` + `hint` from the def
  type: string;                    // derived from the zod schema
  required: boolean;               // derived: schema rejects undefined
  status: "empty" | "filled" | "invalid" | "held";
  value?: unknown;                 // present when filled or held
  error?: string;                  // present when invalid
  ask: boolean;                    // steer toward this now
}
```

### FormRunner

```ts
class FormRunner {
  constructor(adapter: FormAdapter, options: {
    registry: FormRegistry;
    subject: string | (() => string);
    memory?: { entity?; episodic?; resources?; context? };
    display?: DisplayManagerAdapter;
    actor?: string; source?: string;
  });

  list(): FormListing[];                       // no module load
  tier0(subject?): Promise<string>;            // the standing prompt line
  activeInstance(subject?): Promise<FormInstance | null>;

  start(defId, opts?: { seed?, subject?, ... }): Promise<FormFillResult>;
  fill(values: Record<string, unknown>, opts?): Promise<FormFillResult>;
  revise(field, value, opts?: { reason? }): Promise<FormFillResult>;
  retract(field, opts?): Promise<FormFillResult>;
  undo(field?, opts?): Promise<FormFillResult>;
  redo(field?, opts?): Promise<FormFillResult>;
  history(field, opts?): Promise<FormFieldHistoryView>;
  status(opts?): Promise<FormView>;
  inspect(scope: FormViewScope, opts?): Promise<FormView>;
  abandon(reason, opts?): Promise<FormInstance>;
  resolveCheckpoint(checkpointId, outcome, opts?): Promise<FormFillResult>;
  recover(opts?): Promise<Array<FormFailure & { form: string }>>; // finish interrupted hooks; useFormRunner does it before each turn
}
```

### `use*` helpers

The first six take `(glove, adapter)` and return the same `glove` for chaining, using the bare `FoldTarget` signature. `useContext` and `useFormRunner` need the richer `ContextEnableTarget` / `FormEnableTarget` shape because they register live runtime-context providers — and `useFormRunner` returns `{ glove, runner }` rather than the glove alone, so a host can drive the form without going through the model.

```ts
import {
  useMemoryReader, useMemoryCurator,
  useEpisodicReader, useEpisodicCurator,
  useResourcesReader, useResourcesCurator,
  useContext,
  type FoldTarget, type ContextEnableTarget,
} from "glove-memory";

type FoldTarget = {
  fold: <I>(args: GloveFoldArgs<I>) => unknown;
};

interface ContextEnableTarget {
  fold: <I>(args: GloveFoldArgs<I>) => unknown;
  getSystemPrompt(): string;
  setSystemPrompt(prompt: string): void;
  processRequest(
    request: string | ContentPart[],
    signal?: AbortSignal,
  ): Promise<ModelPromptResult | Message>;
}

// Every helper takes an optional `MemoryToolOptions` selecting which tools of
// the surface actually get folded. See "Tool allowlists" below.
interface MemoryToolOptions { tools?: ToolSelection }

function useMemoryReader<G extends FoldTarget>(glove: G, adapter: EntityMemoryAdapter, options?: MemoryToolOptions): G;
function useMemoryCurator<G extends FoldTarget>(glove: G, adapter: EntityMemoryAdapter, options?: MemoryToolOptions): G;
function useEpisodicReader<G extends FoldTarget>(glove: G, adapter: EpisodicMemoryAdapter, options?: MemoryToolOptions): G;
function useEpisodicCurator<G extends FoldTarget>(glove: G, adapter: EpisodicMemoryAdapter, options?: MemoryToolOptions): G;
function useResourcesReader<G extends FoldTarget>(glove: G, adapter: ResourceFsAdapter, options?: MemoryToolOptions): G;
function useResourcesCurator<G extends FoldTarget>(glove: G, adapter: ResourceFsAdapter, options?: MemoryToolOptions): G;
function useContext<G extends ContextEnableTarget>(glove: G, adapter: ContextAdapter, options?: MemoryToolOptions): G;

// Forms — different shape: config bag in, runner out.
function useFormRunner<G extends FormEnableTarget>(
  glove: G,
  adapter: FormAdapter,
  config: {
    registry: FormRegistry;
    subject: string | (() => string);
    memory?: { entity?; episodic?; resources?; context? };
    display?: DisplayManagerAdapter;
    actor?: string;
    source?: string;
    injectStatus?: boolean;   // false to drive tier 0 yourself
    tools?: ToolSelection;    // narrow the folded surface
  },
): { glove: G; runner: FormRunner };

function useFormReader<G extends FoldTarget>(
  glove: G,
  adapter: FormAdapter,
  options?: { registry?: FormRegistry; subject?: string | (() => string); tools?: ToolSelection },
): G;
```

### Layered memory — `layer*`

Several adapters per subsystem presented to the agent as one. Exported from `glove-memory` and `glove-memory/layered`.

```ts
import {
  layerEntity, layerEpisodic, layerResources, layerContext,
  type MemoryLayer, type LayerAccess, type ResourceLayer,
} from "glove-memory";
import { MemoryLayerError } from "glove-memory/core";

type LayerAccess = "read" | "write";

interface MemoryLayer<A> {
  name: string;      // appears in refusal messages
  adapter: A;
  access: LayerAccess;
}

interface ResourceLayer extends MemoryLayer<ResourceFsAdapter> {
  paths?: string[];  // prefixes this stratum serves; default ["/"]. NOT translated.
}

function layerEntity(layers: Array<MemoryLayer<EntityMemoryAdapter>>): LayeredEntityAdapter;
function layerEpisodic(layers: Array<MemoryLayer<EpisodicMemoryAdapter>>): LayeredEpisodicAdapter;
function layerResources(layers: ResourceLayer[]): LayeredResourceFsAdapter;
function layerContext(layers: Array<MemoryLayer<ContextAdapter>>): LayeredContextAdapter;

// Each returned adapter satisfies its ordinary contract, plus:
//   readonly layers: <the stack>
//   layerOf(idOrPath): Promise<string | null>   // which stratum owns it
```

Invariants across all four: exactly one `access: "write"` stratum (zero or two throws `MemoryLayerError("layer_config")` at construction, as does a duplicate layer name); reads merge in layer order with earlier layers winning a collision; writes route to the stratum owning the target and are refused with `MemoryLayerError("layer_read_only")` naming it; `limit`/`offset` apply to the merged result (layers are queried with `limit + offset` and no offset); `setEmbedding` is permitted against read-only strata.

Per-subsystem specifics:

- **`layerResources`** — `paths` scopes a stratum; order is precedence, so disjoint prefixes give a mounted arrangement and overlapping ones give a union with private-first shadowing. Paths are not translated (the shared store must be authored under its prefix, or its stored `metadata.links` targets would be invalidated). Results are filtered to what each stratum claims; directories on the way down to a claimed prefix stay listable. Writes route to whoever already holds the path, falling back to the prefix owner. Cross-stratum `move` → `MemoryLayerError("cross_layer_unsupported")`. Recursive `remove` reaching a read-only stratum → refused. `replaceLinkTarget` targets the writable stratum only. A `list` whose every candidate stratum throws rethrows the first error; otherwise per-layer failures are tolerated.
- **`layerEntity`** — `addNode` resolves the class's `identityKeys` against the read-only strata first and returns the shared node's id with `created: false` (so the shared graph doesn't fork per agent; the returned id may then be immutable). `connect` across strata → `MemoryLayerError("cross_layer_unsupported")`, because `EntityMemoryAdapter.connect` validates both endpoints inside one adapter. `disconnect` routes to the writable stratum and translates a not-found into an error naming the read-only possibility (the contract has no `getEdge`). `getNodeWithNeighbours` reads from the owning stratum only — complete, since edges never cross.
- **`layerEpisodic`** — merges and re-sorts on the requested key across strata. `supportsSemanticSearch` is true when any stratum supports it; `searchEpisodes` queries only those, and the merged ranking is a best-effort interleave (scores from independently-built indexes aren't comparable). `replaceParticipantId` targets the writable stratum only.
- **`layerContext`** — `render` concatenates each stratum's block shared-first. `setSection` / `unsetSection` affect the writable stratum only, so shared entries in the same section survive.

### Tool allowlists — `ToolSelection`

Narrows which tools of a surface get folded. Names resolve in full (`"glove_resources_remove"`) or short (`"remove"` — matches any tool whose name ends with `_remove`). `allow` narrows first, then `deny` subtracts.

```ts
import { selectTools, type ToolSelection, type MemoryToolOptions } from "glove-memory";

interface ToolSelection {
  allow?: string[];
  deny?: string[];
}

function selectTools<T extends { name: string }>(tools: T[], selection?: ToolSelection): T[];

useResourcesCurator(glove, resources, { tools: { deny: ["remove", "move"] } });
useMemoryCurator(glove, entity, { tools: { deny: ["merge_nodes"] } });
useContext(glove, context, { tools: { allow: ["get"] } });
```

A selector matching nothing throws `MemoryToolSelectionError` (`code: "unknown_tool"`, carries `unknown` / `available`) — a typo in a `deny` entry would otherwise silently leave the tool registered. This is a prompt-surface control only: the adapter stays fully capable. For a boundary that holds regardless of which tools are folded, use `withResourceAccess`.

### Path-scoped access — `withResourceAccess`

```ts
import {
  withResourceAccess, ResourceAccessControl, getResourceAccessControl,
  type ResourceAccessPolicy, type ResourceAccessRule, type ResourceAccessMode,
} from "glove-memory";
import { ResourceAccessError } from "glove-memory/core";

type ResourceAccessMode = "none" | "read" | "write";

interface ResourceAccessRule {
  path: string;                  // absolute prefix ("/research") or glob ("/**/*.locked.md")
  access: ResourceAccessMode;
  note?: string;                 // surfaced in tool descriptions
}

interface ResourceAccessPolicy {
  default?: ResourceAccessMode;  // default "write"
  rules?: ResourceAccessRule[];  // last match wins (.gitignore cascade)
  describe?: boolean;            // append the policy to tool descriptions; default true
}

function withResourceAccess(
  adapter: ResourceFsAdapter,
  policy: ResourceAccessPolicy | ResourceAccessControl,
): ResourceFsAdapter & { readonly accessControl: ResourceAccessControl };

function getResourceAccessControl(adapter: ResourceFsAdapter): ResourceAccessControl | undefined;

class ResourceAccessControl {
  readonly defaultAccess: ResourceAccessMode;
  readonly describe: boolean;
  get unrestricted(): boolean;
  modeFor(path: string): ResourceAccessMode;
  canRead(path: string): boolean;
  canWrite(path: string): boolean;
  canTraverse(path: string): boolean;      // listable on the way to a grant
  subtreeWritable(path: string): boolean;  // the bar for recursive remove / directory move
  assertRead(path: string): void;
  assertWrite(path: string): void;
  render(): string;                        // plain-language summary; "" when unrestricted
}
```

Behaviour: `"read"` refuses every mutation with `ResourceAccessError` (`ResourceFsError` subclass, `code: "access_denied"`, carries `path` / `required` / `granted`). `"none"` refuses reads and is filtered out of `ls` / `grep` / `glob` / `searchSemantic` / `linksFor` results; `exists` returns `false` rather than throwing. A recursive `remove` or a directory `move` is refused when any protected path intersects the subtree. `replaceLinkTarget` is refused under any restrictive policy (run reconciliation unwrapped). `findFilesNeedingEmbedding` / `setEmbedding` pass through unfiltered — the embedding loop is the host's, not the agent's. Wrappers compose: wrapping a wrapped adapter narrows further.

`useContext` registers `adapter.render()` through `addContextProvider`. By default Glove appends its output as a transient user-role message after persisted history before each model iteration, including after tools. Multiple providers compose in registration order. The system prompt and saved history remain unchanged. `useContext(glove, adapter, { delivery: "request" | "history", key? })` freezes it per request or saves it to history on change (default key `glove.context`; give each history-delivered mount its own).

`useFormRunner` registers `runner.tier0()` through the same provider API (`delivery` option, key `glove.forms`). Completed forms render nothing. Both require glove-core >=4.0.0 (`delivery` needs >=4.4); runnable proxies must forward `addContextProvider` and its options. External runtimes can resolve snapshots with `getRuntimeContext(signal?, delivery?)`; subscribers receive `runtime_context` events.

**Delivery** (`addContextProvider(provider, { delivery, key })`):

| `delivery` | Read | Placed | Saved |
|---|---|---|---|
| `"iteration"` (default) | before every model call, tool steps included | input tail, transient | never |
| `"request"` | once per request | just before the request's message, transient; identical on every tool step | never |
| `"history"` | once per request | before the request's message | when the value differs from the one it saved last, wrapped `<context key="…">`; a `status="cleared"` marker once when it goes empty; again after compaction hides it. Text only |

Anthropic and Bedrock place conversation cache breakpoints on the last saved block (never on transient context) plus one before request-frozen context; OpenAI-compatible adapters skip the latest-turn breakpoint when that turn is transient.

### Lower-level tool factories

For consumers who want to build their own tool surface composition. Each factory returns one `GloveFoldArgs<T>`; the `useXxxReader` / `useXxxCurator` helpers just call all of these in turn and `fold` them.

```ts
// Entity
function buildFindNodesTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildGetNodeTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildQueryTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildAddNodeTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildUpdateNodeTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildConnectTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildDisconnectTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildMergeNodesTool(adapter: EntityMemoryAdapter): GloveFoldArgs<...>;
function buildEntityReaderTools(adapter: EntityMemoryAdapter): GloveFoldArgs<any>[];
function buildEntityCuratorTools(adapter: EntityMemoryAdapter): GloveFoldArgs<any>[];
function renderEntitySchemaSection(schema: MemorySchema): string;

// Episodic
function buildEpisodicFindTool(adapter: EpisodicMemoryAdapter): GloveFoldArgs<...>;
function buildEpisodicTimelineTool(adapter: EpisodicMemoryAdapter): GloveFoldArgs<...>;
function buildEpisodicSearchTool(adapter: EpisodicMemoryAdapter): GloveFoldArgs<...>;     // skipped when !supportsSemanticSearch
function buildEpisodicRecordTool(adapter: EpisodicMemoryAdapter): GloveFoldArgs<...>;
function buildEpisodicUpdateTool(adapter: EpisodicMemoryAdapter): GloveFoldArgs<...>;
function buildEpisodicDeleteTool(adapter: EpisodicMemoryAdapter): GloveFoldArgs<...>;
function buildEpisodicReaderTools(adapter: EpisodicMemoryAdapter): GloveFoldArgs<any>[];
function buildEpisodicCuratorTools(adapter: EpisodicMemoryAdapter): GloveFoldArgs<any>[];
function renderEpisodeKindsSection(schema: MemorySchema): string;

// Resources
function buildResourcesLsTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesReadTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesStatTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesGrepTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesGlobTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesSearchTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;        // skipped when !supportsSemanticSearch
function buildResourcesLinksForTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesWriteTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesEditTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesMkdirTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesMoveTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesRemoveTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesSetMetadataTool(adapter: ResourceFsAdapter): GloveFoldArgs<...>;
function buildResourcesReaderTools(adapter: ResourceFsAdapter): GloveFoldArgs<any>[];
function buildResourcesCuratorTools(adapter: ResourceFsAdapter): GloveFoldArgs<any>[];
function renderResourceRootsSection(schema: MemorySchema): string;

// Context
function buildContextGetTool(adapter: ContextAdapter): GloveFoldArgs<...>;
function buildContextSetTool(adapter: ContextAdapter): GloveFoldArgs<...>;
function buildContextUpdateTool(adapter: ContextAdapter): GloveFoldArgs<...>;
function buildContextUnsetTool(adapter: ContextAdapter): GloveFoldArgs<...>;
function buildContextTools(adapter: ContextAdapter): GloveFoldArgs<any>[];
```

### Reference in-memory adapter constructors

```ts
import {
  InMemoryEntityAdapter,
  InMemoryEpisodicAdapter,
  InMemoryResourcesAdapter,
  InMemoryContextAdapter,
} from "glove-memory";

new InMemoryEntityAdapter({
  schema: MemorySchema;
  identifier?: string;          // default: `in-memory-entity-${Date.now()}`
});

new InMemoryEpisodicAdapter({
  schema: MemorySchema;
  identifier?: string;
  /** When provided, supportsSemanticSearch becomes true and naive cosine similarity is used. */
  embedder?: EmbeddingAdapter;
  /** No embedder? Set true for in-process fuzzy/lexical content search (exact-phrase + substring + bigram-Dice typo tolerance). supportsSemanticSearch becomes true; no external service or vectors. Ignored when `embedder` is set. */
  fuzzySearch?: boolean;
});

new InMemoryResourcesAdapter({
  schema: MemorySchema;
  identifier?: string;
  embedder?: EmbeddingAdapter;
});

new InMemoryContextAdapter({
  schema: MemorySchema;
  identifier?: string;
});
```

Process-local — data is lost on restart. Companion adapters (`glove-memory-sqlite`, `glove-memory-postgres`) ship production-shaped implementations.

---

## glove-mesh

Inter-agent messaging on top of the inbox primitive. Behaviorally additive to `glove-core` (agent loop, executor, store contracts unchanged) with one minimal runtime API addition: a `readonly store: StoreAdapter` accessor on `IGloveRunnable`. `mountMesh` reads `glove.store` through that accessor to write resolved inbox items directly, without going through the model's tool path. Ships from `glove-mesh` (barrel), with subpath exports `glove-mesh/core`, `glove-mesh/tools`, `glove-mesh/in-memory`.

### mountMesh

```ts
import { mountMesh } from "glove-mesh";
import type { MeshMountTarget, MountMeshConfig } from "glove-mesh";

interface MountMeshConfig {
  /** Per-agent adapter. Implements registration, transport, and inbound subscription. */
  adapter: MeshAdapter;
  /** This agent's identity, announced to the network on mount. */
  identity: AgentIdentity;
}

type MeshMountTarget = {
  fold: <I>(args: GloveFoldArgs<I>) => unknown;
  readonly store: StoreAdapter;
};

function mountMesh(
  glove: MeshMountTarget,
  config: MountMeshConfig,
): Promise<void>;
```

`IGloveRunnable` satisfies `MeshMountTarget` (the `store` accessor was added on the runnable for this purpose). Throws `MeshStoreUnsupportedError` if `glove.store` does not implement all four inbox methods.

### MeshAdapter

```ts
interface MeshAdapter {
  identifier: string;

  // Identity / registration
  register(identity: AgentIdentity): Promise<void>;
  unregister(): Promise<void>;
  listAgents(): Promise<AgentIdentity[]>;
  getAgent(id: string): Promise<AgentIdentity | null>;

  // Outbound
  send(message: MeshMessage): Promise<void>;
  broadcast(message: Omit<MeshMessage, "to">): Promise<void>;
  acknowledge(messageId: string, note?: string): Promise<void>;

  // Inbound — framework registers ONE handler per agent
  subscribe(handler: (msg: IncomingMeshMessage) => Promise<void>): () => void;
}
```

### Identity, message, and incoming types

```ts
interface AgentIdentity {
  id: string;
  name: string;
  description: string;
  capabilities?: string[];
  metadata?: Record<string, unknown>;
}

interface MeshMessage {
  id: string;                    // sender-generated
  from: string;                  // sender-claimed; unverified in v1
  to?: string;                   // omitted on broadcast
  in_reply_to?: string;
  content: string;
  created_at: string;            // ISO-8601
  blocking?: boolean;
  metadata?: Record<string, unknown>;
}

interface IncomingMeshMessage extends MeshMessage {
  kind: "direct" | "broadcast" | "ack";
  ack_of?: string;               // when kind === "ack"
  ack_note?: string;
}
```

### The four tools

| Tool | Input schema | Output `data` |
|------|--------------|---------------|
| `glove_mesh_send_message` | `{ to: string, content: string, in_reply_to?: string, blocking?: boolean }` | `{ message_id, to, blocking }` |
| `glove_mesh_broadcast` | `{ content: string, blocking?: boolean }` | `{ message_id, blocking }` |
| `glove_mesh_list_agents` | `{ filter?: { capability?, name_contains? } }` | `{ agents: AgentSummary[], count }` |
| `glove_mesh_acknowledge` | `{ message_id: string, note?: string }` | `{ acknowledged: string }` |

`AgentSummary` is `{ id, name, description, capabilities }`. All tools return `{ status: "success" \| "error", data, message? }`.

### MeshNetwork + InMemoryMeshAdapter

In-process reference implementation under `glove-mesh/in-memory`.

```ts
class MeshNetwork {
  constructor(opts?: { senderTableCapacity?: number }); // default 1024

  registerAgent(id: string, identity: AgentIdentity): void;
  unregisterAgent(id: string): void;
  listAgents(): AgentIdentity[];
  getAgent(id: string): AgentIdentity | null;

  attachHandler(agentId: string, h: Handler): () => void;

  deliverDirect(msg: MeshMessage): Promise<void>;
  deliverBroadcast(msg: MeshMessage): Promise<void>;
  deliverAck(originalSenderId: string, ackOf: string, fromId: string, note?: string): Promise<void>;

  resolveSenderFor(messageId: string): string | null;
}

class InMemoryMeshAdapter implements MeshAdapter {
  constructor(network: MeshNetwork, agentId: string);
}
```

### Inbox tag convention

Mesh-originated inbox items use namespaced tags:

| Tag prefix | Direction | Meaning |
|------------|-----------|---------|
| `mesh:from:<sender>` | inbound | direct message |
| `mesh:broadcast:from:<sender>` | inbound | broadcast |
| `mesh:waiting:<msg_id>` | local | pending blocking item for an outbound send |

### Error classes

```ts
class MeshError extends Error { code: string }
class MeshNotRegisteredError extends MeshError {}
class MeshUnknownAgentError extends MeshError {}
class MeshUnknownMessageError extends MeshError {}
class MeshStoreUnsupportedError extends MeshError {}
```

### Individual tool builders

For consumers who want to fold tools manually without going through `mountMesh`:

```ts
import {
  buildMeshSendTool,
  buildMeshBroadcastTool,
  buildMeshListAgentsTool,
  buildMeshAcknowledgeTool,
} from "glove-mesh";

// Each takes a ToolContext { adapter, identity, store, pending: PendingMap }
// and returns a GloveFoldArgs<I> ready to pass to glove.fold(...).
```

Most consumers should use `mountMesh` instead — it wires the inbound subscriber, the closure-captured pending map, and the identity registration in one call.

---

## glove-continuum-signal

Subprocess-based runtime substrate for agent collaboration across time. Modeled on station-signal; agent-shaped (Glove instances as the unit of execution, persistent stores as the unit of continuity across wakeups). Ships from `glove-continuum-signal` (single entry, no subpaths in v1).

### agent() builder

```ts
import { agent, z } from "glove-continuum-signal";
import type {
  Agent,
  AnyAgent,
  TriggeredAgent,
  ConcurrentAgent,
  AgentBuilder,
  TriggeredAgentBuilder,
  ConcurrentAgentBuilder,
  AgentFactoryContext,
  AgentRuntimeControls,
} from "glove-continuum-signal";

function agent(name: string): AgentBuilder;
```

`AgentBuilder<TInput, TOutput>` setters (all return a fresh clone — immutable builder):

| Method | Purpose |
|--------|---------|
| `.input(zod)` | Zod schema for trigger/notify input. Carries `TInput` forward. |
| `.output(zod)` | Zod schema for processRequest's extracted output. Carries `TOutput` forward. |
| `.timeout(ms)` | Per-run timeout. Parent enforces via SIGTERM for triggered; per-notify for concurrent. Default 5min. |
| `.concurrency(n)` | Per-agent run budget (triggered only — concurrent agents are 1-per-name). |
| `.env({...})` | Extra env vars forwarded to spawned subprocesses. Loader-critical vars (`NODE_OPTIONS`, `LD_PRELOAD`, …) are stripped. |
| `.store(name => StoreAdapter)` | Persistent store factory. Runtime invokes per wakeup; passes the result to the factory via `ctx.store`. |
| `.triggered()` | Forks into `TriggeredAgentBuilder<TInput, TOutput>`. |
| `.concurrent()` | Forks into `ConcurrentAgentBuilder<TInput, TOutput>`. |

`TriggeredAgentBuilder<TInput, TOutput>` adds triggered-only setters:

| Method | Purpose |
|--------|---------|
| `.retries(n)` | Total attempts = n + 1 (matches station-signal). Default no retry. |
| `.every("5m")` | Recurring schedule. Interval grammar: `100ms`, `30s`, `5m`, `1h`, `2d`, `1w`. |
| `.withInput(default)` | Default input for the recurring schedule. |
| `.onComplete((output, input) => …)` | Post-run hook. Errors here emit `onCompleteError` but don't fail the run. |
| `.factory(async ctx => Glove)` | Terminal. Returns `TriggeredAgent<TInput, TOutput>` (branded). |

`ConcurrentAgentBuilder<TInput, TOutput>` mirrors the common setters and exposes `.onComplete(…)` and `.factory(…)`. The built `ConcurrentAgent<TInput, TOutput>` has `.notify(input)` in addition to `.trigger(input)` (both enqueue `kind: "notify"`).

```ts
interface AgentFactoryContext {
  name: string;
  runId: string;                // per-wakeup for triggered; "warmup" for concurrent factory setup
  mode: "triggered" | "concurrent";
  store: StoreAdapter | null;   // built from `.store(factory)` or null
  subscriber: SubscriberAdapter; // IPC-forwarding; bootstrap re-attaches defensively
  controls: AgentRuntimeControls;
}

interface AgentRuntimeControls {
  emit(event: { type: string; data?: Record<string, unknown> }): void;
  signal: AbortSignal;          // fires on graceful stop / restart / terminal fail
}

interface Agent<TInput, TOutput> {
  readonly name: string;
  readonly mode: "triggered" | "concurrent";
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema?: z.ZodType<TOutput>;
  readonly factory: (ctx: AgentFactoryContext) => Promise<IGloveRunnable>;
  // ... + storeFactory, onCompleteHandler, timeout, maxAttempts, maxConcurrency, env, interval?, recurringInput?
  trigger(input: TInput): Promise<string>;
  notify?(input: TInput): Promise<string>;   // ConcurrentAgent only
}

const AGENT_BRAND = Symbol.for("glove-continuum-agent");
function isAgent(value: unknown): value is AnyAgent;
```

### ContinuumRunner

```ts
import { ContinuumRunner } from "glove-continuum-signal";
import type { ContinuumRunnerOptions } from "glove-continuum-signal";

interface ContinuumRunnerOptions {
  agentsDir?: string;
  adapter?: ContinuumAdapter;                                    // default: MemoryAdapter
  pollIntervalMs?: number;                                       // default 1000
  maxAttempts?: number;                                          // fallback for agents w/o their own
  subscribers?: ContinuumSubscriber[];
  maxConcurrent?: number;                                        // triggered-run budget, default 5
  retryBackoffMs?: number;                                       // base for exp. backoff, default 1000
  warmRestartPolicy?: { maxRestarts: number; backoffMs: number }; // default { 5, 1000 }
}

class ContinuumRunner {
  static create(agentsDir: string, options?: Omit<ContinuumRunnerOptions, "agentsDir">): ContinuumRunner;

  start(): Promise<void>;
  stop(options?: { graceful?: boolean; timeoutMs?: number }): Promise<void>;
  notify(name: string, input: unknown): Promise<string>;
  cancel(runId: string): Promise<boolean>;
  waitForRun(runId: string, opts?: { pollMs?: number; timeoutMs?: number; waitForExistence?: boolean }): Promise<Run | null>;
  getRun(id: string): Promise<Run | null>;
  listRuns(agentName: string): Promise<Run[]>;
  listAgents(): Array<{ name: string; mode: AgentMode; filePath: string }>;
  hasAgent(name: string): boolean;
  subscribe(s: ContinuumSubscriber): this;
  registerAgent(a: AnyAgent, filePath: string): this;
  getAdapter(): ContinuumAdapter;
}
```

`start()`: discovers branded agents from `agentsDir` (recursive readdir, `await import`, scan `Object.values` for `isAgent`), pre-warms concurrent ones, installs SIGINT/SIGTERM, enters the tick loop. `stop({ graceful: true })` sends `stop` IPC to warm agents, awaits children, kills any stragglers after `timeoutMs`.

### ContinuumAdapter

```ts
import type { ContinuumAdapter, Run, RunPatch, RunStatus, RunKind } from "glove-continuum-signal";

type RunKind = "trigger" | "recurring" | "notify";
type RunStatus = "pending" | "running" | "completed" | "failed" | "cancelled";

interface Run {
  id: string;
  agentName: string;
  kind: RunKind;
  input: string;           // JSON
  output?: string;         // JSON
  error?: string;
  status: RunStatus;
  attempts: number;
  maxAttempts: number;
  timeout: number;
  interval?: string;
  nextRunAt?: Date;
  lastRunAt?: Date;
  startedAt?: Date;
  completedAt?: Date;
  createdAt: Date;
}

interface ContinuumAdapter {
  addRun(run: Run): Promise<void>;
  removeRun(id: string): Promise<void>;
  getRunsDue(): Promise<Run[]>;
  getRunsRunning(): Promise<Run[]>;
  getRun(id: string): Promise<Run | null>;
  updateRun(id: string, patch: RunPatch): Promise<void>;
  listRuns(agentName: string): Promise<Run[]>;
  hasRunWithStatus(agentName: string, statuses: RunStatus[]): Promise<boolean>;
  purgeRuns(olderThan: Date, statuses: RunStatus[]): Promise<number>;
  generateId(): string;
  ping(): Promise<boolean>;
  close?(): Promise<void>;
}
```

`MemoryAdapter` (default) — in-process Map, ~10% eviction of terminal runs at the 10k cap. Does NOT implement `SerializableAdapter`. Steps are deliberately dropped from the station-signal contract — the Glove turn IS the unit of work, and fine-grained observability lives on the forwarded subscriber event stream.

### ContinuumSubscriber

```ts
import type { ContinuumSubscriber, AgentEventEnvelope } from "glove-continuum-signal";

interface ContinuumSubscriber {
  // Discovery / supervisor lifecycle
  onAgentDiscovered?(e: { agentName: string; mode: AgentMode; filePath: string }): void;
  onAgentSpawned?(e: { agentName: string; mode: AgentMode; pid: number; startedAt: Date }): void;
  onAgentReady?(e: { agentName: string }): void;     // concurrent only
  onAgentTerminated?(e: { agentName: string; reason: string; restartScheduled: boolean }): void;
  onAgentRestarted?(e: { agentName: string; restartCount: number }): void;

  // Per-run lifecycle (covers both kind: "trigger" and kind: "notify" — distinguish via run.kind)
  onRunDispatched?(e: { run: Run }): void;
  onRunStarted?(e: { run: Run }): void;
  onRunCompleted?(e: { run: Run; output?: string }): void;
  onRunFailed?(e: { run: Run; error?: string }): void;
  onRunTimeout?(e: { run: Run }): void;
  onRunRetry?(e: { run: Run; attempt: number; maxAttempts: number }): void;
  onRunCancelled?(e: { run: Run }): void;
  onRunSkipped?(e: { run: Run; reason: string }): void;
  onRunRescheduled?(e: { run: Run; nextRunAt: Date }): void;
  onNotifyDelivered?(e: { run: Run }): void;
  onCompleteError?(e: { run: Run; error: string }): void;
  onLogOutput?(e: { run: Run | null; agentName: string; level: "stdout" | "stderr"; message: string }): void;

  // Forwarded Glove events from any child subprocess
  onAgentEvent?(envelope: AgentEventEnvelope): void;
}

interface AgentEventEnvelope<T extends SubscriberEvent["type"] = SubscriberEvent["type"]> {
  agentName: string;
  runId: string | null;           // null for ambient warm-agent events
  mode: AgentMode;
  event_type: T;
  data: SubscriberEventDataMap[T];
  timestamp: string;
}
```

`ConsoleSubscriber` ships as a default implementation — useful out of the box. Custom subscribers narrow on `envelope.event_type` to handle specific Glove events.

### IPC wire shape

```ts
import type {
  ParentToChildMessage,
  ChildToParentMessage,
  IPCMessage,
} from "glove-continuum-signal";

type ParentToChildMessage =
  | { type: "notify"; runId: string; input: unknown }
  | { type: "stop"; reason?: string };

type ChildToParentMessage =
  | { type: "ready"; agentName: string }                                                   // concurrent only
  | { type: "run:started"; runId; agentName; timestamp }
  | { type: "run:completed"; runId; agentName; output?; timestamp }
  | { type: "run:failed"; runId; agentName; error; retryable; timestamp }
  | { type: "notify:started"; runId; agentName; timestamp }
  | { type: "notify:completed"; runId; agentName; output?; timestamp }
  | { type: "notify:failed"; runId; agentName; error; timestamp }
  | { type: "onComplete:error"; runId; agentName; error }
  | { type: "agent:event"; agentName; runId: string | null; event_type; data; timestamp };

type IPCMessage = ChildToParentMessage; // station-signal naming compatibility
```

Split `run:*` vs `notify:*` so subscribers can distinguish without inspecting `Run.kind`. No mesh-specific envelope slots — mesh runs entirely inside the subprocess against the consumer's `MeshAdapter`.

### Remote trigger

```ts
import { configure, HttpTriggerAdapter } from "glove-continuum-signal";

configure({ endpoint: "https://continuum.example.com", apiKey: "..." });
// or directly:
configure({ triggerAdapter: new HttpTriggerAdapter({ endpoint, apiKey }) });
```

When a `TriggerAdapter` is configured, `agent.trigger(input)` POSTs to `${endpoint}/api/v1/trigger` with `{ agentName, input }` instead of writing locally. Env-var auto-config: `CONTINUUM_ENDPOINT` + `CONTINUUM_API_KEY`.

### Error classes

`AgentValidationError`, `AgentNotFoundError`, `AgentTimeoutError`, `AgentTerminatedError`, `ContinuumRemoteError` — all carry a `.code` discriminator.

### Quick reference

| Need | Symbol |
|------|--------|
| Define an agent | `agent("name").input(zod).triggered()\|.concurrent().factory(ctx => glove)` |
| Run agents | `new ContinuumRunner({ agentsDir, adapter, subscribers, ... })` |
| Push to a warm agent | `runner.notify(name, input)` or `concurrentAgent.notify(input)` |
| Wait for a run | `runner.waitForRun(runId, { timeoutMs })` |
| Persistence contract | `ContinuumAdapter` |
| Default adapter | `MemoryAdapter` |
| Remote trigger | `configure({ endpoint, apiKey })` + `HttpTriggerAdapter` |
| Observability | `ContinuumSubscriber`, `ConsoleSubscriber`, `AgentEventEnvelope` |
| Brand | `AGENT_BRAND`, `isAgent(v)` |
| Interval parsing | `parseInterval("5m")` from `glove-continuum-signal` |
| Re-exported from glove-core | `IGloveRunnable`, `StoreAdapter`, `SubscriberAdapter`, `SubscriberEvent`, `SubscriberEventDataMap` |
| Re-exported from zod | `z` |

---

## glove-vfs

One virtual filesystem for a whole agent. Zero dependencies. Ships from `glove-vfs` (barrel) with subpath exports `glove-vfs/fns`, `glove-vfs/resources` and `glove-vfs/testing`. `glove-working-environment` re-exports the contract, the path helpers and all three backends, so code importing them from there is unchanged.

### The `Vfs` contract

```ts
import type { Vfs, VfsEntry, VfsStat } from "glove-vfs";

interface Vfs {
  read(path: string): Promise<Uint8Array>;
  write(path: string, data: Uint8Array): Promise<void>;  // creates parent directories
  rm(path: string): Promise<void>;                       // recursive for directories
  mkdir(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<VfsStat | null>;
  list(path: string): Promise<VfsEntry[]>;               // immediate children
  files(): Promise<string[]>;                            // every file path, sorted, no dirs
  totalSize(): Promise<number>;
}

interface VfsEntry { name: string; kind: "file" | "dir"; size: number }   // note: no mtime
interface VfsStat  { kind: "file" | "dir"; size: number; mtime: number }
```

Paths are absolute, `/`-separated and normalised. Helpers: `normalizePath`, `dirname`, `basename`, `extname`, `ancestors`, `isUnder`, `resolveRelative`, `matchGlob`, `globToRegExp`, `PathError`. Byte helpers: `toBytes`, `toText`, `looksBinary`.

### Optional capabilities

Detected, never required. `hasMeta(fs)` narrows to `MetaVfs` (`Vfs & VfsMeta`), `hasSearch(fs)` to `SearchVfs` (`Vfs & VfsSearch`). They are **two separate capabilities** — a tree can have metadata without search.

```ts
import { hasMeta, hasSearch } from "glove-vfs";
import type { VfsMeta, VfsSearch, VfsMetadata, VfsRecord, VfsLink, VfsProvenance } from "glove-vfs";

interface VfsMeta {
  getMeta(path: string): Promise<VfsRecord | null>;
  /** Merges a patch: `undefined` deletes a key; `tags`/`links` replace wholesale; provenance appends. */
  setMeta(path: string, patch: Partial<VfsMetadata>, provenance?: VfsProvenance): Promise<void>;
  linksFor(kind: VfsLink["kind"], id: string): Promise<Array<{ path: string; relation?: string }>>;
  /** Repoint every link at `from` to `to` — entity merges, resource moves. */
  replaceLinkTarget(kind: VfsLink["kind"], from: string, to: string, provenance?: VfsProvenance): Promise<number>;
}

interface VfsSearch {
  searchSemantic(query: string, opts?: SemanticSearchOpts): Promise<SemanticMatch[]>;
  findNeedingEmbedding(opts?: { limit?: number }): Promise<string[]>;
  setEmbedding(path: string, vector: number[]): Promise<void>;
}

interface VfsRecord {
  path: string;
  metadata: VfsMetadata;                              // { summary?, tags, links, [key: string]: unknown }
  provenance: VfsProvenance[];                        // append-only
  embeddingStatus: "missing" | "fresh" | "stale";
  createdAt: string; updatedAt: string;               // ISO 8601
}

interface VfsLink { kind: "entity" | "episode" | "resource"; id: string; relation?: string }
interface VfsProvenance { source: string; actor: string; timestamp: string; note?: string }
```

The index lifecycle is deliberately out-of-band — `setEmbedding` means "the index now covers this path", and `vector` is only meaningful when the index is a vector one (it may equally be an FTS document or BM25 postings). Writes never index on the hot path:

```ts
const pending = await fs.findNeedingEmbedding({ limit: 50 });
const vectors = await embedder.embed(await Promise.all(pending.map(readText)));
for (const [i, path] of pending.entries()) await fs.setEmbedding(path, vectors[i]);
```

**`grep` and `glob` are not on the interface** — they are standalone helpers that work over any `Vfs`:

```ts
import { glob, grep, cosine, lexicalScore, recencyScore } from "glove-vfs";

function glob(vfs: Vfs, pattern: string, opts?: { path?: string }): Promise<string[]>;
function grep(vfs: Vfs, spec: GrepSpec): Promise<GrepMatch[]>;

interface GrepSpec {
  query: string; regex?: boolean; caseSensitive?: boolean;
  path?: string; glob?: string; contextLines?: number; limit?: number;   // contextLines default 2
}
```

### Backends

```ts
import { inMemoryFs, fromSnapshot, hostDirectory, liveDirectory, cachedRemote } from "glove-vfs";

function inMemoryFs(): InMemoryFs;                     // SnapshotableVfs — serializes itself
function fromSnapshot(snap: VfsSnapshot): InMemoryFs;
function hostDirectory(dir: string, opts?: HostDirectoryOptions): HostDirectoryFs;
function liveDirectory(dir: string): LiveDirectoryFs;  // written to directly
function cachedRemote(store: ObjectStore, opts?: CachedRemoteOptions): Promise<CachedRemoteFs>;

interface HostDirectoryOptions { mode?: "cow" | "readonly" }   // "cow" is the default
interface CachedRemoteOptions { prefix?: string; cacheContent?: boolean; /* … */ }

interface ObjectStore {
  get(key: string): Promise<Uint8Array>;   // REJECTS if the key is absent — it does not resolve null
  put(key: string, data: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;      // deleting an absent key must SUCCEED, not throw
  list(prefix: string): Promise<RemoteObject[]>;  // MUST paginate internally and return the complete set
}
```

`hostDirectory` in `"cow"` mode: reads fall through to disk, writes land in an in-memory overlay, nothing on the host changes until `commit()`. `liveDirectory` has no overlay: each change is on disk when the call returns, each file replaced whole, and several processes can share the directory. `cachedRemote` keeps the structural index (paths, sizes, dirs) in memory — `totalSize()` runs on every write and `files()` backs glob/grep/`rm -r` — so only content crosses the network. A truncated `list` silently becomes a truncated filesystem. No distributed locking: one prefix per session.

### mountFs

```ts
import { mountFs, type Mount } from "glove-vfs";

interface Mount {
  at: string;                          // absolute directory; "/" mounts as root
  fs: Vfs;
  access?: "write" | "read";           // "write" default; "read" refuses every mutation below
  rooted?: boolean;                    // default true
}
function mountFs(mounts: Mount[]): Vfs;
```

Longest prefix wins regardless of array order. Ancestor directories on the way to a mount stay listable but are not writable; a write there is refused and names the real mounts. A mount point cannot be `rm`'d from inside. `rooted: true` means a backend mounted at `/memory` is called with `/notes/x.md` — which is what lets an existing tree be grafted anywhere. Pass `rooted: false` when stored paths must stay absolute: memory resource `metadata.links` are unvalidated absolute paths and break silently otherwise.

### withAccess

```ts
import { withAccess, accessFor, describeAccess, AccessError } from "glove-vfs";
import type { Access, AccessPolicy, AccessRule } from "glove-vfs";

type Access = "write" | "read" | "none";
interface AccessRule { path: string; access: Access; note?: string }   // path may be a glob
interface AccessPolicy { default?: Access; rules?: AccessRule[] }      // default: "write"

function withAccess(vfs: Vfs, policy: AccessPolicy): Vfs;
function accessFor(policy: AccessPolicy, path: string): Access;
function describeAccess(policy: AccessPolicy): string;
```

Rules cascade **last-match-wins**. A listing **filters**; a named path **refuses** with `AccessError` — but `exists` returns `false` rather than throwing, because that is the question you ask *before* you know. Traversal is not read access: directories on the way to a granted subtree stay listable, which says nothing about their own contents. A recursive `rm` reaching a protected path is refused whole rather than partially applied. `totalSize` reports the **entire** tree: the number enforces a budget, and hiding a subtree must not buy room to write past one.

### withMeta

```ts
import { withMeta, META_INDEX_PATH } from "glove-vfs";
import type { Embedder, WithMetaOptions } from "glove-vfs";

interface Embedder { dimensions: number; embed(texts: string[]): Promise<number[][]> }
interface WithMetaOptions {
  indexPath?: string;                        // default META_INDEX_PATH = "/.vfs/meta.json"
  embedder?: Embedder;                       // vector search
  lexical?: boolean;                         // in-process token-overlap search, no service
  defaultProvenance?: () => VfsProvenance;   // stamped on writes that supply none
}

function withMeta(vfs: Vfs, options?: WithMetaOptions): MetaVfs & Partial<VfsSearch>;
```

One sidecar index per tree, hidden from `files()`/`list()` **and** excluded from `totalSize()` so the listing and the byte count agree. A corrupt sidecar loses metadata, never content. With neither `embedder` nor `lexical`, the three `VfsSearch` methods are hidden behind a Proxy so `hasSearch()` reports the truth.

### Serialization

```ts
import { snapshot, restore, copyTree, unwrap, isWrapping, invalidateChain, isSnapshotable } from "glove-vfs";

function snapshot(vfs: Vfs): Promise<VfsSnapshot>;
function restore(vfs: Vfs, snap: VfsSnapshot, opts?: { clear?: boolean }): Promise<void>;
function copyTree(from: Vfs, to: Vfs): Promise<number>;

interface WrappingVfs extends Vfs { readonly inner: Vfs; invalidate?(): void }
```

All three call `unwrap()` first, so they operate on what the backend **stores** rather than what the outermost layer **shows** — capturing the metadata sidecar and access-fenced paths. A snapshot exists to be restored, so anything it omits is data the restore destroys. `restore` is additive unless `{ clear: true }`, refuses an unknown `version` rather than half-applying, and calls `invalidateChain(vfs)` so a layer holding a cached index re-reads it. A custom wrapper implements `WrappingVfs` to participate.

### Bridges

```ts
import { fsFns, describeFsFns, type FsFn, type FsFnsOptions } from "glove-vfs/fns";
import { vfsResources, type VfsResourceAdapter, type VfsResourcesOptions } from "glove-vfs/resources";
import { runVfsConformance } from "glove-vfs/testing";

interface FsFnsOptions {
  namespace?: string;        // default "fs" → fs.read(...)
  maxReadBytes?: number;     // default 2 MiB; refusal names fs.grep and limit/offset
  readOnly?: boolean;
  provenance?: (ctx?: FsFnContext) => VfsProvenance;
}
function fsFns(vfs: Vfs, options?: FsFnsOptions): FsFn[];
function describeFsFns(vfs: Vfs, options?: FsFnsOptions): string;

interface VfsResourcesOptions<TSchema> { schema: TSchema; root?: string; identifier?: string }
function vfsResources<TSchema>(vfs: Vfs, options: VfsResourcesOptions<TSchema>): VfsResourceAdapter<TSchema>;
```

`fsFns` emits exactly what the tree supports:

| Tree | Functions |
|---|---|
| any `Vfs` | `fs__read` `fs__ls` `fs__stat` `fs__glob` `fs__grep` |
| + writable (default) | `fs__write` `fs__mkdir` `fs__rm` `fs__mv` `fs__cp` |
| + `hasMeta` | `fs__meta` `fs__links_for` `fs__set_meta` |
| + `hasSearch` | `fs__search` |

`readOnly: true` drops the mutating five. The model never sees a call it cannot make. Names arrive as `fs.read(...)` in JS/Python and `(fs__read …)` in Lisp — `FsFn` is a structural mirror of `glove-scratchpad/fns`' `ToolFn`, so no dependency is created.

`vfsResources` returns a structurally-declared `VfsResourceAdapter<TSchema>` (the `ResourceFsAdapter` shape `glove-memory` expects): `list`, `read`, `stat`, `exists`, `grep`, `glob`, optional `searchSemantic`, `write`, `edit`, `mkdir`, `move`, `remove`, `setMetadata`, `linksFor`, `replaceLinkTarget`. Two decisions worth knowing:

- **`root` scopes, it does not rewrite.** Translating paths would silently invalidate every stored `metadata.links` target — unvalidated absolute-path data the package does not own.
- **A file nobody wrote through the adapter is still a resource**, read back as `text` (or `markdown` for `.md`) with empty metadata. Refusing to show a file that plainly exists is how you end up back with two filesystems.

Over a tree without `hasMeta` the adapter still reads, lists, greps and writes; metadata comes back empty rather than throwing, and `supportsSemanticSearch` reports `hasSearch` honestly.

`runVfsConformance(() => myBackend())` is the backend contract test. Nine methods sounds too small to get wrong and isn't: it covers writing through a path whose parent is a file, listing a directory that exists only because something below it does, `rm` of a subtree, and the byte accounting a storage budget depends on. Every layer in the package runs it against itself, because a wrapper is a `Vfs` too and a stack of them is where a contract quietly stops holding.
