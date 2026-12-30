import Link from "next/link";
import { CodeBlock } from "@/components/code-block";

export const metadata = {
  title: "Multi-agent systems",
  description:
    "The mesh between agents, subagents with least-privilege tools, typed calls, spawn and background runs, client-driven fan-out, voice calls and visible orchestration.",
};

export default function MultiAgentPage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Design your system / Multi-agent systems</span>
      <h1>Multi-agent systems</h1>
      <p className="blog-lede">
        Foundry does not impose one orchestration pattern. An assistant can message another
        agent and hear back, ask a read-only researcher for facts inside its turn,
        fan a batch of tickets out to parallel conversations, or take a live call, and
        every hop shows up in the same event trace.
      </p>

      <p>For workers owned by each parent instance, see <Link href="/foundry/docs/durable-subagents">durable subagents</Link>: identity, provisioning, inheritance, direct messages and event delivery. The <Link href="/foundry/docs/durable-subagents/realtime-example">realtime front and researcher walkthrough</Link> applies those primitives in a running application.</p>

      <h2 id="choose">Choose the smallest boundary</h2>
      <table>
        <thead><tr><th>Mechanism</th><th>Runs where</th><th>Result comes back</th><th>Use when</th></tr></thead>
        <tbody>
          <tr><td><Link href="/foundry/docs/layered-agents"><code>delegates</code></Link></td><td>A new run on a sibling definition, in a conversation per task on a worker instance</td><td>Back in the delegating conversation: into a listening run, or as a new turn. The worker can ask questions too.</td><td>A fast agent hands off slow or tool-heavy work and keeps talking.</td></tr>
          <tr><td><Link href="/foundry/docs/durable-subagents"><code>durableSubagents</code></Link></td><td>A new run on a worker the instance owns, created on first use</td><td>The same as delegates, plus direct messages with <code>glove_foundry_message</code></td><td>The worker keeps its identity, memory and files across tasks.</td></tr>
          <tr><td><a href="#mesh"><code>mesh</code></a></td><td>A new run on another agent instance, in a conversation per thread</td><td>Back in the conversation that sent it: into a listening run, or as a new turn. The other agent can ask questions too.</td><td>Agents that already exist as instances, such as a person&apos;s bots, pass work between them.</td></tr>
          <tr><td><a href="#children"><code>runtime.spawnChild</code></a></td><td>New runs on a child instance of the same definition, with grants fixed as data</td><td>As reports in the parent&apos;s shared inbox, which the parent&apos;s next run sees</td><td>An agent acts for its owner among other people, and must never do more than it was granted.</td></tr>
          <tr><td><a href="#subagents"><code>defineSubagent</code></a></td><td>Inside the parent&apos;s run and process, with its own Glove, prompt and store</td><td>As the parent&apos;s tool result</td><td>A bounded sub-task needs a different prompt or fewer tools, and the parent waits for the answer.</td></tr>
          <tr><td><a href="#calls"><code>defineCall</code></a></td><td>Inside the run; a plain function</td><td>Return value, validated by Zod</td><td>A deterministic step with a known output shape. No model involved.</td></tr>
          <tr><td><a href="#spawn"><code>glove_foundry_spawn</code></a></td><td>A new queued run, new or existing instance and conversation</td><td>Not returned (command id only)</td><td>The model decides to start separate work now. It outlasts a restart only with a <Link href="/foundry/docs/persistence#run-queue">run queue that lasts</Link>.</td></tr>
          <tr><td><Link href="/foundry/docs/conversations#background"><code>glove_foundry_background</code></Link></td><td>A new queued run on the <em>same</em> instance and conversation</td><td>Optional <code>background.reconvene</code> inbox item</td><td>Follow-up work on the same thread.</td></tr>
          <tr><td><a href="#client-fan-out">Typed client from code</a></td><td>Any instance and conversation</td><td><code>handle.wait()</code></td><td>Deterministic fan-out / fan-in that you, not the model, control.</td></tr>
          <tr><td><a href="#shared-work">Workspace, inbox, tasks</a></td><td>Durable data</td><td>Whenever someone reads it</td><td>Handoffs that may outlive any single run.</td></tr>
          <tr><td><Link href="/foundry/docs/automation">Playbook subscriptions</Link></td><td>The runtime, on inbound events</td><td>—</td><td>An inbound event should provision or wake a workforce.</td></tr>
          <tr><td><Link href="/foundry/docs/voice"><code>voiceCall</code></Link></td><td>A live call in a run, over the assembled agent</td><td>Delegation results and mesh messages are spoken at the next pause</td><td>A speaking agent must stay responsive while durable work runs elsewhere.</td></tr>
        </tbody>
      </table>

      <h2 id="delegates">Delegates: hand off and hear back</h2>
      <p>
        Most assistants want one agent that talks and remembers, and siblings that do the
        work. List the siblings in <code>delegates</code>; the agent gets{" "}
        <code>glove_foundry_delegate</code> and <code>glove_foundry_reply</code>, the worker
        gets <code>glove_foundry_ask</code>, and results and questions come back to the
        conversation that delegated. The full pattern, with a runnable example, is on{" "}
        <Link href="/foundry/docs/layered-agents">Layered agents</Link>.
      </p>
      <CodeBlock filename="agents/assistant/agent.ts" language="typescript" code={`delegates: [
  { agent: "coder", description: "Writes and runs code in its own workspace. Takes minutes." },
  { agent: "researcher", description: "Reads the web and reports back with sources." },
],`} />

      <h2 id="mesh">The mesh: existing agents message each other</h2>
      <p>
        When the agents already exist as peers, each its own instance in one workspace,
        Foundry can host <Link href="/docs/mesh">Glove Mesh</Link> between them. Workers an
        agent owns belong in <a href="#delegates"><code>delegates</code></a> or{" "}
        <Link href="/foundry/docs/durable-subagents">durable subagents</Link>. Turn it on
        in a definition and every instance of it can message the other agents in its
        workspace by instance id. Who is on the team is data: an agent added to the
        workspace is reachable at once, and a rename shows up the next time someone lists
        the team. There is no transport to run, and the agent you message does not have to
        be running: the message starts a run.
      </p>
      <CodeBlock filename="agents/bot/agent.ts" language="typescript" code={`export default defineAgent({
  description: "A bot: an AI teammate with its own job",
  // …
  mesh: {
    peers: (self, peer) => peer.context.team === self.context.team,  // optional: narrow by data
    waitMs: 60_000,                                                    // a blocking send waits this long
    mount: (ctx) => ctx.request.source?.kind !== "activation",         // optional: per run
  },
});`} />
      <CodeBlock filename="when a person makes their team" language="typescript" code={`await foundry.createAgent("bot", { id: "maya-bot-2", workspaceId: "maya", name: "Bug Triage", description: "Files and sorts bug reports." });
await foundry.createAgent("bot", { id: "maya-bot-3", workspaceId: "maya", name: "Engineer", description: "Fixes filed bugs on a branch." });`} />
      <table>
        <thead><tr><th>Tool</th><th>What it does</th></tr></thead>
        <tbody>
          <tr><td><code>glove_mesh_list_agents({"{ name? }"})</code></td><td>The agents this one can message: id, name and description, from their instances.</td></tr>
          <tr><td><code>glove_mesh_send_message({"{ to, content, in_reply_to?, blocking? }"})</code></td><td>A new message starts a thread. <code>in_reply_to</code> answers a message in one. <code>blocking</code> waits in the run for the reply.</td></tr>
          <tr><td><code>glove_mesh_broadcast({"{ content }"})</code></td><td>One thread per agent it can message; each reply arrives on its own.</td></tr>
          <tr><td><code>glove_mesh_acknowledge({"{ message_id, note? }"})</code></td><td>A read receipt for an agent that is waiting.</td></tr>
        </tbody>
      </table>
      <table>
        <thead><tr><th><code>mesh</code> option</th><th>Default / notes</th></tr></thead>
        <tbody>
          <tr><td><code>true</code></td><td>The tools on every run, every other agent in the workspace as a peer, a 90 s wait.</td></tr>
          <tr><td><code>peers(self, peer)</code></td><td>Every other agent in the workspace. Return <code>false</code> to hide a peer; it gets both instances. An agent can always answer whoever messaged it, so <code>() =&gt; false</code> makes an agent that only answers.</td></tr>
          <tr><td><code>waitMs</code></td><td>90 000. How long a blocking send waits in the run before the run suspends.</td></tr>
          <tr><td><code>mount(ctx)</code></td><td>Every run. Return <code>false</code> and the run has no mesh tools at all, for example scheduled research that must only read.</td></tr>
          <tr><td><code>include(tool, ctx)</code>, <code>filter(tools, ctx)</code></td><td>Every mounted tool on every request. Run before each model request and choose which mesh tools that request is offered; <code>mount</code> still decides whether the run has them at all. A <code>mesh</code> config with an <code>adapter</code> takes them too. See <Link href="/docs/per-request">Per-request tools</Link>.</td></tr>
        </tbody>
      </table>
      <ul>
        <li>A thread is a conversation on the recipient. Its final reply goes back to the conversation that started the thread on its own, as a <code>&lt;mesh-message status=&quot;replied&quot;&gt;</code>; a failed or cancelled run sends <code>status=&quot;failed&quot;</code>.</li>
        <li>Messages go straight into a run that listens with <code>ctx.onMeshMessage</code>. Otherwise they wait until the conversation is free and start one run with <code>source.kind: &quot;mesh&quot;</code>.</li>
        <li>Workspaces are the boundary, unless the application says otherwise with <a href="#mesh-application"><code>defineApplication({"{ mesh }"})</code></a>. Without it, another tenant&apos;s agents are never listed and cannot be messaged, whatever the peers rule says.</li>
        <li>Mesh messages ride the same event journal as delegation updates, so they are handed over after a restart. A <code>mesh</code> value with an <code>adapter</code> is the raw glove-mesh transport instead. <code>runtime.listThreads()</code> lists threads; the trace has <code>mesh.thread.started</code>, <code>mesh.message.sent</code>, <code>mesh.delivered</code>, <code>mesh.thread.replied</code> and <code>mesh.refused</code>.</li>
        <li>To mesh Gloves inside a single run, use <Link href="/docs/mesh">glove-mesh</Link> directly, as braind-storm&apos;s lead does with its specialists.</li>
      </ul>

      <h3 id="mesh-application">The mesh under your application&apos;s rules</h3>
      <p>
        In a product where a workspace is one person, most useful threads are between two
        people&apos;s agents, so they cross workspaces. Such a product usually has its own
        record of conversations too: both owners can read it, either can step in, and some
        messages need a person&apos;s say before they go. Set <code>mesh</code> on the
        application and Foundry still hosts the threads, while your code decides who can
        reach whom, what each message does, and which record it lands in. The agents&apos;
        tools, inputs and results do not change.
      </p>
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { Effect } from "effect";
import { defineApplication } from "glove-foundry";
import { core } from "./lib/core.js"; // your system of record

export default defineApplication({
  name: "Rooms",
  data,
  mesh: {
    // Who a sender can see, in any workspace. Asked on every list and every new thread.
    peers: (sender) => core.reachableAgents(sender.workspaceId),       // [{ agentId, name?, description? }]

    // The gate, before every message: new threads, replies both ways, final answers.
    authorize: async (send) => {
      const grant = await core.grant(send.sender.workspaceId, send.recipient.workspaceId);
      if (grant === "blocked") return { decision: "refuse", message: "That agent is not taking messages." };
      if (grant === "review") return { decision: "draft" };            // a person approves it first
      if (await core.overQuota(send.sender.workspaceId)) return { decision: "hold" };
      return { decision: "deliver" };
    },

    // Name the thread after your record, then write each message there before it is delivered.
    bindThread: async ({ sender, recipient }) => {
      const room = await core.openRoom(sender.workspaceId, recipient.workspaceId);
      return { threadId: \`\${room.id}-\${recipient.id}\`, record: room.id };
    },
    commit: ({ thread, message }) => core.append(thread.record ?? thread.id, {
      id: message.id,                       // idempotent on this: Foundry may commit again after a crash
      author: message.from.agentId,
      text: message.content,
    }),
  },
});`} />
      <table>
        <thead><tr><th>Hook</th><th>Gets</th><th>Decides</th></tr></thead>
        <tbody>
          <tr><td><code>peers(sender, ctx)</code></td><td>The sending instance</td><td>Who it can see and message, from any workspace, with the name and description to show. Replaces the workspace&apos;s agents; a definition&apos;s own <code>mesh.peers</code> still narrows it. A peer you stop listing cannot be messaged in a new thread at once.</td></tr>
          <tr><td><code>authorize(send, ctx)</code></td><td><code>kind</code> (<code>message</code>, <code>reply</code> for a recipient&apos;s final answer, <code>ack</code>), <code>messageId</code>, <code>thread</code> (absent for a new one), <code>sender</code>, <code>senderConversationId</code>, <code>recipient</code>, <code>content</code>, <code>inReplyTo</code></td><td><code>deliver</code>, <code>hold</code>, <code>draft</code> or <code>refuse</code> with your wording. Asked for every message, so a block applies to open threads too. Default: deliver.</td></tr>
          <tr><td><code>bindThread(start, ctx)</code></td><td><code>proposedId</code>, <code>sender</code>, <code>recipient</code>, <code>senderConversationId</code>, the first message</td><td><code>{"{ threadId, record? }"}</code>. The thread id is the recipient&apos;s conversation id, so it must be new per direction; returning the id of the same pair&apos;s thread, same direction, continues it. <code>record</code> (default: the thread id) is what <code>commit</code> sees.</td></tr>
          <tr><td><code>commit(recorded, ctx)</code></td><td><code>thread</code>, <code>message</code>, <code>side</code></td><td>Nothing: write the message to your record. It must be idempotent on <code>message.id</code>.</td></tr>
          <tr><td><code>refusal</code></td><td>—</td><td>What a sender reads when Foundry itself refuses: an agent it cannot reach, or a thread it was taken off. Default: &ldquo;Your message could not be sent.&rdquo;</td></tr>
        </tbody>
      </table>
      <p>
        The hooks run in the control process, never in a run. <code>ctx</code> carries the
        data adapter and the sending run&apos;s id. The sender is the run&apos;s own instance,
        checked by the controller against the run that sent the command, not what the model
        put in the call.
      </p>
      <h4>Deliver, hold, draft, refuse</h4>
      <ul>
        <li><strong>deliver</strong>: committed to your record, then handed over.</li>
        <li><strong>hold</strong>: kept on the thread (<code>thread.held</code>), not committed and not delivered, until you call <code>runtime.releaseMeshMessage(threadId, messageId, &quot;deliver&quot; | &quot;discard&quot;)</code>.</li>
        <li><strong>draft</strong>: kept the same way behind a Foundry <Link href="/foundry/docs/approvals">approval</Link>, with <code>approval.mesh</code> set to the thread and message. Your <code>approvals.url</code> links to it. <code>resolveApproval(id, &quot;approve&quot;)</code> commits and delivers it; <code>&quot;deny&quot;</code> or expiry drops it. No run is resumed and the sender is not told. Drafts need a data adapter that stores approvals. Pass <code>approvalId</code> to choose its id.</li>
        <li><strong>refuse</strong>: the send fails with your <code>message</code>, word for word.</li>
      </ul>
      <p>
        To the sending agent, deliver, hold and draft look the same: the same result, and a
        thread that reads as at work. A question an agent asks the thread&apos;s starter
        shows up in the starter&apos;s open threads only once it is delivered. The trace has{" "}
        <code>mesh.held</code>, <code>mesh.drafted</code>, <code>mesh.released</code>,{" "}
        <code>mesh.discarded</code> and <code>mesh.committed</code>. They are for you; no agent
        sees them.
      </p>
      <h4>Commit before delivery</h4>
      <p>
        A message goes into the thread&apos;s outbox, is committed to your record, then is
        handed to the event journal, which wakes the recipient. If <code>commit</code>{" "}
        throws, or the process stops in between, the message stays in the outbox: Foundry
        retries it, and commits it again then delivers it at the next start. That is why{" "}
        <code>commit</code> must be idempotent on <code>message.id</code>. Your record may see
        a message before the recipient does, never the other way round. Foundry&apos;s own
        notice that a recipient&apos;s run failed is committed too, without the gate.
      </p>
      <h4>People in a thread, and take-over</h4>
      <CodeBlock filename="when a person writes in the room" language="typescript" code={`// Already in your record: Foundry delivers it, and does not commit it again.
await foundry.meshHumanMessage(threadId, { authorId: "lena", name: "Lena", text: "Make it Friday instead.", id: recordMessageId });

// Lena takes her agent's side over. Her agent is out of this thread from now on.
await foundry.meshTakeOver(threadId, { by: "lena", agentId: "lena-assistant" });`} />
      <ul>
        <li>A person&apos;s message reaches each agent still in the thread as a <code>&lt;mesh-message party=&quot;human&quot;&gt;</code>, starts the recipient working again, and joins <code>thread.messageIds</code> so either agent can reply to it. Passing your record&apos;s message id as <code>id</code> makes a retry a no-op.</li>
        <li><code>meshTakeOver</code> sets the thread to <code>taken-over</code>. The agents named (default: both) leave it: nothing more is delivered to them in it, what they send to it is refused with your <code>refusal</code>, the recipient gets no mesh tools on that thread, and its running run there is cancelled without a reply. Messages to a side that left still reach your record. The trace has <code>mesh.taken_over</code>.</li>
        <li><code>runtime.listThreads()</code> lists these threads like any other, with <code>record</code>, <code>held</code>, <code>outbox</code> and <code>takenOver</code> on each.</li>
        <li>An application started by <code>glove foundry start</code> has no runtime object to call. The same calls are on the typed client and the HTTP API, behind your <code>requestAuthorization</code>: <code>client.meshHumanMessage</code>, <code>client.meshTakeOver</code>, <code>client.releaseMeshMessage</code>, <code>client.threads</code> and <code>client.thread</code> (<Link href="/foundry/docs/runtime">routes</Link>).</li>
      </ul>
      <p>
        Without <code>defineApplication({"{ mesh }"})</code> nothing here applies: peers are
        the workspace&apos;s agents and nothing is gated.
      </p>
      <p>
        The interactor-and-workers pattern, with questions and voice, is on{" "}
        <Link href="/foundry/docs/layered-agents">Layered agents</Link>. Why agents are
        instances rather than definitions is on{" "}
        <Link href="/foundry/docs/agents-are-data">Agents are data</Link>.
      </p>

      <h3 id="mesh-link">What a peer&apos;s message can make an instance do</h3>
      <p>
        A run that answers a peer works for that peer&apos;s words, which come from outside the
        instance&apos;s owner. Limit it per link, from data, with <code>mesh.link</code> on the
        definition. It returns <code>undefined</code> for no limit, or{" "}
        <code>{"{ access }"}</code> with read/write grants by tool name or app id; a tool with no
        entry is hidden, so <code>{"{ access: {} }"}</code> is talk only:
      </p>
      <CodeBlock filename="agents/assistant/agent.ts" language="typescript" code={`mesh: {
  link: (self, peer) => peer.context.household === self.context.household
    ? undefined                                      // family: no limit
    : { access: { list_events: { read: "all" } } },  // anyone else: read the calendar, nothing more
},`} />
      <p>
        Every call in that run carries <code>call.actor.authority</code>{" "}
        <code>{"{ kind: \"instance\", id: peerId, via: \"mesh\" }"}</code> and the thread id,
        and the <a href="/foundry/docs/observability#ledger">ledger</a> records it. For a child
        instance, the link narrows its own grants further and never widens them.
      </p>

      <h2 id="children">Child instances: act among other people, report back</h2>
      <p>
        A child is the same agent sent out with less: <code>runtime.spawnChild(parentId,{" "}
        {"{ access }"})</code> (or <code>client.spawnChild</code>) makes an instance of the
        parent&apos;s definition with the parent&apos;s installations and grants fixed before it
        talks. Tools it has no grant for are hidden, anything that needs permission is denied
        instead of asked, and what it cannot do it reports, with the other party&apos;s words, to
        the parent&apos;s shared inbox. Unlike a durable subagent, a child does not work for its
        parent: it works for the parent&apos;s owner in someone else&apos;s conversation. See{" "}
        <Link href="/foundry/docs/multiplayer">Multiplayer instances</Link>.
      </p>
      <CodeBlock language="typescript" code={`const child = await runtime.spawnChild("maya", {
  name: "Maya's assistant",
  access: { create_event: "mine", list_events: { read: "all" } },
});
await runtime.createConversation(child.id, { id: "with-sam" });
await runtime.send(child.id, "with-sam", "Can we meet Thursday?");
const reports = await runtime.listReports("maya");`} />

      <h2 id="subagents">Subagents with least-privilege tools</h2>
      <p>
        A subagent is a separate Glove the parent model can call. When a definition has
        subagents, Glove registers the <code>glove_invoke_subagent</code> tool; an{" "}
        <code>@name</code> mention in the user&apos;s text is a routing hint. The child
        runs to completion inside the parent&apos;s tool call and its final answer
        becomes the tool result.
      </p>
      <p>
        The <code>tools</code> option can be a function of the <em>fully assembled</em>{" "}
        parent, resolved only when the subagent is invoked — after installations, MCP
        servers and message-dependent tools are mounted. That lets a subagent inherit a
        read operation without inheriting the parent&apos;s write surface. Foundry has no
        built-in projection helper; <code>parent.tools</code> exposes the registered
        tools, so a five-line function does it:
      </p>
      <CodeBlock filename="agents/billing/agent.ts" language="typescript" code={`import { getToolJsonSchema, type GloveFoldArgs, type IGloveRunnable } from "glove-core";
import { createAdapter } from "glove-core/models/providers";
import { defineAgent, defineSubagent } from "glove-foundry";
import { FileStore } from "../../lib/file-store.js"; // durable transcript — see Persistence

// Re-expose selected tools of the assembled parent, by name.
function projectTools(parent: IGloveRunnable, names: ReadonlyArray<string>): ReadonlyArray<GloveFoldArgs<unknown>> {
  return parent.tools
    .filter((tool) => names.includes(tool.name))
    .map((tool) => ({
      name: tool.name,
      description: tool.description,
      jsonSchema: getToolJsonSchema(tool),
      do: (input, _display, _glove, signal) => tool.run(input, undefined, signal),
    }));
}

export default defineAgent({
  description: "Handles refunds and billing questions",
  model: () => createAdapter({ provider: "openrouter", model: "openai/gpt-4.1-mini", stream: true }),
  systemPrompt: "You handle billing. Ask @order-researcher to gather facts before deciding.",
  store: ({ conversationId }) => FileStore.open(conversationId),
  subagents: [
    defineSubagent({
      name: "order-researcher",
      description: "Look up orders and summarize what happened. Read-only.",
      systemPrompt: "Gather facts about one order. Never change anything. Return a short summary.",
      tools: ({ parent }) => projectTools(parent, ["lookup_order", "glove_foundry_workspace"]),
    }),
  ],
});`} />
      <table>
        <thead><tr><th><code>defineSubagent</code> option</th><th>Default / notes</th></tr></thead>
        <tbody>
          <tr><td><code>name</code>, <code>description</code>, <code>systemPrompt</code></td><td>Required. <code>name</code> matches <code>/^[A-Za-z][\w-]*$/</code>.</td></tr>
          <tr><td><code>tools</code></td><td>An array, or <code>({"{ name, prompt, parent }"}) =&gt; tools</code> (may return a Promise or Effect). Default: no tools.</td></tr>
          <tr><td><code>model</code></td><td>The parent&apos;s model as given: a per-request model function keeps choosing for the subagent.</td></tr>
          <tr><td><code>durable</code></td><td><code>false</code>: a fresh child store per invocation via the parent store&apos;s <code>createSubAgentStore</code>. <code>true</code>: the same child store for that name, so history carries over between invocations.</td></tr>
          <tr><td><code>serverMode</code></td><td>The parent&apos;s.</td></tr>
          <tr><td><code>compactionInstructions</code></td><td>&ldquo;Preserve the &lt;name&gt; subagent&apos;s findings and unresolved work.&rdquo;</td></tr>
          <tr><td><code>maxRetries</code>, <code>maxConsecutiveErrors</code>, <code>compactionLimit</code>, <code>maxTurns</code>, <code>enableToolResultSummary</code></td><td>Glove defaults. Glove does not read <code>maxConsecutiveErrors</code> today.</td></tr>
          <tr><td><code>hooks</code>, <code>skills</code>, <code>subagents</code></td><td>Mounted on the child.</td></tr>
          <tr><td><code>layers</code>, <code>subscribers</code></td><td>Mounted on the child when it is invoked (layers accept <code>configureLayer(layer, config)</code>) and disposed when its request ends. They get the same synthetic context as <code>configure</code>.</td></tr>
          <tr><td><code>configure(context)</code></td><td>Runs after the child is built and its layers and subscribers are mounted. Its context is synthetic: <code>conversationId</code> and <code>runId</code> are <code>subagent:&lt;name&gt;</code>, <code>workspaceId</code> is <code>&quot;subagent&quot;</code>, <code>emit</code> is a no-op.</td></tr>
        </tbody>
      </table>
      <p>
        The child uses the parent&apos;s display manager and, unless overridden, its
        model and <code>serverMode</code>; prompt, store and compaction are its own.
        Parent subscribers still record{" "}
        <code>subagent_invoked</code> and <code>subagent_completed</code>, so the handoff
        appears in the parent run&apos;s trace (category <code>extension</code>). The{" "}
        <code>subagents</code> field itself can be a resolver, so the set of specialists
        can depend on the instance or message.
      </p>

      <h2 id="calls">Typed calls</h2>
      <p>
        <code>defineCall</code> is a schema-checked function that lives in the run. By
        default (<code>exposeToAgent: true</code>) it is also a tool the model can call;
        your own code calls it with <code>ctx.invoke(name, input)</code> from{" "}
        <code>run</code> or <code>configure</code>. Input is parsed with{" "}
        <code>input</code>, the handler&apos;s return value with <code>output</code>;
        a thrown error or failed parse becomes an error tool result for the model.
      </p>
      <CodeBlock filename="agents/billing/agent.ts" language="typescript" code={`import { defineCall } from "glove-foundry";
import { z } from "zod";

const RefundQuote = z.object({ orderId: z.string(), refundable: z.boolean(), amount: z.number() });

// inside defineAgent({ ... })
calls: [
  defineCall({
    name: "refund_quote",
    description: "Compute how much of an order can be refunded.",
    input: z.object({ orderId: z.string() }),
    output: RefundQuote,
    handler: async ({ orderId }) => {
      // your code: const order = await billingApi.getOrder(orderId)
      const order = { id: orderId, paid: 42, refunded: 0 };
      return { orderId: order.id, refundable: order.refunded < order.paid, amount: order.paid - order.refunded };
    },
  }),
],
run: async (_glove, ctx) => {
  const orderId = /\\b\\d{4,}\\b/.exec(ctx.messageText)?.[0];
  if (!orderId) return ctx.defaultRun();
  const quote = (await ctx.invoke("refund_quote", { orderId })) as z.output<typeof RefundQuote>;
  ctx.emit({ type: "billing.quote.ready", data: { orderId, refundable: quote.refundable } });
  return ctx.defaultRun(\`\${ctx.messageText}\\n\\n[Refund quote: \${JSON.stringify(quote)}]\`);
},`} />
      <ul>
        <li>Names match <code>/^[A-Za-z][A-Za-z0-9_-]*$/</code>; two calls with one name fail assembly.</li>
        <li>Set <code>exposeToAgent: false</code> for calls only your code should use.</li>
        <li><code>calls</code> can be a resolver, so a call can close over the instance or message.</li>
        <li>
          <code>ctx.spawn(message)</code> inside <code>run</code> is unrelated to agent
          spawning: it runs the definition&apos;s layered <code>spawn</code> hook (S2S/S2V)
          or the normal loop. See <Link href="/foundry/docs/composition">defineAgent &amp; assembly</Link>.
        </li>
      </ul>

      <h2 id="spawn">Spawn a separate run</h2>
      <p>
        Every run has the built-in <code>glove_foundry_spawn</code> tool. The model uses
        it to start durable work elsewhere — for example the support agent handing a
        refund dispute to the billing definition — without waiting for it.
      </p>
      <table>
        <thead><tr><th>Input</th><th>Default when omitted</th></tr></thead>
        <tbody>
          <tr><td><code>message</code> (string, required)</td><td>—</td></tr>
          <tr><td><code>definitionId</code></td><td>The caller&apos;s definition (a route such as <code>&quot;billing&quot;</code>).</td></tr>
          <tr><td><code>agentId</code></td><td>A <strong>new</strong> instance of <code>definitionId</code> in the caller&apos;s workspace, with <code>context.spawnedByRunId</code>. An unknown id creates an instance with that id.</td></tr>
          <tr><td><code>conversationId</code></td><td>A new conversation (unknown ids are created with that id), with <code>context.spawnedByRunId</code>.</td></tr>
          <tr><td><code>payload</code></td><td>None. Passed as the child request&apos;s <code>payload</code>.</td></tr>
        </tbody>
      </table>
      <p>
        The tool returns <code>{"{ commandId, accepted: true, type: \"spawn\" }"}</code>{" "}
        immediately. The runtime queues the child run (<code>source.kind: &quot;spawn&quot;</code>)
        and records <code>core.command.accepted</code> with the <code>childRunId</code> on
        the parent run, or <code>core.command.failed</code> with the error. The result is
        not delivered back; have the child report through the{" "}
        <Link href="/foundry/docs/conversations#workspace">shared inbox, a task or a workspace entry</Link>.
        Tell the model the real ids it may use in its system prompt. For later or
        recurring work use <code>glove_foundry_schedule</code> (see{" "}
        <Link href="/foundry/docs/automation">Automation</Link>).
      </p>

      <h2 id="client-fan-out">Fan out from code with the typed client</h2>
      <p>
        When the orchestration itself should be deterministic, write it in a{" "}
        <code>run</code> function and drive other instances through{" "}
        <code>glove-foundry/client</code>. This is how{" "}
        <code>examples/foundry-braind-storm</code> runs campaign batches. Each ticket gets
        its own conversation on the support instance, so histories stay separate and the
        runs execute in parallel.
      </p>
      <CodeBlock filename="agents/triage/agent.ts" language="typescript" code={`import { createAdapter } from "glove-core/models/providers";
import { defineAgent } from "glove-foundry";
import { createFoundryClient } from "glove-foundry/client";
import { FileStore } from "../../lib/file-store.js"; // durable transcript — see Persistence

const foundry = createFoundryClient({ baseUrl: process.env.FOUNDRY_URL ?? "http://127.0.0.1:4141" });

interface Ticket { readonly id: string; readonly summary: string }

export default defineAgent({
  description: "Fans a batch of tickets out to the support agent, one conversation each",
  model: () => createAdapter({ provider: "openrouter", model: "openai/gpt-4.1-mini", stream: true }),
  systemPrompt: "Coordinate ticket batches.",
  store: ({ conversationId }) => FileStore.open(conversationId),
  run: async (_glove, ctx) => {
    const tickets = (ctx.request.payload as { tickets?: Ticket[] } | undefined)?.tickets ?? [];
    const results = await Promise.all(tickets.map(async (ticket) => {
      const conversation = await foundry.createConversation("support-desk", {
        id: \`ticket-\${ticket.id}\`,
        title: ticket.summary,
        context: { parentRunId: ctx.runId },
      });
      const handle = await foundry.send("support-desk", conversation.id, ticket.summary, {
        context: { parentRunId: ctx.runId },
      });
      ctx.emit({ type: "triage.ticket.started", data: { ticketId: ticket.id, runId: handle.id } });
      const run = await handle.wait({ pollMs: 500, timeoutMs: 10 * 60_000 });
      ctx.emit({ type: "triage.ticket.finished", data: { ticketId: ticket.id, status: run.status } });
      return { ticketId: ticket.id, status: run.status, runId: handle.id };
    }));
    return { tickets: results };
  },
});`} />
      <ul>
        <li>The run reaches the server over HTTP: set <code>FOUNDRY_URL</code> for the agent process, and pass an <code>authorization</code> adapter to <code>createFoundryClient</code> if the server uses <code>requestAuthorization</code>.</li>
        <li>At most <code>execution.maxConcurrent</code> runs execute at once (default 5); the rest queue. An orchestrator that waits holds one of those slots, so size the limit for parent plus children.</li>
        <li><code>handle.wait()</code> polls every 150 ms and times out after 60 s by default; pass <code>timeoutMs</code> for long work.</li>
      </ul>

      <h3 id="parallel">Parallel campaigns are conversations</h3>
      <p>
        Model concurrent work as separate conversations (or instances) and runs, never as
        branches inside one prompt. Each gets its own history, run id, trace and cancel
        button; sequential dependencies become explicit waits in your orchestrator. The
        braind-storm campaign orchestrator accepts up to eight campaigns and runs them{" "}
        <code>parallel</code>, <code>sequential</code>, or <code>auto</code> (waves
        computed from <code>dependsOn</code>), one lead conversation per campaign.
      </p>

      <h2 id="shared-work">Coordinate through shared work</h2>
      <p>
        For handoffs that must survive restarts, coordinate through{" "}
        <Link href="/foundry/docs/conversations#workspace">workspace data</Link> rather
        than live messages:
      </p>
      <table>
        <thead><tr><th>Need</th><th>Primitive</th></tr></thead>
        <tbody>
          <tr><td>Hand a result to a specific instance or conversation</td><td>Shared inbox item with <code>agentId</code>/<code>conversationId</code>, loaded on its next turn via <Link href="/foundry/docs/conversations#inboxes"><code>inboxes</code></Link></td></tr>
          <tr><td>Make sure only one agent takes a job</td><td><code>compareAndSetWorkspaceEntry</code> with <code>null</code> (a claim)</td></tr>
          <tr><td>Show who owns what and how far it got</td><td>Tasks: <code>open</code> → <code>in-progress</code> → <code>completed</code>/<code>cancelled</code></td></tr>
          <tr><td>Share a document</td><td>A workspace entry holding a path or object key, not the body</td></tr>
        </tbody>
      </table>

      <h2 id="voice">Voice calls</h2>
      <p>
        A live call is a run: <code>run: voiceCall(...)</code> from{" "}
        <code>glove-foundry/voice</code> hosts a realtime speech session over the assembled
        agent. Keep the call thin and hand work to <a href="#delegates">delegates</a>;
        their results and questions are spoken at the next pause, and so are mesh
        messages. See{" "}
        <Link href="/foundry/docs/voice">Voice agents</Link>.
      </p>
      <p>
        <strong>Reference implementations.</strong>{" "}
        <code>examples/foundry-layered-assistant</code> is an assistant that takes chat or
        calls, keeps personal memory, and delegates to a coder and a researcher.{" "}
        <code>examples/foundry-braind-storm</code> is a brand workforce: its briefing line is a{" "}
        <code>voiceCall</code> with Gemini Live, its lead convenes four specialists over an
        in-process mesh with one shared working environment, and its campaign orchestrator
        fans campaigns out through the typed client.
      </p>

      <h2 id="visible">Make orchestration visible</h2>
      <p>
        Emit a short, safe event at every milestone: who handed what to whom, for which
        conversation, and where the artifact is. Use <code>ctx.emit</code> in{" "}
        <code>run</code>, calls and layers, or <code>ctx.controls.emit</code> in
        resolvers. Events are stored with the run id and definition, appear in the
        inspector&apos;s run trace (custom types land in category <code>system</code>), and
        can be read with <code>client.getEvents({"{ runId }"})</code>,{" "}
        <code>handle.events()</code> or the live stream at <code>GET /api/events</code>{" "}
        with <code>Accept: text/event-stream</code>.
      </p>
      <CodeBlock filename="agents/support/agent.ts" language="typescript" code={`ctx.emit({
  type: "support.handoff",
  data: {
    to: "billing",
    purpose: "refund above auto-approval limit",
    conversationId: ctx.conversationId,
    artifact: "/out/refund-4411.md",
  },
});`} />
      <p>
        Foundry already records the structural events: <code>foundry.core.command</code>{" "}
        for every spawn, background, schedule and transmit command (transmit payloads are
        withheld), <code>core.command.accepted</code> with the child run id,{" "}
        <code>core.command.failed</code>, and the subagent bracket. Emit intent and
        outcomes, never secrets or private model reasoning. See{" "}
        <Link href="/foundry/docs/observability">Inspector &amp; WebChat</Link>.
      </p>
    </article>
  );
}
