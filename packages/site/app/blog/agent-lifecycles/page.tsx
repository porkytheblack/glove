import Link from "next/link";
import { BlogPostHeader } from "@/components/blog-post-header";
import { CodeBlock } from "@/components/code-block";
import { LifecycleStages, MidTurnSwitch, PlanMatrix, RequestAnatomy } from "@/components/lifecycle-diagrams";
import { getPost, postMetadata } from "@/lib/blog";

const post = getPost("agent-lifecycles")!;

export const metadata = postMetadata(post);

export default async function Post() {
  return (
    <div className="docs-content">
      <BlogPostHeader post={post} />

      <p className="blog-lede">
        Applications have a lifecycle. A new user gets onboarding, a returning one gets the product, and an expert
        gets shortcuts. Agents have the same lifecycle, and each stage needs a different agent: a different model, a
        different set of tools, different instructions. Glove now chooses all three before every model request.
      </p>

      <p>
        Think of an assistant that manages a person&apos;s inbox, calendar and documents. In the first session it
        should ask a few questions, show one useful result, and nothing more. A week later it is connecting their
        accounts. A month later it runs multi-step work across all of them, and the person wants it to plan and get
        on with it. That is one agent serving four different moments, and what makes it good in one makes it worse
        in another.
      </p>

      <h2 id="four-stages">Four stages</h2>

      <LifecycleStages />

      <p>
        <strong>Onboarding</strong> is a script. The agent needs to stay on it, answer quickly, and not wander. A
        fast model fits, because the work is simple and latency is what a new user notices. Instructions should be
        prescriptive. The tool list should be short: every extra tool is another way off the path, and another
        description the model reads on every request.
      </p>

      <p>
        <strong>Setup</strong> is procedural: connect an account, check it worked, explain what changed. It needs
        the connector tools and very little else, and it still does not need a large model.
      </p>

      <p>
        <strong>Everyday use</strong> is the core set of tools on a balanced model, doing the task and confirming
        anything with side effects.
      </p>

      <p>
        A <strong>power user</strong> hands over long, multi-step work. Now a wrong plan costs far more than a slow
        answer, so the strongest model is worth it. They need every tool, and often code over those tools: forty
        tool calls become one program in the <Link href="/docs/code-execution">REPL</Link>. The instructions can
        be brief, because the agent should plan, batch and ask less.
      </p>

      <p>
        Users also move backwards. A power user who connects a new app is in setup for that app for a few minutes.
        A user who comes back after three months may need a reminder of what the agent can do. The configuration
        has to follow the user in both directions.
      </p>

      <h2 id="plans">Plans are the second axis</h2>

      <p>
        If you sell the agent, the plan matters as much as the stage. Free, Pro, Max and Ultra cost different
        amounts to serve, so they get different models, context budgets and features. The two combine simply: the
        plan sets a ceiling and the stage picks within it.
      </p>

      <PlanMatrix />

      <p>
        Onboarding runs the fast model on every plan, Ultra included. A higher plan pays for the right model at the
        right time, and in onboarding the right model is the fast one. The plan decides what happens later: how
        much context a power user keeps before compaction, and whether they get the REPL.
      </p>

      <h2 id="what-we-built-first">What we built around Glove first</h2>

      <p>
        Tracking the stage was the part that worked. We used <Link href="/docs/goals">goals</Link> for
        progression: an onboarding goal with items for the profile and the first result, a setup goal that
        completes when the accounts are connected. <Link href="/docs/forms">Forms</Link> held the answers. Goals
        survive detours, record deferrals, and know where the user is even when the conversation wanders. They
        still do all of that.
      </p>

      <p>
        Changing what the agent <em>was</em> at each stage was the hard part. We did it from goal hooks, along
        these lines:
      </p>

      <CodeBlock
        filename="before.ts"
        language="typescript"
        code={`useGoalRunner(glove, goalAdapter, {
  scope,
  hooks: {
    onComplete({ goal }) {
      if (goal.definition.key !== "setup") return;
      // fold is additive: guard against duplicates when the hook is replayed.
      for (const tool of POWER_TOOLS) {
        if (!glove.tools.some((t) => t.name === tool.name)) glove.fold(tool);
      }
      glove.setModel(plan === "free" ? fast : strong);
    },
  },
});`}
      />

      <p>Each line of that hides a problem:</p>

      <ul>
        <li>
          <strong>Tools only accumulate.</strong> <code>fold</code> has no inverse. Going back a stage (a goal
          reopens, an account is disconnected, a user downgrades from Pro to Free) meant rebuilding the agent and
          moving its state over.
        </li>
        <li>
          <strong>Every axis multiplies.</strong> Stage times plan times feature flags became a configuration per
          combination, kept in step by hand across the hooks.
        </li>
        <li>
          <strong>A tool removed from the list could still be reached.</strong> Hiding a tool from the model did not
          hide it from the REPL. Code in <code>execute_js</code> could still call a function the request was not
          supposed to have.
        </li>
        <li>
          <strong>Shared adapters swapped prompts.</strong> An adapter holds one system prompt. While building this
          feature we found that a subagent created on its parent&apos;s adapter overwrote the parent&apos;s prompt,
          and two runs sharing an adapter could send each other&apos;s. Swapping adapters at stage boundaries made it
          easier to hit.
        </li>
      </ul>

      <p>
        None of this was specific to our agents. Anyone serving different users from one agent ends up writing the
        same layer. So it moved into Glove.
      </p>

      <h2 id="per-request">Per request, in Glove</h2>

      <p>
        A turn is several model requests: one to start and one after each tool step. Before each of them Glove now
        asks three questions, and you answer each with a function of your agent&apos;s state:
      </p>

      <RequestAnatomy />

      <ul>
        <li>
          <strong>Which model?</strong> <code>model</code> takes an adapter or a sync function that returns one.
        </li>
        <li>
          <strong>Which limits?</strong> <code>compaction_config</code> takes the config or a function. The turn
          limit, token limit and compaction instructions are read when they are needed.
        </li>
        <li>
          <strong>Which tools?</strong> Each tool&apos;s <code>include</code> decides for that tool, a group&apos;s{" "}
          <code>filter</code> for a set of tools, and <code>filterTools</code> for everything. The REPL&apos;s scope
          follows the same answer, so code cannot reach a tool the model was not given.
        </li>
      </ul>

      <p>The whole policy from the matrix above fits in one place:</p>

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`import { Glove, type ToolGroup } from "glove-core";
import { mountJs, JsSession, jsToolName } from "glove-js";

const TIERS = [fast, balanced, strong, frontier];
const wants = { onboarding: 0, setup: 0, everyday: 1, power: 3 };
const allows = { free: 0, pro: 1, max: 2, ultra: 3 };
const budget = { free: 40_000, pro: 100_000, max: 200_000, ultra: 400_000 };

const builder = new Glove({
  systemPrompt,
  model: () => TIERS[Math.min(wants[user.stage], allows[user.plan])],
  compaction_config: () => ({
    compaction_instructions: "Keep the user's goals, decisions and open work.",
    compaction_context_limit: budget[user.plan],
  }),
});

// A set, decided together: outside onboarding, the connectors not used yet.
const connectors: ToolGroup = {
  include: () => user.stage !== "onboarding",
  filter: (tools) => tools.filter((tool) => !user.connected.has(tool.name)),
};
for (const tool of CONNECTORS) builder.fold({ ...tool, group: connectors });
// One tool, one decision.
for (const tool of CORE_TOOLS) builder.fold({ ...tool, include: () => wants[user.stage] > 0 });
for (const tool of ONBOARDING_TOOLS) builder.fold(tool);

// Power users on Max and Ultra get code over their tools.
const canCode = () => user.stage === "power" && allows[user.plan] >= 2;
const REPL = new Set([jsToolName(), "search_functions", "list_servers", "list_functions", "describe_function"]);

const agent = builder
  // Last, over everything, including tools mounted after build():
  // onboarding sees its three tools and nothing else, and only power users see the REPL.
  .filterTools((tools) =>
    user.stage === "onboarding"
      ? tools.filter((tool) => ONBOARDING.has(tool.name))
      : canCode() ? tools : tools.filter((tool) => !REPL.has(tool.name)),
  )
  .build();

// Mounted for everyone; the filter above decides who is offered it.
// (mountJs's own include/filter scope the functions inside the REPL, not execute_js.)
mountJs(agent, { session: JsSession.create(), exclusive: false });

// Stage guidance is runtime context, so the system prompt stays stable and cached.
agent.addContextProvider(() => GUIDANCE[user.stage]);`}
      />

      <p>
        Instructions use <Link href="/docs/runtime-context">runtime context</Link> rather than a rebuilt system
        prompt. A provider is re-read before every model call, so the guidance changes at the same moment as the
        model and the tools, and the cached prompt prefix is untouched.
      </p>

      <h2 id="mid-turn">A stage can change in the middle of a turn</h2>

      <p>
        Because the questions are asked per request, a stage change applies to the very next request, even in the
        same turn. The goal hook from before now does one thing: it records where the user is.
      </p>

      <CodeBlock
        filename="stages.ts"
        language="typescript"
        code={`useGoalRunner(agent, goalAdapter, {
  scope,
  hooks: {
    onComplete({ goal }) {
      if (goal.definition.key === "onboarding") user.stage = "setup";
      if (goal.definition.key === "setup") user.stage = "everyday";
    },
    onReopen({ goal }) {
      if (goal.definition.key === "setup") user.stage = "setup";
    },
  },
});`}
      />

      <MidTurnSwitch />

      <p>
        The goal runner waits for its hooks before the tool step returns, so request 2 reads the new stage. There is
        no rebuild, no new run, and no duplicate-tool guard. Moving backwards is the same line with a different
        value. The move to power user can come from anything your application knows, such as a usage threshold or
        a setting the user turns on. Plan changes work the same way: update <code>user.plan</code> and the next
        request follows it.
      </p>

      <h2 id="guarantees">What holds</h2>

      <ul>
        <li>
          A tool left out of a request is refused if the model calls it anyway, from that request&apos;s response.
        </li>
        <li>
          REPL code can call only the functions in scope for the request. Anything else fails with &quot;… is not
          available in this request&quot;, even through a reference kept from an earlier program.
        </li>
        <li>
          Each Glove gives the adapter its own system prompt immediately before each request, so a parent, its
          subagents and concurrent runs can share one adapter.
        </li>
        <li>
          Nothing changes for agents that do not opt in: a fixed adapter and no <code>include</code> or filters
          behave as before.
        </li>
      </ul>

      <h2 id="foundry">In Foundry</h2>

      <p>
        In <Link href="/foundry">Foundry</Link>, where agents are data, the stage and the plan usually live on the
        instance. Resolvers run once per run; to decide per request, resolve to a function. A definition&apos;s{" "}
        <code>filterTools</code> also receives the run, so it can read the instance it is filtering for:
      </p>

      <CodeBlock
        filename="agents/assistant/agent.ts"
        language="typescript"
        code={`export default defineAgent({
  description: "Personal assistant",
  systemPrompt,
  model: (_agent, { agentInstance }) => {
    const user = users.get(agentInstance.id);
    return () => TIERS[Math.min(wants[user.stage], allows[user.plan])];
  },
  compactionLimit: (_agent, { agentInstance }) => () => budget[users.get(agentInstance.id).plan],
  filterTools: (tools, _ctx, { agentInstance }) =>
    users.get(agentInstance.id).stage === "onboarding"
      ? tools.filter((tool) => ONBOARDING.has(tool.name))
      : tools,
});`}
      />

      <p>
        Subagents without a model of their own follow the parent&apos;s, so a delegate keeps the plan&apos;s
        ceiling. MCP servers, apps, memory, facts, goals, forms and the mesh take <code>include</code> and{" "}
        <code>filter</code>. Tools that a workbench REPL reaches as functions follow the agent&apos;s selection too.
      </p>

      <h2 id="start">Start here</h2>

      <p>
        <Link href="/docs/per-request">Per-request control</Link> is the reference: the order tools are chosen in,
        what each function receives, the mounters that accept <code>include</code> and <code>filter</code>, and the
        REPL&apos;s scope. Goals and forms still say where the user is. Now the model, the limits and the tools
        follow from it, one request at a time.
      </p>
    </div>
  );
}
