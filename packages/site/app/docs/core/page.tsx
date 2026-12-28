import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/core");

const tableWrapStyle: React.CSSProperties = {
  overflowX: "auto",
  WebkitOverflowScrolling: "touch",
  marginTop: "1.5rem",
  marginBottom: "1.5rem",
};
const tableStyle: React.CSSProperties = {
  width: "100%",
  borderCollapse: "collapse",
  fontSize: "0.875rem",
  minWidth: "540px",
};
const thStyle: React.CSSProperties = {
  textAlign: "left",
  padding: "0.75rem 1rem",
  color: "var(--text-secondary)",
  fontWeight: 500,
  fontFamily: "var(--mono)",
  whiteSpace: "nowrap",
};
const thDescStyle: React.CSSProperties = {
  ...thStyle,
  fontFamily: undefined,
  whiteSpace: "normal",
};
const headRowStyle: React.CSSProperties = { borderBottom: "1px solid var(--border)" };
const bodyRowStyle: React.CSSProperties = { borderBottom: "1px solid var(--border-subtle)" };
const propCell: React.CSSProperties = {
  padding: "0.75rem 1rem",
  fontFamily: "var(--mono)",
  color: "var(--accent)",
  whiteSpace: "nowrap",
  fontSize: "0.825rem",
};
const typeCell: React.CSSProperties = {
  padding: "0.75rem 1rem",
  fontFamily: "var(--mono)",
  color: "var(--text-secondary)",
  whiteSpace: "nowrap",
  fontSize: "0.825rem",
};
const descCell: React.CSSProperties = {
  padding: "0.75rem 1rem",
  color: "var(--text-secondary)",
  whiteSpace: "normal",
  minWidth: "200px",
};

function PropTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: [string, string, string][];
}) {
  return (
    <div style={tableWrapStyle}>
      <table style={tableStyle}>
        <thead>
          <tr style={headRowStyle}>
            {headers.map((h, i) => (
              <th key={h} style={i < 2 ? thStyle : thDescStyle}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([prop, type, desc]) => (
            <tr key={prop + type} style={bodyRowStyle}>
              <td style={propCell}>{prop}</td>
              <td style={typeCell}>{type}</td>
              <td style={descCell}>{desc}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function CorePage() {
  return (
    <div className="docs-content">
      <h1>glove-core</h1>

      <p>
        Complete API reference for the core runtime package. Contains the agent
        loop, tool execution engine, display manager, context management,
        model adapters, and all foundational types.
      </p>

      {/* ================================================================== */}
      {/* GLOVE CLASS                                                        */}
      {/* ================================================================== */}
      <h2 id="glove">Glove</h2>

      <p>
        The top-level builder and runtime entry point. Use the builder pattern
        to register tools and subscribers, then call <code>build()</code> to
        produce a runnable agent.
      </p>

      <CodeBlock
        code={`import { Glove, MemoryStore, DisplayManager, createAdapter } from "glove-core";
import { z } from "zod";

const agent = new Glove({
  store: new MemoryStore("session-1"),
  model: createAdapter({ provider: "anthropic" }),
  displayManager: new DisplayManager(),
  systemPrompt: "You are a helpful assistant.",
  compaction_config: {
    compaction_instructions: "Summarize the conversation.",
    max_turns: 30,
  },
})
  .fold({
    name: "get_weather",
    description: "Get weather for a city.",
    inputSchema: z.object({ city: z.string() }),
    async do(input) {
      const res = await fetch(\`https://api.weather.example/v1?city=\${input.city}\`);
      return { status: "success", data: await res.json() };
    },
  })
  .build();

const result = await agent.processRequest("What is the weather in Tokyo?");`}
        language="typescript"
      />

      <p>
        <code>store</code> is optional — when omitted, <code>Glove</code>{" "}
        constructs a fresh <code>MemoryStore</code> internally. You can also
        defer the store decision until <code>build()</code> by passing it
        there: <code>new Glove({"{ ... }"}).build(myStore)</code>.
      </p>

      <h3>Constructor</h3>

      <p>
        <code>new Glove(config: GloveConfig)</code>
      </p>

      <h3>GloveConfig</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "store?",
            "StoreAdapter",
            "Conversation persistence. Optional — defaults to a fresh MemoryStore. May also be supplied later via build(store) / rebuild(store).",
          ],
          [
            "model",
            "ModelAdapter | (() => ModelAdapter)",
            "The model adapter for language model communication, or a sync function that returns one. The function is called before every model request (each turn, each step between tools, and compaction's summary request), and the adapter it returns is given the system prompt first. Required.",
          ],
          [
            "displayManager?",
            "DisplayManagerAdapter",
            "The display manager adapter for UI slot management. Optional; defaults to a new DisplayManager.",
          ],
          [
            "systemPrompt",
            "string",
            "The system prompt sent with every model request. Required.",
          ],
          [
            "serverMode?",
            "boolean",
            "Default false. Hint to integrations (e.g. mountMcp) that no UI is present. Drives default permission gating.",
          ],
          [
            "maxRetries?",
            "number",
            "Maximum number of retries for failed tool executions. Passed to the Executor.",
          ],
          [
            "maxConsecutiveErrors?",
            "number",
            "Accepted in the config (Foundry passes it through from an agent definition), but Glove does not read it: it has no effect on the loop today.",
          ],
          [
            "modelRetries?",
            "number | ModelRetryOptions",
            "How often a model request that failed on a transient error (a dropped connection or stream, HTTP 408, 429 or 5xx) is sent again: 2 by default, after 1 s and then 2 s. { retries, delayMs } sets both; 0 turns it off. Errors an adapter's SDK already retried are not retried again. Subscribers get model_request_retry.",
          ],
          [
            "maxContinuations?",
            "number",
            "How often one request sends the model back when its reply stopped at the output token limit or was empty, with a note saying so. Default 2; 0 ends the turn with such a reply. Subscribers get model_response_incomplete.",
          ],
          [
            "compaction_config",
            "CompactionConfig | (() => CompactionConfig)",
            "Configuration for automatic context window compaction, or a sync function that returns it. The function is called each time a setting is read: the turn limit before every model call, the token limit after each response, and the instructions when compaction runs. Required.",
          ],
          [
            "enableToolResultSummary?",
            "boolean",
            "Default false. When true, the PromptMachine swaps each older tool result's data for its summary before sending messages to the model. Pairs with the per-tool generateToolSummary handler. See Tool result summaries below.",
          ],
          [
            "toolCallIds?",
            "ToolCallIdAdapter",
            "Where tool call uids come from: { newToolCallUid(call) }. Without it the store is asked, if it implements newToolCallUid; otherwise uids are random. See Tool call identity.",
          ],
          [
            "events?",
            "GloveEventsConfig",
            "How events from emitEvent are handled: { queue?, policy?, formatter?, userActivityWindowMs?, deferTimeoutMs? }. queue is where events wait (in-memory by default); policy decides what an idle agent does with one (\"wake\" | \"defer\" | \"drop\"); formatter turns queued events into a message (escaped <event> XML by default); userActivityWindowMs is how long notifyUserActivity counts the user as present (default 15000); deferTimeoutMs is how long a deferred event waits before it wakes the agent (default 60000; Infinity holds it). See Runtime Context → Events.",
          ],
          [
            "actor?",
            "ToolCallActor | ((call) => ToolCallActor | undefined)",
            "Who each call runs for: the acting instance, its parents, its authority and the access grant for the tool. Unset, the agent is single-player and every record is the caller's. See Who a call runs for.",
          ],
          [
            "recordOwners?",
            "RecordOwnerStore",
            "Where Glove keeps who created each external record. Records a successful call lists in result.records with action \"created\" are claimed for the acting instance (first claim wins), and tools ask with recordOwnershipOf(call, refs). Needs actor. MemoryRecordOwnerStore for development.",
          ],
        ]}
      />

      <h3>Methods</h3>

      <p>
        For the in-message <code>/hook</code> and <code>/skill</code>{" "}
        directive system and the subagent factory pattern, see the dedicated{" "}
        <a href="/docs/extensions">Hooks, Skills &amp; Subagents</a> guide.
      </p>

      <PropTable
        headers={["Method", "Returns", "Description"]}
        rows={[
          [
            "fold<I>(args: GloveFoldArgs<I>)",
            "IGloveBuilder",
            "Register a tool with the agent. Legal at any time, including after build(). Returns the builder for chaining.",
          ],
          [
            "defineHook(name, handler)",
            "IGloveBuilder",
            "Register a /name hook that runs before the model with full agent controls. See the Hooks, Skills & Subagents guide.",
          ],
          [
            "defineSkill(args)",
            "IGloveBuilder",
            "Register a /name skill that injects context as a synthetic user message. Object form: { name, handler, description?, exposeToAgent? }. exposeToAgent: true exposes the skill via the glove_invoke_skill tool.",
          ],
          [
            "defineSubAgent(args)",
            "IGloveBuilder",
            "Register a subagent factory the main agent can route to via the auto-registered glove_invoke_subagent tool. Object form: { name, factory, description? }. The factory builds and returns a fully-configured child IGloveRunnable for each invocation.",
          ],
          [
            "addSubscriber(subscriber: SubscriberAdapter)",
            "IGloveBuilder",
            "Add a subscriber that receives streaming events. Returns the builder for chaining.",
          ],
          [
            "removeSubscriber(subscriber: SubscriberAdapter)",
            "void",
            "Detach a previously added subscriber.",
          ],
          [
            "setDisplayManager(dm: DisplayManagerAdapter)",
            "IGloveBuilder",
            "Swap the display manager. Builder-form (chainable) and runtime-form. Subagents typically call this on the child to share the parent's display stack mid-run.",
          ],
          [
            "filterTools(filter: ToolFilter)",
            "IGloveBuilder",
            "Narrow the tools offered to each model request. The filter runs before every model call with the tools that passed their own include and { messages, signal }, and returns the tools to keep (matched by name, registration order kept). Filters run in the order added; each sees the previous result. A filtered-out tool is refused if the model calls it.",
          ],
          [
            "build(store?: StoreAdapter)",
            "IGloveRunnable",
            "Finalize configuration and return a runnable agent. If no store was supplied to the constructor and one is supplied here, the executor's already-folded tools (including auto-registered skill/subagent dispatch tools) and subscribers are transferred onto the freshly-built executor.",
          ],
          [
            "rebuild(store?: StoreAdapter)",
            "IGloveRunnable",
            "Same body as build(); chainable variant useful for swapping the store late.",
          ],
          [
            "processRequest(request, signal?, options?)",
            "Promise<ModelPromptResult | Message>",
            "Send a request string or ContentPart[] to the agent and receive the result. Available after build(). With { from: \"host\" } the request is the application's own (a note that sends the agent back to work), stored with framework_context \"host\": the model reads it as usual, but compaction and approval reviewers don't take it for what the person asked, and its text runs no /hook or /skill.",
          ],
          [
            "resumeToolCalls(signal?)",
            "Promise<ModelPromptResult | undefined>",
            "Carry on a turn that stopped at a deferred permission (TurnSuspended): run the tool calls left without a result, then continue the turn. Save the person's decision first with store.setPermission. Undefined when there is nothing to resume.",
          ],
          [
            "setModel(model: ModelAdapter | (() => ModelAdapter))",
            "void",
            "Replace the model at runtime with an adapter, or with a function called before every model request. Useful for model switching mid-session.",
          ],
          [
            "setSystemPrompt(prompt: string)",
            "void",
            "Update the system prompt for this session. Only safe to call when no request is in progress.",
          ],
          [
            "getSystemPrompt()",
            "string",
            "Return the current system prompt.",
          ],
        ]}
      />

      <h3>Properties</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "displayManager",
            "DisplayManagerAdapter",
            "Read-only access to the display manager instance.",
          ],
          [
            "model",
            "ModelAdapter",
            "Read-only access to the active model adapter. With a model function, its current answer.",
          ],
          [
            "serverMode",
            "boolean",
            "Whether the agent was constructed with serverMode: true.",
          ],
        ]}
      />

      <h3>GloveFoldArgs</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          ["name", "string", "Unique name for the tool."],
          [
            "description",
            "string",
            "Description of what the tool does. The model reads this to decide when to invoke it.",
          ],
          [
            "inputSchema?",
            "z.ZodType<I>",
            "Zod schema for the tool's input. Validated locally on each call. Provide either inputSchema or jsonSchema.",
          ],
          [
            "jsonSchema?",
            "Record<string, unknown>",
            "Raw JSON Schema — for tools bridged from MCP, OpenAPI, etc. Skips local validation. Provide either inputSchema or jsonSchema.",
          ],
          [
            "requiresPermission?",
            "boolean | ((input: I, call?: ToolCallContext) => boolean | Promise<boolean>)",
            "Gate the tool behind a permission check. Pass true to gate every call. Pass (input, call) => boolean | Promise<boolean> to gate per-call — it is awaited on every call; resolve true to require a check for that input, false to skip (e.g. read-only commands). call identifies the call being checked ({ uid, id?, name }). When the gate is on, the store is consulted via getPermission(name, input) and a permission_request slot is pushed via handOver; its input carries toolCallUid. Defaults to false.",
          ],
          [
            "rememberPermission?",
            "boolean",
            "Whether an answer also holds for the same call made again. Defaults to true: the store keeps a yes or a no for this input. With false every call is asked about, however often it is made. Use it for what must not happen twice on one yes, such as a payment or a message.",
          ],
          [
            "unAbortable?",
            "boolean",
            "When true, the tool runs to completion even if the abort signal fires (e.g. from voice barge-in). Use for mutation-critical tools. Defaults to false.",
          ],
          [
            "deferred?",
            "boolean",
            "When true, do runs when the turn ends instead of when the model calls the tool: for actions that must come after the reply, such as ending a call. The model is told the call is queued. See Deferred tools. Defaults to false.",
          ],
          [
            "include?",
            "(tool: GloveFoldArgs<I>, context: { messages, tools, signal }) => boolean | Promise<boolean>",
            "Decide before each model request whether the tool is offered; absent means always. Re-evaluated before every model call, including between tool steps. Runs before filterTools, which can narrow further but not bring the tool back. A tool left out of a request is refused if the model calls it.",
          ],
          [
            "group?",
            "ToolGroup — { include?, filter? }",
            "The set this tool was mounted with. Tools sharing a group object are selected together: the group's include is asked per tool after the tool's own, then its filter runs once per model request over the group's tools that passed. Tool mounters (mountMcp, mountImage, useResourcesCurator, mountWorkingEnvironment, …) build one from their include / filter options; with neither, all their tools are offered. REPL mounts (mountJs, mountPy, mountLisp) apply include / filter to the functions in the REPL's scope instead.",
          ],
          [
            "do",
            "(input: I, display: DisplayManagerAdapter, glove: IGloveRunnable, signal?: AbortSignal, selection?: ToolSelectionContext, call?: ToolCallContext) => Promise<ToolResultData>",
            "The tool's implementation. Receives input parsed and validated by inputSchema when provided; jsonSchema-only tools receive raw arguments and must validate in the implementation or bridged service. Also receives the parent's display manager, the running Glove instance (use to fold further tools at runtime), and the active request's AbortSignal. Forward the signal into long-running internal work so abort propagates. selection is the { messages, tools, signal } the calling model request chose its tools with — the same object for every call from one response, absent outside the agent loop. call is { uid, id?, name }: the call this run is for. See Tool call identity.",
          ],
          [
            "generateToolSummary?",
            "(summaryArgs?: unknown) => Promise<string>",
            "Optional. When the tool's do() returns a ToolResultData with generateSummaryArgs set, the Executor calls this with those args and stores the returned string on result.summary. The summary replaces data in older context when Glove was constructed with enableToolResultSummary: true.",
          ],
        ]}
      />

      <h3>IGloveRunnable</h3>

      <p>
        The interface returned by <code>build()</code>. Represents a fully
        configured, ready-to-run agent. Most builder methods are also part of
        this interface — folding tools and registering hooks/skills/subagents
        is legal at any time, including after build.
      </p>

      <PropTable
        headers={["Member", "Type", "Description"]}
        rows={[
          [
            "processRequest(request, signal?, options?)",
            "(request: string | ContentPart[], signal?: AbortSignal, options?: RequestOptions) => Promise<ModelPromptResult | Message>",
            "Send a user request to the agent and get the response. Parses /hook and /skill directives; @mentions reach the model verbatim. options.from: \"host\" sends the application's own request instead (see Glove.processRequest).",
          ],
          [
            "resumeToolCalls?(signal?)",
            "(signal?: AbortSignal) => Promise<ModelPromptResult | undefined>",
            "Optional. Carry on a turn that stopped at a deferred permission. See Deferred permissions below.",
          ],
          [
            "addDeferredToolGate?(gate)",
            "(gate: (signal?: AbortSignal) => void | Promise<void>) => () => void",
            "Optional. Hold the turn's queued deferred tool calls until gate resolves, for a host that knows when the reply has been delivered. Returns a function that removes the gate. See Deferred tools below.",
          ],
          [
            "addReplyReader?(reader)",
            "(reader: ReplyReader) => () => void",
            "Optional. Read each of the agent's replies ahead of every subscriber, to take out what isn't for reading. Returns a function that removes the reader. See Reply readers below.",
          ],
          [
            "addToolCallGuard?(guard)",
            "(guard: ToolCallGuard) => () => void",
            "Optional. Apply a rule to every tool call: the guard is asked before the call runs and can refuse it. Returns a function that removes the guard. See Tool call guards below.",
          ],
          [
            "guardToolCall?(call)",
            "(call: GuardedToolCall) => Promise<ToolCallGuardRefusal | undefined>",
            "Optional. What the guards say about a call, for a runtime that runs the agent's tools itself.",
          ],
          [
            "runToolCall?(call, options?)",
            "(call: HostToolCall, options?: HostToolCallOptions) => Promise<ToolResultData>",
            "Optional. Run one of the agent's tools as the host, outside the loop, with every check a call of the model's passes. See Calls the host makes itself below.",
          ],
          [
            "fold<I>(args: GloveFoldArgs<I>)",
            "IGloveRunnable",
            "Fold a tool. Legal at any time, including after build.",
          ],
          [
            "defineHook(name, handler)",
            "IGloveRunnable",
            "Register a /name hook handler.",
          ],
          [
            "defineSkill(args)",
            "IGloveRunnable",
            "Register a /name skill handler.",
          ],
          [
            "defineSubAgent(args)",
            "IGloveRunnable",
            "Register a subagent factory.",
          ],
          [
            "rebuild(store?)",
            "IGloveRunnable",
            "Rebuild the agent's internals, optionally swapping the store. Tools folded before rebuild are transferred onto the new executor.",
          ],
          [
            "setModel(model)",
            "(model: ModelAdapter | (() => ModelAdapter)) => void",
            "Swap the model at runtime: an adapter, or a function called before every model request.",
          ],
          [
            "selectTools(tools, context)",
            "(tools: ReadonlyArray<Tool>, context: ToolSelectionContext) => Promise<Tool[]>",
            "Run the request's tool selection (each tool's include, group filters, then filterTools) over the tools given, registered or not. Use it to hold tools reached another way, such as from a REPL, to what the request would offer.",
          ],
          [
            "setSystemPrompt(prompt)",
            "(prompt: string) => void",
            "Update the system prompt.",
          ],
          [
            "getSystemPrompt()",
            "() => string",
            "Read the current system prompt.",
          ],
          [
            "setDisplayManager(dm)",
            "(dm: DisplayManagerAdapter) => void",
            "Swap the display manager. Subagents typically call this on the child Glove to share the parent's display stack mid-run.",
          ],
          [
            "addSubscriber(s)",
            "(s: SubscriberAdapter) => void",
            "Attach a SubscriberAdapter to the prompt machine, executor, and observer.",
          ],
          [
            "removeSubscriber(s)",
            "(s: SubscriberAdapter) => void",
            "Detach a previously attached SubscriberAdapter.",
          ],
          [
            "addContextProvider(fn)",
            "(fn: RuntimeContextProvider) => () => void",
            "Append transient live state at the model-input tail before every model call. Returns an unregister function.",
          ],
          [
            "getRuntimeContext(signal?)",
            "(signal?: AbortSignal) => Promise<Message[]>",
            "Resolve the context providers, for runtimes that build their own model input (realtime sessions).",
          ],
          [
            "addTurnPreparer(fn)",
            "(fn: TurnPreparer) => () => void",
            "Register work to run before every turn, inside the turn queue: requests and event wakes run preparers first, in order; a throw fails that turn. Returns an unregister function.",
          ],
          [
            "prepareTurn(signal?)",
            "(signal?: AbortSignal) => Promise<void>",
            "Run the turn preparers. For runtimes that drive the agent without processRequest.",
          ],
          [
            "notifySubscribers(type, data)",
            "NotifySubscribersFunction",
            "Deliver an event to the subscribers added with addSubscriber, so activity from another runtime reaches them like a text turn's.",
          ],
          [
            "holdTurns(options?)",
            "({ signal?, onEvent? }) => Promise<TurnHold>",
            "Wait for the turns ahead, then hold the turn queue until release(). Requests and event wakes wait; emitted events queue for the holder (takeEvents) instead of waking the model. historyContext() returns the \"history\" context a request would save.",
          ],
          [
            "displayManager",
            "DisplayManagerAdapter",
            "Read-only reference to the active display manager.",
          ],
          [
            "model",
            "ModelAdapter",
            "Read-only reference to the active model adapter.",
          ],
          [
            "serverMode",
            "boolean",
            "Whether the agent was constructed with serverMode: true.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* DISPLAY MANAGER                                                    */}
      {/* ================================================================== */}
      <h2 id="display-manager">DisplayManager</h2>

      <p>
        Manages the display stack: a ordered collection of UI slots that tools
        push and users resolve. Implements <code>DisplayManagerAdapter</code>.
      </p>

      <CodeBlock
        code={`import { DisplayManager } from "glove-core/display-manager";

const dm = new DisplayManager();

dm.subscribe((stack) => {
  console.log("Display stack changed:", stack);
});`}
        language="typescript"
      />

      <h3>Methods</h3>

      <PropTable
        headers={["Method", "Returns", "Description"]}
        rows={[
          [
            "registerRenderer<I,O>(renderer: Renderer<I,O>)",
            "void",
            "Register a named renderer with input/output schemas.",
          ],
          [
            "pushAndForget<I>(slot: { renderer?: string; input: I })",
            "Promise<string>",
            "Push a slot onto the stack without blocking. Returns the slot ID.",
          ],
          [
            "pushAndWait<I,O>(slot: { renderer?: string; input: I })",
            "Promise<O>",
            "Push a slot and block until resolved or rejected. Returns the resolved value.",
          ],
          [
            "subscribe(listener: ListenerFn)",
            "UnsubscribeFn",
            "Subscribe to stack changes. The listener is called with the current stack whenever it changes. Returns an unsubscribe function.",
          ],
          [
            "notify()",
            "Promise<void>",
            "Manually trigger all subscribed listeners with the current stack state.",
          ],
          [
            "resolve<O>(slot_id: string, value: O)",
            "void",
            "Resolve a pushAndWait slot by ID, unblocking the waiting tool.",
          ],
          [
            "reject(slot_id: string, error: string)",
            "void",
            "Reject a pushAndWait slot by ID, causing the pushAndWait promise to throw.",
          ],
          [
            "removeSlot(id: string)",
            "void",
            "Remove a slot from the stack by ID.",
          ],
          [
            "clearStack()",
            "Promise<void>",
            "Remove all slots from the display stack and notify listeners.",
          ],
        ]}
      />

      <h3>DisplayManagerAdapter Interface</h3>

      <p>
        The interface that <code>DisplayManager</code> implements. Any custom
        display manager must conform to this shape.
      </p>

      <PropTable
        headers={["Member", "Type", "Description"]}
        rows={[
          [
            "renderers",
            "Array<Renderer<unknown, unknown>>",
            "Registry of named renderers.",
          ],
          [
            "stack",
            "Slot<unknown>[]",
            "The current display stack, ordered from bottom to top.",
          ],
          [
            "listeners",
            "Set<ListenerFn>",
            "Set of subscribed listener functions.",
          ],
          [
            "resolverStore",
            "Map<string, { resolve: ResolverFn<unknown>; reject: RejectFn }>",
            "Internal map of pending pushAndWait resolvers keyed by slot ID.",
          ],
          [
            "registerRenderer(renderer)",
            "void",
            "Register a renderer.",
          ],
          [
            "pushAndForget(slot)",
            "Promise<string>",
            "Push without blocking.",
          ],
          [
            "pushAndWait(slot)",
            "Promise<unknown>",
            "Push and block until resolved.",
          ],
          [
            "notify()",
            "Promise<void>",
            "Trigger listeners.",
          ],
          [
            "subscribe(listener)",
            "UnsubscribeFn",
            "Subscribe to changes.",
          ],
          [
            "resolve(slot_id, value)",
            "void",
            "Resolve a pending slot.",
          ],
          [
            "reject(slot_id, error: any)",
            "void",
            "Reject a pending slot.",
          ],
          [
            "removeSlot(id)",
            "void",
            "Remove a slot by ID.",
          ],
          [
            "clearStack()",
            "Promise<void>",
            "Clear all slots.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* SLOT & RENDERER                                                    */}
      {/* ================================================================== */}
      <h2 id="slot">Slot</h2>

      <p>
        Represents a single entry on the display stack. Pushed by tools,
        rendered by the UI layer.
      </p>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          ["id", "string", "Unique identifier for this slot instance."],
          [
            "renderer",
            "string",
            "Name of the renderer to use for displaying this slot.",
          ],
          [
            "input",
            "I",
            "Input data passed to the renderer. Shape depends on the tool that created the slot.",
          ],
        ]}
      />

      <h2 id="renderer">Renderer</h2>

      <p>
        A named renderer definition registered with the display manager.
      </p>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          ["name", "string", "Unique name identifying this renderer."],
          [
            "inputSchema",
            "z.ZodType<I>",
            "Zod schema for validating the input data.",
          ],
          [
            "outputSchema?",
            "z.ZodType<O>",
            "Optional Zod schema for validating the resolved output.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* CONTEXT                                                            */}
      {/* ================================================================== */}
      <h2 id="context">Context</h2>

      <p>
        Wraps a <code>StoreAdapter</code> and provides a simplified interface
        for reading and writing conversation data, messages, and tasks.
      </p>

      <CodeBlock
        code={`import { Context } from "glove-core";

const ctx = new Context(store);
const messages = await ctx.getMessages();
await ctx.appendMessages([{ sender: "user", text: "Hello" }]);`}
        language="typescript"
      />

      <h3>Constructor</h3>

      <p>
        <code>new Context(store: StoreAdapter)</code>
      </p>

      <h3>Methods</h3>

      <PropTable
        headers={["Method", "Returns", "Description"]}
        rows={[
          [
            "getMessages()",
            "Promise<Message[]>",
            "Retrieve messages for the model. Applies splitAtLastCompaction internally: finds the last message with is_compaction set to true and returns only messages from that point onward. This means the model sees the compaction summary plus any subsequent messages, not the full raw history. To access the complete unfiltered history, use the store's getMessages() directly.",
          ],
          [
            "appendMessages(msgs: Message[])",
            "Promise<void>",
            "Append messages to the conversation history.",
          ],
          [
            "getTasks()",
            "Promise<Task[]>",
            "Retrieve all tasks from the store. Requires store to implement getTasks.",
          ],
          [
            "addTasks(tasks: Task[])",
            "Promise<void>",
            "Add tasks to the store. Requires store to implement addTasks.",
          ],
          [
            "updateTask(taskId: string, updates: Partial<Task>)",
            "Promise<void>",
            "Update a task by ID. Requires store to implement updateTask.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* PROMPT MACHINE                                                     */}
      {/* ================================================================== */}
      <h2 id="prompt-machine">PromptMachine</h2>

      <p>
        Manages model prompting: sends messages and tool definitions to the
        model adapter and collects the response. Notifies subscribers of
        streaming events.
      </p>

      <CodeBlock
        code={`import { PromptMachine } from "glove-core";

const pm = new PromptMachine(model, ctx, "You are a helpful assistant.");
pm.addSubscriber(subscriber);
const result = await pm.run(messages, tools);`}
        language="typescript"
      />

      <h3>Constructor</h3>

      <p>
        <code>
          new PromptMachine(model: ModelAdapter | (() =&gt; ModelAdapter), ctx:
          Context, systemPrompt: string, enableToolResultSummary?: boolean)
        </code>
      </p>

      <p>
        The optional <code>enableToolResultSummary</code> flag (default{" "}
        <code>false</code>) is wired through from{" "}
        <code>GloveConfig.enableToolResultSummary</code>. When set, every call
        to <code>run()</code> first passes the message list through{" "}
        <code>summarizeOlderToolResults</code>.
      </p>

      <h3>Methods</h3>

      <PropTable
        headers={["Method", "Returns", "Description"]}
        rows={[
          [
            "addSubscriber(subscriber: SubscriberAdapter)",
            "void",
            "Add a subscriber to receive model events (text_delta, tool_use, model_response_complete).",
          ],
          [
            "summarizeOlderToolResults(messages: Message[])",
            "Message[]",
            "Pure transform. Finds the index of the latest non-tool user message and, for every message with tool_results at or before that index, replaces result.data with result.summary when summary is present. Untouched messages (including the current turn's tool results) are returned by reference. Called automatically by run() when enableToolResultSummary is true.",
          ],
          [
            "run(messages: Message[], tools?: Tool<unknown>[], signal?: AbortSignal)",
            "Promise<ModelPromptResult>",
            "Prompt the model with messages and optional tools. When enableToolResultSummary is true, the message list is first passed through summarizeOlderToolResults. Returns the model's response including token counts.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* EXECUTOR                                                           */}
      {/* ================================================================== */}
      <h2 id="executor">Executor</h2>

      <p>
        The tool execution engine. Maintains a registry of tools and a call
        stack. Executes tool calls from the model, validates inputs, handles
        errors, and returns results.
      </p>

      <CodeBlock
        code={`import { Executor } from "glove-core";

const executor = new Executor(3, store);
executor.registerTool(myTool);
executor.addSubscriber(subscriber);

executor.addToolCallToStack({ tool_name: "get_weather", input_args: { city: "Tokyo" } });
const results = await executor.executeToolStack();`}
        language="typescript"
      />

      <h3>Constructor</h3>

      <p>
        <code>new Executor(MAX_RETRIES?: number, store?: StoreAdapter)</code>
      </p>

      <h3>Properties</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "tools",
            "Tool[]",
            "Array of registered tools.",
          ],
          [
            "MAX_RETRIES",
            "number",
            "Maximum retry attempts for failed tool calls.",
          ],
        ]}
      />

      <h3>Methods</h3>

      <PropTable
        headers={["Method", "Returns", "Description"]}
        rows={[
          [
            "registerTool(tool: Tool<unknown>)",
            "void",
            "Add a tool to the executor's registry.",
          ],
          [
            "addSubscriber(subscriber: SubscriberAdapter)",
            "void",
            "Add a subscriber to receive tool execution events (tool_use, tool_use_result).",
          ],
          [
            "addToolCallToStack(call: ToolCall)",
            "void",
            "Queue a tool call for execution.",
          ],
          [
            "executeToolStack(handOver?: HandOverFunction, signal?: AbortSignal, offered?: string[], selection?: ToolSelectionContext)",
            "Promise<ToolResult[]>",
            "Execute all queued tool calls and return their results. Clears the stack after execution. offered names the tools the calling request was given (others are refused as unknown); selection is that request's selection context, passed to each tool's run.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* OBSERVER                                                           */}
      {/* ================================================================== */}
      <h2 id="observer">Observer</h2>

      <p>
        Monitors how full the context window is and triggers compaction when
        it nears the limit. How full is the latest model request: its whole
        prompt, cached or not, and its reply. The tokens spent across
        requests are counted too, for billing, but don&apos;t decide
        compaction. Compaction
        is history-preserving: messages are never deleted from the store.
        Instead, a compaction summary is appended with{" "}
        <code>is_compaction: true</code>, and{" "}
        <code>resetCounters()</code> resets the token and turn counts.
        The model only sees post-compaction messages because{" "}
        <code>Context.getMessages()</code> applies{" "}
        <code>splitAtLastCompaction()</code> internally.
      </p>

      <CodeBlock
        code={`import { Observer } from "glove-core";

const observer = new Observer(
  store,
  ctx,
  promptMachine,
  "Summarize the conversation so far.",
  30,   // max turns
  100000 // context compaction token limit
);

await observer.turnComplete();
await observer.tryCompaction();`}
        language="typescript"
      />

      <h3>Constructor</h3>

      <p>
        <code>
          new Observer(store: StoreAdapter, ctx: Context, prompt: PromptMachine,
          compaction_instructions: string, max_turns?: number,
          context_compaction_limit?: number,
          escape_compaction_threshold?: number)
        </code>
      </p>

      <p>
        In place of the instructions and the two limits, the fourth argument
        can be a whole <code>CompactionConfig</code>, or a sync function that
        returns one and is read each time a setting is used. Values set on
        the observer (<code>setMaxTurns</code> and the other setters, or the
        properties below) win over it.
      </p>

      <h3>Properties</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "MAX_TURNS",
            "number",
            "Maximum turns per request. Defaults to 120. Exceeding this aborts the loop with a polite error message.",
          ],
          [
            "CONTEXT_COMPACTION_LIMIT",
            "number",
            "How full the context may get, in tokens, before compaction runs: the latest request's prompt and reply. Defaults to 100,000.",
          ],
          [
            "ESCAPE_COMPACTION_THRESHOLD",
            "number",
            "Pre-emptive compaction percentage (0-100). Defaults to 90. When the context is at or above this fraction of CONTEXT_COMPACTION_LIMIT, Agent.ask runs compaction immediately after a model turn that contained tool_use calls — keeps tool_use / tool_result pairs from being split across a compaction boundary.",
          ],
        ]}
      />

      <h3>Methods</h3>

      <PropTable
        headers={["Method", "Returns", "Description"]}
        rows={[
          [
            "setCompactionInstructions(instruction: string)",
            "void",
            "Update the compaction instructions at runtime.",
          ],
          [
            "setMaxTurns(new_max: number)",
            "void",
            "Update the maximum turn threshold.",
          ],
          [
            "setContextCompactionLimit(new_limit: number)",
            "void",
            "Update how full the context may get before compaction.",
          ],
          [
            "turnComplete()",
            "Promise<void>",
            "Notify the observer that a turn has completed. Increments the turn counter in the store.",
          ],
          [
            "getCurrentTurns()",
            "Promise<number>",
            "Get the current turn count from the store.",
          ],
          [
            "addTokensConsumed(args: TokenConsumptionCounter)",
            "Promise<void>",
            "Add { tokens_in, tokens_out } to the store and emit a token_consumption subscriber event.",
          ],
          [
            "isCompactionImminent()",
            "Promise<boolean>",
            "Returns true when the context has crossed the ESCAPE_COMPACTION_THRESHOLD fraction of CONTEXT_COMPACTION_LIMIT. Used by Agent.ask to compact pre-emptively after tool-call turns.",
          ],
          [
            "recordContext(result)",
            "Promise<void>",
            "Note how full the context was at a model request: its prompt_tokens (else tokens_in) plus tokens_out. Agent.ask calls it after every request. A request with no usage leaves the reading as it was.",
          ],
          [
            "getContextTokens()",
            "Promise<number | undefined>",
            "How full the context was at the latest model request, from the store when it keeps it (getContextTokens?), else from memory. What compaction decides on.",
          ],
          [
            "getCurrentTokenConsumption()",
            "Promise<number>",
            "The tokens spent since the counters were last reset: every request's prompt and reply added up. For billing, not compaction.",
          ],
          [
            "tryCompaction()",
            "Promise<void>",
            "Check if compaction is needed (the context past CONTEXT_COMPACTION_LIMIT) and perform it if so. Summarizes the conversation (a summary cut off at the output limit is continued, an empty one asked for again, and after three empty attempts the summary keeps the person's latest requests instead) and appends the summary as a new message with is_compaction set to true. Calls resetCounters() to reset token and turn counts without deleting messages. The full message history is preserved in the store for frontend display, while Context.getMessages() uses splitAtLastCompaction to ensure the model only sees messages from the latest compaction onward.",
          ],
          [
            "runCompactionNow()",
            "Promise<void>",
            "Same body as tryCompaction() but skips the token-threshold guard. Used by hook handlers via AgentControls.forceCompaction() to compact on demand.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* AGENT                                                              */}
      {/* ================================================================== */}
      <h2 id="agent">Agent</h2>

      <p>
        Orchestrates the core agent loop: prompt the model, check for tool
        calls, execute tools, feed results back, repeat until the model
        responds with text only.
      </p>

      <CodeBlock
        code={`import { Agent } from "glove-core";

const agent = new Agent(store, executor, context, observer, promptMachine);
const result = await agent.ask(userMessage);`}
        language="typescript"
      />

      <h3>Constructor</h3>

      <p>
        <code>
          new Agent(store: StoreAdapter, executor: Executor, context: Context,
          observer: Observer, prompt_machine: PromptMachine)
        </code>
      </p>

      <h3>Methods</h3>

      <PropTable
        headers={["Method", "Returns", "Description"]}
        rows={[
          [
            "ask(message: Message, handOver?: HandOverFunction, signal?: AbortSignal)",
            "Promise<ModelPromptResult>",
            "Run the full agent loop for a user message. Prompts the model, executes any tool calls, loops until the model produces a final text response. Returns the final result with token counts.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* ABORT ERROR                                                        */}
      {/* ================================================================== */}
      <h2 id="abort-error">AbortError</h2>

      <p>
        Custom error class thrown when an agent request is aborted via an{" "}
        <code>AbortSignal</code>. Has <code>name</code> set to{" "}
        <code>&quot;AbortError&quot;</code>.
      </p>

      <CodeBlock
        code={`import { AbortError } from "glove-core";

try {
  await agent.processRequest("Hello", signal);
} catch (err) {
  if (err instanceof AbortError) {
    console.log("Request was aborted.");
  }
}`}
        language="typescript"
      />

      <h3>Constructor</h3>

      <p>
        <code>new AbortError(message?: string)</code>
      </p>

      {/* ================================================================== */}
      {/* DEFERRED PERMISSIONS                                               */}
      {/* ================================================================== */}
      <h2 id="deferred-permissions">Deferred permissions</h2>

      <p>
        A permission prompt does not have to be answered while the turn waits. A display
        manager that will not decide now throws <code>ToolPermissionDeferred</code> from{" "}
        <code>pushAndWait</code>. The turn stops at that tool call: calls before it in the
        same step keep their results, and no result is recorded for it or the calls after
        it. The request rejects with <code>TurnSuspended</code>, whose{" "}
        <code>deferral.data</code> is whatever you passed (such as an approval id) and whose{" "}
        <code>pending</code> are the calls left without a result.
      </p>
      <p>
        Later, possibly in another process, save the person&apos;s decision and resume.
        The call runs (or is refused) without asking again, and the turn continues as if it
        had never stopped. Foundry builds durable approvals on this.
      </p>

      <CodeBlock
        code={`import { DisplayManager, ToolPermissionDeferred, isTurnSuspended } from "glove-core";

class LaterDisplay extends DisplayManager {
  async pushAndWait(slot) {
    if (slot.renderer !== "permission_request") return super.pushAndWait(slot);
    const ticket = await saveForLater(slot.input); // { toolName, toolInput, toolCallId, toolCallUid }
    throw new ToolPermissionDeferred("Waiting for the person.", { ticket });
  }
}

try {
  await agent.processRequest("Email Lena that 8 works");
} catch (err) {
  if (!isTurnSuspended(err)) throw err;
  // err.pending[0] is the send_email call. Nothing ran for it.
}

// Hours later, the person approved:
await store.setPermission("send_email", "granted", input);
const result = await agent.resumeToolCalls(); // runs send_email, then the model carries on`}
        language="typescript"
      />

      <p>
        <code>resumeToolCalls</code> returns <code>undefined</code> when the latest tool step
        has nothing pending, or when the conversation moved on after it (any message other than
        tool results follows it). Use <code>isToolPermissionDeferred</code> and{" "}
        <code>isTurnSuspended</code> rather than <code>instanceof</code> when more than one
        copy of glove-core may be loaded.
      </p>

      {/* ================================================================== */}
      {/* DEFERRED TOOLS                                                     */}
      {/* ================================================================== */}
      <h2 id="deferred-tools">Deferred tools</h2>

      <p>
        Some actions have to come after the model&apos;s reply: ending a call, handing the
        conversation to someone else, closing a session. Run when the model calls them, they
        cut the reply off. Fold the tool with <code>deferred: true</code> and its{" "}
        <code>do</code> runs when the turn ends instead. This section is the reference; the{" "}
        <a href="/docs/deferred-tools">Deferred Tools</a> guide walks through it.
      </p>

      <CodeBlock
        code={`agent.fold({
  name: "end_call",
  description: "End the call. Call it, then say goodbye: it runs after your reply.",
  inputSchema: z.object({ reason: z.string() }),
  deferred: true,
  async do({ reason }) {
    await room.disconnect(reason);
    return { status: "success", data: "The call ended." };
  },
});`}
        language="typescript"
      />

      <ul>
        <li>
          <strong>When the model calls it</strong>, the call&apos;s permission and input are
          checked as usual, so a refusal or a bad input reaches the model while it can still
          react. A call that passes is queued, and the model is answered with an
          acknowledgement that says so (a <code>ToolResult</code> with{" "}
          <code>deferred: true</code>). The loop carries on.
        </li>
        <li>
          <strong>When the turn ends</strong>, the queued calls run in the order they were
          made: after the final response, before <code>turn_end</code> and before{" "}
          <code>processRequest</code> resolves. Permission is not asked for again, and{" "}
          <code>do</code> gets no <code>selection</code>; it does get its <code>call</code>. A call that fails does not fail the
          turn.
        </li>
        <li>
          <strong>What each call did</strong> is saved to history as a message with{" "}
          <code>framework_context: &quot;deferred_tools&quot;</code>. Its text tells the model
          on the next turn; its <code>deferred_tool_results</code> are the same results for
          your UI. <code>isDeferredToolResultsMessage</code> recognises it with any store.
        </li>
        <li>
          <strong>A turn that is aborted or fails</strong> drops its queued calls, and the
          saved message says they did not run. A caller who interrupts the goodbye is not
          hung up on.
        </li>
        <li>
          <strong>A turn suspended at a deferred permission</strong> keeps its queued calls
          for <code>resumeToolCalls</code>, in a new process too. If the conversation moves
          on instead, they are dropped at the next request.
        </li>
      </ul>

      <p>
        Subscribers get <code>tool_use_deferred</code> when a call is queued, and its{" "}
        <code>tool_use_start</code> and <code>tool_use_result</code> when it runs, so each
        call still has exactly one result.
      </p>

      <h3 id="deferred-tool-gates">Waiting for the reply to be delivered</h3>

      <p>
        The loop ends when the model has written its reply, which can be before the person has
        received it. A gate holds the queued calls until your host says the reply has landed:
      </p>

      <CodeBlock
        filename="server.ts"
        code={`const removeGate = agent.addDeferredToolGate?.(async (signal) => {
  await stream.flushed({ signal });   // resolve when the reply has reached the client
});`}
      />

      <p>
        Gates run once per turn, after the final reply, and only when a call is queued. If the
        turn is aborted while a gate waits, the queued calls are dropped and the turn still
        returns its reply.
      </p>

      <h3 id="deferred-tools-voice">Voice and realtime</h3>

      <p>
        <code>GloveVoice</code> registers a gate of its own, so a deferred tool runs after the
        reply&apos;s speech has finished playing. <code>RealtimeSession</code> and{" "}
        <code>RealtimeAgent</code> run their tools themselves and queue deferred calls the same
        way: the model is acknowledged, the call runs when the reply that follows has been
        spoken, and a caller who interrupts that reply cancels it. The{" "}
        <a href="/docs/deferred-tools">Deferred Tools</a> guide covers each runtime, the
        cases where a queued call does not run, and what to defer.
      </p>

      <p>
        A caller that drives the <code>Executor</code> directly opts in with the last argument
        of <code>executeToolStack</code>: <code>{"{ queue }"}</code> collects deferred calls
        instead of running them, and <code>{"{ settling: true }"}</code> runs collected calls
        without asking permission again. Without it a deferred tool runs at once.
      </p>

      {/* ================================================================== */}
      {/* REPLY READERS                                                      */}
      {/* ================================================================== */}
      <h2 id="reply-readers">Reply readers</h2>

      <p>
        A reply reader takes a part of what the agent writes out of its reply
        before anyone reads it. Every subscriber listens to{" "}
        <code>text_delta</code> for itself: a voice pipeline speaks it, a chat
        draws it, a server forwards it. A reader comes before all of them, so
        none of them needs to know about that part.{" "}
        <a href="/docs/terminals">Terminals</a> are read this way.
      </p>

      <CodeBlock
        language="typescript"
        code={`import type { ReplyReader } from "glove-core";

const TOPIC = /^Topic: .*\\n?/;

/** A first line such as "Topic: Trip to Porto" names the chat in the sidebar. Nobody should read or hear it. */
const topicLine: ReplyReader = {
  begin({ continues }) {
    let first = continues ? undefined : "";
    const readable = () => {
      const rest = (first ?? "").replace(TOPIC, "");
      first = undefined;
      return rest ? [rest] : [];
    };
    return {
      // What people may read of this chunk now. Hold back what could still turn out to belong to the line.
      text(chunk) {
        if (first === undefined) return [chunk];
        first += chunk;
        const undecided = !first.includes("\\n") && (first.startsWith("Topic: ") || "Topic: ".startsWith(first));
        return undecided ? [] : readable();
      },
      end: readable,
      // The reply counts and is about to be saved. Say which part of it wasn't for reading.
      async settle(text) {
        const line = continues ? undefined : text.match(TOPIC)?.[0];
        if (!line) return {};
        await saveTopic(line.slice("Topic: ".length).trim()); // yours
        return { parts: [{ kind: "topic", start: 0, end: line.length }] };
      },
      // The request failed and is sent again, or the turn ended without this reply.
      drop() {},
    };
  },
};

const remove = glove.addReplyReader(topicLine);`}
      />

      <ul>
        <li>
          <strong>History keeps the reply as the agent wrote it</strong>, with
          the parts marked in <code>reply_parts</code>. The message that{" "}
          <code>processRequest</code> returns has the readable text.
        </li>
        <li>
          A part can carry a <code>url</code> of what stands in its place, and a{" "}
          <code>note</code> that tells the agent what came of it. With{" "}
          <code>again: true</code> the model is sent back in the same turn, so
          it can put right what the note says was wrong.
        </li>
        <li>
          A reader gets only what the agent says to the person: never its
          reasoning, a tool result, a subagent&apos;s words or a compaction
          summary.
        </li>
        <li>
          When a reply is cut off at the output limit and the model goes on, the
          next reply begins with <code>continues: true</code>.
        </li>
      </ul>

      <p>
        <code>replyText(message)</code> gives a saved message as people read it.
        With a second argument it puts text where a part stood, for a place that
        can&apos;t draw it, and keeps it apart from the words around it.{" "}
        <code>replyPieces(message)</code> gives the text and the parts in order,
        for whoever draws the conversation.
      </p>

      <CodeBlock
        language="typescript"
        code={`import { replyPieces, replyText } from "glove-core";

const text = replyText(message, (part) => part.url);   // "Here you go.\\nhttps://…"

for (const piece of replyPieces(message)) {
  if (typeof piece === "string") drawText(piece);
  else drawPart(piece.kind, piece.url);
}`}
      />

      {/* ================================================================== */}
      {/* MODEL ADAPTER                                                      */}
      {/* ================================================================== */}
      <h2 id="model-adapter">ModelAdapter</h2>

      <p>
        Interface for language model providers. Implement this to connect any
        LLM to Glove.
      </p>

      <CodeBlock
        code={`interface ModelAdapter {
  name: string;
  prompt(
    request: PromptRequest,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal
  ): Promise<ModelPromptResult>;
  setSystemPrompt(systemPrompt: string): void;
}`}
        language="typescript"
      />

      <PropTable
        headers={["Member", "Type", "Description"]}
        rows={[
          ["name", "string", "Display name of the model or provider."],
          [
            "prompt(request, notify, signal?)",
            "Promise<ModelPromptResult>",
            "Send messages and tools to the model. Call notify() to emit streaming events. Returns the complete response with token counts.",
          ],
          [
            "setSystemPrompt(systemPrompt)",
            "void",
            "Store the system prompt for the next request. Glove calls it immediately before every request, so read the prompt synchronously when prompt() is called, before any await; Gloves with different prompts can then share one adapter, even concurrently.",
          ],
        ]}
      />

      <h3>PromptRequest</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "messages",
            "Message[]",
            "The conversation messages to send to the model.",
          ],
          [
            "tools?",
            "Tool<unknown>[]",
            "Optional array of tools the model can invoke.",
          ],
        ]}
      />

      <h3>ModelPromptResult</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "messages",
            "Message[]",
            "Response messages from the model (typically one agent message).",
          ],
          [
            "tokens_in",
            "number",
            "Input tokens consumed by this prompt.",
          ],
          [
            "tokens_out",
            "number",
            "Output tokens generated by this prompt.",
          ],
          [
            "prompt_tokens?",
            "number",
            "The whole prompt, cached or not: how full the context was, which compaction decides on. Set it when tokens_in leaves cached tokens out, as Anthropic and Bedrock count them.",
          ],
          [
            "stop_reason? / output_limit_reached?",
            "string / boolean",
            "Why the reply ended, and whether it stopped at the output token limit. Without them Glove reads the stop_reason of the adapter's response event, and recognises length, max_tokens, MAX_TOKENS and max_output_tokens.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* SUBSCRIBER EVENTS                                                  */}
      {/* ================================================================== */}
      <h2 id="subscriber-events">Subscriber Events</h2>

      <p>
        Every model adapter emits events via the <code>notify</code> callback
        during prompting. These events are fully typed using a discriminated
        union so that subscribers (and custom adapter authors) get compile-time
        safety.
      </p>

      <h3>SubscriberEvent</h3>

      <p>
        A discriminated union of all event shapes. Each variant has a{" "}
        <code>type</code> field plus event-specific data.
      </p>

      <CodeBlock
        code={`type SubscriberEvent =
  // Only to subscribers with modelRequests: true
  | { type: "model_request"; request_id: string; model: string;
      purpose: "turn" | "compaction"; system_prompt: string;
      messages: ReadonlyArray<Message>; tools: ReadonlyArray<ModelRequestTool> }
  | { type: "model_request_end"; request_id: string; model: string; duration_ms: number;
      status: "success" | "error" | "aborted"; error?: string;
      messages?: ReadonlyArray<Message>; tokens_in?: number; tokens_out?: number }
  | { type: "turn_start"; turn_id: string; trigger: "request" | "events" | "resume" }
  | { type: "turn_end"; turn_id: string; trigger: "request" | "events" | "resume";
      status: "success" | "error" | "aborted" | "suspended"; duration_ms: number; error?: string }
  // Streamed events carry the request_id of the model request they belong to
  | { type: "text_delta"; text: string; request_id?: string; reasoning?: boolean }
  | { type: "tool_use"; id: string; uid?: string; name: string; input: unknown; request_id?: string }
  | { type: "model_response"; text: string; tool_calls?: ToolCall[];
      stop_reason?: string; tokens_in?: number; tokens_out?: number; request_id?: string }
  | { type: "model_response_complete"; text: string; tool_calls?: ToolCall[];
      stop_reason?: string; tokens_in?: number; tokens_out?: number; request_id?: string }
  // A failed attempt is sent again; everything streamed under its request_id is void
  | { type: "model_request_retry"; request_id: string; attempt: number; max_retries: number;
      delay_ms: number; error: string; discarded_text: string;
      discarded_tool_calls: Array<{ id: string; uid?: string; name: string }> }
  | { type: "model_response_incomplete"; request_id?: string;
      reason: "output_limit" | "empty" | "declined";
      continued: boolean; call_uid?: string; stop_reason?: string }
  | { type: "tool_use_start"; id?: string; uid?: string; name: string; input: unknown;
      waited_ms: number; actor?: ToolCallActor }
  | { type: "tool_use_deferred"; id?: string; uid?: string; name: string; input: unknown }
  | { type: "tool_use_result"; tool_name: string; call_id?: string; call_uid?: string;
      result: ToolResultData; id?: string; uid?: string; name?: string; duration_ms?: number;
      actor?: ToolCallActor; redacted?: boolean }
  | { type: "tool_use_refused"; id?: string; uid: string; name: string; input: unknown;
      reason: "permission" | "access" | "unavailable" | "guard" | "tool";
      message: string; actor?: ToolCallActor }
  | { type: "compaction_start"; current_token_consumption: number }
  | { type: "compaction_end"; current_token_consumption: number;
      summary_message: Message; consumption: TokenConsumptionCounter }
  | { type: "token_consumption"; consumption: TokenConsumptionCounter }
  | { type: "hook_invoked"; name: string }
  | { type: "skill_invoked"; name: string; source: "user" | "agent"; args?: string }
  | { type: "subagent_invoked"; name: string; prompt: string; call_id?: string; call_uid?: string }
  | { type: "subagent_completed"; name: string; status: "success" | "error";
      message?: string; call_id?: string; call_uid?: string }
  | { type: "inbox_injected"; ids: string[]; tags: string[]; phase: "request" | "loop" }
  // Resolved runtime context snapshots (see Runtime Context)
  | { type: "runtime_context"; messages: Array<Message>; delivery?: "iteration" | "request" | "history" }
  // Events from emitEvent (see Runtime Context → Events)
  | { type: "event_received"; id: string; source: string; kind?: string;
      disposition: "queued" | "woke" | "deferred" | "dropped" | "duplicate"; preview?: string }
  | { type: "event_injected"; ids: string[]; phase: "loop" | "request" | "wake" }
  | { type: "event_dropped"; id: string; reason: "policy" | "expired" }
  | { type: "event_wake_failed"; ids: string[]; message: string }
  // Screens the agent opens (see Terminals)
  | { type: "terminal_draft"; draft: string; request_id?: string; document: unknown }
  | { type: "terminal_dropped"; draft: string;
      reason: "refused" | "cut_off" | "retried"; message?: string }
  | { type: "terminal_opened"; id: string; url: string; draft?: string }
  | { type: "terminal_changed"; id: string; revision: number;
      status: "open" | "resolved" | "expired" | "cancelled" };`}
        language="typescript"
      />

      <h3>Event Reference</h3>

      <PropTable
        headers={["Event", "Emitted by", "Description"]}
        rows={[
          [
            "model_request",
            "PromptMachine",
            "A model call is about to be sent: the system prompt, messages (runtime context at the tail) and tools exactly as the adapter gets them. Only delivered to subscribers that set modelRequests: true, since it carries the whole conversation on every call.",
          ],
          [
            "model_request_end",
            "PromptMachine",
            "The call with that request_id ended: duration, success, error or aborted, the response messages and tokens. Delivered like model_request.",
          ],
          [
            "turn_start",
            "Glove",
            'A turn began. trigger is "request" (processRequest), "events" (queued events woke the agent) or "resume" (resumeToolCalls). A subagent\'s turns arrive inside its parent\'s.',
          ],
          [
            "turn_end",
            "Glove",
            'The turn with that turn_id ended: status "success", "error", "aborted", or "suspended" at a deferred permission, with its duration.',
          ],
          [
            "text_delta",
            "Model adapter (streaming)",
            "Incremental text fragment from the model, without what a reply reader takes out. Use to render streaming text in the UI. Core adds the request_id of the model request it came from. reasoning is true for reasoning an adapter is set to include in the text: a chat may show it, a voice shouldn't say it.",
          ],
          [
            "tool_use",
            "Model adapter (streaming)",
            "The model asked for a tool call, often while still streaming and before the call runs. Contains the tool id, name, parsed input and request_id.",
          ],
          [
            "model_response",
            "Model adapter (non-streaming)",
            "Complete model response in non-streaming mode. Contains text, optional tool_calls, stop_reason, and token counts.",
          ],
          [
            "model_response_complete",
            "Model adapter (streaming)",
            "Final aggregated response after streaming finishes. Same shape as model_response.",
          ],
          [
            "model_request_retry",
            "PromptMachine",
            "A model request failed on a transient error and is sent again after delay_ms, under a new request_id. A UI that adds up text_delta drops what it collected for this request_id (discarded_text) and the calls in discarded_tool_calls: they never run and get no result.",
          ],
          [
            "model_response_incomplete",
            "Agent",
            'The reply stopped at the output token limit ("output_limit"), had no text and no tool calls ("empty"), or was declined by the model or a safety filter ("declined"). continued says whether the model was sent back to go on; it never is after a declined reply. When the cut fell inside a tool call, call_uid names it: that call does not run, and its tool_use_result says why. stop_reason is the provider\'s own word. See "Declined replies" under Supported Providers.',
          ],
          [
            "tool_use_start",
            "Executor",
            "A tool call started running, after the calls ahead of it in the step, its permission check and input validation. waited_ms is the time the permission check (including a person deciding) and validation took. Calls that never run (denied, invalid, unknown, aborted) get a tool_use_result without one.",
          ],
          [
            "tool_use_deferred",
            "Executor",
            "A call to a deferred tool passed its permission check and validation and was queued. Its tool_use_start and tool_use_result arrive when it runs: after the final response, before turn_end. If the turn is aborted or fails, its tool_use_result is aborted and there is no start.",
          ],
          [
            "tool_use_result",
            "Executor",
            "Result of executing a tool. Includes tool_name, call_id, call_uid, and the full ToolResultData.",
          ],
          [
            "tool_use_refused",
            "Executor",
            "A call did not run, or its tool refused it, with a reason; its tool_use_result follows as an error. See Who a call runs for and Tool call guards.",
          ],
          [
            "compaction_start",
            "Observer",
            "Conversation compaction is beginning. Contains current token consumption.",
          ],
          [
            "compaction_end",
            "Observer",
            "Compaction finished. Contains the new context token count, summary message, and exact per-request TokenConsumptionCounter for accounting.",
          ],
          [
            "token_consumption",
            "Observer",
            "Tokens were just added to the running totals. Carries the per-turn TokenConsumptionCounter.",
          ],
          [
            "hook_invoked",
            "Glove",
            "A user-side /name hook handler is about to run.",
          ],
          [
            "skill_invoked",
            "Glove / skill dispatch tool",
            'A skill handler is about to run. source: "user" for /name directive invocations, "agent" when the model called glove_invoke_skill.',
          ],
          [
            "subagent_invoked",
            "Executor",
            "A subagent's child Glove run is about to start. Carries the subagent name and the prompt the model supplied.",
          ],
          [
            "subagent_completed",
            "Executor",
            "Closes the subagent_invoked bracket with a 1:1 guarantee — fired even on abort or factory failure. Both brackets carry the call_id of the glove_invoke_subagent call.",
          ],
          [
            "inbox_injected",
            "Agent",
            'Resolved inbox items were saved to history for the model to read: ids, tags, and phase ("request" before a request\'s message, "loop" at a tool-step boundary).',
          ],
          [
            "runtime_context",
            "Glove",
            'Runtime context providers were read: messages is the resolved snapshot, delivery names which providers ("iteration", "request" or "history"); absent for an unfiltered read.',
          ],
          [
            "event_received",
            "Glove",
            'emitEvent took an event: id, source, kind, preview (the start of its text), and disposition — "queued", "woke", "deferred", "dropped" or "duplicate".',
          ],
          [
            "event_injected",
            "Glove",
            'Queued events were saved to history: ids and phase — "loop" at a tool-step boundary, "request" before a request\'s message, "wake" as the message that started a turn of their own.',
          ],
          [
            "event_dropped",
            "Glove",
            'An event was discarded: reason "policy" or "expired".',
          ],
          [
            "event_wake_failed",
            "Glove",
            "A turn started for queued events failed: ids and the error message.",
          ],
          [
            "terminal_draft",
            "glove-terminals",
            "The agent is writing a terminal in its reply. document is what is complete of it so far, and each event replaces the one before with the same draft. Nothing in a draft works yet, and it has no link.",
          ],
          [
            "terminal_dropped",
            "glove-terminals",
            'A draft goes away: "refused" (message says what is wrong with it), "cut_off" (the reply ended before the terminal did) or "retried" (the request is sent again).',
          ],
          [
            "terminal_opened",
            "glove-terminals",
            "A terminal is open, with its id and link. draft names the one it takes the place of, when it was written in a reply; it arrives once the reply is saved, after model_response_complete.",
          ],
          [
            "terminal_changed",
            "glove-terminals",
            "A terminal was changed, answered or closed: its new revision and status.",
          ],
        ]}
      />

      <h3>SubscriberEventDataMap</h3>

      <p>
        A mapped type that extracts the data shape (everything except{" "}
        <code>type</code>) for each event. Use this when implementing a{" "}
        <code>SubscriberAdapter</code> or handling events in a switch statement.
      </p>

      <CodeBlock
        code={`type SubscriberEventDataMap = {
  [E in SubscriberEvent as E["type"]]: Omit<E, "type">;
};

// Example: SubscriberEventDataMap["text_delta"] = { text: string }`}
        language="typescript"
      />

      <h3>SubscriberAdapter</h3>

      <p>
        Interface for receiving events. Both the React hook subscriber and
        GloveVoice implement this. The <code>record</code> method is generic
        over the event type.
      </p>

      <CodeBlock
        code={`interface SubscriberAdapter {
  record: <T extends SubscriberEvent["type"]>(
    event_type: T,
    data: SubscriberEventDataMap[T],
  ) => Promise<void>;
}`}
        language="typescript"
      />

      <h3 id="custom-adapter">Implementing a Custom Model Adapter</h3>

      <p>
        When building a custom <code>ModelAdapter</code>, you must emit the
        correct events via the <code>notify</code> callback. Here is the
        minimal contract:
      </p>

      <CodeBlock
        code={`import type { ModelAdapter, NotifySubscribersFunction, PromptRequest, ModelPromptResult } from "glove-core";

class MyAdapter implements ModelAdapter {
  name = "my-provider:model-name";
  private systemPrompt?: string;

  setSystemPrompt(systemPrompt: string) {
    this.systemPrompt = systemPrompt;
  }

  async prompt(
    request: PromptRequest,
    notify: NotifySubscribersFunction,
    signal?: AbortSignal,
  ): Promise<ModelPromptResult> {
    // ... call your LLM API ...

    // Non-streaming: emit a single model_response event
    await notify("model_response", {
      text: responseText,
      tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
      stop_reason: finishReason ?? undefined,
      tokens_in: usage.promptTokens,
      tokens_out: usage.completionTokens,
    });

    return { messages: [message], tokens_in: ..., tokens_out: ... };
  }
}`}
        language="typescript"
      />

      <p>For streaming adapters, emit events incrementally:</p>

      <CodeBlock
        code={`// During streaming — emit text fragments as they arrive
notify("text_delta", { text: chunk });

// When a tool call is fully assembled
await notify("tool_use", { id: toolCallId, name: toolName, input: parsedArgs });

// After the stream completes — emit the final aggregated response
await notify("model_response_complete", {
  text: fullText,
  tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
  stop_reason: finishReason ?? undefined,
});`}
        language="typescript"
      />

      <p>
        <strong>Key rules:</strong>
      </p>
      <ul>
        <li>
          Non-streaming adapters emit <code>model_response</code> (one event per prompt call).
        </li>
        <li>
          Streaming adapters emit <code>text_delta</code> for each text
          chunk, <code>tool_use</code> for each completed tool call, and{" "}
          <code>model_response_complete</code> once at the end.
        </li>
        <li>
          <code>stop_reason</code> should be <code>undefined</code> (not{" "}
          <code>null</code>) when unavailable. Use <code>?? undefined</code>{" "}
          to coerce provider SDK nulls.
        </li>
        <li>
          <code>tool_use_result</code>, <code>compaction_start</code>, and{" "}
          <code>compaction_end</code> are emitted by the framework — adapters
          should not emit these.
        </li>
      </ul>

      {/* ================================================================== */}
      {/* STORE ADAPTER                                                      */}
      {/* ================================================================== */}
      <h2 id="store-adapter">StoreAdapter</h2>

      <p>
        Interface for conversation persistence. Implement this to store
        messages, token counts, tasks, and permissions in any backend.
      </p>

      <CodeBlock
        code={`interface StoreAdapter {
  identifier: string;
  getMessages(): Promise<Message[]>;
  appendMessages(msgs: Message[]): Promise<void>;
  getTokenCount(): Promise<number>;
  addTokens(args: TokenConsumptionCounter): Promise<void>;
  getTurnCount(): Promise<number>;
  incrementTurn(): Promise<void>;
  resetCounters(): Promise<void>;
  // Optional — how full the context was at the latest request:
  getContextTokens?(): Promise<number | undefined>;
  setContextTokens?(tokens: number): Promise<void>;
  // Optional — tasks:
  getTasks?(): Promise<Task[]>;
  addTasks?(tasks: Task[]): Promise<void>;
  updateTask?(taskId: string, updates: Partial<Task>): Promise<void>;
  // Optional — permissions (input-aware):
  getPermission?(toolName: string, input?: unknown): Promise<PermissionStatus>;
  setPermission?(toolName: string, status: PermissionStatus, input?: unknown): Promise<void>;
  // Optional — inbox:
  getInboxItems?(): Promise<InboxItem[]>;
  addInboxItem?(item: InboxItem): Promise<void>;
  updateInboxItem?(
    itemId: string,
    updates: Partial<Pick<InboxItem, "status" | "response" | "resolved_at">>,
  ): Promise<void>;
  getResolvedInboxItems?(): Promise<InboxItem[]>;
  // Optional — subagent stores:
  createSubAgentStore?(namespace: string, durable?: boolean): Promise<StoreAdapter>;
  // Optional — issue tool call ids:
  newToolCallUid?(call: ToolCallSeed): string | Promise<string>;
}

interface TokenConsumptionCounter {
  tokens_in: number;
  tokens_out: number;
}`}
        language="typescript"
      />

      <PropTable
        headers={["Member", "Type", "Description"]}
        rows={[
          [
            "identifier",
            "string",
            "Unique identifier for the store instance (typically a session ID).",
          ],
          [
            "getMessages()",
            "Promise<Message[]>",
            "Retrieve all conversation messages.",
          ],
          [
            "appendMessages(msgs)",
            "Promise<void>",
            "Append messages to the history.",
          ],
          [
            "getTokenCount()",
            "Promise<number>",
            "Get the cumulative token count.",
          ],
          [
            "addTokens(args)",
            "Promise<void>",
            "Add { tokens_in, tokens_out } to the cumulative counts. getTokenCount() still returns a single sum.",
          ],
          [
            "getTurnCount()",
            "Promise<number>",
            "Get the current turn count.",
          ],
          [
            "incrementTurn()",
            "Promise<void>",
            "Increment the turn counter.",
          ],
          [
            "resetCounters()",
            "Promise<void>",
            "Reset token and turn counts to zero without deleting messages. Called during compaction to reset thresholds while preserving the full message history in the store.",
          ],
          [
            "getContextTokens?() / setContextTokens?(tokens)",
            "Promise<number | undefined> / Promise<void>",
            "How full the context was at the latest model request. Optional: a store that keeps it lets a new process (a Foundry run) decide on compaction before its first request. MemoryStore implements both.",
          ],
          [
            "getTasks?()",
            "Promise<Task[]>",
            "Retrieve all tasks. Optional. Enables the built-in task tool when present.",
          ],
          [
            "addTasks?(tasks)",
            "Promise<void>",
            "Add tasks. Optional.",
          ],
          [
            "updateTask?(taskId, updates)",
            "Promise<void>",
            "Update a task by ID. Optional.",
          ],
          [
            "getPermission?(toolName, input?)",
            "Promise<PermissionStatus>",
            "Check permission status for a specific (tool, input) pair. The Executor passes the model-supplied input on every call; the store decides whether to scope decisions per-input or treat all calls to a tool the same. Optional.",
          ],
          [
            "setPermission?(toolName, status, input?)",
            "Promise<void>",
            "Persist a permission decision for a specific (tool, input) pair. Called by the Executor after the user resolves a permission_request prompt. Optional.",
          ],
          [
            "getInboxItems?()",
            "Promise<InboxItem[]>",
            "Retrieve all inbox items. Optional. See the Inbox guide.",
          ],
          [
            "addInboxItem?(item)",
            "Promise<void>",
            "Persist a new inbox item. Optional.",
          ],
          [
            "updateInboxItem?(itemId, updates)",
            "Promise<void>",
            "Mutate an inbox item's status / response / resolved_at. Optional.",
          ],
          [
            "getResolvedInboxItems?()",
            "Promise<InboxItem[]>",
            "Retrieve only items in the resolved status. Optional.",
          ],
          [
            "createSubAgentStore?(namespace, durable?)",
            "Promise<StoreAdapter>",
            "Derive a child store for a subagent. With durable: false (default) every invocation returns a fresh store; with durable: true the same child store is returned for the same namespace so the subagent accumulates history across calls. Optional — when absent, subagent factories must construct their own store.",
          ],
          [
            "newToolCallUid?(call)",
            "string | Promise<string>",
            "Issue the uid for a tool call, given { tool_name, input_args, id? }. A store that implements it is where tool call ids come from, unless toolCallIds was given to Glove. Optional — when absent, ids are random. See Tool call identity.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* MEMORY STORE                                                       */}
      {/* ================================================================== */}
      <h2 id="memory-store">MemoryStore</h2>

      <p>
        In-process implementation of <code>StoreAdapter</code> shipped with{" "}
        <code>glove-core</code>. Used as the default store when{" "}
        <code>Glove</code> is constructed without one. All data lives in
        memory and is lost when the instance is garbage-collected — perfect
        for prototypes, scripts, tests, and short-lived sessions.
      </p>

      <p>
        <code>MemoryStore</code> implements every optional method, including{" "}
        <code>createSubAgentStore</code>, so subagents work out of the box
        without any extra setup. With <code>durable: true</code>, derived
        sub-stores are cached per namespace so a subagent can carry message
        history across invocations within the same parent process.
      </p>

      <CodeBlock
        code={`import { MemoryStore } from "glove-core";

const store = new MemoryStore("session-1");

// Sub-stores
const ephemeral = await store.createSubAgentStore("reviewer");           // fresh per call
const durable = await store.createSubAgentStore("planner", true);        // cached per namespace`}
        language="typescript"
      />

      <h3>Constructor</h3>

      <p>
        <code>new MemoryStore(identifier: string)</code>
      </p>

      {/* ================================================================== */}
      {/* SUBSCRIBER ADAPTER                                                 */}
      {/* ================================================================== */}
      <h2 id="subscriber-adapter">SubscriberAdapter</h2>

      <p>
        Interface for observing agent events. <code>record</code> is generic
        over the event type via <code>SubscriberEventDataMap</code>, so the
        compiler enforces that the data shape matches the event name.
      </p>

      <CodeBlock
        code={`interface SubscriberAdapter {
  record: <T extends SubscriberEvent["type"]>(
    event_type: T,
    data: SubscriberEventDataMap[T],
  ) => Promise<void>;
}`}
        language="typescript"
      />

      <PropTable
        headers={["Member", "Type", "Description"]}
        rows={[
          [
            "record(event_type, data)",
            "Promise<void>",
            "Called whenever an event occurs. The event_type discriminates the data shape via the SubscriberEventDataMap.",
          ],
        ]}
      />

      <p>
        For the full list of events and payload shapes, see the{" "}
        <a href="#subscriber-events">SubscriberEvent reference</a> above.
      </p>

      {/* ================================================================== */}
      {/* MESSAGE                                                            */}
      {/* ================================================================== */}
      <h2 id="message">Message</h2>

      <p>
        Represents a single message in the conversation history.
      </p>

      <CodeBlock
        code={`interface Message {
  sender: "user" | "agent";
  id?: string;
  text: string;
  pre_modified_text?: string;
  content?: ContentPart[];
  tool_results?: ToolResult[];
  tool_calls?: ToolCall[];
  is_compaction?: boolean;
  is_compaction_request?: boolean;
  is_skill_injection?: boolean;
  reasoning_content?: string;
  reply_parts?: ReplyPart[];
}`}
        language="typescript"
      />

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "sender",
            '"user" | "agent"',
            "Who sent the message.",
          ],
          [
            "id?",
            "string",
            "Optional unique identifier for the message.",
          ],
          [
            "text",
            "string",
            "The text content of the message. After hooks rewrite a user turn, this holds the rewritten text.",
          ],
          [
            "pre_modified_text?",
            "string",
            "Original user text before any hook rewrite. Useful for transcript renderers that want to show the user what they actually typed.",
          ],
          [
            "content?",
            "ContentPart[]",
            "Optional multimodal content parts (images, documents, etc.).",
          ],
          [
            "tool_results?",
            "ToolResult[]",
            "Tool execution results attached to this message (agent messages responding to tool calls).",
          ],
          [
            "tool_calls?",
            "ToolCall[]",
            "Tool calls the model wants to execute (present in agent messages).",
          ],
          [
            "is_compaction?",
            "boolean",
            "When true, marks this message as a compaction summary. Context.getMessages() uses this flag to split the history at the last compaction point, so the model only sees messages from the most recent compaction onward.",
          ],
          [
            "is_compaction_request?",
            "boolean",
            "Internal marker on the synthetic user message that prompts the model for a compaction summary.",
          ],
          [
            "is_skill_injection?",
            "boolean",
            "When true, marks this message as a synthetic user turn produced by a /skill invocation (see Hooks, Skills & Mentions). Use it in transcript renderers to distinguish injected context from real user turns.",
          ],
          [
            "reasoning_content?",
            "string",
            "Provider-emitted reasoning trace captured by the OpenAI-compat adapter (when reasoning is enabled) or the MiMo adapter. DeepSeek V4 and MiMo require this to be echoed back on subsequent tool-calling turns — the adapters handle that round-trip automatically.",
          ],
          [
            "reply_parts?",
            "ReplyPart[]",
            "Stretches of text that aren't for reading, because something else stands in their place: kind, start, end, and optionally id, url and note. text keeps the reply as the agent wrote it; replyText(message) gives what people read. See Reply readers.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* CONTENT PART                                                       */}
      {/* ================================================================== */}
      <h2 id="content-part">ContentPart</h2>

      <p>
        Represents a multimodal content element within a message.
      </p>

      <CodeBlock
        code={`interface ContentPart {
  type: "text" | "image" | "video" | "document";
  text?: string;
  source?: {
    type: string;
    media_type: string;
    data?: string;
    url?: string;
  };
}`}
        language="typescript"
      />

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "type",
            '"text" | "image" | "video" | "document"',
            "The type of content.",
          ],
          [
            "text?",
            "string",
            'Text content. Used when type is "text".',
          ],
          [
            "source?",
            "object",
            "Source information for binary content. Contains type, media_type, and either data (base64) or url.",
          ],
          [
            "source.type",
            "string",
            'Source type (e.g., "base64", "url").',
          ],
          [
            "source.media_type",
            "string",
            'MIME type (e.g., "image/png", "application/pdf").',
          ],
          [
            "source.data?",
            "string",
            "Base64-encoded content data.",
          ],
          [
            "source.url?",
            "string",
            "URL pointing to the content.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* TOOL TYPES                                                         */}
      {/* ================================================================== */}
      <h2 id="tool">Tool</h2>

      <p>
        The core tool interface used by the <code>Executor</code>. This is the
        runtime representation, distinct from <code>ToolConfig</code> in{" "}
        <code>glove-react</code> which adds the <code>render</code> property.
      </p>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          ["name", "string", "Unique tool name."],
          ["description", "string", "Description for the model."],
          [
            "input_schema?",
            "z.ZodType<I>",
            "Zod schema for input validation and JSON Schema generation. Provide either input_schema or jsonSchema.",
          ],
          [
            "jsonSchema?",
            "Record<string, unknown>",
            "Raw JSON Schema for tools bridged from MCP / OpenAPI / etc. Skips local validation. Provide either input_schema or jsonSchema.",
          ],
          [
            "requiresPermission?",
            "boolean | ((input: I, call?: ToolCallContext) => boolean | Promise<boolean>)",
            "Permission gate. boolean applies to every call; (input, call) => boolean | Promise<boolean> is awaited on every call and decides per-input whether a check is needed. The Executor consults the store via getPermission(name, input) when the gate is on.",
          ],
          [
            "rememberPermission?",
            "boolean",
            "Whether an answer also holds for the same call made again. Defaults to true: the store keeps a yes or a no for this input. With false every call is asked about, however often it is made. Use it for what must not happen twice on one yes, such as a payment or a message.",
          ],
          [
            "access?",
            "\"read\" | \"write\"",
            "Whether a call reads records or changes them. With an actor whose access dial for this tool has write none, a write call is refused. See Who a call runs for.",
          ],
          [
            "redact?",
            "(result, { input, call }) => ToolResultData",
            "Filters every result before the model sees it: show, redact or omit records that are not the caller's. If it throws, the result is withheld. See Who a call runs for.",
          ],
          [
            "unAbortable?",
            "boolean",
            "When true, the tool runs to completion despite abort signals. Essential for tools that perform mutations the user has committed to (e.g. checkout, payment).",
          ],
          [
            "deferred?",
            "boolean",
            "When true, calls to this tool are queued and run when the turn ends. The agent loop, GloveVoice, RealtimeSession and RealtimeAgent all honour it. A caller that runs the Executor itself runs the tool at once unless it passes a deferral to executeToolStack.",
          ],
          [
            "run(input, handOver?, signal?, selection?, call?)",
            "Promise<ToolResultData>",
            "Execute the tool with input parsed and validated by input_schema when provided. jsonSchema-only tools receive raw arguments and must validate in the implementation or bridged service. handOver delegates to the renderer / display stack. signal is the active request's AbortSignal — forward it into long-running internal work (e.g. a child Glove run) so abort propagates. Tools marked unAbortable should ignore signal. selection is the calling request's tool-selection context. call is the ToolCallContext of the call being run: { uid, id?, name }.",
          ],
          [
            "generateSummary?(args)",
            "(args: unknown) => Promise<string>",
            "Optional. Called by the Executor after run() resolves when the result includes generateSummaryArgs. The returned string lands on result.summary and is swapped in for data in older messages when enableToolResultSummary is on.",
          ],
        ]}
      />

      <h2 id="tool-call">ToolCall</h2>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          ["tool_name", "string", "Name of the tool to invoke."],
          [
            "input_args",
            "unknown",
            "Arguments to pass to the tool (validated against the tool's input schema at runtime).",
          ],
          [
            "id?",
            "string",
            "The provider's identifier for the call. It is sent back to the provider with the result. Some providers repeat ids across turns, and some calls have none.",
          ],
          [
            "uid?",
            "string",
            "The call's identifier inside Glove, issued by the id source you chose (random tc_… by default). Unique, never sent to a provider, and saved with the call, so it is the same after a restart. Set on every call Glove runs; absent only in history saved by older versions.",
          ],
        ]}
      />

      <h2 id="tool-result">ToolResult</h2>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "tool_name",
            "string",
            "Name of the tool that produced this result.",
          ],
          [
            "call_id?",
            "string",
            "The provider id of the call this result answers.",
          ],
          [
            "call_uid?",
            "string",
            "The uid of the call this result answers. Use toolResultAnswers(result, call) to match the two: it compares uids when both sides have one and falls back to the provider id for older history.",
          ],
          [
            "result",
            "ToolResultData",
            "The execution result. See ToolResultData below.",
          ],
        ]}
      />

      <h2 id="tool-call-identity">Tool call identity</h2>

      <p>
        A tool call has two identifiers. <code>id</code> is the provider&apos;s: Glove sends
        it back with the result so the model can pair the two, but a provider may repeat an
        id in a later turn, and some calls have none. <code>uid</code> is the one Glove
        works with. It is issued when the model makes the call, by an id source you
        choose, never sent to a provider, and saved with the call. The result carries it as <code>call_uid</code>, and the{" "}
        <code>tool_use</code>, <code>tool_use_start</code>, <code>tool_use_deferred</code> and{" "}
        <code>tool_use_result</code> events carry it too.
      </p>

      <p>
        A tool is told which call it is running for. <code>do</code> receives a{" "}
        <code>ToolCallContext</code> as its last argument, and so does a{" "}
        <code>requiresPermission</code> function. A permission request names the call as{" "}
        <code>toolCallUid</code>.
      </p>

      <CodeBlock
        code={`import type { ToolCallContext } from "glove-core";

glove.fold({
  name: "charge_card",
  description: "Charge the customer's card.",
  inputSchema: z.object({ amountCents: z.number().int().positive() }),
  requiresPermission: true,
  async do(input, _display, _glove, _signal, _selection, call) {
    // call: { uid: "tc_…", id?: "call_7", name: "charge_card" }
    const receipt = await payments.charge(input.amountCents, {
      idempotencyKey: call?.uid,
    });
    return { status: "success", data: receipt };
  },
});`}
        language="typescript"
      />

      <p>
        The uid stays the same for as long as the call exists:
      </p>

      <ul>
        <li>
          A <code>do</code> that throws is retried with the same <code>call</code>, so the
          uid works as an idempotency key.
        </li>
        <li>
          A call that waits on a{" "}
          <a href="#deferred-permissions">deferred permission</a> has the same uid when it
          resumes, in another process if need be. Store the uid with the decision and the
          tool can check that the decision it finds was made for its own call.
        </li>
        <li>
          A <a href="#deferred-tools">deferred tool</a> gets the uid of the call the model
          made, and its outcome names that uid.
        </li>
      </ul>

      <p>
        To pair calls with results yourself, use{" "}
        <code>toolResultAnswers(result, call)</code>. It compares uids when both sides have
        one and falls back to the provider id, so history saved before uids existed still
        matches. <code>call</code> is absent when something other than Glove invokes a
        tool&apos;s <code>run</code> directly without passing one.
      </p>

      <h3 id="tool-call-id-source">Where the uid comes from</h3>

      <p>
        Glove does not decide what a uid is. It asks an id source once per call and does the
        rest: saving the uid with the call, putting it on the result, the events and the
        permission request, and handing it to the tool. The source is a{" "}
        <code>ToolCallIdAdapter</code>:
      </p>

      <CodeBlock
        code={`interface ToolCallIdAdapter {
  // call: { tool_name, input_args, id? }  (id is the provider's, when it gave one)
  newToolCallUid(call: ToolCallSeed): string | Promise<string>;
}`}
        language="typescript"
      />

      <p>Glove picks the source in this order:</p>

      <ol>
        <li>
          <strong><code>toolCallIds</code> given to Glove.</strong> Use it when ids come
          from somewhere other than the conversation store: a run id, a request id, an id
          service.
        </li>
        <li>
          <strong>The store</strong>, when it implements <code>newToolCallUid</code>. Use it
          when the store owns the record of calls, for example a database that issues the
          key for each row.
        </li>
        <li>
          <strong><code>defaultToolCallIds</code></strong>: a random <code>tc_…</code> value.
          It needs no storage and works in a browser and in Node.
        </li>
      </ol>

      <CodeBlock
        code={`import { Glove, type StoreAdapter, type ToolCallIdAdapter } from "glove-core";

// 1. An explicit source.
const toolCallIds: ToolCallIdAdapter = {
  newToolCallUid: (call) => \`\${runId}:\${call.tool_name}:\${nextSequence()}\`,
};
new Glove({ model, store, toolCallIds, systemPrompt, compaction_config });

// 2. A store that issues ids. Nothing else to configure.
class PostgresStore implements StoreAdapter {
  async newToolCallUid(call) {
    const { rows } = await this.db.query(
      "insert into tool_calls (conversation_id, tool_name) values ($1, $2) returning id",
      [this.identifier, call.tool_name],
    );
    return String(rows[0].id);
  }
  // getMessages, appendMessages, ...
}
new Glove({ model, store: new PostgresStore(conversationId), systemPrompt, compaction_config });`}
        language="typescript"
      />

      <p>
        A uid must be a non-empty string, unique among the calls that can meet in one store,
        and safe to save as plain data. The source may be slow: events still reach
        subscribers in the order the model adapter sent them. If it fails, the request fails
        and no tool runs.
      </p>

      <p>
        The built agent exposes the source it resolved as <code>agent.toolCallIds</code>.{" "}
        <code>RealtimeSession</code>, <code>RealtimeAgent</code> and Foundry ask it for
        every call they run, so one choice covers text, voice and realtime. Glove saves the
        uid through <code>appendMessages</code> as part of the call, so a store that keeps
        calls and results as they are given needs no change. A store that copies call
        fields into columns one by one has to copy <code>uid</code> and{" "}
        <code>call_uid</code> too. To issue a uid yourself, outside Glove&apos;s loop, use{" "}
        <code>issueToolCallUid(agent.toolCallIds, call)</code>.
      </p>

      <h2 id="tool-call-actor">Who a call runs for</h2>

      <p>
        A single-player agent acts for one person and needs none of this. Once an agent acts
        among other people, through a scoped child instance or across a mesh, set{" "}
        <code>actor</code> on the Glove config: one value, or a function asked once per call.
        Every call&apos;s context then carries <code>call.actor</code>: the acting instance,
        the instances it was sent out from, who asked, the mesh thread, and the access dials
        for this tool. Foundry fills it in for you; see{" "}
        <a href="/foundry/docs/multiplayer">multiplayer instances</a>.
      </p>

      <CodeBlock
        language="typescript"
        code={`import { canRead, canWrite, MemoryRecordOwnerStore, recordOwnershipOf, ToolCallRefused } from "glove-core";

new Glove({
  // ...
  actor: (call) => ({
    instanceId: "maya.sam",
    parents: ["maya"],
    authority: { kind: "person", outside: true },
    access: grants[call.tool_name], // { read: "none" | "mine" | "all", write: ... }
  }),
  recordOwners: new MemoryRecordOwnerStore(), // who created which record
});

const owned = (call, events) => recordOwnershipOf(call, events.map((e) => ({ app: "calendar", id: e.id })));

glove.fold({
  name: "create_event",
  access: "write",
  async do(input) {
    const event = await calendar.create(input);
    // Listed as created: Glove claims it for the acting instance.
    return { status: "success", data: event, records: [{ app: "calendar", id: event.id, action: "created" }] };
  },
});

glove.fold({
  name: "list_events",
  access: "read",
  async do() { return { status: "success", data: await calendar.list() }; },
  redact: async (result, { call }) => {
    const ownership = await owned(call, result.data);
    return {
      ...result,
      data: result.data.map((event, i) => canRead(call.actor?.access, ownership[i]) ? event : { id: event.id, busy: true }),
    };
  },
});

glove.fold({
  name: "edit_event",
  access: "write",
  async do(input, _d, _g, _s, _sel, call) {
    const event = await calendar.get(input.id);
    const [ownership] = await owned(call, [event]);
    if (!canWrite(call.actor?.access, ownership)) throw new ToolCallRefused(\`Event \${input.id} is not yours to edit.\`);
    return { status: "success", data: await calendar.update(input) };
  },
});`}
      />

      <p>
        Write is never wider than read (<code>accessGrant</code> throws otherwise). Glove
        refuses a call itself when <code>read</code> is <code>none</code>, or when{" "}
        <code>write</code> is <code>none</code> on a tool marked <code>access: &quot;write&quot;</code>.
        Telling <em>mine</em> from others is the tool&apos;s job, and{" "}
        <code>recordOwners</code> does the bookkeeping: before <code>redact</code> runs, Glove
        claims every record a successful call lists in <code>result.records</code> with{" "}
        <code>action: &quot;created&quot;</code> for the acting instance. The first claim wins, so a
        later call cannot take over a record another instance created.{" "}
        <code>recordOwnershipOf(call, refs)</code> answers <code>mine</code>,{" "}
        <code>others</code> or <code>undetermined</code> for each <code>{"{ app?, id }"}</code>, and{" "}
        <code>canRead</code> and <code>canWrite</code> turn that into a decision. A record no one
        claimed (it predates the store, or was made outside Glove) is{" "}
        <code>undetermined</code>, which only <code>all</code> reaches.
      </p>

      <p>
        A <code>RecordOwnerStore</code> is two methods,{" "}
        <code>claim(claims, scope?)</code> and <code>owners(refs, scope?)</code>; implement it over
        your database to keep claims across restarts (Foundry ships{" "}
        <code>FileRecordOwnerStore</code> and scopes claims by workspace). Without a store, pass the
        stamps your records carry as the third argument,{" "}
        <code>recordOwnershipOf(call, refs, stamps)</code>, with stamps written by{" "}
        <code>recordStamp(call)</code>; they are used for any record the store has no claim on. With
        no actor every record reads as <code>mine</code>. If a claim fails, the call still
        succeeds and the record stays <code>undetermined</code>, which narrows access rather than
        widening it. A call&apos;s context also carries <code>call.ownership</code>, the lookup{" "}
        <code>recordOwnershipOf</code> uses; it is absent without a store or an actor.
      </p>

      <p>
        Every refusal emits <code>tool_use_refused</code> with a reason:{" "}
        <code>permission</code>, <code>access</code>, <code>unavailable</code> (the tool was
        not offered to this request), <code>guard</code> (a{" "}
        <a href="#tool-call-guards">tool call guard</a> said no) or <code>tool</code> (it threw{" "}
        <code>ToolCallRefused</code>, which is never retried). A result can list the{" "}
        <code>records</code> it touched, and <code>toolCallLedgerSubscriber(ledger)</code>{" "}
        writes one row per call to a <code>ToolCallLedger</code>{" "}
        (<code>MemoryToolCallLedger</code> for development).
      </p>

      <h2 id="tool-call-guards">Tool call guards</h2>

      <p>
        A guard is a rule for every tool call, whichever tool it is for. It is
        asked before the call runs and can refuse it with a message for the
        model. A <a href="/docs/vault">vault</a> uses one to keep references to
        secrets out of tools that don&apos;t take them.
      </p>

      <CodeBlock
        language="typescript"
        code={`const remove = glove.addToolCallGuard(({ tool, input, call }) => {
  if (tool.name === "send_email" && !insideOffice(input)) {
    return { message: "This agent writes to people in the office only." };
  }
  // Return nothing to let the call go on.
});`}
      />

      <ul>
        <li>
          A guard comes after the actor&apos;s access and before the permission
          gate, so nobody is asked to approve a call that would be refused
          anyway. It is asked once per call, retries included.
        </li>
        <li>
          <code>input</code> is what the model wrote. The tool&apos;s schema
          hasn&apos;t checked it yet.
        </li>
        <li>
          A guard that throws stops the call: a check that couldn&apos;t be made
          hasn&apos;t been passed.
        </li>
        <li>
          <code>tool_use_refused</code> reports the refusal with the reason{" "}
          <code>guard</code>.
        </li>
        <li>
          <code>call.program</code> is <code>true</code> when a program that the
          agent wrote makes the call, such as code in a REPL. Its arguments can
          hold text that the program read somewhere.
        </li>
      </ul>

      <p>
        Realtime and voice sessions and Foundry&apos;s REPL ask the guards too.
        A runtime of your own that runs the agent&apos;s tools itself asks with{" "}
        <code>glove.guardToolCall({"{ tool, input, call }"})</code>, which
        resolves to the refusal, or to <code>undefined</code>.
      </p>

      <h2 id="host-tool-calls">Calls the host makes itself</h2>

      <p>
        <code>agent.runToolCall()</code> runs one of the agent&apos;s tools
        outside the loop, for a button that carries a call out. The call passes
        every check a call of the model&apos;s does: access, guards, permission,
        input and redaction. Subscribers hear of it. The result is returned and
        saved nowhere, and the call doesn&apos;t wait for a running turn. The
        types make it optional, because a wrapper around an agent may not have
        it.
      </p>

      <CodeBlock
        language="typescript"
        code={`const result = await agent.runToolCall?.(
  { name: "place_order", input: { item: "beans", count: 2 }, uid: \`press:\${press.id}\` },
  {
    approved: true,                                   // they pressed a button that says what it does
    authority: { kind: "person", id: user.id },       // who asked for it
    retries: 0,                                       // at most once, even if the tool throws
  },
);
if (result?.status !== "success") show(result?.message ?? "That didn't work.");`}
      />

      <p>
        <code>approved: true</code> stands in for a permission nobody has given
        or denied yet, for this call only. It never gets past a denied one.
      </p>

      <h2 id="tool-result-data">ToolResultData</h2>

      <p>
        The shape of the <code>result</code> field on a{" "}
        <code>ToolResult</code>. Contains the data returned by the tool,
        a status indicator, an optional error message, and an optional
        client-only rendering payload.
      </p>

      <CodeBlock
        code={`interface ToolResultData {
  status: "success" | "error" | "aborted";
  data: unknown;                 // Sent to the AI model
  message?: string;              // Error / abort message
  renderData?: unknown;          // Client-only — NOT sent to model, used by renderResult
  summary?: string;              // Set by the Executor from generateSummary — swapped in for data in older context when enableToolResultSummary is on
  generateSummaryArgs?: unknown; // Opaque args passed to the tool's generateSummary handler
}`}
        language="typescript"
      />

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "status",
            '"success" | "error" | "aborted"',
            'Outcome of the tool. The Executor synthesizes "aborted" results when an abort signal interrupts an abortable tool.',
          ],
          [
            "data",
            "unknown",
            "The tool's return value. This is the data sent to the AI model as the tool result.",
          ],
          [
            "message?",
            "string",
            "Error message describing what went wrong. Typically present when status is \"error\".",
          ],
          [
            "renderData?",
            "unknown",
            "Client-only data for rendering tool results from history. Model adapters explicitly strip this field before sending to the AI — safe for sensitive client-only data like email addresses or UI state. Used by the renderResult function in glove-react tools.",
          ],
          [
            "summary?",
            "string",
            "Compact string description of the result. Set by the Executor after run()/do() resolves, by calling the tool's generateSummary(generateSummaryArgs). When the Glove was constructed with enableToolResultSummary: true, the PromptMachine substitutes summary for data on every tool result older than the most recent user message before sending to the model. Untouched in the store and in renderers.",
          ],
          [
            "generateSummaryArgs?",
            "unknown",
            "Opaque payload the tool's do() returns to drive its generateSummary handler — e.g. the line range it just read, the URL it just fetched, the query it just executed. Omit it to skip summary generation for a given call.",
          ],
        ]}
      />

      <p>
        Model adapters (Anthropic, OpenAI-compat) explicitly destructure and
        only send <code>data</code>, <code>status</code>, and{" "}
        <code>message</code> to the API. The <code>renderData</code> field
        is preserved in the message store for client-side rendering via{" "}
        <code>renderResult</code> but is never sent to the AI model.
      </p>

      {/* ================================================================== */}
      {/* TOOL RESULT SUMMARIES                                              */}
      {/* ================================================================== */}
      <h2 id="tool-result-summaries">Tool result summaries</h2>

      <p>
        Long-running agents that read files, fetch URLs, or run queries blow
        through tokens fast — the model rarely needs the full payload of a
        tool call once a few turns have passed. Tool result summaries are an
        opt-in optimization: each tool produces a compact description of what
        it did, and that description is what older context carries instead of
        the raw payload.
      </p>

      <p>
        The mechanism has three coordinated pieces:
      </p>

      <ol>
        <li>
          <strong>Tool returns <code>generateSummaryArgs</code>.</strong> The
          tool&apos;s <code>do()</code> includes whatever the summary handler
          needs (line range, URL, query, row count) on the result.
        </li>
        <li>
          <strong>Executor calls <code>generateToolSummary</code>.</strong>{" "}
          After <code>do()</code> resolves, if the tool defined a{" "}
          <code>generateToolSummary</code> handler and the result has{" "}
          <code>generateSummaryArgs</code>, the Executor awaits it and
          assigns the returned string to <code>result.summary</code>.
        </li>
        <li>
          <strong>PromptMachine swaps <code>data</code> for{" "}
          <code>summary</code> in older context.</strong>{" "}
          When <code>Glove</code> is constructed with{" "}
          <code>enableToolResultSummary: true</code>,{" "}
          <code>PromptMachine.summarizeOlderToolResults</code> rewrites every
          tool result that sits at or before the most recent non-tool user
          message: <code>result.data</code> is replaced with{" "}
          <code>result.summary</code>. Tool results from the current turn are
          untouched, so the model still has full fidelity for what it just
          asked about.
        </li>
      </ol>

      <CodeBlock
        filename="file-read.tool.ts"
        language="typescript"
        code={`import { z } from "zod";
import type { GloveFoldArgs } from "glove-core";

export const readFile: GloveFoldArgs<{ path: string; from?: number; to?: number }> = {
  name: "read_file",
  description: "Read a slice of a file.",
  inputSchema: z.object({
    path: z.string(),
    from: z.number().optional(),
    to: z.number().optional(),
  }),
  async do(input) {
    const content = await fs.readFile(input.path, "utf8");
    const slice = sliceLines(content, input.from, input.to);
    return {
      status: "success",
      data: slice,
      // What the summary handler needs to describe this call later.
      generateSummaryArgs: { path: input.path, from: input.from, to: input.to, lineCount: slice.split("\\n").length },
    };
  },
  async generateToolSummary(args) {
    const { path, from, to, lineCount } = args as { path: string; from?: number; to?: number; lineCount: number };
    const range = from != null || to != null ? \` lines \${from ?? 1}-\${to ?? "EOF"}\` : "";
    return \`Read \${path}\${range} (\${lineCount} lines).\`;
  },
};`}
      />

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`const agent = new Glove({
  store: new MemoryStore("session"),
  model: createAdapter({ provider: "anthropic" }),
  displayManager: new DisplayManager(),
  systemPrompt: "You are a helpful assistant.",
  compaction_config: { compaction_instructions: "Summarize so far." },
  enableToolResultSummary: true,
})
  .fold(readFile)
  .build();`}
      />

      <h3>What the model sees</h3>

      <p>
        Imagine the agent has executed <code>read_file</code> three turns ago
        and again on the current turn. With{" "}
        <code>enableToolResultSummary: true</code>:
      </p>

      <ul>
        <li>
          The <strong>older</strong> <code>read_file</code> result is sent as{" "}
          <code>Read src/lib/auth.ts lines 40-120 (81 lines).</code> — the
          summary, not the file contents.
        </li>
        <li>
          The <strong>current turn&apos;s</strong> <code>read_file</code>{" "}
          result is sent with the full file slice intact, so the model can
          reason about it.
        </li>
      </ul>

      <p>
        The store keeps both <code>data</code> and <code>summary</code>{" "}
        untouched on every result, so re-renders, transcripts, and
        post-hoc analytics still have the full record. Only the array of
        messages handed to the model adapter is rewritten.
      </p>

      <h3>Opt-in per tool</h3>

      <p>
        Tools that omit <code>generateToolSummary</code>, or omit{" "}
        <code>generateSummaryArgs</code> on a particular call, leave{" "}
        <code>summary</code> unset. The pruner only substitutes when{" "}
        <code>summary</code> is a non-empty string, so partially-instrumented
        tool catalogues still work — instrumented tools shrink in older
        context, uninstrumented tools keep their original data.
      </p>

      <h3>Compaction vs summaries</h3>

      <p>
        Compaction collapses an entire run of messages into a single summary
        message once token use crosses a threshold (see{" "}
        <a href="#observer">Observer</a>). Tool result summaries shrink
        individual tool payloads on every turn before compaction would have
        fired. The two compose: tool summaries delay the point at which the
        Observer needs to compact, and compaction still runs when the
        instrumented context eventually grows large enough.
      </p>

      {/* ================================================================== */}
      {/* TASK TYPES                                                         */}
      {/* ================================================================== */}
      <h2 id="task">Task</h2>

      <p>
        Represents a tracked task in the agent&apos;s task list.
      </p>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          ["id", "string", "Unique identifier for the task."],
          [
            "content",
            "string",
            "Description of the task in imperative form (e.g., \"Fix the login bug\").",
          ],
          [
            "activeForm",
            "string",
            "Present-continuous form shown during execution (e.g., \"Fixing the login bug\").",
          ],
          [
            "status",
            "TaskStatus",
            'Current status: "pending", "in_progress", or "completed".',
          ],
        ]}
      />

      <h2 id="task-status">TaskStatus</h2>

      <CodeBlock
        code={`type TaskStatus = "pending" | "in_progress" | "completed";`}
        language="typescript"
      />

      {/* ================================================================== */}
      {/* PERMISSION STATUS                                                  */}
      {/* ================================================================== */}
      <h2 id="permission-status">PermissionStatus</h2>

      <CodeBlock
        code={`type PermissionStatus = "granted" | "denied" | "unset";`}
        language="typescript"
      />

      <p>
        Decisions are keyed on the <strong>(tool name, input)</strong> pair,
        not just the tool name. The <code>Executor</code> calls{" "}
        <code>store.getPermission(name, input)</code> with the model-supplied
        input on every gated call, so two calls to the same tool with different
        inputs prompt independently. The store decides how to scope the
        decision — exact-match on the input, a canonical form (command prefix,
        directory), or a tool-wide rule.
      </p>

      <p>
        For tools where the check itself depends on the input,{" "}
        <code>Tool.requiresPermission</code> also accepts a function, sync or
        async (it is awaited). Return <code>true</code> to require a check for
        that input, <code>false</code> to skip it entirely. This lets a single
        tool gate writes but not reads without store-side rules, or consult a
        policy service before deciding.
      </p>

      <p>
        A saved decision also answers the same call when it is made again. That
        fits a command that is safe to repeat, and not a payment. With{" "}
        <code>rememberPermission: false</code> an answer counts for the one call
        it was given for, and the next one is asked about, even with the same
        input:
      </p>

      <CodeBlock
        code={`glove.fold({
  name: "pay_invoice",
  description: "Pay an invoice from the company's account.",
  inputSchema: z.object({ invoice: z.string() }),
  requiresPermission: true,
  rememberPermission: false,
  async do({ invoice }, _display, _glove, _signal, _selection, call) {
    return { status: "success", data: await bank.pay(invoice, { key: call?.uid }) };
  },
});`}
        language="typescript"
      />

      <p>
        A decision that arrives late is still saved with{" "}
        <code>store.setPermission</code>. The call that takes it uses it up. A
        runtime that runs an agent&apos;s tools itself keeps to this with{" "}
        <code>takePermission(store, tool, input)</code> before it asks and{" "}
        <code>keepPermission(store, tool, input, allowed)</code> after.
      </p>

      <h3 id="permission-key">permissionKey</h3>

      <p>
        Helper exported from <code>glove-core</code> that builds the canonical
        key used by the default <code>MemoryStore</code>:
      </p>

      <CodeBlock
        code={`import { permissionKey } from "glove-core";

permissionKey("bash", { cmd: "ls" });
// "bash::{\\"cmd\\":\\"ls\\"}"

permissionKey("bash", { cmd: "rm -rf /" });
// "bash::{\\"cmd\\":\\"rm -rf /\\"}"  ← different key, prompts independently

permissionKey("read_file");
// "read_file::null"  ← omitted input has its own bucket`}
        language="typescript"
      />

      <p>
        Use it when implementing a custom store that wants exact-match
        semantics matching <code>MemoryStore</code>. Stores that want fuzzier
        matching (regex on a command, prefix on a file path) should key by
        their own canonical form instead.
      </p>

      {/* ================================================================== */}
      {/* FUNCTION TYPES                                                     */}
      {/* ================================================================== */}
      <h2 id="function-types">Function Types</h2>

      <PropTable
        headers={["Type", "Signature", "Description"]}
        rows={[
          [
            "NotifySubscribersFunction",
            "<T extends SubscriberEvent['type']>(event_name: T, data: SubscriberEventDataMap[T]) => Promise<void>",
            "Type-safe callback passed to ModelAdapter.prompt for emitting events to subscribers.",
          ],
          [
            "HandOverFunction",
            "(input: unknown) => Promise<unknown>",
            "Delegation callback passed to tool execution for handing control to another tool or system.",
          ],
          [
            "ListenerFn",
            "(stack: Slot<unknown>[]) => Promise<void>",
            "Display stack change listener. Called whenever the stack is modified.",
          ],
          [
            "UnsubscribeFn",
            "() => void",
            "Returned by subscribe() to remove a listener.",
          ],
          [
            "ResolverFn<RI>",
            "(value: RI) => void",
            "Internal resolver for pushAndWait promises.",
          ],
          [
            "RejectFn",
            "(reason?: any) => void",
            "Internal rejector for pushAndWait promises.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* CONSTANTS                                                          */}
      {/* ================================================================== */}
      <h2 id="constants">Exported Constants</h2>

      <PropTable
        headers={["Name", "Value", "Description"]}
        rows={[
          [
            "SUBAGENT_DISPATCH_TOOL_NAME",
            '"glove_invoke_subagent"',
            "Tool name of the auto-registered subagent dispatch tool. The Executor recognises calls to this tool name and brackets them with subagent_invoked / subagent_completed events. Match against this constant rather than the literal string when filtering events or tool calls.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* COMPACTION CONFIG                                                   */}
      {/* ================================================================== */}
      <h2 id="compaction-config">CompactionConfig</h2>

      <p>
        Compaction is history-preserving. When triggered, the full conversation
        is summarized and the summary is appended as a new message with{" "}
        <code>is_compaction: true</code>. No messages are deleted from the
        store, so frontends can still display the complete history. The model
        only sees messages from the last compaction point onward, courtesy of{" "}
        <code>splitAtLastCompaction()</code> in{" "}
        <code>Context.getMessages()</code>.
      </p>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "compaction_instructions",
            "string",
            "Instructions given to the model when summarizing the conversation. Required.",
          ],
          [
            "max_turns?",
            "number",
            "The most model turns one request takes before it stops and says so. Defaults to 120. It does not trigger compaction.",
          ],
          [
            "compaction_context_limit?",
            "number",
            "How full the context may get, in tokens, before compaction runs: the latest request's prompt and reply. Defaults to 100,000.",
          ],
        ]}
      />

      {/* ================================================================== */}
      {/* TASK TOOL                                                          */}
      {/* ================================================================== */}
      <h2 id="task-tool">Built-in Task Tool</h2>

      <p>
        The framework provides a built-in tool for task management. It is
        automatically registered when the store supports tasks (implements{" "}
        <code>getTasks</code>, <code>addTasks</code>, <code>updateTask</code>).
      </p>

      <CodeBlock
        code={`import { createTaskTool } from "glove-core";

const taskTool = createTaskTool(context);
// taskTool.name === "glove_update_tasks"`}
        language="typescript"
      />

      <h3>Signature</h3>

      <CodeBlock
        code={`function createTaskTool(context: Context): Tool<TaskToolInput>`}
        language="typescript"
      />

      <h3>TaskToolInput</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "todos",
            "Array<{ content: string; activeForm: string; status: TaskStatus }>",
            "The complete task list. Each call replaces the entire list.",
          ],
        ]}
      />

      <p>
        The tool name is <code>glove_update_tasks</code>. The model calls it to
        create, update, or complete tasks. Each invocation sends the full
        current task list, enabling additions, status changes, and removals in
        a single call.
      </p>

      {/* ================================================================== */}
      {/* PROVIDERS                                                          */}
      {/* ================================================================== */}
      <h2 id="providers">Providers</h2>

      <p>
        The <code>glove-core/models/providers</code> module exports factory
        functions for creating model adapters from supported providers.
      </p>

      <CodeBlock
        code={`import { createAdapter, getAvailableProviders } from "glove-core/models/providers";

const model = createAdapter({
  provider: "anthropic",
  model: "claude-sonnet-5-6",
  maxTokens: 16000,
  stream: true,
});

const available = getAvailableProviders();
// [{ id: "openai", name: "OpenAI", ... }, ...]`}
        language="typescript"
      />

      <h3>createAdapter</h3>

      <CodeBlock
        code={`function createAdapter(opts: CreateAdapterOptions): ModelAdapter`}
        language="typescript"
      />

      <h3>CreateAdapterOptions</h3>

      <PropTable
        headers={["Property", "Type", "Description"]}
        rows={[
          [
            "provider",
            "string",
            "Provider ID. One of: openai, anthropic, openrouter, vercel, gemini, minimax, kimi, glm, mimo, ollama, lmstudio, bedrock.",
          ],
          [
            "model?",
            "string",
            "Model name to use. Defaults to the provider's default model.",
          ],
          [
            "apiKey?",
            "string",
            "API key. Defaults to the provider's environment variable.",
          ],
          [
            "maxTokens?",
            "number",
            "Maximum output tokens per reply. Defaults to the provider's default: 16,000 for anthropic; 4,096 for openai, glm, ollama and lmstudio; 8,192 for the rest.",
          ],
          [
            "stream?",
            "boolean",
            "Whether to use streaming. Defaults to true.",
          ],
          [
            "baseURL?",
            "string",
            "Override the provider's default base URL (e.g., custom port for local LLMs).",
          ],
          [
            "timeout?",
            "number",
            "Request timeout in milliseconds. Useful for slow local LLMs. Defaults to 10 minutes (600_000).",
          ],
          [
            "reasoning?",
            "boolean | OpenAICompatReasoningOptions",
            'Reasoning / thinking support for OpenAI-compatible providers. Pass true for sensible defaults (capture provider-emitted reasoning_content / reasoning into Message.reasoning_content, echo on tool turns) or an object for fine-grained control (effort, reasoningObject, thinking, extraBody, includeInText, echo). Ignored by the Anthropic, Bedrock, and MiMo paths.',
          ],
          [
            "reasoningEffort?",
            '"minimal" | "low" | "medium" | "high"',
            'Hint how much the model should think. Sent as the top-level reasoning_effort request field on the OpenAI-compat path (GPT-5/o-series, GLM-4.5/4.6, MiniMax M2.5, Kimi K2, DeepSeek V4) and mapped onto MiMo\'s existing knob. "minimal" is GPT-5-specific. On adaptive models like mimo-v2.5-pro, "low"/"medium" can suppress thinking — use "high" for consistently deep reasoning.',
          ],
          [
            "includeReasoningInText?",
            "boolean",
            'When true, wrap reasoning in <think>…</think> and prepend to the visible message text. Defaults to false — the trace stays on Message.reasoning_content. Honoured by the OpenAI-compat and MiMo adapters.',
          ],
          [
            "cache?",
            "boolean | PromptCacheOptions",
            'Prompt caching. Pass true for sensible defaults or { ttl: "5m" | "1h" } to tune the lifetime. Anthropic / anthropic-compat place cache_control breakpoints on the tools + system prefix and the latest turn; Bedrock inserts cachePoint checkpoints; OpenRouter and the Vercel AI Gateway forward cache_control upstream. openai/gemini/minimax/kimi/glm/mimo/ollama/lmstudio cache automatically (no request-side effect). Defaults to off.',
          ],
        ]}
      />

      <h3>OpenAICompatReasoningOptions</h3>

      <p>
        Fine-grained reasoning configuration for OpenAI-compatible providers.
        Captures provider-emitted reasoning traces (
        <code>reasoning_content</code> per the DeepSeek / Qwen / GLM / Kimi /
        MiniMax / MiMo convention, or <code>reasoning</code> per OpenRouter
        normalization) and routes thinking-related request knobs.
      </p>

      <CodeBlock
        code={`interface OpenAICompatReasoningOptions {
  /** Wrap reasoning in <think>...</think> and prepend to visible text. Default false. */
  includeInText?: boolean;
  /** Echo Message.reasoning_content back on tool-calling turns. Default true. */
  echo?: boolean;
  /** Top-level reasoning_effort request field. */
  effort?: "minimal" | "low" | "medium" | "high";
  /** OpenRouter-style reasoning object — sent verbatim. */
  reasoningObject?: {
    effort?: "low" | "medium" | "high";
    max_tokens?: number;
    exclude?: boolean;
    enabled?: boolean;
  };
  /** Anthropic-style thinking object — for OpenAI shims that forward it. */
  thinking?: { type: "enabled" | "disabled"; budget_tokens?: number };
  /** Escape hatch — merged into request body. For Qwen3 dashscope's enable_thinking etc. */
  extraBody?: Record<string, unknown>;
}`}
        language="typescript"
      />

      <p>Common patterns:</p>

      <CodeBlock
        code={`// Sensible defaults: capture + echo on tool-calling turns.
createAdapter({ provider: "openai", reasoning: true });

// Hint thinking depth — DeepSeek V4, GLM, MiniMax, Kimi, GPT-5/o-series.
createAdapter({ provider: "openai", reasoning: { effort: "high" } });

// OpenRouter's unified reasoning object.
createAdapter({
  provider: "openrouter",
  reasoning: { reasoningObject: { effort: "high", max_tokens: 2000 } },
});

// Qwen3 dashscope's enable_thinking.
createAdapter({
  provider: "openai",
  baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  reasoning: { extraBody: { enable_thinking: true, thinking_budget: 1024 } },
});

// Surface reasoning in the visible message text.
createAdapter({ provider: "openai", reasoning: { includeInText: true } });

// Disable echo (DeepSeek-R1 specifically — newer V4 needs echo on).
createAdapter({ provider: "openai", reasoning: { echo: false } });`}
        language="typescript"
      />

      <h3 id="prompt-caching">Prompt Caching</h3>

      <p>
        Pass <code>cache</code> to enable provider prompt caching from a single
        switch. Accepts <code>true</code> for sensible defaults (a 5-minute TTL)
        or an object to tune the lifetime. The same option is accepted on every
        adapter class and on <code>createChatHandler</code> in{" "}
        <code>glove-next</code>. Added in <code>glove-core@3.1.0</code>.
      </p>

      <CodeBlock
        code={`// Cache the tools + system prefix and the latest turn, reusing the
// prior context on every follow-up request.
createAdapter({ provider: "anthropic", cache: true });

// Extend the cache lifetime to 1 hour (Anthropic / Bedrock / OpenRouter).
createAdapter({ provider: "anthropic", cache: { ttl: "1h" } });`}
        language="typescript"
      />

      <p>How it&apos;s applied depends on the provider:</p>

      <ul>
        <li>
          <strong>anthropic / anthropic-compat</strong> —{" "}
          <code>cache_control</code> ephemeral breakpoints on the stable prefix
          (tools render before system, so one breakpoint caches both) and on the
          latest turn. <code>ttl</code> (<code>&quot;5m&quot;</code> /{" "}
          <code>&quot;1h&quot;</code>) honoured. Below a model&apos;s minimum
          cacheable prefix the API silently skips caching — no error.
        </li>
        <li>
          <strong>bedrock</strong> — <code>cachePoint</code> checkpoints after
          the tool list, after the system prompt, and on the latest turn
          (cache-capable models only — Claude, Nova). <code>ttl</code> maps onto
          Bedrock&apos;s <code>CacheTTL</code>.
        </li>
        <li>
          <strong>openrouter</strong> / <strong>vercel</strong> —{" "}
          <code>cache_control</code> breakpoints forwarded to the upstream
          Anthropic / Gemini model.
        </li>
        <li>
          <strong>openai / gemini / minimax / kimi / glm / mimo / ollama /
          lmstudio</strong> — these cache automatically, so enabling{" "}
          <code>cache</code> has no request-side effect, but cache usage is still
          reported (see below).
        </li>
      </ul>

      <h3>PromptCacheOptions</h3>

      <CodeBlock
        code={`type PromptCacheTTL = "5m" | "1h";

interface PromptCacheOptions {
  /** Cache lifetime. Honoured by Anthropic / Bedrock / OpenRouter. Default "5m". */
  ttl?: PromptCacheTTL;
}

type PromptCacheConfig = boolean | PromptCacheOptions;`}
        language="typescript"
      />

      <p>
        Caching is a <strong>prefix match</strong>: keep the system prompt and
        tool list byte-stable across turns. Interpolating a timestamp,{" "}
        <code>Date.now()</code>, or a per-request id into the system prompt
        invalidates the cached prefix. Confirm a hit by checking that{" "}
        <code>cache_read_input_tokens</code> is greater than zero on the second
        and later requests.
      </p>

      <h3 id="cache-usage">Cache usage &amp; billing</h3>

      <p>
        Regardless of the <code>cache</code> setting, every adapter reports the
        provider&apos;s cache usage so downstream clients can use it for billing
        and cost attribution. OpenAI-compatible providers report reads via{" "}
        <code>prompt_tokens_details.cached_tokens</code>; Anthropic and Bedrock
        report both reads and writes.
      </p>

      <ul>
        <li>
          <strong>
            <code>ModelPromptResult</code>
          </strong>{" "}
          — <code>cache_creation_input_tokens</code> /{" "}
          <code>cache_read_input_tokens</code> on the result returned by{" "}
          <code>model.prompt()</code>.
        </li>
        <li>
          <strong>
            <code>token_consumption</code> event
          </strong>{" "}
          — the per-turn <code>TokenConsumptionCounter</code> now includes the
          cache fields: the canonical real-time billing surface. Also echoed on
          the <code>model_response</code> / <code>model_response_complete</code>{" "}
          events.
        </li>
        <li>
          <strong>
            <code>StoreAdapter.getTokenConsumption?()</code>
          </strong>{" "}
          — new optional method (implemented by <code>MemoryStore</code>)
          returning the cumulative session counter, including cache totals, for
          aggregate billing without replaying the event stream.
        </li>
        <li>
          <strong>
            <code>glove-react</code> <code>useGlove().stats</code>
          </strong>{" "}
          — <code>GloveStats</code> gains <code>cache_creation_input_tokens</code>{" "}
          / <code>cache_read_input_tokens</code>, accumulated from the{" "}
          <code>token_consumption</code> event.
        </li>
      </ul>

      <CodeBlock
        code={`// Real-time per-turn usage (billing).
glove.addSubscriber({
  async record(type, data) {
    if (type === "token_consumption") {
      const c = (data as { consumption: TokenConsumptionCounter }).consumption;
      // c.cache_read_input_tokens, c.cache_creation_input_tokens
    }
  },
});

// Cumulative session totals (MemoryStore and stores that implement it).
const total = await store.getTokenConsumption?.();`}
        language="typescript"
      />

      <h3>getAvailableProviders</h3>

      <p>
        Returns an array of provider configurations that have API keys
        available in the current environment.
      </p>

      <CodeBlock
        code={`function getAvailableProviders(): Array<{ id: string; name: string; available: boolean; models: string[]; defaultModel: string }>`}
        language="typescript"
      />

      <h3>Supported Providers</h3>

      <PropTable
        headers={["ID", "Env Variable", "Default Model"]}
        rows={[
          ["openai", "OPENAI_API_KEY", "gpt-4.1"],
          ["anthropic", "ANTHROPIC_API_KEY", "claude-sonnet-5-6"],
          ["openrouter", "OPENROUTER_API_KEY", "anthropic/claude-sonnet-5.6"],
          ["vercel", "AI_GATEWAY_API_KEY (or VERCEL_OIDC_TOKEN)", "anthropic/claude-sonnet-5.6"],
          ["gemini", "GEMINI_API_KEY", "gemini-3.6-flash"],
          ["minimax", "MINIMAX_API_KEY", "MiniMax-M2.5"],
          ["kimi", "MOONSHOT_API_KEY", "kimi-k2.5"],
          ["glm", "ZHIPUAI_API_KEY", "glm-4-plus"],
          ["mimo", "MIMO_API_KEY", "mimo-v2.5"],
          ["ollama", "(none)", "(user-specified)"],
          ["lmstudio", "(none)", "(user-specified)"],
          ["bedrock", "AWS_ACCESS_KEY_ID", "global.anthropic.claude-sonnet-5-6"],
        ]}
      />

      <p>
        Each provider has properties: <code>id</code>, <code>name</code>,{" "}
        <code>baseURL</code>, <code>envVar</code>, <code>defaultModel</code>,{" "}
        <code>models[]</code>, <code>format</code> (either{" "}
        <code>&quot;openai&quot;</code>, <code>&quot;anthropic&quot;</code>, or{" "}
        <code>&quot;bedrock&quot;</code>),{" "}
        <code>defaultMaxTokens</code>, and <code>requiresApiKey</code>.
      </p>

      <h3>Thinking on Claude models</h3>

      <p>
        Current Claude models always think before they answer, and thinking
        counts toward <code>maxTokens</code>. That is why the{" "}
        <code>anthropic</code> provider has a higher default than the others:
        with a low limit, the model can spend it all before it writes any text.
        Above about 21,333 the Anthropic SDK refuses a request that isn&apos;t
        streamed.
      </p>

      <p>
        <strong>One limit.</strong> The Anthropic adapter reads text and tool
        calls, and does not send thinking blocks back. Nothing fails, but once a
        tool result comes back the model no longer has the reasoning that led to
        the call, so long tool loops lose some quality. The Bedrock adapter
        works the same way.
      </p>

      <h3>Declined replies</h3>

      <p>
        A provider can decline a request without an error. The reply then ends
        with <code>refusal</code> on Claude, <code>content_filter</code> on
        OpenAI-compatible APIs, or <code>content_filtered</code> or{" "}
        <code>guardrail_intervened</code> on Bedrock, often with no text. The
        turn ends after that one request. None of the reply&apos;s tool calls
        run, and nothing of it is kept in history, apart from the message a
        Bedrock guardrail puts in its place. Subscribers get{" "}
        <code>model_response_incomplete</code> with{" "}
        <code>reason: &quot;declined&quot;</code>, so a UI can say so and drop
        the text it streamed; the turn&apos;s result carries the{" "}
        <code>stop_reason</code>.
      </p>

      <p>
        The person&apos;s message stays in history, and Claude usually declines
        again while the conversation still holds it. Offer a new conversation,
        or another model with <code>setModel</code>.
      </p>

      <p>
        Local providers (<code>ollama</code> and <code>lmstudio</code>) don&apos;t
        require an API key and have no default model — you must pass a{" "}
        <code>model</code> name. Use <code>baseURL</code> to override the default
        port if needed:
      </p>

      <CodeBlock
        code={`const model = createAdapter({
  provider: "ollama",
  model: "llama3",
  baseURL: "http://localhost:9999/v1", // optional, defaults to :11434
});`}
        language="typescript"
      />
    </div>
  );
}
