import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/v4");

export default function V4ReleaseNotesPage() {
  return (
    <div className="docs-content">
      <h1>Glove v4 release notes</h1>

      <p>
        <code>glove-core</code> 4.0.0 changes where live state reaches the
        model. Goals, forms and pinned context no longer rewrite the system
        prompt: they are resolved by <strong>runtime context providers</strong>{" "}
        before each model iteration and appended at the model-input tail, as
        transient snapshots that never enter saved conversation history. That
        is the one breaking change in v4, and it only affects custom runnables,
        custom builders and exhaustive subscriber handlers.
      </p>

      <p>
        Every release since is minor: Foundry&apos;s production controls and
        native goals, facts and forms; browser and sandbox mounts; the Vercel
        AI Gateway; context delivery modes and events; durable approvals;
        richer subscriber events; in 4.9, a model, compaction settings and
        tools chosen before every model request; in 4.10, deferred tools that
        run after the reply; and, in 4.11, an id of Glove&apos;s own on every
        tool call, handed to the tool that runs it. The current release is{" "}
        <strong>4.11.0</strong>. The other Glove packages are versioned
        independently.
      </p>

      <table>
        <thead>
          <tr>
            <th>Version</th>
            <th>Highlights</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <a href="#breaking">4.0.0</a>
            </td>
            <td>
              Live runtime context at the model-input tail. Breaking for custom{" "}
              <code>IGloveRunnable</code> / <code>IGloveBuilder</code>{" "}
              implementations and exhaustive subscriber handlers.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-1">4.1.0</a>
            </td>
            <td>
              Foundry production controls; lazy goals, facts and forms;
              durable SQLite memory adapters; an interactive project
              initializer; MCP stdio transport.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-2">4.2.0</a>
            </td>
            <td>
              Browser scripting and persistent sandbox mounts (Station 3);
              runtime context accepts content parts as well as text.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-3">4.3.0</a>
            </td>
            <td>Vercel AI Gateway provider.</td>
          </tr>
          <tr>
            <td>
              <a href="#v4-4">4.4.0</a>
            </td>
            <td>
              Context delivery modes, <code>emitEvent</code>, one turn at a
              time, turn preparers, async <code>requiresPermission</code>.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-5">4.5.0</a>
            </td>
            <td>
              Members for runtimes that drive an agent without{" "}
              <code>processRequest</code>, such as realtime sessions.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-6">4.6.0</a>
            </td>
            <td>Durable subagents and a shared event journal in Foundry.</td>
          </tr>
          <tr>
            <td>
              <a href="#v4-7">4.7.0</a>
            </td>
            <td>
              <code>model_request</code> events; deferred, resumable
              permission prompts and durable approvals.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-8">4.8.0</a>
            </td>
            <td>Turn, tool-start and request-id events for inspectors.</td>
          </tr>
          <tr>
            <td>
              <a href="#v4-9">4.9.0</a>
            </td>
            <td>
              Per-request model, compaction settings and tools;{" "}
              <code>include</code> / <code>filter</code> on every mounter;
              optional display manager.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-10">4.10.0</a>
            </td>
            <td>
              Deferred tools: <code>deferred: true</code> runs a tool after the
              reply; <code>tool_use_deferred</code> event;{" "}
              <code>addDeferredToolGate</code>.
            </td>
          </tr>
          <tr>
            <td>
              <a href="#v4-11">4.11.0</a>
            </td>
            <td>
              Tool call identity: <code>ToolCall.uid</code> and{" "}
              <code>ToolResult.call_uid</code>, a <code>ToolCallContext</code>{" "}
              for every tool, and <code>toolCallIds</code> to choose where the
              ids come from.
            </td>
          </tr>
        </tbody>
      </table>

      <h2 id="breaking">Breaking change in 4.0</h2>

      <p>
        Changing memory state stays out of system prompts. Before each
        iteration, core resolves every registered context provider and appends
        the results at the tail of the model input, after stored history and
        complete tool-result bundles. Saved conversation history is not
        changed, and the resolved snapshots are exposed to tracing. Goals,
        forms and pinned context all use this mechanism. Realtime voice injects
        changed snapshots silently at startup and after tools, with an explicit
        refresh for external changes (see{" "}
        <a href="/docs/realtime-voice#live-context">Keeping a live session current</a>
        ).
      </p>

      <p>
        Your own application state can use the same channel. A provider returns
        the current state, or <code>null</code> / <code>undefined</code> when it
        has nothing to add, and registration returns a function that removes it:
      </p>

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`const removeContext = agent.addContextProvider(async (signal) => {
  const order = await loadOrder(orderId, signal);
  return order ? \`Order \${order.id} is \${order.status}.\` : null;
});

// Later, when the state no longer applies:
removeContext();`}
      />

      <h3 id="migration">Migrating from v3</h3>

      <p>
        The standard <code>Glove</code> class implements everything below. You
        only have work to do if you wrote one of these yourself:
      </p>

      <ol>
        <li>
          <strong>Custom <code>IGloveRunnable</code>.</strong> Implement{" "}
          <code>addContextProvider(provider)</code>, which returns an
          unregister function, and <code>getRuntimeContext(signal?)</code>,
          which resolves to the current snapshot messages. A wrapper around
          another runnable can forward both:
          <CodeBlock
            filename="runnable-proxy.ts"
            language="typescript"
            code={`import type { IGloveRunnable } from "glove-core";

// Spread into a wrapper that delegates to an inner runnable.
export function forwardRuntimeContext(
  inner: IGloveRunnable,
): Pick<IGloveRunnable, "addContextProvider" | "getRuntimeContext"> {
  return {
    addContextProvider: (provider) => inner.addContextProvider(provider),
    getRuntimeContext: (signal) => inner.getRuntimeContext(signal),
  };
}`}
          />
        </li>
        <li>
          <strong>Custom <code>IGloveBuilder</code>.</strong> Implement{" "}
          <code>addContextProvider</code> with the same signature.
        </li>
        <li>
          <strong>Exhaustive subscriber handlers.</strong> Handle the new{" "}
          <code>runtime_context</code> event. Its data is{" "}
          <code>{"{ messages: Message[] }"}</code>: the resolved snapshots,
          outside persisted history.
        </li>
        <li>
          <strong>Goals, forms and pinned context are live snapshots.</strong>{" "}
          They are appended at the model-input tail on every iteration, not
          written into the system prompt. Anything that expected to find that
          state in the system prompt or in saved history should read the{" "}
          <code>runtime_context</code> snapshots instead.
        </li>
      </ol>

      <p>
        4.0.0 also preserves real user-turn boundaries when runtime context,
        inbox reminders, skills or compaction markers are present. Current-turn
        tool results stay full, pending reminders are appended after complete
        tool-result bundles, and structured image and video content survives
        when the OpenAI-compatible, OpenRouter and MiMo adapters merge adjacent
        user messages.
      </p>

      <h2 id="v4-1">4.1</h2>

      <ul>
        <li>
          <strong>Foundry production controls.</strong>{" "}
          <a href="/foundry">Glove Foundry</a> now builds on the core
          runtime-context and multimodal contracts, and adds durable
          single-host data, authoritative conversation transcripts,
          adapter-owned HTTP authorization, expiring tool approvals,
          interrupt-and-restart steering and bounded programmatic tool
          composition.
        </li>
        <li>
          <strong>Goals, facts and forms in Foundry.</strong> First-class lazy
          goals, facts, forms and native context-provider fields, with typed
          execution handles, conversation or instance scoping, opt-in shared
          preparation and metadata-only inspector progress. The SQLite bundle
          gains durable goal and form adapters and fact saves protected by
          process-death-safe locks. See{" "}
          <a href="/docs/goal-oriented-agents">Goal-oriented agents</a> and{" "}
          <a href="/foundry/docs/guidance">Goals, facts &amp; forms in Foundry</a>.
        </li>
        <li>
          <strong>Durable memory.</strong> Opt-in{" "}
          <code>glove-memory/sqlite</code> adapters for entity, episodic,
          resource and pinned-context memory on Node 22.13+, with isolated
          namespaces, transactional writes, cross-process reads and corruption
          checks. The browser-safe entry points are unchanged.
        </li>
        <li>
          <strong>Project initializer.</strong>{" "}
          <code>npx glove-foundry init</code> is now an interactive initializer with
          target, starter and package-manager choices, a review before writing
          files, cancellation and optional dependency installation.
          Non-interactive flags still work for automation. It requires Node
          20.12+ (22.13+ is recommended for SQLite memory). See{" "}
          <a href="/foundry/docs/getting-started">Install &amp; CLI</a>.
        </li>
        <li>
          <strong>MCP.</strong> stdio transport, tool allowlists, sanitized
          resources and prompts, bounded timeouts, lease-safe child recycling,
          live tool refresh and deactivation cleanup. See{" "}
          <a href="/docs/mcp">MCP</a>.
        </li>
        <li>
          Core tool-registry updates are atomic, and Gemini keeps provider
          thought signatures across tool turns. Foundry requires Station 2.3.0
          or newer.
        </li>
      </ul>

      <h2 id="v4-2">4.2</h2>

      <ul>
        <li>
          <strong>Browser and sandbox mounts.</strong> Adapter-backed browser
          scripting and persistent sandbox mounts, with Station 3 as the first
          backend. They use the existing mount approach and add no browser,
          sandbox or Station dependencies to <code>glove-core</code>. Retained
          browser scopes and a portable UTF-8 sandbox <code>writeText</code>{" "}
          ship with them. See <a href="/docs/execution">Browsers &amp; Sandboxes</a>.
        </li>
        <li>
          <strong>Multimodal runtime context.</strong> Context providers can
          return portable content parts as well as text. Browser mounts use
          this channel without replacing the agent&apos;s model, and media
          bytes and URLs are left out of <code>runtime_context</code>{" "}
          telemetry.
        </li>
        <li>
          <strong>Foundry and Station.</strong> Agent jobs move into a separate
          managed Station daemon process, and Foundry now requires Node 22+.
          An optional application-level <code>stationDaemon</code> setting lets
          that daemon host browser and sandbox provider adapters alongside
          agent jobs. Mounts can register cleanup with Foundry. See{" "}
          <a href="/foundry/docs/browser-and-sandbox">Browser &amp; sandbox
          agent</a>.
        </li>
        <li>
          Scheduled activation transitions are serialized, so a pause, update
          or cancellation can no longer be overwritten by a stale dispatch or
          completion write.
        </li>
      </ul>

      <h2 id="v4-3">4.3</h2>

      <p>
        The <strong>Vercel AI Gateway</strong> is a built-in provider. It routes
        through <code>https://ai-gateway.vercel.sh/v1</code> using{" "}
        <code>AI_GATEWAY_API_KEY</code>, and inside a Vercel deployment falls
        back to the injected <code>VERCEL_OIDC_TOKEN</code>. With{" "}
        <code>cache</code> enabled, <code>cache_control</code> breakpoints are
        placed at the message level so they reach Anthropic models upstream.{" "}
        <code>createChatHandler({"{ provider: \"vercel\" }"})</code> in{" "}
        <code>glove-next</code> works the same way.
      </p>

      <CodeBlock
        filename="model.ts"
        language="typescript"
        code={`import { createAdapter } from "glove-core/models/providers";

const model = createAdapter({
  provider: "vercel",
  model: "anthropic/claude-sonnet-5.6",
  cache: true,
});`}
      />

      <p>
        <code>ProviderDef</code> gains an optional <code>fallbackEnvVars</code>{" "}
        list, and the new <code>resolveProviderApiKey(def)</code> helper reads{" "}
        <code>envVar</code> first, then each fallback in order. See{" "}
        <a href="/docs/core#providers">Providers</a>.
      </p>

      <h2 id="v4-4">4.4</h2>

      <ul>
        <li>
          <strong>Context delivery modes.</strong>{" "}
          <code>addContextProvider(provider, {"{ delivery }"})</code>:{" "}
          <code>&quot;iteration&quot;</code> (the default) re-reads before
          every model call, <code>&quot;request&quot;</code> reads once per
          request, <code>&quot;history&quot;</code> saves a changed value to
          history. See{" "}
          <a href="/docs/runtime-context#delivery">Runtime Context</a>.
        </li>
        <li>
          <strong>Events.</strong> <code>emitEvent</code> delivers what other
          agents, webhooks and apps report. During a turn an event joins at the
          next tool-step boundary; while idle, the event policy wakes the agent
          or defers it. See{" "}
          <a href="/docs/runtime-context#events">Runtime Context</a>.
        </li>
        <li>
          Turns run one at a time, in order. <code>addTurnPreparer</code> runs
          work inside the queue before every request and event wake.{" "}
          <code>requiresPermission</code> predicates may be async. Prompt-cache
          breakpoints skip transient context.
        </li>
      </ul>

      <h2 id="v4-5">4.5</h2>

      <p>
        Runtimes that drive an agent without <code>processRequest</code>, such
        as realtime sessions, get public members: <code>prepareTurn</code>{" "}
        runs the turn preparers, <code>notifySubscribers</code> delivers their
        activity to the agent&apos;s subscribers, and <code>holdTurns</code>{" "}
        holds the turn queue and collects events while they work. See{" "}
        <a href="/docs/realtime">Realtime</a>.
      </p>

      <h2 id="v4-6">4.6</h2>

      <p>
        Foundry agents own <strong>durable subagents</strong>: reusable
        definitions with explicit memory, tool and app inheritance, two-way
        messaging that survives restarts, and delegation. Messages and task
        updates travel through a shared durable event journal, and Glove adds
        an awaited <code>processEvents</code> turn for durable hosts. See{" "}
        <a href="/foundry/docs/durable-subagents">Durable subagents</a>.
      </p>

      <h2 id="v4-7">4.7</h2>

      <ul>
        <li>
          <strong>What each model call is sent.</strong>{" "}
          <code>model_request</code> and <code>model_request_end</code> carry
          the system prompt, messages and tools exactly as the adapter receives
          them, with timing and token counts. Only subscribers that set{" "}
          <code>modelRequests: true</code> get them. See{" "}
          <a href="/docs/core#subscriber-events">Subscriber events</a>.
        </li>
        <li>
          <strong>Deferred permission prompts.</strong> A display manager can
          throw <code>ToolPermissionDeferred</code>; the turn suspends at that
          call and <code>resumeToolCalls</code> continues it later. Foundry
          stores approvals, suspends a run nobody answers, and resumes it when
          someone decides. See{" "}
          <a href="/foundry/docs/approvals">Approvals</a>.
        </li>
      </ul>

      <h2 id="v4-8">4.8</h2>

      <p>
        Subscribers see enough to draw an agent without guessing:{" "}
        <code>turn_start</code> / <code>turn_end</code> bracket every turn,{" "}
        <code>tool_use_start</code> fires when a tool actually starts, model
        events carry their <code>request_id</code>, subagent events carry the
        call that ran them, and <code>inbox_injected</code> reports inbox items
        saved to history. See{" "}
        <a href="/foundry/docs/observability">Observability</a>.
      </p>

      <h2 id="v4-9">4.9</h2>

      <p>
        Before every model request, between tool steps too, Glove now asks
        which model to use, which compaction settings apply and which tools to
        offer. One agent can serve a new user on a fast model with three tools
        and a power user on a stronger model with every tool and the REPL,
        changing in the middle of a turn, with nothing rebuilt. See{" "}
        <a href="/docs/per-request">Per-Request Control</a>.
      </p>

      <ul>
        <li>
          <strong>Model and compaction as functions.</strong>{" "}
          <code>model</code> takes an adapter or a sync function that returns
          one, called before every model request. <code>compaction_config</code>{" "}
          takes the config or a function, read each time a setting is needed.{" "}
          <code>setModel</code> takes either form.
        </li>
        <li>
          <strong>Tool selection.</strong> A tool&apos;s{" "}
          <code>include(tool, ctx)</code> decides whether it is offered; a{" "}
          <code>ToolGroup</code> decides for a set (<code>include</code> per
          tool, <code>filter</code> over the set); the builder&apos;s{" "}
          <code>filterTools</code> narrows everything last. A tool left out is
          refused if the model calls it anyway. <code>do</code> receives the
          selection context as its fifth argument, and{" "}
          <code>glove.selectTools</code> runs the same selection over any list.
        </li>
        <li>
          <strong>Every mounter takes <code>include</code> and{" "}
          <code>filter</code>.</strong> Tool mounters (MCP, memory, facts,
          mesh, image, video, classifier, scratchpad, working environment)
          select the tools they fold. REPL mounts (<code>mountJs</code>,{" "}
          <code>mountPy</code>, <code>mountLisp</code>, browser and sandbox
          scripts) select the functions in scope for the request, and code
          calling anything else is refused. glove-react adds{" "}
          <code>include</code> on tools and <code>filterTools</code> on{" "}
          <code>useGlove</code> and <code>GloveClient</code>.
        </li>
        <li>
          <strong>Foundry.</strong> Resolvers can return a function to decide
          per request; an agent definition&apos;s <code>filterTools</code>{" "}
          receives the run; tools a REPL reaches as functions follow the
          agent&apos;s selection; subagents without a model follow the
          parent&apos;s.
        </li>
        <li>
          <code>displayManager</code> is optional, and the class is now{" "}
          <code>DisplayManager</code> (<code>Displaymanager</code> stays as a
          deprecated alias).
        </li>
        <li>
          Gloves that share one adapter no longer send each other&apos;s
          system prompt: each gives the adapter its prompt immediately before
          every request. Custom adapters must read the prompt synchronously in{" "}
          <code>prompt()</code>, before the first <code>await</code>.
        </li>
      </ul>

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`const agent = new Glove({
  systemPrompt,
  model: () => (user.stage === "power" ? strong : fast),
  compaction_config: () => ({
    compaction_instructions: "Keep the user's goals and open work.",
    compaction_context_limit: user.plan === "free" ? 40_000 : 200_000,
  }),
})
  .fold({ ...exportCsv, include: () => user.plan !== "free" })
  .filterTools((tools) => (user.stage === "onboarding" ? tools.filter(isOnboarding) : tools))
  .build();`}
      />

      <h2 id="v4-10">4.10</h2>

      <p>
        A tool folded with <code>deferred: true</code> runs when the turn ends
        instead of when the model calls it, for actions that must come after
        the reply, such as ending a call. See{" "}
        <a href="/docs/deferred-tools">Deferred Tools</a>.
      </p>

      <ul>
        <li>
          <strong>Checked now, run later.</strong> The call&apos;s permission
          and input are checked when the model makes it, and the model is
          answered with an acknowledgement (a <code>ToolResult</code> with{" "}
          <code>deferred: true</code>) so it can finish its reply. Queued calls
          run in order after the final response, before <code>turn_end</code>{" "}
          and before <code>processRequest</code> resolves.
        </li>
        <li>
          <strong>Recorded in history.</strong> What each queued call did is
          saved as a <code>framework_context: &quot;deferred_tools&quot;</code>{" "}
          message (<code>deferred_tool_results</code> for hosts), so the next
          turn knows. A turn that is aborted or fails drops its queued calls
          and records that they did not run; a turn suspended at a deferred
          permission keeps them for <code>resumeToolCalls</code>, across a
          restart too.
        </li>
        <li>
          <strong>Events and gates.</strong> A new{" "}
          <code>tool_use_deferred</code> event fires when a call is queued; its{" "}
          <code>tool_use_start</code> and <code>tool_use_result</code> arrive
          when it runs. <code>addDeferredToolGate(gate)</code> holds queued
          calls until the host says the reply has been delivered (a stream
          flushed, speech played).
        </li>
        <li>
          <strong>For runtimes that run tools themselves.</strong>{" "}
          <code>Executor.executeToolStack</code> takes a <code>deferral</code>{" "}
          argument (<code>{"{ queue }"}</code> to collect, <code>{"{ settling: true }"}</code>{" "}
          to run collected calls); <code>deferredToolAcknowledgement</code> and{" "}
          <code>deferredToolResultsMessage</code> are exported. GloveVoice,
          glove-realtime and glove-voice-s2s all honour <code>deferred</code>.
        </li>
      </ul>

      <h2 id="v4-11">4.11</h2>

      <p>
        Every tool call has a <code>uid</code> of Glove&apos;s own, and a tool
        is told which call it is running for. Until now the only id on a call
        was the provider&apos;s, which some providers repeat from turn to turn
        and some calls lack, so an approval or a confirmation stored outside
        the turn could only be tied to its call by guessing. See{" "}
        <a href="/docs/core#tool-call-identity">Tool call identity</a>.
      </p>

      <ul>
        <li>
          <strong>One id everywhere.</strong> <code>ToolCall.uid</code> is set
          when the model makes the call, saved with it and never sent to a
          provider. The result carries it as <code>ToolResult.call_uid</code>;
          the <code>tool_use</code>, <code>tool_use_start</code>,{" "}
          <code>tool_use_deferred</code>, <code>tool_use_result</code> and
          subagent events carry it; a permission request&apos;s input has{" "}
          <code>toolCallUid</code>. It is the same across retries of a{" "}
          <code>do</code> that throws, across a deferred permission&apos;s
          suspend and resume, and for a deferred tool run at the end of the
          turn.
        </li>
        <li>
          <strong>Tools are told their call.</strong> <code>do</code> (and{" "}
          <code>Tool.run</code>, and a <code>requiresPermission</code>{" "}
          function) receives a <code>ToolCallContext</code>,{" "}
          <code>{"{ uid, id?, name }"}</code>, as its last argument.
        </li>
        <li>
          <strong>You choose where ids come from.</strong> A{" "}
          <code>ToolCallIdAdapter</code> (<code>{"{ newToolCallUid(call) }"}</code>,
          sync or async) is asked once per call: <code>toolCallIds</code> on the
          Glove config when given, else the store when it implements{" "}
          <code>newToolCallUid</code>, else <code>defaultToolCallIds</code>, a
          random <code>tc_…</code> value. The agent exposes the resolved source
          as <code>agent.toolCallIds</code>.
        </li>
        <li>
          <strong>Matching.</strong> Calls and results are paired by uid, so a
          provider that reuses its ids no longer confuses a queued call with a
          later one. History saved by older versions has no uids and is still
          matched by provider id; <code>toolResultAnswers(result, call)</code>{" "}
          does both.
        </li>
        <li>
          <strong>Across the packages.</strong> glove-react adds{" "}
          <code>toolCallIds</code> on <code>useGlove</code> and{" "}
          <code>GloveClient</code> and a <code>newToolCallUid</code> action on{" "}
          <code>createRemoteStore</code>; Foundry approvals carry{" "}
          <code>toolCallUid</code>; glove-realtime hands a permission policy
          function the call as <code>request.call</code>; RealtimeAgent passes
          each tool its call.
        </li>
      </ul>

      <h2 id="read-more">Where to read more</h2>

      <ul>
        <li>
          <a href="/blog/agent-lifecycles">
            Agent lifecycles: the right model and tools for each stage
          </a>{" "}
          — why 4.9 chooses the model and tools per request.
        </li>
        <li>
          <a href="/blog/fresh-context-in-the-agent-loop">
            Fresh context belongs inside the agent loop
          </a>{" "}
          — why v4 moved live state out of the system prompt.
        </li>
        <li>
          <a href="/docs/memory">Memory</a> — pinned context, forms and goals
          as context providers.
        </li>
        <li>
          <a href="/docs/v3">v3.0.0 release notes</a> — the previous major
          release.
        </li>
        <li>
          <a
            href="https://github.com/porkytheblack/glove/blob/main/packages/glove/CHANGELOG.md"
            target="_blank"
            rel="noopener noreferrer"
          >
            glove-core CHANGELOG on GitHub
          </a>{" "}
          — full per-version history.
        </li>
      </ul>
    </div>
  );
}
