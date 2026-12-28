import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/caches", {
  description:
    "Tables an agent designs for itself, for records that last: checked fields, writes that happen whole or not at all, and saved queries that work with no agent running.",
});

const SOURCE = "https://github.com/porkytheblack/glove/blob/main/packages/glove-caches";

export default function CachesPage() {
  return (
    <div className="docs-content">
      <h1>Caches</h1>

      <p>
        A cache is a set of tables an agent designs for itself: a shop&apos;s
        invoices, a team&apos;s tasks, the bookings of a week. The agent says
        which tables and fields there are. From then on every record is checked
        against them, a write happens whole or not at all, and saved queries
        read the records when no agent is running. Records stay until somebody
        deletes them.
      </p>
      <p>
        <a href="/docs/terminals">Terminals</a> show them to people, and change
        them with a tap. Together the two are the successors to the display
        manager: <a href="/docs/terminals#display-stack">what becomes what</a>.
      </p>

      <table>
        <thead>
          <tr><th>You want to keep</th><th>Use</th></tr>
        </thead>
        <tbody>
          <tr><td>Many records of the same kind, that change</td><td>A cache</td></tr>
          <tr><td>What the agent knows about people and things</td><td><a href="/docs/memory">Memory</a> or <a href="/docs/facts">shared facts</a></td></tr>
          <tr><td>Files</td><td>The <a href="/docs/working-environment">working environment</a></td></tr>
          <tr><td>Nothing: you want to query what your tools return</td><td>The <a href="/docs/scratchpad">scratchpad</a></td></tr>
        </tbody>
      </table>

      <h2 id="mount">An agent that keeps records</h2>
      <CodeBlock language="bash" code={`pnpm add glove-caches`} />
      <CodeBlock
        filename="agent.ts"
        code={`import { Glove } from "glove-core";
import { mountCaches } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";

const builder = new Glove({
  model,
  systemPrompt: "You keep the books of a small shop.",
  compaction_config: { compaction_instructions: "Keep what was agreed." },
});

const caches = mountCaches(builder, {
  store: new FileCacheStore({ directory: "./data/caches" }),
  agent: "shop-assistant",
});

const glove = builder.build();
await glove.processRequest("Ann owes us 4,200 for INV-204, due on 30 December.");`}
      />
      <p>
        <code>agent</code> says whose caches these are. An agent never sees
        those of another, so give each person or customer an id of their own if
        their records are theirs alone. The model gets three tools:
      </p>
      <table>
        <thead>
          <tr><th>Tool</th><th>What the agent does with it</th></tr>
        </thead>
        <tbody>
          <tr><td><code>glove_cache_define</code></td><td>Makes a cache, or changes its design</td></tr>
          <tr><td><code>glove_cache_write</code></td><td>Adds, changes and deletes records</td></tr>
          <tr><td><code>glove_cache_query</code></td><td>Lists its caches, runs a saved query, or one <code>SELECT</code> of its own</td></tr>
        </tbody>
      </table>
      <p>
        An agent that should use its caches and not design them gets{" "}
        <code>{'include: (tool) => tool.name !== "glove_cache_define"'}</code>,
        and your code calls <code>define</code>.
      </p>
      <p>
        Before each request the model is told which caches it has, one short
        line for each. That is the <code>prime</code> option, on unless you
        pass <code>false</code>. Your system prompt stays as you wrote it.
      </p>

      <h2 id="design">The design</h2>
      <p>
        <code>mountCaches</code> returns the same caches for your code, and{" "}
        <code>createCaches</code> gives them without an agent.{" "}
        <code>define</code>, <code>write</code> and <code>query</code> answer
        with <code>ok: true</code>, or with <code>ok: false</code> and
        everything that is wrong, each with its place.
      </p>
      <CodeBlock
        filename="shop.ts"
        code={`await caches.define({
  cache: "shop",
  version: 1,
  about: "Invoices and payments for the shop",
  tables: {
    invoices: {
      fields: {
        id: "text",
        customer: "text",
        total: "number",
        due: "date",
        status: { type: "text", values: ["unpaid", "paid"], default: "unpaid" },
        paid_at: { type: "timestamp", optional: true },
      },
    },
    payments: {
      fields: { id: "text", invoice: "text", amount: "number", at: "timestamp" },
    },
  },
  queries: {
    unpaid: {
      about: "Invoices still to be paid, soonest due first",
      sql: "select id, customer, concat('KES ', total) as total, due from invoices where status = 'unpaid' order by due",
    },
    due_by: {
      about: "Unpaid invoices due by a given day",
      args: { day: "date" },
      sql: "select id, customer, total from invoices where status = 'unpaid' and due <= :day",
    },
  },
});`}
      />
      <p>
        The types are <code>text</code>, <code>integer</code>,{" "}
        <code>number</code>, <code>boolean</code>, <code>date</code>,{" "}
        <code>timestamp</code> and <code>json</code>. A field is required unless
        it is <code>optional</code> or has a <code>default</code>. Queries are
        the part of Postgres that <a href="/docs/sql">glove-sql</a> knows, they
        can only read, and arguments reach them as values. Each one is checked
        when it is saved, on a few made-up records, so a screen that shows it
        later doesn&apos;t have to find out.
      </p>

      <h2 id="write">Writing</h2>
      <CodeBlock
        code={`await caches.write({
  cache: "shop",
  key: "payment-8842",
  write: [
    { op: "insert", table: "payments", row: { id: "P-8842", invoice: "INV-204", amount: 4200, at: "2026-12-26T09:12:00Z" } },
    { op: "update", table: "invoices", id: "INV-204", set: { status: "paid", paid_at: "2026-12-26T09:12:00Z" }, if: { status: "unpaid" } },
  ],
});`}
      />
      <ul>
        <li>
          <strong>All or nothing.</strong> The operations run in order, each on
          what the ones before it left, and nothing is kept until all of them
          fit.
        </li>
        <li>
          <strong><code>key</code> makes a write safe to send again.</strong>{" "}
          The second time nothing is written, and the first reply comes back.
          Name it after the thing that can arrive twice.
        </li>
        <li>
          <strong><code>if</code> lets a change through only while the record
          still holds those values.</strong> When it doesn&apos;t,{" "}
          <code>reason</code> is <code>&quot;condition&quot;</code>; for
          everything else it is <code>&quot;invalid&quot;</code>.
        </li>
        <li>
          There are four operations: <code>insert</code>, <code>update</code>,{" "}
          <code>upsert</code> and <code>delete</code>.
        </li>
      </ul>

      <h2 id="change">Changing the design</h2>
      <p>
        Send the whole definition again with the next <code>version</code>. A
        new table, a new query, and a new field that is optional or has a
        default need nothing else. Whatever happens to records that are there
        goes in <code>steps</code>:
      </p>
      <CodeBlock
        code={`steps: [
  { op: "rename", from: "invoices.total", to: "invoices.amount" },
  { op: "convert", field: "invoices.amount", to: "integer" },
  { op: "drop", table: "payments" },
]`}
      />
      <p>
        A change without its step is refused. So is one where a record
        doesn&apos;t convert exactly, or where a saved query would stop
        working. Until all of it has worked, nothing changes.
      </p>

      <h2 id="screens">Screens that show the records</h2>
      <p>
        With <a href="/docs/terminals">glove-terminals</a> a person sees a saved
        query as a list, and its buttons change the records with no agent
        running. Open screens follow every change. Give both packages the same
        store, and let the terminals have a say when the design changes:
      </p>
      <CodeBlock
        code={`const caches = mountCaches(glove, {
  store: new FileCacheStore({ directory: "./data/caches" }),
  agent: "ada",
  checkDesign: (design) => terminals.checkDesign(design),
});
const terminals = await mountTerminals(glove, { store, agent: "ada", link, caches });`}
      />

      <h2 id="changes">Hearing of changes</h2>
      <CodeBlock
        code={`const stop = caches.watch(async (event) => {
  if (event.kind === "cache.changed") console.log(event.id, event.changes, event.cause, event.chain);
});`}
      />
      <p>
        <code>watch</code> hears of every change this process makes through the
        same store object. An event names the records and fields that changed,
        and never what they hold. <code>cause</code> says what began the change
        and <code>chain</code> lists everything that led to it. Pass both when
        you write in answer to one, and use <code>extendChain</code> so that
        nothing sets itself off again. For changes another process makes, set{" "}
        <code>keepEvents</code> and read them with <code>store.events()</code>.
      </p>

      <h2 id="storage">Where they are kept</h2>
      <p>
        There is no default, so nobody finds out late that their records were
        only in memory. <code>FileCacheStore</code> keeps one JSON file for each
        cache, and several processes on one machine can use it at once. It reads
        and writes a whole cache at a time, so it suits thousands of records and
        not millions. For a database, only <code>commit</code> is hard, because
        all of it has to go in or none of it. The{" "}
        <a href={`${SOURCE}/README.md#where-caches-are-kept`} target="_blank" rel="noopener noreferrer">README</a>{" "}
        has a store for Postgres.
      </p>
      <p>
        Queries run in your process, on all the records of the cache in memory,
        whatever the store. One that would read more than 3 million rows is
        stopped.
      </p>

      <h2 id="related">Related</h2>
      <ul>
        <li>
          <a href={`${SOURCE}/docs/caches.md`} target="_blank" rel="noopener noreferrer">The protocol</a> and{" "}
          <a href={`${SOURCE}/README.md`} target="_blank" rel="noopener noreferrer">the README</a>, with every
          type, option and limit
        </li>
        <li>
          <a href="/foundry/docs/terminals">Terminals and caches in Foundry</a>:
          events from outside can write to a cache without starting an agent
        </li>
        <li><a href="/docs/terminals">Terminals</a>, <a href="/docs/sql">SQL Engine</a></li>
      </ul>
    </div>
  );
}
