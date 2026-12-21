import Link from "next/link";
import { CodeBlock } from "@/components/code-block";

export const metadata = {
  title: "Multiplayer instances",
  description: "Let an agent act among other people: child instances with fixed read/write grants that report instead of escalating, the actor on every tool call, redaction, mesh link policy and the tool call ledger.",
};

export default function MultiplayerPage() {
  return <article className="docs-content">
    <span className="foundry-doc-kicker">Design your system / Multiplayer instances</span>
    <h1>Multiplayer instances</h1>
    <p className="blog-lede">Most agents act for one person. Once an agent acts among other people, every tool call has to say which instance made it and who asked, so a tool can tell its owner&apos;s records from everyone else&apos;s, refuse what is not granted, and leave a trail.</p>
    <p>Say Maya wants her assistant to book time with Sam. She does not hand Sam her assistant: she sends out a child of it that can see when she is busy, book with Sam, and change only what it booked. When Sam asks for more, the child says what it can do and tells Maya. It never asks Sam, or Maya&apos;s standing grants, to let it do more.</p>

    <h2 id="primitives">The primitives</h2>
    <table><thead><tr><th>Primitive</th><th>Package</th><th>What it does</th></tr></thead><tbody>
      <tr><td><code>call.actor</code></td><td>glove-core</td><td>The acting instance, the instances it was sent out from, who asked, the mesh thread, and the access dials for this tool.</td></tr>
      <tr><td>Access dials</td><td>glove-core</td><td><code>read</code> and <code>write</code>, each <code>none</code>, <code>mine</code> or <code>all</code>. Write is never wider than read.</td></tr>
      <tr><td><code>access</code> on a tool</td><td>glove-core</td><td>Whether a call reads or writes, so a grant with <code>write: &quot;none&quot;</code> refuses writes.</td></tr>
      <tr><td><code>redact</code> on a tool</td><td>glove-core</td><td>Filters a result before the model sees it: show, redact or omit records that are not the caller&apos;s.</td></tr>
      <tr><td><code>ToolCallRefused</code></td><td>glove-core</td><td>Thrown from a tool to refuse a call outside a partial grant. Not retried.</td></tr>
      <tr><td><code>tool_use_refused</code></td><td>glove-core</td><td>An event for every refusal, with a reason: <code>permission</code>, <code>access</code>, <code>unavailable</code> or <code>tool</code>.</td></tr>
      <tr><td>Child instances</td><td>Foundry</td><td><code>runtime.spawnChild</code>: the same agent with fixed, narrower grants that reports to its parent.</td></tr>
      <tr><td>Reports</td><td>Foundry</td><td>Child-to-parent messages in the shared inbox, marked as carrying outside words.</td></tr>
      <tr><td>Mesh link policy</td><td>Foundry</td><td><code>mesh.link(self, peer)</code>: what a peer&apos;s message can make an instance do.</td></tr>
      <tr><td>Ledger</td><td>glove-core + Foundry</td><td>One row per tool call: actor, input, outcome, records touched, refusals.</td></tr>
    </tbody></table>

    <h2 id="children">Send out a child</h2>
    <p>A child is the same agent definition as its parent, with other data: access fixed before it talks, memory cut down, and tools it has no grant for hidden. Nothing said in its conversation can change any of that.</p>
    <CodeBlock language="typescript" code={`const child = await runtime.spawnChild("maya", {
  name: "Maya's assistant",
  access: {
    // By tool name, or by the id of the app or MCP connection a tool came from.
    create_event: "mine",                          // read mine, write mine
    list_events: { read: "all", write: "none" },   // see everything, change nothing
    "google-drive": { read: "mine" },              // a missing write is none
  },
  memory: ["public-profile"],   // the child's whole memory; none by default
  instructions: "Book at most 30 minutes.",
});
// child.id: "maya.<8 hex>", child.definitionId: Maya's definition`} />
    <ul>
      <li>A tool with no entry, or with <code>read: &quot;none&quot;</code>, is not offered. A call to it reads as a tool that does not exist.</li>
      <li><code>write</code> wider than <code>read</code> is refused when you spawn.</li>
      <li>The child keeps what it needs to talk and report: <code>glove_foundry_report</code>, <code>glove_foundry_reply</code> and the mesh send and acknowledge tools.</li>
      <li>It gets the parent&apos;s installations, so it reaches the same apps, through the dials.</li>
      <li>Anything that needs permission is denied, not asked. A child never puts an approval to the person it talks with, or to anyone else.</li>
    </ul>
    <p>Raising a child&apos;s grants is an edit to data, applied from its next run:</p>
    <CodeBlock language="typescript" code={`await runtime.setChildAccess(child.id, { access: { ...access, share_deck: "all" } });`} />

    <h2 id="tools">Write tools that tell mine from others</h2>
    <p>Every call carries an actor. For Maya&apos;s child talking to Sam:</p>
    <CodeBlock language="typescript" code={`call.actor = {
  instanceId: "maya.3f9a1c2e",
  parents: ["maya"],
  authority: { kind: "person", outside: true }, // words from outside Maya's trust boundary
  thread: "thread_…",                           // when the turn answers a mesh thread
  access: { read: "all", write: "none" },       // the dials for this tool
};`} />
    <p>Glove refuses a call itself when <code>read</code> is <code>none</code>, or when <code>write</code> is <code>none</code> and the tool declares <code>access: &quot;write&quot;</code>. Telling <em>mine</em> from others is the tool&apos;s job: stamp what you create, and check the stamp when you read or change something.</p>
    <CodeBlock language="typescript" code={`import { canRead, recordOwnership, recordStamp, ToolCallRefused } from "glove-core";

const mine = (call, event) => recordOwnership(call?.actor, event.stamp);

tools: [
  {
    name: "create_event",
    access: "write",
    async do(input, _d, _g, _s, _sel, call) {
      const event = await calendar.create({ ...input, private: { stamp: recordStamp(call) } });
      return { status: "success", data: event, records: [{ app: "calendar", id: event.id, action: "created" }] };
    },
  },
  {
    name: "list_events",
    access: "read",
    async do() { return { status: "success", data: await calendar.list() }; },
    // Not mine: busy time, no title.
    redact(result, { call }) {
      return { ...result, data: result.data.map((event) => canRead(call.actor?.access, mine(call, event))
        ? event
        : { id: event.id, start: event.start, end: event.end, busy: true }) };
    },
  },
  {
    name: "edit_event",
    access: "write",
    async do(input, _d, _g, _s, _sel, call) {
      const event = await calendar.get(input.id);
      if (call?.actor?.access?.write === "mine" && mine(call, event) !== "mine") {
        throw new ToolCallRefused(\`Event \${input.id} is not yours to edit.\`);
      }
      return { status: "success", data: await calendar.update(input) };
    },
  },
]`} />
    <p>A record with no stamp, made before the pairing or by the owner, is <code>undetermined</code>: only <code>all</code> reaches it. With no actor the call acts for itself, single player, and every record is its own. If <code>redact</code> throws, the result is withheld and the model is told so.</p>

    <h2 id="reports">Reports, not escalations</h2>
    <p>A child calls <code>glove_foundry_report</code> with a summary and the other party&apos;s words, quoted exactly. Every refused call is reported too, with its tool, input and reason. Reports land in the parent&apos;s shared inbox under the topic <code>report</code>, with <code>from</code> set to the child and <code>outside: true</code>.</p>
    <CodeBlock language="typescript" code={`for (const item of await runtime.listReports("maya")) {
  item.payload.kind;     // "report" | "refused"
  item.payload.summary;
  item.payload.quote;    // Sam's words
  item.payload.call;     // for a refusal: { tool, input, reason, message }
}
await runtime.updateSharedInbox(item.workspaceId, item.id, "resolved");`} />
    <p>The parent&apos;s next run sees pending reports in a <code>&lt;reports&gt;</code> block. A run with pending reports in front of it runs with authority <code>{"{ kind: \"report\" }"}</code>, and its standing grants do not apply: anything that needs permission asks the owner again, whatever they granted before. A report carries outside words, so it informs and never authorizes. See <Link href="/foundry/docs/approvals">approvals</Link>.</p>

    <h2 id="mesh">Limit what a peer can make an instance do</h2>
    <p>On the <Link href="/foundry/docs/multi-agent">mesh</Link>, the link between two instances can narrow what a peer&apos;s message can make an instance do. Decide it from data:</p>
    <CodeBlock filename="agents/assistant/agent.ts" code={`export default defineAgent({
  // ...
  mesh: {
    // A trusted peer talks freely; anyone else may only make this
    // instance read the calendar.
    link: (self, peer) => peer.context.trusted === true
      ? undefined
      : { access: { list_events: { read: "all" } } },
  },
});`} />
    <p><code>undefined</code> sets no limit; <code>{"{ access: {} }"}</code> is talk only. The policy applies to every run answering that peer&apos;s thread. For a child, it narrows the child&apos;s own grants and never widens them.</p>

    <h2 id="mcp">MCP connections</h2>
    <p>Bridged MCP tools are marked <code>read</code> when the server sets <code>readOnlyHint</code>, and <code>write</code> otherwise. An MCP connection, on an app or standalone, holds redact rules keyed by the server&apos;s tool name:</p>
    <CodeBlock language="typescript" code={`defineAgentApplication({
  id: "mail",
  mcp: {
    entry: mailServer,
    redact: {
      search_mail: (result, { call }) => call.actor?.parents?.length
        ? { ...result, data: withoutOthersThreads(result.data, call.actor) }
        : result,
    },
  },
});`} />

    <h2 id="ledger">The ledger</h2>
    <p>Set <code>ledger</code> on the application to keep one row per tool call:</p>
    <CodeBlock filename="foundry.application.ts" code={`import { MemoryToolCallLedger } from "glove-core";

export default defineApplication({
  name: "Assistants",
  ledger: new MemoryToolCallLedger(), // write your own store for production
});`} />
    <p>Each row has the call&apos;s <code>uid</code>, <code>tool</code>, <code>app</code>, <code>actor</code>, <code>input</code>, <code>status</code> (<code>success</code>, <code>error</code>, <code>aborted</code> or <code>refused</code>), <code>refusal</code>, <code>message</code>, the <code>records</code> the tool reported, whether <code>redact</code> filtered it, <code>at</code> and <code>durationMs</code>. Read it with <code>runtime.listLedger({"{ instanceId, uid, limit }"})</code>, at <code>GET /v1/ledger?instance=…</code>, or on an instance&apos;s page in the <Link href="/foundry/docs/observability">inspector</Link>. A <code>ToolCallLedger</code> is <code>{"{ record(entry), list?(query) }"}</code>.</p>
  </article>;
}
