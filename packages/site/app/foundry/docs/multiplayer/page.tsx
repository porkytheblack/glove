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
      <tr><td>Record owners</td><td>glove-core + Foundry</td><td>Records a call reports as created are kept as the acting instance&apos;s; tools ask <code>recordOwnershipOf(call, refs)</code> instead of stamping records.</td></tr>
      <tr><td><code>ToolCallRefused</code></td><td>glove-core</td><td>Thrown from a tool to refuse a call outside a partial grant. Not retried.</td></tr>
      <tr><td><code>tool_use_refused</code></td><td>glove-core</td><td>An event for every refusal, with a reason: <code>permission</code>, <code>access</code>, <code>unavailable</code>, <code>guard</code> or <code>tool</code>.</td></tr>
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

    <h3 id="under-a-child">Everything under a child is held to its grants</h3>
    <p>A child can send out a child of its own, and can own durable workers like any instance. Nothing under a child can do more than the child:</p>
    <ul>
      <li>Every run of an instance below a child takes its own grants <em>and</em> the grants of every ancestor that is a child, tool by tool. The narrowest wins, so a grandchild with <code>create_event: &quot;all&quot;</code> under a child with <code>create_event: &quot;mine&quot;</code> gets <code>mine</code>.</li>
      <li>Its memory is the intersection of its own memory grant and every such ancestor&apos;s.</li>
      <li>It asks no one for approval: a call that needs permission and has no saved decision is denied and reported.</li>
      <li>The ancestors&apos; grants are read at the start of each run, so lowering a child&apos;s grants with <code>setChildAccess</code> lowers everything under it from its next run.</li>
      <li><code>call.actor.parents</code> lists the whole chain, nearest first: <code>[&quot;maya.sam&quot;, &quot;maya&quot;]</code> for a grandchild.</li>
      <li>What reaches it came through the child, so its calls carry <code>outside: true</code> as the child&apos;s own do.</li>
    </ul>

    <h2 id="tools">Write tools that tell mine from others</h2>
    <p>Every call carries an actor. For Maya&apos;s child talking to Sam:</p>
    <CodeBlock language="typescript" code={`call.actor = {
  instanceId: "maya.3f9a1c2e",
  parents: ["maya"],
  authority: { kind: "person", outside: true }, // words from outside Maya's trust boundary
  thread: "thread_…",                           // when the turn answers a mesh thread
  access: { read: "all", write: "none" },       // the dials for this tool
};`} />
    <p>Glove refuses a call itself when <code>read</code> is <code>none</code>, or when <code>write</code> is <code>none</code> and the tool declares <code>access: &quot;write&quot;</code>. Telling <em>mine</em> from others takes two things, and Foundry does the first for you:</p>
    <ul>
      <li><strong>Who created a record.</strong> When a call returns <code>records</code> with <code>action: &quot;created&quot;</code>, Foundry claims those records for the acting instance, in the application&apos;s record owner store, scoped to the workspace. The tool writes nothing extra onto the record.</li>
      <li><strong>Asking.</strong> The tool asks <code>recordOwnershipOf(call, refs)</code> when it reads or changes something, and gets <code>mine</code>, <code>others</code> or <code>undetermined</code> for each record.</li>
    </ul>
    <CodeBlock language="typescript" code={`import { canRead, recordOwnershipOf, ToolCallRefused } from "glove-core";

const owned = (call, events) =>
  recordOwnershipOf(call, events.map((event) => ({ app: "calendar", id: event.id })));

tools: [
  {
    name: "create_event",
    access: "write",
    async do(input) {
      const event = await calendar.create(input);
      // "created" is all it takes: Foundry keeps this event as the caller's.
      return { status: "success", data: event, records: [{ app: "calendar", id: event.id, action: "created" }] };
    },
  },
  {
    name: "list_events",
    access: "read",
    async do() { return { status: "success", data: await calendar.list() }; },
    // Not mine: busy time, no title.
    async redact(result, { call }) {
      const ownership = await owned(call, result.data);
      return { ...result, data: result.data.map((event, i) => canRead(call.actor?.access, ownership[i])
        ? event
        : { id: event.id, start: event.start, end: event.end, busy: true }) };
    },
  },
  {
    name: "edit_event",
    access: "write",
    async do(input, _d, _g, _s, _sel, call) {
      const event = await calendar.get(input.id);
      const [ownership] = await owned(call, [event]);
      if (call?.actor?.access?.write === "mine" && ownership !== "mine") {
        throw new ToolCallRefused(\`Event \${input.id} is not yours to edit.\`);
      }
      return { status: "success", data: await calendar.update(input) };
    },
  },
]`} />
    <p>A record no one claimed, made before the pairing or by the owner outside Glove, is <code>undetermined</code>: only <code>all</code> reaches it. The first claim on a record wins, so a later call cannot take over a record another instance created. With no actor the call acts for itself, single player, and every record is its own. If <code>redact</code> throws, the result is withheld and the model is told so.</p>

    <h3 id="record-owners">Where ownership is kept</h3>
    <p>The store belongs to the application, and runs reach it through the controller, so every instance and every run sees the same answer. Each run may claim or look up records only in its own agent&apos;s name.</p>
    <CodeBlock filename="foundry.application.ts" code={`import { defineApplication, FileRecordOwnerStore } from "glove-foundry";

export default defineApplication({
  name: "Assistants",
  // Default: in memory, forgotten on restart (records then read as undetermined).
  recordOwners: new FileRecordOwnerStore({ file: ".foundry/record-owners.json" }),
});`} />
    <p>A <code>RecordOwnerStore</code> is <code>{"{ claim(claims, scope?), owners(refs, scope?) }"}</code>; write one over your database for production. A record can also carry a stamp of its own, from <code>recordStamp(call)</code>, as a fallback: pass the stamps as the third argument, <code>recordOwnershipOf(call, refs, stamps)</code>, and a record the store has no claim for is judged by its stamp. A failed claim leaves the record undetermined, which narrows what the child can do; it never widens it.</p>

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
    <p>An approval reviewer (<code>glove-classifier/approvals</code>) judges a call by what the person asked for, so it only acts in a turn that runs on their own words. On reports, on outside words, on another agent&apos;s message, and in a run that started on its own (a schedule, a wake, a spawn, a background task), the call asks as it would without a reviewer. The agent can set a schedule itself, and <code>call.actor</code> doesn&apos;t say who set it, so that goes for every schedule, the person&apos;s and the definition&apos;s too. Foundry also notes on the stored request what started such a run, and the reviewer never counts it as the person&apos;s in a later turn. The same goes for a channel&apos;s or another agent&apos;s words that a definition&apos;s own <code>run</code> passes on with <code>ctx.defaultRun(text)</code>. Words that it gives to <code>agent.processRequest()</code> itself are stored as the person&apos;s.</p>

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

    <h2 id="from-your-app">From your app: the client and REST API</h2>
    <p>Everything above is also on the <Link href="/foundry/docs/runtime">typed client</Link> and the HTTP API, so the screen where an owner sends out a child, reads its reports and raises its grants needs no host code:</p>
    <CodeBlock language="typescript" code={`import { createFoundryClient } from "glove-foundry/client";

const client = createFoundryClient({ baseUrl: process.env.FOUNDRY_URL! });
const child = await client.spawnChild("maya", { name: "Maya's assistant", access: { create_event: "mine", list_events: { read: "all" } } });
const pending = await client.reports("maya");                 // or "resolved", "dismissed", "all"
await client.setChildAccess(child.id, { access: { ...access, share_deck: "all" } });
const calls = await client.ledger({ instanceId: child.id, limit: 50 });`} />
    <table><thead><tr><th>Route</th><th>Does</th></tr></thead><tbody>
      <tr><td><code>POST /api/agent-instances/:id/children</code></td><td>Send out a child of <code>:id</code>. Body: <code>{"{ access, id?, name?, description?, context?, memory?, instructions? }"}</code>. 201 with the child.</td></tr>
      <tr><td><code>PUT /api/agent-instances/:id/child-access</code></td><td>Change a child&apos;s <code>access</code>, <code>memory</code> or <code>instructions</code> from its next run.</td></tr>
      <tr><td><code>GET /api/agent-instances/:id/reports?status=</code></td><td>Reports sent to <code>:id</code>; <code>pending</code> by default.</td></tr>
      <tr><td><code>GET /api/ledger?instance=&amp;uid=&amp;limit=</code></td><td>Ledger rows, newest first. 404 when the application keeps no ledger.</td></tr>
    </tbody></table>
    <p>Each route is also served under <code>/v1/</code>. A grant with write wider than read, or a child of an instance that does not exist, answers 400 with the reason.</p>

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
