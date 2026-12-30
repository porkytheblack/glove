import Link from "next/link";
import { CodeBlock } from "@/components/code-block";

export const metadata = {
  title: "Terminals & caches",
  description:
    "Agents answer with screens people tap, and keep records in tables of their own. Foundry keeps both, so links work and records change while no agent runs.",
};

export default function FoundryTerminalsPage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Connect &amp; automate / Terminals &amp; caches</span>
      <h1>Terminals &amp; caches</h1>
      <p className="blog-lede">
        A <Link href="/docs/terminals">terminal</Link> is a small screen an agent makes for a
        person: options, a form, a list, a map. A <Link href="/docs/caches">cache</Link> is a
        set of tables an agent designs for records that last. Foundry keeps both for every
        agent. A link works while no agent runs, an answer finds its conversation days later,
        and a payment can change a record without starting an agent at all.
      </p>

      <h2 id="setup">Turn them on</h2>
      <p>
        The application says where links lead and where records are kept. The agent says that it
        has them. Both packages come with <code>glove-foundry</code>.
      </p>
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { defineApplication, FileCacheStore, FileFoundryDataAdapter } from "glove-foundry";

export default defineApplication({
  name: "shop",
  data: new FileFoundryDataAdapter({ file: "./data/foundry.json" }), // terminals are kept here
  terminals: { url: ({ token }) => \`https://go.example.com/t/\${token}\` },
  caches: new FileCacheStore({ directory: "./data/caches" }),

  // Whom an agent works for, in your app's own ids. Its workspace id when left out.
  owner: ({ context }) => String(context.userId),
  // Who people are told is asking. The agent's name when left out.
  shownAs: ({ name, context }) => ({ name, works_for: String(context.userName) }),
});`} />
      <CodeBlock filename="agents/shopkeeper/agent.ts" language="typescript" code={`export default defineAgent({
  description: "Keeps the books of a small shop",
  // model, store, systemPrompt: as for any agent
  terminals: true,
  caches: true,
});`} />
      <p>
        Now the agent can write a terminal in its reply, or open one with{" "}
        <code>glove_terminal_open</code>, and design tables with{" "}
        <code>glove_cache_define</code>. What a terminal and a cache can hold is on{" "}
        <Link href="/docs/terminals">their</Link> <Link href="/docs/caches">pages</Link>, and is
        the same here.
      </p>

      <h2 id="links">Serve the links</h2>
      <p>
        Foundry listens on its own machine and doesn&apos;t know who a person is. Your
        application does, so it serves the links and passes on what people do:
      </p>
      <CodeBlock filename="app/t/[token]/[[...path]]/route.ts" language="typescript" code={`import { createFoundryClient } from "glove-foundry/client";
import { createTerminalHandler } from "glove-foundry/terminals";

const handle = createTerminalHandler({
  foundry: createFoundryClient({ baseUrl: process.env.FOUNDRY_URL ?? "http://127.0.0.1:4141" }),
  access: async ({ request, terminal }) => {
    const user = await currentUser(request); // yours
    if (!user) return { access: "sign_in", signInUrl: "/sign-in" };
    return {
      access: "full",
      by: { id: user.id, name: user.name, outside: user.id !== terminal.ownerId },
    };
  },
});

export { handle as GET, handle as POST };`} />
      <ul>
        <li>
          <code>access</code> is asked for every request. It gets the terminal with{" "}
          <code>ownerId</code>, which is what <code>owner</code> of the application says about
          the agent, and <code>conversationId</code>, <code>definitionId</code> and{" "}
          <code>workspaceId</code>. What it can return is on{" "}
          <Link href="/docs/terminals#links">the Terminals page</Link>.
        </li>
        <li>
          Only <code>outside: false</code> makes somebody the person the agent works for. When
          you leave it out, their answer counts as an outsider&apos;s.
        </li>
        <li>
          An application in the runtime&apos;s own process passes the runtime itself:{" "}
          <code>{"createTerminalHandler({ foundry: runtime, access })"}</code>.
        </li>
        <li>
          Without a web framework, <code>nodeListener(handle)</code> from{" "}
          <code>glove-terminals/node</code> makes a listener for <code>http.createServer</code>.
        </li>
      </ul>

      <h2 id="answers">What happens with an answer</h2>
      <ol>
        <li>The press is stored. From then on it counts, whatever happens to a process.</li>
        <li>
          The conversation that opened the terminal hears of it once. A run that is going on
          there gets it at its next step. Otherwise a new run starts, with{" "}
          <code>{'request.source.kind === "terminal"'}</code>.
        </li>
        <li>
          When the button carries a tool call, that run makes it. The owner&apos;s own tap is
          the permission for that one call, so nobody is asked a second time.
        </li>
        <li>
          If the runtime was down, it does all this when it starts again. A call that was
          interrupted is never made twice: the agent is told that nobody knows how it ended.
        </li>
        <li>
          Cancelling or <Link href="/foundry/docs/approvals#steering">steering</Link> that run
          doesn&apos;t take a press back. Calls it hadn&apos;t begun are made by the
          conversation&apos;s next run.
        </li>
      </ol>
      <p>
        What the owner answers is their word, as if they had typed it. An answer from anybody
        else is information. It permits nothing, and the run it starts, with everything that run
        sets off, asks again before it uses what the owner allowed for good.
      </p>
      <p>
        When a terminal stands in a run&apos;s last reply, <code>run.output.value</code> has its
        link there, on a line of its own, so a channel that only sends text sends something people can open. The same is
        true for replies over the{" "}
        <Link href="/foundry/docs/openai-compatible">OpenAI-compatible API</Link>.
      </p>

      <h2 id="records">Screens with records</h2>
      <p>
        A terminal can list the records of a saved query, and its buttons can change them with
        no agent running. Open terminals follow every change, whoever makes it: a tap, an agent,
        a playbook or your code. A new design for a cache is refused while it would break a
        terminal that is open. How a list is written is on{" "}
        <Link href="/docs/terminals#records">the Terminals page</Link>.
      </p>

      <h2 id="playbooks">Playbooks that write records</h2>
      <p>
        A <Link href="/foundry/docs/automation#playbooks">playbook</Link> can write to the
        agent&apos;s caches by itself. Without <code>directives</code>, no agent runs: a payment
        marks its invoice as paid, and that is all.
      </p>
      <CodeBlock filename="agents/shopkeeper/book-payment.ts" language="typescript" code={`import { composePlaybook } from "glove-foundry";
import paymentReceived from "./events/payment-received.event.js";
import { paymentsInbound } from "./topology.js";
import payments from "./transmissions/payments.transmission.js";

export const bookPayment = composePlaybook({
  name: "book-payment",
  transmission: payments,
  match: { event: paymentReceived, routes: [paymentsInbound] },
  caches: [{
    cache: "shop",
    write: [
      { op: "insert", table: "payments", row: { id: "{{$event.id}}", invoice: "{{$event.invoice}}", amount: "{{$event.amount}}", at: "{{$event.at}}" } },
      { op: "update", table: "invoices", id: "{{$event.invoice}}", set: { status: "paid", paid_at: "{{$event.at}}" }, if: { status: "unpaid" } },
    ],
  }],
});`} />
      <ul>
        <li>
          <code>{"{{$event.…}}"}</code> stands for a field of the event. A value that is only
          one such hole keeps its type.
        </li>
        <li>
          All operations of one entry happen, or none. An event that arrives twice is written
          once.
        </li>
        <li>
          <strong>When a write is refused, the agent runs after all.</strong> It is told of the
          event and why the write was refused, such as an invoice that was paid already.
        </li>
        <li>
          With <code>directives</code> as well, the write comes first, and the agent finds it
          done.
        </li>
      </ul>

      <h3 id="changes">Playbooks that follow records</h3>
      <p>
        What changes in an agent&apos;s own caches is an event too. It comes by Foundry&apos;s
        built-in transmission, which needs no app and no route:
      </p>
      <CodeBlock language="typescript" code={`import { cacheChangedEvent, cacheChangePredicate, cacheTransmission, composePlaybook } from "glove-foundry";
import thank from "./actions/thank.action.js";

export const thankThem = composePlaybook({
  name: "thank-them",
  transmission: cacheTransmission,
  match: {
    event: cacheChangedEvent,
    predicate: {
      definition: cacheChangePredicate,
      parameters: { cache: "shop", table: "invoices", op: "update", field: "status" },
    },
  },
  directives: [{ action: thank, instruction: "Thank the customer of an invoice that was just paid." }],
});`} />
      <p>
        All parameters are optional. Together they have to fit one record that changed. The
        event says which records and fields changed, and not what they hold, so the agent looks
        them up. Changes don&apos;t wake an agent unless a playbook says so. Because the name is
        taken, a transmission of your own can&apos;t be called <code>cache</code>.
      </p>

      <h3 id="chains">Nothing sets itself off again</h3>
      <p>
        Every run, cache write and message between agents carries the chain of what led to it:
        the tap, event, schedule or message that began it, and each playbook and run since. A
        playbook runs at most once in a chain, so one that writes to the records it follows
        stops there, with <code>playbook.chain-stopped</code> in the event log. A schedule
        begins a new chain.
      </p>

      <h2 id="options">Choices for one agent</h2>
      <CodeBlock language="typescript" code={`import { placesMap } from "glove-terminals/templates";

defineAgent({
  // …
  terminals: { templates: [invoice, placesMap], scope: "conversation" },
  builtins: { block: ["glove_cache_define"] }, // it uses its caches, and your code designs them
});`} />
      <table>
        <thead><tr><th>Terminals</th><th>What it does</th></tr></thead>
        <tbody>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>templates</code></td><td>Terminals you designed. Each becomes a tool that takes only its data</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>scope</code></td><td><code>&quot;agent&quot;</code>: its tools reach every terminal of the instance. <code>&quot;conversation&quot;</code>: only those of the conversation it is in. Choose that when one instance talks with several people</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>inReplies</code></td><td><code>false</code>: it opens terminals with the tool only. Always so during a <a href="#voice">live call</a></td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>prime</code></td><td>Puts a guide to writing terminals in front of its system prompt. On unless you say <code>false</code>. When you write that part yourself, <code>terminalGuide()</code> from <code>glove-terminals</code> gives the text</td></tr>
          <tr><td style={{ whiteSpace: "nowrap" }}><code>speaker</code></td><td>Who says an answer in words, for a conversation with several people</td></tr>
        </tbody>
      </table>
      <p>
        <Link href="/foundry/docs/capabilities#builtins"><code>builtins</code></Link> says which
        of the tools an agent gets. The groups are <code>terminals</code> and{" "}
        <code>caches</code>. <code>filterTools</code> narrows what the model is offered, and not
        what it can write in its reply, so use <code>builtins</code> to turn terminals off.
      </p>
      <p>
        <code>terminals</code> and <code>caches</code> can be functions of the instance, as every
        field of a definition. On the application, <code>terminals</code> also takes{" "}
        <code>files</code> (<code>FileTerminalFiles</code>), <code>pictures</code>,{" "}
        <code>icons</code>, <code>backgrounds</code>, <code>savedTemplates</code> (
        <code>FileTemplateStore</code>), <code>describeAction</code> and <code>maxBytes</code>,
        as <Link href="/docs/terminals#options">glove-terminals does</Link>.
      </p>

      <h2 id="secrets">Secrets people type</h2>
      <p>
        A terminal with a <code>secret</code> input is refused until the application says where
        its value goes. With a <Link href="/foundry/docs/vault">vault</Link>, that is one line:
      </p>
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`terminals: {
  url,
  keepSecret: (_value, { saveInVault }) =>
    saveInVault({ title: "Airline", origins: ["https://api.airline.example"] }),
},`} />
      <p>
        The value goes into the vault of the person the agent works for, usable at the sites and
        tools you name. The agent hears that it was given, with a reference it can use in a call.
        The value is in no answer, no event and no conversation. This needs a vault with a key
        service, which that person has set up.
      </p>
      <p>
        Without a vault, keep the value in a store of yours and return a reference to it:{" "}
        <code>{"keepSecret: (value, { key, terminal }) => secrets.put(key, { owner: terminal.ownerId, value })"}</code>.{" "}
        <code>key</code> is the same when the same answer is sent again. A tool of yours looks the
        value up at the moment it needs it.
      </p>

      <h2 id="voice">During a call</h2>
      <p>
        Nobody can hear a link, and a speech model says what it writes. So during a{" "}
        <Link href="/foundry/docs/voice">live call</Link> the agent opens terminals with the
        tool, and your page shows them. A <code>webSocketRoom</code> sends{" "}
        <code>{'{ t: "terminal", id, url }'}</code>. A room of your own listens with{" "}
        <code>call.onTerminalOpened(({"{ id, url }"}) =&gt; …)</code>. What people answer during
        the call is told at the next pause, and <code>announceTerminal</code> changes how.
      </p>

      <h2 id="api">From your code</h2>
      <p>
        <code>runtime.terminals</code> and <code>runtime.caches</code> work in the runtime&apos;s
        process. <code>client.terminals</code> and <code>client.caches</code> are the same over
        HTTP, and <code>client.terminals.watch</code> opens its stream again after a restart.
      </p>
      <CodeBlock language="typescript" code={`const open = await client.terminals.list({ conversationId, status: "open" }); // newest first
await client.terminals.close(open[0].id);      // needs no answer any more; the agent isn't told
await client.terminals.withdraw(open[0].id);   // nobody opens its link again

await client.caches.write("ann-shop", {        // the instance id comes first
  cache: "shop",
  key: "payment-8842",
  write: [{ op: "update", table: "invoices", id: "INV-204", set: { status: "paid" } }],
});
const unpaid = await client.caches.query("ann-shop", { cache: "shop", query: "unpaid" });`} />
      <table>
        <thead><tr><th>Endpoint</th><th>What it does</th></tr></thead>
        <tbody>
          <tr><td><code>GET /api/terminals</code></td><td>Lists them; <code>?agentId=</code>, <code>?conversationId=</code>, <code>?status=</code></td></tr>
          <tr><td><code>GET /api/terminals/:id</code></td><td>One of them, as it is stored</td></tr>
          <tr><td><code>POST /api/terminals/find</code></td><td><code>{"{ token }"}</code>: the terminal a link leads to</td></tr>
          <tr><td><code>POST /api/terminals/:id/read</code>, <code>…/acts</code></td><td>What one person gets to see, and what they do. <code>reader</code> in the body says who it is and what access they have</td></tr>
          <tr><td><code>GET /api/terminals/:id/stream</code></td><td>Its changes, as server-sent events; <code>?after=</code> a revision</td></tr>
          <tr><td><code>POST /api/terminals/:id/files</code>, <code>GET …/files/:file</code></td><td>Files people give. As large as <code>server.messageBodyBytes</code>, or 20 MB</td></tr>
          <tr><td><code>POST /api/terminals/:id/close</code>, <code>…/withdraw</code></td><td>Closes it, or takes its link away</td></tr>
          <tr><td><code>GET</code>, <code>POST /api/caches/:agentId</code></td><td>Lists the agent&apos;s caches, or gives it a design</td></tr>
          <tr><td><code>GET</code>, <code>DELETE /api/caches/:agentId/:cache</code></td><td>The design of one, or deletes it with all its records</td></tr>
          <tr><td><code>POST /api/caches/:agentId/:cache/query</code>, <code>…/write</code></td><td>Reads and changes records. What a cache refuses is a <code>200</code> with <code>ok: false</code> and the reasons</td></tr>
        </tbody>
      </table>
      <p>
        These endpoints believe what they are told about who a person is. Only your own server
        should reach them, as with the rest of <code>/api</code>. See{" "}
        <Link href="/foundry/docs/deploy#authorization">Request authorization</Link>.
      </p>

      <h2 id="events">In the event log</h2>
      <table>
        <thead><tr><th>Event</th><th>When</th></tr></thead>
        <tbody>
          <tr><td><code>agent.terminal_opened</code>, <code>agent.terminal_changed</code></td><td>A run opened or changed one</td></tr>
          <tr><td><code>agent.terminal_dropped</code></td><td>What the agent wrote can&apos;t work, with the reason. It is told in the same turn</td></tr>
          <tr><td><code>terminal.changed</code></td><td>One was changed, from a run or by people</td></tr>
          <tr><td><code>terminal.answered</code></td><td>A tab was answered: which button, how, and whether it was somebody from outside</td></tr>
          <tr><td><code>terminal.undeliverable</code></td><td>The conversation that should hear of an answer is gone</td></tr>
          <tr><td><code>terminal.failed</code>, <code>cache.change-failed</code></td><td>Something to look into</td></tr>
          <tr><td><code>playbook.cache-written</code>, <code>playbook.cache-refused</code></td><td>What a playbook did by itself</td></tr>
          <tr><td><code>playbook.chain-stopped</code></td><td>A playbook had run in this chain already</td></tr>
          <tr><td><code>transmission.dispatched</code></td><td>Also for changes in a cache that a playbook follows</td></tr>
        </tbody>
      </table>

      <h2 id="storage">Where they are kept</h2>
      <ul>
        <li>
          <strong>Terminals</strong> are kept by the application&apos;s data adapter, because a
          run opens one and the runtime takes the answer. <code>FileFoundryDataAdapter</code>{" "}
          keeps them. One of your own needs four methods more: <code>claimTerminal</code>,{" "}
          <code>getTerminal</code>, <code>listTerminals</code> and{" "}
          <code>replaceTerminal</code>, which swaps in a new version only while the stored one
          still has the revision it was made from. The{" "}
          <a href="https://github.com/porkytheblack/glove/tree/main/examples/foundry-postgres" target="_blank" rel="noopener noreferrer">Postgres example</a>{" "}
          has them.
        </li>
        <li>
          <strong>Caches</strong> are kept in a <code>CacheStore</code>.{" "}
          <code>FileCacheStore</code> suits one machine and thousands of records. The README of{" "}
          <a href="https://github.com/porkytheblack/glove/blob/main/packages/glove-caches/README.md#where-caches-are-kept" target="_blank" rel="noopener noreferrer">glove-caches</a>{" "}
          has a store for Postgres.
        </li>
        <li>
          Stores that keep things in memory are refused for both. A run is usually in another
          process or on another thread, and would never see them.
        </li>
      </ul>

      <h2 id="related">Related</h2>
      <ul>
        <li><Link href="/docs/terminals">Terminals</Link> and <Link href="/docs/caches">Caches</Link> on their own</li>
        <li><Link href="/foundry/docs/vault">The vault</Link>: secrets agents use without seeing them</li>
        <li><Link href="/foundry/docs/approvals#who-wrote">Who wrote to the agent</Link>: when a message on a channel is the owner&apos;s word</li>
        <li><Link href="/foundry/docs/automation#playbooks">Playbooks, schedules &amp; sleep</Link></li>
      </ul>
    </article>
  );
}
