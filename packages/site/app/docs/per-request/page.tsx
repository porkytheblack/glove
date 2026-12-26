import Link from "next/link";
import { CodeBlock } from "@/components/code-block";
import { PlanMatrix, RequestAnatomy } from "@/components/lifecycle-diagrams";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/per-request");

const tableWrapStyle: React.CSSProperties = { overflowX: "auto", WebkitOverflowScrolling: "touch", margin: "1.5rem 0" };

function PropTable({ headers, rows }: { headers: [string, string, string]; rows: [string, string, string][] }) {
  return (
    <div style={tableWrapStyle}>
      <table style={{ minWidth: 540 }}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([a, b, c]) => (
            <tr key={a}>
              <td>
                <code>{a}</code>
              </td>
              <td>{b}</td>
              <td>{c}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function PerRequestPage() {
  return (
    <div className="docs-content">
      <h1>Per-Request Control</h1>

      <p>
        A turn is several model requests: one to start, then one after each tool step. Before every one of them,
        Glove asks which model to send it to, which compaction settings apply, and which tools to offer. You
        answer with plain functions of your agent&apos;s state, so the answer can change between two requests in
        the same turn. Nothing is rebuilt: the conversation, the store and the folded tools stay where they are.
      </p>

      <p>
        Use it when one agent serves different people or different moments: a fast model and three tools while a
        user is onboarding, a stronger model and the REPL once they are a power user, limits that follow their
        plan. The post <Link href="/blog/agent-lifecycles">Agent lifecycles</Link> walks through that design.
      </p>

      <RequestAnatomy />

      {/* ------------------------------------------------------------------ */}
      <h2 id="the-model">The model</h2>

      <p>
        <code>model</code> takes an adapter, or a sync function with no arguments that returns one:
      </p>

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`import { Glove } from "glove-core";
import { createAdapter } from "glove-core/models/providers";

const fast = createAdapter({ provider: "anthropic", model: "claude-haiku-5-5", stream: true });
const strong = createAdapter({ provider: "anthropic", model: "claude-opus-5-5", stream: true });

const agent = new Glove({
  model: () => (user.stage === "power" && user.plan !== "free" ? strong : fast),
  systemPrompt,
  compaction_config: { compaction_instructions: "Summarise the work so far." },
}).build();`}
      />

      <ul>
        <li>
          The function is called before every model request: each turn, each step between tools, and the request
          that writes a compaction summary. It isn&apos;t called at construction.
        </li>
        <li>
          It must be synchronous. Keep whatever it reads (a stage, a plan) in memory and update it when it
          changes, for example from a tool or a goal hook.
        </li>
        <li>
          <code>glove.model</code> returns the function&apos;s current answer. <code>setModel</code> takes an
          adapter or a function. <code>build(store)</code> and <code>rebuild</code> keep the function.
        </li>
        <li>
          The conversation is stored in Glove&apos;s own message format and each adapter converts it on the way
          out, so a request can go to a different model, or a different provider, than the one before it.
          Provider prompt caches are per model: switch at a stage boundary rather than back and forth.
        </li>
      </ul>

      <h3 id="sharing-an-adapter">Sharing an adapter</h3>

      <p>
        An adapter holds one system prompt. Glove sets it immediately before every request, so Gloves with
        different prompts can share one adapter instance: a parent and its subagents, or concurrent runs in one
        process. Custom adapters must follow one rule, which the built-in adapters follow: read the system
        prompt synchronously when <code>prompt()</code> is called, before the first <code>await</code>.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="compaction-settings">Compaction settings</h2>

      <p>
        <code>compaction_config</code> also takes the value or a sync function. The function is called each time
        a setting is read:
      </p>

      <PropTable
        headers={["Setting", "Read", "Default"]}
        rows={[
          ["max_turns", "Before every model call, to stop a request that has used up its turns.", "120"],
          ["compaction_context_limit", "After each response and tool step, to decide whether to compact.", "100,000 tokens"],
          ["compaction_instructions", "When compaction runs, to write the summary.", "—"],
        ]}
      />

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`const budget = { free: 40_000, pro: 100_000, max: 200_000, ultra: 400_000 };

new Glove({
  model,
  systemPrompt,
  compaction_config: () => ({
    compaction_instructions: "Keep the user's goals, decisions and open work.",
    compaction_context_limit: budget[user.plan],
    max_turns: user.plan === "free" ? 20 : 120,
  }),
});`}
      />

      <p>
        <code>observer.setMaxTurns()</code> and the other <code>Observer</code> setters still win over the
        function.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="tools">Tools</h2>

      <p>Each request&apos;s tools are chosen in three steps, in this order:</p>

      <ol>
        <li>
          <strong>
            <code>include</code>, for one tool.
          </strong>{" "}
          A tool&apos;s own <code>include(tool, ctx)</code>, then its group&apos;s <code>include</code>. Both must
          return true.
        </li>
        <li>
          <strong>A group&apos;s <code>filter</code>, for a set.</strong> Tools folded with the same{" "}
          <code>group</code> object are filtered together: <code>filter(tools, ctx)</code> runs once over the
          group&apos;s tools that passed <code>include</code> and returns the ones to keep.
        </li>
        <li>
          <strong>
            <code>filterTools</code>, for everything.
          </strong>{" "}
          The builder&apos;s filters run last, in the order added, over every tool still in play, built-ins
          included.
        </li>
      </ol>

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`import { Glove, type ToolGroup } from "glove-core";
import { z } from "zod";

// One tool, one decision.
const exportCsv = {
  name: "export_csv",
  description: "Export the current report as CSV.",
  inputSchema: z.object({ reportId: z.string() }),
  include: () => user.plan !== "free",
  async do({ reportId }) { return { status: "success" as const, data: await reports.csv(reportId) }; },
};

// A set, decided together: during setup offer only the connectors not yet connected.
const connectors: ToolGroup = {
  filter: (tools) =>
    user.stage === "setup" ? tools.filter((tool) => !user.connected.has(tool.name)) : [],
};

const agent = new Glove({ model, systemPrompt, compaction_config })
  .fold(exportCsv)
  .fold({ ...connectGmail, group: connectors })
  .fold({ ...connectCalendar, group: connectors })
  // Everything, last: onboarding sees a short, fixed list.
  .filterTools((tools) =>
    user.stage === "onboarding" ? tools.filter((tool) => ONBOARDING.has(tool.name)) : tools,
  )
  .build();`}
      />

      <p>The rules:</p>

      <ul>
        <li>
          <code>ctx</code> is <code>{"{ messages, tools, signal }"}</code>: the request&apos;s messages, every
          registered tool, and the request&apos;s abort signal. Functions may be async.
        </li>
        <li>
          Filters only narrow. They return tools (or anything with a <code>name</code>), matched by name; the
          offered list keeps registration order.
        </li>
        <li>With no <code>include</code> or filter anywhere, every tool is offered, as before.</li>
        <li>
          A tool left out of a request is refused if the model calls it from that request&apos;s response. An{" "}
          <code>include</code> or filter that throws fails the request.
        </li>
        <li>
          A tool&apos;s <code>do</code> receives the request&apos;s <code>ctx</code> as its fifth argument (
          <code>Tool.run</code>&apos;s fourth), so a tool can decide what it exposes for this request.
        </li>
        <li>
          <code>glove.tools</code> still lists every registered tool. Selection applies to model requests only.
        </li>
      </ul>

      <h3 id="mounters">Mounters</h3>

      <p>
        Packages that fold tools for you take <code>include</code> and <code>filter</code> and apply them as one
        group over everything they mount:
      </p>

      <CodeBlock
        filename="mounts.ts"
        language="typescript"
        code={`await mountMcp(glove, { adapter, entries, include: (tool) => !tool.name.startsWith("billing__") });
useResourcesCurator(glove, adapter, { filter: (tools) => (user.stage === "power" ? tools : tools.filter(isRead)) });
mountWorkingEnvironment(glove, { env, include: () => user.stage !== "onboarding" });`}
      />

      <p>
        That covers <Link href="/docs/mcp">MCP</Link> (<code>mountMcp</code>, and <code>mountMcpToolSet</code>{" "}
        through <code>group</code>), <Link href="/docs/memory">memory</Link>,{" "}
        <Link href="/docs/goals">goals</Link>, <Link href="/docs/forms">forms</Link>,{" "}
        <Link href="/docs/facts">facts</Link> (<code>useFacts</code>&apos;s fourth argument),{" "}
        <Link href="/docs/mesh">mesh</Link>, <Link href="/docs/working-environment">working environments</Link>,{" "}
        <Link href="/docs/scratchpad">the scratchpad&apos;s database</Link>,{" "}
        <Link href="/docs/classifier">classifiers</Link>, <Link href="/docs/image">image</Link>,{" "}
        <Link href="/docs/video">video</Link>, and <Link href="/docs/react">glove-react</Link> (
        <code>include</code> per tool, <code>filterTools</code> on <code>useGlove</code> and{" "}
        <code>GloveClient</code>). Fold-time options such as glove-memory&apos;s{" "}
        <code>{"tools: { allow, deny }"}</code> are separate and still apply first.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="the-repl">The REPL&apos;s scope</h2>

      <p>
        A REPL mount offers one tool, <code>execute_js</code> (or its Python and Lisp siblings), and the
        functions live inside it. So on <code>mountJs</code>, <code>mountPy</code>, <code>mountLisp</code> and
        the script surface of <code>mountBrowser</code> / <code>mountSandbox</code>, <code>include</code> and{" "}
        <code>filter</code> apply to the registered <strong>functions</strong>: they decide what is in the
        REPL&apos;s scope for each request.
      </p>

      <CodeBlock
        filename="repl.ts"
        language="typescript"
        code={`mountJs(glove, {
  session,
  include: (fn) => fn.readOnlyHint !== false || user.plan === "ultra",
  filter: (fns) => (user.stage === "power" ? fns : fns.filter((fn) => fn.server !== "admin")),
});`}
      />

      <ul>
        <li>
          The scope is worked out once per model request, from the same <code>ctx</code> the tools were chosen
          with, so a program and the discovery calls in one response see the same functions.
        </li>
        <li>
          <code>fns()</code>, <code>describe()</code> and the discovery tools list only what is in scope. Calling
          anything else fails with &quot;… is not available in this request&quot;, even through a reference kept
          from an earlier program.
        </li>
        <li>
          A scoped mount discovers functions as it goes: <code>discovery: &quot;full&quot;</code> throws and{" "}
          <code>&quot;auto&quot;</code> resolves to progressive. <code>execute_js</code> itself stays offered;
          narrow it with <code>filterTools</code>.
        </li>
        <li>
          Outside the mounters, <code>createFnScope(list, {"{ include, filter }"})</code> from{" "}
          <code>glove-scratchpad/fns</code> builds the resolver that a session&apos;s{" "}
          <code>execute(code, {"{ scope }"})</code> takes.
        </li>
      </ul>

      <h3 id="select-tools">Tools reached another way</h3>

      <p>
        <code>glove.selectTools(tools, ctx)</code> runs the same three steps over a list you give it, registered
        or not. Use it when a surface runs tools outside the model&apos;s tool list, such as functions in a REPL
        that call your tools, so it offers no more than the request does. Group filters see only the given tools
        of their group. Foundry uses it for <Link href="/foundry/docs/working-environments">programmatic tools</Link>.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="instructions">Instructions per stage</h2>

      <p>
        Keep the system prompt stable and put what changes in{" "}
        <Link href="/docs/runtime-context">runtime context</Link>. A provider is re-read before every model call,
        so stage guidance switches with the model and the tools, and the cached prompt prefix stays intact:
      </p>

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`const GUIDANCE = {
  onboarding: "The user is new. Follow the onboarding steps in order. Ask one question at a time.",
  setup: "Help the user connect their accounts. Confirm each connection before moving on.",
  everyday: null,
  power: "The user is experienced. Plan multi-step work, batch it in code, and ask only when blocked.",
};

agent.addContextProvider(() => GUIDANCE[user.stage]);`}
      />

      <p>
        If the prompt itself must change, call <code>setSystemPrompt</code> from a turn preparer (
        <code>agent.addTurnPreparer</code>) so it changes at a turn boundary.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="stages-and-plans">Stages and plans together</h2>

      <p>
        The functions read whatever your application already knows. A common split: the plan sets a ceiling, the
        user&apos;s stage picks within it.
      </p>

      <PlanMatrix />

      <CodeBlock
        filename="policy.ts"
        language="typescript"
        code={`const TIERS = [fast, balanced, strong, frontier];
const wants = { onboarding: 0, setup: 0, everyday: 1, power: 3 };
const allows = { free: 0, pro: 1, max: 2, ultra: 3 };

// The REPL is for power users on max and above. mountJs's include/filter only
// scope the functions inside the REPL, so hide the REPL's own tools here.
const canRunCode = () => user.stage === "power" && allows[user.plan] >= 2;
const REPL_TOOLS = new Set([jsToolName(), "search_functions", "list_servers", "list_functions", "describe_function"]);

const glove = new Glove({
  model: () => TIERS[Math.min(wants[user.stage], allows[user.plan])],
  compaction_config: () => ({ compaction_instructions, compaction_context_limit: budget[user.plan] }),
  systemPrompt,
})
  .filterTools((tools) => (canRunCode() ? tools : tools.filter((tool) => !REPL_TOOLS.has(tool.name))))
  .build();

mountJs(glove, { session }); // execute_js + discovery tools, offered only when canRunCode()`}
      />

      <p>
        The gate is a <code>filterTools</code> filter, not <code>mountJs</code>&apos;s <code>include</code>: on a
        REPL mount, <code>include</code> and <code>filter</code> choose the <em>functions</em> in the REPL&apos;s
        scope (see <a href="#the-repl">The REPL&apos;s scope</a>), and <code>execute_js</code> stays offered. The
        filter is asked before every model request, so a user who reaches the power stage mid-turn gets the REPL
        on the next request. <code>jsToolName(frame)</code> from <code>glove-js</code> names the eval tool for the
        frame you mount (<code>execute_js</code> by default). <code>mountJs</code> also puts its preamble in the
        system prompt; pass <code>prime: false</code> if the prompt should not mention a tool the user may not
        have.
      </p>

      <p>
        Goals and forms are a good source for the stage: a <Link href="/docs/goals">goal</Link> hook can record
        it when onboarding or setup completes, and the next model request, even in the same turn, follows.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="foundry">In Foundry</h2>

      <p>
        A Foundry resolver such as <code>model: (agent, ctx) =&gt; …</code> runs once per run. To decide per
        model request instead, resolve to a function:
      </p>

      <CodeBlock
        filename="agents/assistant/agent.ts"
        language="typescript"
        code={`export default defineAgent({
  description: "Personal assistant",
  systemPrompt,
  // Resolved once per run, for this instance; the function it returns is asked per request.
  model: (_agent, { agentInstance }) => {
    const user = users.get(agentInstance.id); // kept in memory, updated as the user moves on
    return () => TIERS[Math.min(wants[user.stage], allows[user.plan])];
  },
  maxTurns: (_agent, { agentInstance }) => () => (users.get(agentInstance.id).plan === "free" ? 20 : 120),
  // The third argument is the run: its instance, conversation and message.
  filterTools: (tools, _ctx, { agentInstance }) =>
    users.get(agentInstance.id).stage === "onboarding" ? tools.filter(isOnboarding) : tools,
});`}
      />

      <ul>
        <li>
          <code>model</code>, <code>maxTurns</code>, <code>compactionLimit</code> and{" "}
          <code>compactionInstructions</code> can resolve to a function (<code>PerRequest&lt;T&gt;</code>).
        </li>
        <li>
          <code>filterTools</code> on a definition (one filter or a list) narrows every request&apos;s tools,
          built-ins included. Its third argument is the run&apos;s context.
        </li>
        <li>
          Subagents without their own <code>model</code> follow the parent&apos;s model as given, so a per-request
          function keeps choosing for them too.
        </li>
        <li>
          <code>defineMcp</code>, an app&apos;s <code>mcp</code>, memory surfaces, <code>defineFacts</code>, goals,
          forms and <code>mesh</code> take <code>include</code> / <code>filter</code>.
        </li>
        <li>
          Tools reached from the REPL (<code>repl.programmaticTools</code>) follow the same selection: code can
          call a tool only in a request that would offer it. See{" "}
          <Link href="/foundry/docs/working-environments">working environments</Link>.
        </li>
      </ul>
    </div>
  );
}
