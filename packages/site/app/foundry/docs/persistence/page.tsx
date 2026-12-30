import Link from "next/link";
import { CodeBlock } from "@/components/code-block";

export const metadata = {
  title: "Persistence",
  description:
    "Foundry runtime data, Glove transcripts, structured memory and the VFS persist separately. Put them on PostgreSQL or another database in production, or on files and SQLite on one host.",
};

export default function PersistencePage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Operate / Persistence</span>
      <h1>Persistence</h1>
      <p className="blog-lede">
        A Foundry app keeps state in four separate places, and each one has its own
        adapter. Persisting one does not persist the others: a durable data adapter
        does not make an in-memory transcript store durable, and neither saves an
        agent&apos;s files. The starter templates keep theirs in files on one machine.
      </p>
      <div className="docs-note"><span className="docs-note-icon">◆</span><p>
        <strong>Bring your own data adapter.</strong> Foundry does not own your storage: it talks
        to it through <code>FoundryDataAdapter</code>, an interface you implement over the
        database you already run. <code>FileFoundryDataAdapter</code>, which new projects start
        with, is a simple default so that a fresh project keeps its state between restarts. It
        is one JSON file on one machine. Plan to replace it with your own adapter before real
        users depend on the system.
      </p></div>
      <p>
        In production, put runtime data and transcripts in a real database, behind your own
        adapter. PostgreSQL is the recommended choice, and there is a{" "}
        <a href="#postgres">tested reference implementation</a> to copy; Redis, MongoDB and
        DynamoDB work too when they meet the requirements in{" "}
        <Link href="/foundry/docs/durability">Durability</Link>, which explains what Foundry
        guarantees and what each store must provide. <a href="#custom-adapter">Writing a
        database adapter</a> lists the methods. The bundled file adapter and SQLite are for
        development and small single-machine deployments.
      </p>

      <h2 id="four-boundaries">Four boundaries</h2>
      <table>
        <thead>
          <tr><th>What</th><th>Configured by</th><th>Starter default</th><th>Production options</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>1. Foundry runtime data</strong>: agent instances, conversation records, playbook subscriptions, inbound delivery claims, schedule/sleep activations, workspace entries, shared inbox, tasks, environment values, terminals, VFS snapshots</td>
            <td><code>defineApplication({"{ data }"})</code>, a <code>FoundryDataAdapter</code></td>
            <td><code>MemoryFoundryDataAdapter</code> (a fresh one is used when <code>data</code> is omitted)</td>
            <td>A database adapter: PostgreSQL (the <a href="#postgres">reference below</a>), or Redis, MongoDB or DynamoDB meeting the <Link href="/foundry/docs/durability#database-requirements">requirements</Link>. The bundled <code>FileFoundryDataAdapter</code> is a simple default for development and one small host, not the production choice</td>
          </tr>
          <tr>
            <td><strong>2. Glove conversation transcripts</strong>: the exact <code>Message</code> history, turn and token counters</td>
            <td><code>defineAgent({"{ store }"})</code> or <code>defineApplication({"{ conversationStore }"})</code>, a Glove <code>StoreAdapter</code></td>
            <td><code>new MemoryStore(...)</code></td>
            <td>A <code>StoreAdapter</code> on your database (<code>PostgresStore</code> <a href="#postgres">below</a>), or the file store on one host. <code>glove-sqlite</code>’s <code>SqliteStore</code> exists but is deprecated</td>
          </tr>
          <tr>
            <td><strong>3. Structured memory</strong>: entities, episodes, resources, pinned context, goals, facts, forms</td>
            <td>Adapters returned by a <code>defineMemory</code> profile (or <code>goals</code>/<code>facts</code>/<code>forms</code>)</td>
            <td><code>InMemoryContextAdapter</code> (travel concierge)</td>
            <td><code>createSqliteMemoryAdapters</code> from <code>glove-memory/sqlite</code> (Node 22.13+, single host), or your own adapters on your database</td>
          </tr>
          <tr>
            <td><strong>4. Working-environment VFS</strong>: files the agent writes</td>
            <td><code>defineWorkingEnvironment({"{ persistence }"})</code></td>
            <td>None: the VFS is discarded when the run ends</td>
            <td><code>foundryDataEnvironmentPersistence({"{ scope }"})</code> (snapshots in the data adapter, so in your database), or a native persistent <code>Vfs</code> over object storage such as <code>cachedRemote</code></td>
          </tr>
        </tbody>
      </table>

      <p>
        The queue of runs is in memory too, and can be <a href="#run-queue">kept as well</a>. Two
        optional parts bring a store of their own. The records of{" "}
        <Link href="/foundry/docs/terminals#storage">caches</Link> are in the application&apos;s{" "}
        <code>CacheStore</code>, and what people save for their agents to use is in the{" "}
        <code>store</code> of its <Link href="/foundry/docs/vault">vault</Link>, next to the
        executor&apos;s folder.
      </p>

      <h2 id="process-model">Why in-memory state disappears between runs</h2>
      <p>
        By default every run executes in its own job process under the managed execution daemon (see{" "}
        <Link href="/foundry/docs/deploy#execution-daemon">Deploy &amp; security</Link>). That
        process imports <code>foundry.application.ts</code> and the agent module again, so
        anything held in memory exists once per process:
      </p>
      <ul>
        <li>
          A <code>store</code> that returns <code>new MemoryStore(...)</code> starts every run
          with an empty history. The model sees only the current message, and the inspector’s
          Chat page cannot reload the transcript.
        </li>
        <li>
          With <code>MemoryFoundryDataAdapter</code>, writes an agent makes during a run
          (<code>glove_foundry_workspace</code>, inbox items, tasks, VFS snapshots) land in the
          job process’s copy. The control process, the inspector and the next run never see
          them. Instances and conversations created through the API live in the control
          process and survive until it stops.
        </li>
        <li>
          Development memory adapters such as <code>InMemoryContextAdapter</code> are recreated
          in every job process, so they do not carry anything from one run to the next.
        </li>
      </ul>
      <p>
        In <Link href="/foundry/docs/deploy#one-process">single-process mode</Link>{" "}
        memory exists once per thread. A <code>MemoryStore</code> still starts empty, because every
        run creates a new one. What a module keeps in a variable stays for later runs on the same
        thread, but the next run may get another one. The same{" "}
        <a href="#four-boundaries">four boundaries</a> apply.
      </p>
      <div className="docs-note">
        <span className="docs-note-icon">!</span>
        <p>
          A durable adapter is one every Foundry process can reach: a database server, or files
          on a disk every process on the host can open. That is what makes multi-turn history,
          workspace writes and VFS restores work, not only restarts. Each process builds its own
          client from configuration; never pass a live connection between them.
        </p>
      </div>

      <h2 id="postgres">A complete PostgreSQL setup</h2>
      <p>
        <a href="https://github.com/porkytheblack/glove/tree/main/examples/foundry-postgres"><code>examples/foundry-postgres</code></a>{" "}
        has a complete <code>FoundryDataAdapter</code> (every method, including the optional ones
        that make the event journal, approvals, schedule occurrences and delivery receipts durable)
        and a transcript <code>StoreAdapter</code>. Its tests run the adapter contract against a
        real PostgreSQL server, concurrent claims from separate connections included, and restart
        a real Foundry runtime on the same database. Copy <code>src/</code> into your project; the
        wiring is three files:
      </p>
      <CodeBlock filename="lib/db.ts" language="typescript" code={`import pg from "pg";

/**
 * One pool per process, built from configuration. By default each agent run is
 * a process of its own, which loads this module and opens its own pool.
 */
export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DATABASE_POOL_MAX ?? 5),
  // A finished run's process must be able to exit with idle connections.
  idleTimeoutMillis: 5_000,
  allowExitOnIdle: true,
});`} />
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { defineApplication } from "glove-foundry";
import { pool } from "./lib/db.js";
import { PostgresFoundryDataAdapter } from "./src/postgres-data.js";

export default defineApplication({
  name: "Support",
  data: new PostgresFoundryDataAdapter({ pool }),
});`} />
      <CodeBlock filename="agents/support/agent.ts" language="typescript" code={`import { defineAgent } from "glove-foundry";
import { pool } from "../../lib/db.js";
import { PostgresStore } from "../../src/postgres-store.js";

export default defineAgent({
  description: "Answers support tickets",
  systemPrompt: "You are a support agent.",
  model: () => myModel(),
  store: ({ conversationId }) => new PostgresStore(pool, conversationId),
});`} />
      <ul>
        <li>
          <strong>Create the tables at deploy time</strong> with <code>migrate(pool)</code> or by
          applying <code>src/schema.sql</code> with your migration tool. Not from{" "}
          <code>foundry.application.ts</code>, which every run&apos;s process loads.
        </li>
        <li>
          <strong>Records are stored whole</strong> in <code>json</code> columns, exactly as Foundry wrote
          them, with the queried fields in columns beside them. The constraints are where the
          guarantees come from: a primary key turns <code>insert … on conflict do nothing</code>{" "}
          into a claim, a unique index on <code>provisioning_key</code> makes provisioning atomic.
        </li>
        <li>
          <strong>Connections:</strong> allow the controller plus up to{" "}
          <code>execution.maxConcurrent</code> run processes, each with up to{" "}
          <code>DATABASE_POOL_MAX</code> connections, or put PgBouncer in front.
        </li>
        <li>
          <strong>Memory and files:</strong> VFS snapshots go through the data adapter, so{" "}
          <code>foundryDataEnvironmentPersistence</code> stores them in PostgreSQL too.{" "}
          <code>glove-memory</code> ships in-memory and SQLite adapters; for PostgreSQL, implement its
          adapter interfaces on your database the same way.
        </li>
      </ul>
      <p>
        For Redis, MongoDB or DynamoDB, keep the same structure (one record per id, stored whole,
        with the listed fields indexed) and take the atomic operations from the table in{" "}
        <Link href="/foundry/docs/durability#atomic-operations">Durability</Link>. Then run the
        example&apos;s contract tests against your adapter.
      </p>

      <h2 id="single-host">One host, no database: files and SQLite</h2>
      <span id="complete-example" />
      <p>
        Without a database server, these five files persist all four boundaries under one data
        directory on a persistent disk. This is the simple default, and what most examples use
        so that they run with nothing to set up. It suits development and a single small
        machine. It is not where a production system should stay: when you have a database,
        write a <a href="#custom-adapter">data adapter</a> for it, or copy the{" "}
        <a href="#postgres">PostgreSQL reference</a>. They were run against a real runtime: history, workspace
        entries and VFS files carry across turns and across a full restart.
      </p>
      <div className="docs-note"><span className="docs-note-icon">◆</span><p>
        Projects created by <code>glove-foundry init</code> already ship{" "}
        <code>lib/file-store.ts</code> — a <code>FileStore</code> equivalent to{" "}
        <code>FileConversationStore</code> below — plus <code>FileFoundryDataAdapter</code>{" "}
        under <code>.data/</code>. The <Link href="/foundry/docs/tutorial">tutorial</Link> shows a
        simplified 25-line version that saves messages only; the full one also persists turn and
        token counters, tasks and inbox items, so WebChat&apos;s counters and Glove&apos;s task
        tool survive between runs.
      </p></div>
      <CodeBlock filename="lib/data-dir.ts" language="typescript" code={`import { resolve } from "node:path";

/** Use an absolute path on a persistent volume in production. */
export const dataDir = resolve(process.env.FOUNDRY_DATA_DIR ?? ".data");`} />
      <CodeBlock filename="lib/conversation-store.ts" language="typescript" code={`import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MemoryStore,
  type InboxItem,
  type Message,
  type Task,
  type TokenConsumptionCounter,
} from "glove-core";

interface SavedConversation {
  readonly version: 1;
  readonly messages: Message[];
  readonly turns: number;
  readonly consumption: TokenConsumptionCounter;
  readonly tasks: Task[];
  readonly inbox: InboxItem[];
}

/**
 * One JSON file per conversation, rewritten atomically after every change.
 * Single host, one active run per conversation. Use a database-backed
 * StoreAdapter when several hosts or concurrent writers share transcripts.
 */
export class FileConversationStore extends MemoryStore {
  private constructor(identifier: string, private readonly file: string) {
    super(identifier);
  }

  static async open(directory: string, conversationId: string) {
    const name = createHash("sha256").update(conversationId).digest("hex");
    const store = new FileConversationStore(conversationId, join(directory, \`\${name}.json\`));
    await store.restore();
    return store;
  }

  private async restore(): Promise<void> {
    let saved: SavedConversation;
    try {
      saved = JSON.parse(await readFile(this.file, "utf8")) as SavedConversation;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return;
      throw cause;
    }
    await super.appendMessages(saved.messages);
    await super.addTokens(saved.consumption);
    for (let turn = 0; turn < saved.turns; turn++) await super.incrementTurn();
    await super.addTasks(saved.tasks);
    for (const item of saved.inbox) await super.addInboxItem(item);
  }

  private async save(): Promise<void> {
    const saved: SavedConversation = {
      version: 1,
      messages: await this.getMessages(),
      turns: await this.getTurnCount(),
      consumption: await this.getTokenConsumption(),
      tasks: await this.getTasks(),
      inbox: await this.getInboxItems(),
    };
    const directory = join(this.file, "..");
    await mkdir(directory, { recursive: true });
    const temporary = \`\${this.file}.\${randomUUID()}.tmp\`;
    await writeFile(temporary, JSON.stringify(saved), { mode: 0o600 });
    await rename(temporary, this.file);
  }

  override async appendMessages(messages: Message[]) { await super.appendMessages(messages); await this.save(); }
  override async addTokens(usage: TokenConsumptionCounter) { await super.addTokens(usage); await this.save(); }
  override async incrementTurn() { await super.incrementTurn(); await this.save(); }
  override async resetCounters() { await super.resetCounters(); await this.save(); }
  override async addTasks(tasks: Task[]) { await super.addTasks(tasks); await this.save(); }
  override async updateTask(id: string, updates: Partial<Pick<Task, "status" | "content" | "activeForm">>) { await super.updateTask(id, updates); await this.save(); }
  override async addInboxItem(item: InboxItem) { await super.addInboxItem(item); await this.save(); }
  override async updateInboxItem(id: string, updates: Partial<Pick<InboxItem, "status" | "response" | "resolved_at">>) { await super.updateInboxItem(id, updates); await this.save(); }
}`} />
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { join } from "node:path";
import { FileFoundryDataAdapter, defineApplication } from "glove-foundry";
import { FileConversationStore } from "./lib/conversation-store.js";
import { dataDir } from "./lib/data-dir.js";

export default defineApplication({
  name: "Support",
  // (1) Foundry runtime data: instances, conversations, schedules, workspace, VFS snapshots…
  data: new FileFoundryDataAdapter({ file: join(dataDir, "foundry.json") }),
  // (2) Glove transcripts for every agent that does not define its own \`store\`.
  conversationStore: ({ conversationId }) =>
    FileConversationStore.open(join(dataDir, "transcripts"), conversationId),
});`} />
      <CodeBlock filename="agents/support/memory/customer.memory.ts" language="typescript" code={`import { join } from "node:path";
import { Effect } from "effect";
import { defineMemory, foundryGuidanceSubject, type AgentDefinitionSurfaceContext } from "glove-foundry";
import { MemorySchema } from "glove-memory/core";
import { createSqliteMemoryAdapters } from "glove-memory/sqlite";
import { dataDir } from "../../../lib/data-dir.js";

const schema = new MemorySchema().defineEpisodeKind({
  name: "interaction",
  description: "A customer request or decision, with its source and date.",
});

// Namespace from trusted instance identity, never from model or user input.
const memoryFor = (context: AgentDefinitionSurfaceContext) =>
  createSqliteMemoryAdapters({
    file: join(dataDir, "memory.sqlite"),
    namespace: foundryGuidanceSubject(context, "instance"),
    schema,
  });

// (3) Structured memory, shared by every conversation of one instance.
export default defineMemory({
  description: "What we know about this customer across conversations",
  context: { adapter: (context) => Effect.sync(() => memoryFor(context).context) },
  episodic: {
    access: "curator",
    adapter: (context) => Effect.sync(() => memoryFor(context).episodic),
  },
});`} />
      <CodeBlock filename="agents/support/agent.ts" language="typescript" code={`import { createAdapter } from "glove-core/models/providers";
import {
  composeAgent,
  defineAgent,
  defineWorkingEnvironment,
  foundryDataEnvironmentPersistence,
} from "glove-foundry";
import { claimTicket } from "./claim-ticket.js";
import customerMemory from "./memory/customer.memory.js";

// (4) Restored before every run and saved after it, one VFS per conversation.
const caseFiles = defineWorkingEnvironment({
  options: { limits: { maxVfsBytes: 8 * 1024 * 1024 } },
  persistence: foundryDataEnvironmentPersistence({ scope: "conversation" }),
});

export default defineAgent({
  description: "Answers customer questions and keeps case notes",
  // (3) A memory profile must be in the catalogue AND selected in \`memory\`.
  components: composeAgent(customerMemory),
  memory: [customerMemory],
  workingEnvironment: caseFiles,
  tools: (_agent, ctx) => [claimTicket(ctx)],
  // (2) No \`store\` here, so transcripts use the application's conversationStore.
  model: () =>
    createAdapter({
      provider: "openrouter",
      model: process.env.OPENROUTER_MODEL ?? "openai/gpt-4.1-mini",
      stream: true,
    }),
  systemPrompt: "You are a support agent. Keep running case notes in /case.md.",
});`} />
      <p>
        <code>claim-ticket.ts</code> is shown in{" "}
        <a href="#compare-and-set">compare-and-set</a>. Add the data directory to{" "}
        <code>.gitignore</code>. In a container, set <code>FOUNDRY_DATA_DIR</code> to a mounted
        volume (see the <Link href="/foundry/docs/deploy#container">container recipe</Link>).
      </p>

      <h2 id="data-adapters">The bundled defaults: memory and file</h2>
      <p>
        Foundry ships two data adapters so that a project runs before you have chosen a
        database. Neither is meant to be the last one you use. The interface they implement,{" "}
        <code>FoundryDataAdapter</code>, is the real product: implement it over your own storage
        (<a href="#custom-adapter">below</a>) and the rest of Foundry does not change.
      </p>
      <table>
        <thead><tr><th></th><th><code>MemoryFoundryDataAdapter</code></th><th><code>FileFoundryDataAdapter</code></th></tr></thead>
        <tbody>
          <tr><td>Survives restart</td><td>No</td><td>Yes</td></tr>
          <tr><td>Shared with job processes</td><td>No (one copy per process)</td><td>Yes, through the file</td></tr>
          <tr><td>Hosts</td><td>One process</td><td>One host; sibling processes coordinate with a lock</td></tr>
          <tr><td>Default identifier</td><td><code>foundry-memory-data</code></td><td><code>foundry-file:&lt;file&gt;</code></td></tr>
          <tr><td><code>compareAndSetWorkspaceEntry</code></td><td>Yes</td><td>Yes</td></tr>
          <tr><td>Pending inbound events</td><td>Yes (lost with the process)</td><td>Yes (delivered again after a restart)</td></tr>
          <tr><td>Use for</td><td>Tests and throwaway demos</td><td>Local development, examples and one small host, until you bring your own adapter</td></tr>
        </tbody>
      </table>
      <h3 id="file-adapter-options">FileFoundryDataAdapter options</h3>
      <table>
        <thead><tr><th>Option</th><th>Default</th><th>Meaning</th></tr></thead>
        <tbody>
          <tr><td><code>file</code></td><td>required</td><td>Path of the JSON state file. Its directory is created if missing.</td></tr>
          <tr><td><code>identifier</code></td><td><code>foundry-file:&lt;file&gt;</code></td><td>Adapter identity.</td></tr>
          <tr><td><code>agents</code>, <code>conversations</code>, <code>subscriptions</code>, <code>activations</code>, <code>environment</code></td><td><code>[]</code></td><td>Seed records. A seed is inserted only when no record with that id (or, for environment values, scope + key) exists, so edits made at runtime are never overwritten.</td></tr>
          <tr><td><code>lockTimeoutMs</code></td><td><code>staleLockMs + 10_000</code></td><td>How long a write waits for another process holding <code>&lt;file&gt;.lock</code>. Keep it longer than <code>staleLockMs</code>, or a restart after a crash in the middle of a write fails until the lock is that old.</td></tr>
          <tr><td><code>staleLockMs</code></td><td><code>30_000</code></td><td>Age after which a dead process’s lock file is removed.</td></tr>
        </tbody>
      </table>
      <p>
        <code>MemoryFoundryDataAdapter</code> accepts the same <code>identifier</code> and seed
        options. Seeds are how you ship a known instance with the code:
      </p>
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { join } from "node:path";
import {
  FileFoundryDataAdapter,
  createConversation,
  defineAgentInstance,
  defineApplication,
} from "glove-foundry";
import support from "./agents/support/agent.js";
import { dataDir } from "./lib/data-dir.js";

export const supportInstance = defineAgentInstance(support, {
  id: "support-main",
  workspaceId: "support",
  context: { tier: "standard" },
});

export default defineApplication({
  name: "Support",
  data: new FileFoundryDataAdapter({
    file: join(dataDir, "foundry.json"),
    // Seeds are inserted only when no record with that id exists yet.
    agents: [supportInstance],
    conversations: [createConversation(supportInstance, { id: "support-main-chat" })],
    lockTimeoutMs: 40_000,
    staleLockMs: 30_000,
  }),
});`} />
      <p>How the file adapter writes:</p>
      <ul>
        <li>
          Every mutation takes an advisory lock (<code>&lt;file&gt;.lock</code>, created
          exclusively and holding the writer’s pid), reads the whole file, applies the change,
          writes a temporary file with mode <code>0600</code>, fsyncs it and renames it over the
          original. A crash leaves the old or the new file, never a torn one.
        </li>
        <li>
          Mutations within one process are also queued, so concurrent writes never race.
        </li>
        <li>
          The whole state, including base64 VFS snapshots, is one JSON document
          (<code>{"\"version\": 1"}</code>). Every write rewrites it, so keep VFS limits modest
          and expect write cost to grow with total state.
        </li>
        <li>
          It is a single-host adapter. Several hosts, or a lot of state, need a{" "}
          <a href="#postgres">database adapter</a>.
        </li>
      </ul>

      <h2 id="custom-adapter">Writing a database adapter</h2>
      <p>
        This is the intended path for anything beyond a single small machine: your data, in
        your database, behind an adapter you own. Implement <code>FoundryDataAdapter</code> (exported from <code>glove-foundry</code>), or
        start from the <a href="#postgres">PostgreSQL reference</a>. Every method returns an{" "}
        <code>Effect</code> whose error channel is <code>unknown</code>. Records must round-trip
        through JSON. The optional methods are what make the guarantees in{" "}
        <Link href="/foundry/docs/durability">Durability</Link> hold: without them, the matching
        state lives in the controller&apos;s memory and a crash can lose it.
      </p>
      <table>
        <thead><tr><th>Group</th><th>Methods</th><th>Contract</th></tr></thead>
        <tbody>
          <tr><td>Instances</td><td><code>getAgent</code>, <code>putAgent</code>, <code>listAgents(definitionId?)</code>, <code>provisionAgent</code></td><td><code>provisionAgent</code> must be atomic on <code>provisioningKey</code>: concurrent calls with one key return one instance. Rehydrate with <code>reconstructAgentInstance</code>.</td></tr>
          <tr><td>Subscriptions</td><td><code>getPlaybookSubscription</code>, <code>putPlaybookSubscription</code>, <code>deletePlaybookSubscription</code> (returns whether it existed), <code>listPlaybookSubscriptions(workspaceId?)</code></td><td>Rehydrate with <code>reconstructPlaybookSubscription</code>.</td></tr>
          <tr><td>Inbound delivery</td><td><code>getInboundDelivery</code>, <code>claimInboundDelivery</code>, <code>completeInboundDelivery(key, runIds)</code>, <code>releaseInboundDelivery</code></td><td>Claim is insert-if-absent: <code>true</code> only for the first caller. Complete fails when no claim exists. Release removes only a <code>pending</code> claim.</td></tr>
          <tr><td>Pending inbound events (optional)</td><td><code>putPendingInbound</code>, <code>deletePendingInbound</code>, <code>listPendingInbound</code></td><td>Upsert by id. An inbound event or delegated task stays here until the run handling it settles, so a restart delivers it again.</td></tr>
          <tr><td>Event journal (optional; required for addressed events)</td><td><code>claimEvent</code>, <code>putEvent</code>, <code>listEvents(filter?)</code></td><td>Claim is insert-if-absent by record id and must refuse a purged worker; <code>putEvent</code> ignores one. The filter (<code>ids</code>, <code>agentId</code>, <code>conversationId</code>, <code>status</code>) is there to read less: apply it in your query, because the journal keeps growing. Records move from <code>pending</code> to <code>acknowledged</code> or <code>expired</code> and are kept for deduplication.</td></tr>
          <tr><td>Approvals (optional)</td><td><code>putApproval</code>, <code>getApproval</code>, <code>listApprovals</code></td><td>Upsert by id. With the event journal, an approval outlives the run that asked for it.</td></tr>
          <tr><td>Terminals (optional; required when the application has <code>terminals</code>)</td><td><code>claimTerminal</code>, <code>getTerminal</code>, <code>listTerminals(filter?)</code>, <code>replaceTerminal(terminal, revision)</code></td><td>Claim is insert-if-absent by id. Replace is compare-and-set: the new version takes the place of the stored one only while that is still at <code>revision</code>, which is what makes an answer count once. Filter by <code>agent</code> and <code>status</code>; <code>work: true</code> asks for those that <code>terminalHasWork</code> is true for.</td></tr>
          <tr><td>Purge (optional)</td><td><code>purgeAgentData(agentId)</code></td><td>Only for an archived durable worker: remove everything it owns (terminals, events, pending inbound, approvals, activations, occurrences, receipts, conversations and their inbox, tasks and environment values, snapshots) atomically, and keep the agent as a <code>purged</code> tombstone.</td></tr>
          <tr><td>Activations</td><td><code>getActivation</code>, <code>putActivation</code>, <code>listActivations(workspaceId?)</code></td><td>Schedule and sleep records; read at startup to re-arm work from their stored <code>nextOccurrenceAt</code>.</td></tr>
          <tr><td>Schedule occurrences (optional)</td><td><code>claimScheduleOccurrence</code>, <code>putScheduleOccurrence</code>, <code>getScheduleOccurrence</code>, <code>listScheduleOccurrences(filter?)</code></td><td>Claim is an atomic insert-if-absent by <code>id</code>: <code>true</code> only for the first caller, and it changes nothing otherwise. Filter by <code>activationId</code>, <code>workspaceId</code>, <code>agentId</code> and <code>status</code> (one or several); return them oldest <code>scheduledFor</code> first. You may drop terminal occurrences beyond the latest 100 per activation. Activations and occurrences only need to round-trip as JSON values: a store that reorders object keys, such as a <code>jsonb</code> column, does not change a schedule&apos;s revision. Without these, occurrences are kept in memory and a crash can lose one that was due. See <Link href="/foundry/docs/automation#occurrences">Occurrences</Link>.</td></tr>
          <tr><td>Event delivery receipts (optional)</td><td><code>claimEventReceipt</code>, <code>putEventReceipt</code>, <code>getEventReceipt</code>, <code>listEventReceipts(filter?)</code></td><td>What a handler did with an event (a voice call telling it): <code>queued</code>, <code>dispatching</code>, <code>accepted</code>, <code>suppressed</code>, <code>redirecting</code>, <code>redirected</code>. Keyed by the event&apos;s journal id; claim is insert-if-absent. Store them apart from workspace entries so agent workspace tools never reach them. The child process writes them through the adapter <code>foundry.application.ts</code> builds, so construct it from configuration there, never from a handle passed in by the controller. Without these, receipts last only as long as the process. See <Link href="/foundry/docs/voice#receipts">Delivery receipts</Link>.</td></tr>
          <tr><td>Conversations</td><td><code>getConversation</code>, <code>putConversation</code>, <code>listConversations(agentId)</code></td><td>Records only; transcripts live in the store.</td></tr>
          <tr><td>Workspace</td><td><code>getWorkspaceEntry</code>, <code>putWorkspaceEntry</code>, <code>listWorkspaceEntries</code>, optional <code>compareAndSetWorkspaceEntry</code></td><td>Keyed by <code>(workspaceId, key)</code>; see below.</td></tr>
          <tr><td>VFS snapshots</td><td><code>getWorkingEnvironmentSnapshot(owner)</code>, <code>putWorkingEnvironmentSnapshot(owner, snapshot)</code></td><td>Keyed by owner scope, workspace, definition, agent and (for conversation scope) conversation. Never expose these as workspace entries.</td></tr>
          <tr><td>Inbox and tasks</td><td><code>putInboxItem</code>, <code>listInboxItems</code>, <code>putTask</code>, <code>listTasks</code></td><td>Upsert by id; list by workspace.</td></tr>
          <tr><td>Environment</td><td><code>listEnvironment({"{ workspaceId, agentId?, conversationId? }"})</code></td><td>Return workspace-scoped values plus agent- or conversation-scoped values matching the ids. Read-only through Foundry; never store secrets here.</td></tr>
        </tbody>
      </table>
      <p>
        The methods most likely to be written wrong are the atomic ones: provisioning (subscriptions
        call it concurrently), the claims, and compare-and-set. In PostgreSQL the constraint does
        the work:
      </p>
      <CodeBlock filename="src/postgres-data.ts" language="typescript" code={`/**
 * Atomic on provisioningKey: concurrent calls with one key return one
 * instance. The unique index decides; the loser reads the winner's row.
 */
provisionAgent(input: ProvisionAgentOptions) {
  return run(async () => {
    const created = createAgentInstance(input.definitionId, { ...input, id: input.id ?? \`agent_\${randomUUID()}\` }, input.provisioningKey);
    const inserted = await this.pool.query(
      \`insert into foundry_agents (id, definition_id, provisioning_key, doc) values ($1, $2, $3, $4)
       on conflict do nothing returning id\`,
      [created.id, created.definitionId, input.provisioningKey, JSON.stringify(created)]);
    if (inserted.rowCount) return created;
    const existing = await this.one<AgentInstance>("select doc from foundry_agents where provisioning_key = $1", [input.provisioningKey]);
    if (!existing) throw new Error(\`Agent instance "\${created.id}" already exists with another provisioning key.\`);
    return reconstructAgentInstance(existing);
  });
}`} />
      <p>
        Equivalents for Redis, MongoDB and DynamoDB are in{" "}
        <Link href="/foundry/docs/durability#atomic-operations">Durability</Link>.
      </p>

      <h3 id="compare-and-set">compareAndSetWorkspaceEntry</h3>
      <p>
        <code>compareAndSetWorkspaceEntry(entry, expectedUpdatedAt)</code> is an optional,
        atomic “first writer wins” update for coordinating agents through the workspace:
      </p>
      <ul>
        <li><code>expectedUpdatedAt: null</code> succeeds only if the key does not exist.</li>
        <li>Otherwise it succeeds only if the stored <code>updatedAt</code> equals the value you read.</li>
        <li>A replacement must carry a strictly later, parseable <code>updatedAt</code>; anything else throws.</li>
        <li>A conflict returns <code>false</code>: re-read and retry. Every writer to that key must use the same contract.</li>
      </ul>
      <p>
        Both bundled adapters implement it; a database adapter should implement it in one
        transaction (<code>update … where updated_at = $expected</code>, or insert-if-absent for{" "}
        <code>null</code>). Agent code reaches it through the assembly context’s{" "}
        <code>data</code>:
      </p>
      <CodeBlock filename="agents/support/claim-ticket.ts" language="typescript" code={`import { Effect } from "effect";
import type { GloveFoldArgs } from "glove-core";
import type { AgentAssemblyContext } from "glove-foundry";
import { z } from "zod";

const input = z.object({ ticketId: z.string() });

/** First writer wins: an atomic claim on a shared workspace key. */
export function claimTicket(ctx: AgentAssemblyContext): GloveFoldArgs<z.infer<typeof input>> {
  return {
    name: "claim_ticket",
    description: "Claim a ticket so only one agent in this workspace works on it.",
    inputSchema: input,
    async do({ ticketId }) {
      const key = \`ticket-owner:\${ticketId}\`;
      const attempt = ctx.data.compareAndSetWorkspaceEntry?.(
        { workspaceId: ctx.workspaceId, key, value: ctx.agentId, updatedAt: new Date().toISOString() },
        null, // null: succeed only if the key does not exist yet
      );
      if (!attempt) {
        return { status: "error", data: null, message: "This data adapter has no atomic updates." };
      }
      const claimed = await Effect.runPromise(attempt);
      const owner = await Effect.runPromise(ctx.data.getWorkspaceEntry(ctx.workspaceId, key));
      return { status: "success", data: { claimed, owner: owner?.value } };
    },
  };
}`} />
      <p>
        This tool runs inside the job process, so it only coordinates anything when the
        adapter is shared (file or database), never with <code>MemoryFoundryDataAdapter</code>.
      </p>

      <h2 id="transcripts">Conversation transcripts</h2>
      <ul>
        <li>
          Foundry resolves the store as <code>definition.store ?? application.conversationStore</code>.
          Both receive <code>{"{ definitionId, agentId, conversationId, workspaceId }"}</code> and
          return a <code>StoreAdapter</code> (or a promise of one).
        </li>
        <li>
          The factory is called in the job process at the start of every run, and in the
          control process whenever a transcript is read
          (<code>GET /api/conversations/:id/messages</code>, <code>client.conversationTranscript</code>,
          the inspector’s Chat page).
        </li>
        <li>
          With neither configured, runs start with no history and transcripts report{" "}
          <code>persisted: false</code>. Foundry never rebuilds history from run output or events.
        </li>
        <li>
          <code>persisted: true</code> only means a store factory is configured. With a{" "}
          <code>MemoryStore</code> factory the transcript reads back empty while still reporting{" "}
          <code>persisted: true</code>.
        </li>
        <li>
          <code>fileConversations({"{ directory }"})</code> from <code>glove-foundry</code> keeps
          each conversation in a file, for one host:{" "}
          <code>conversationStore: fileConversations({"{ directory: \".data/conversations\" }"})</code>.
          A project without a <code>foundry.application.ts</code> uses it, with a{" "}
          <code>FileFoundryDataAdapter</code>, both under <code>.foundry/data</code>.
        </li>
        <li>
          <code>glove-core</code> ships only <code>MemoryStore</code>. The deprecated{" "}
          <code>glove-sqlite</code> package has <code>new SqliteStore({"{ dbPath, sessionId }"})</code>{" "}
          (better-sqlite3); it does not implement newer optional capabilities such as{" "}
          <code>createSubAgentStore</code>. For production, implement <code>StoreAdapter</code> on
          your database (see <code>PostgresStore</code> in the <a href="#postgres">reference</a>:
          messages in insertion order, token and turn counters, and per-input permission decisions,
          which approvals need).
        </li>
      </ul>

      <h2 id="memory">Structured memory</h2>
      <p>
        <code>createSqliteMemoryAdapters</code> returns <code>entity</code>, <code>episodic</code>,{" "}
        <code>resources</code>, <code>context</code>, <code>goals</code>, <code>forms</code> and{" "}
        <code>facts</code> adapters over one SQLite file, using Node’s built-in{" "}
        <code>node:sqlite</code>. It requires Node 22.13+; Node may print an{" "}
        <code>ExperimentalWarning</code> for SQLite.
      </p>
      <table>
        <thead><tr><th>Option</th><th>Default</th><th>Meaning</th></tr></thead>
        <tbody>
          <tr><td><code>file</code></td><td>required</td><td>A dedicated SQLite file on a local persistent volume. Network filesystems are unsupported.</td></tr>
          <tr><td><code>namespace</code></td><td>required</td><td>Trusted ownership key. Include tenant/workspace and instance identity.</td></tr>
          <tr><td><code>schema</code></td><td>required</td><td>A <code>MemorySchema</code> from <code>glove-memory/core</code>.</td></tr>
          <tr><td><code>busyTimeoutMs</code></td><td><code>5000</code></td><td>Cross-process lock wait.</td></tr>
          <tr><td><code>maxSnapshotBytes</code></td><td>16 MiB</td><td>Per-subsystem limit; exceeding it fails without committing.</td></tr>
          <tr><td><code>fuzzySearch</code></td><td><code>false</code></td><td>Embedding-free episodic content search.</td></tr>
          <tr><td><code>embedder</code></td><td>none</td><td>Optional vector search.</td></tr>
        </tbody>
      </table>
      <p>
        Derive the namespace from trusted identity with{" "}
        <code>foundryGuidanceSubject(ctx, scope)</code>. It returns{" "}
        <code>foundry:&lt;scope&gt;:&lt;sha256&gt;</code> over the workspace and instance ids, plus the
        conversation id when <code>scope</code> is <code>&quot;conversation&quot;</code> (the
        default). Use <code>&quot;instance&quot;</code> to share memory across one instance’s
        conversations. Never build a namespace from tool input or message text. Back up a coherent
        SQLite snapshot (including the WAL), not a copy of the live main file. See{" "}
        <Link href="/docs/memory">Memory</Link> and{" "}
        <Link href="/foundry/docs/guidance">Goals, facts &amp; forms</Link>.
      </p>

      <h2 id="vfs">Working-environment files</h2>
      <p>
        Foundry closes the working environment after every run. With a{" "}
        <code>persistence</code> adapter it loads a snapshot before the run, restores it when you
        did not pass your own <code>filesystem</code>, and saves a new snapshot when the run ends
        (emitting <code>foundry.working-environment.snapshot.saved</code>).
      </p>
      <ul>
        <li>
          <code>foundryDataEnvironmentPersistence({"{ scope }"})</code> stores snapshots through the
          data adapter’s private snapshot methods. <code>scope: &quot;agent&quot;</code> (the
          default) gives each instance one tree; <code>&quot;conversation&quot;</code> gives each
          conversation its own; <code>&quot;workspace&quot;</code> gives every agent in a workspace
          one shared tree, such as a computer a person&apos;s agents share. Saves replace the
          snapshot, so with a shared tree the last run to finish wins.
        </li>
        <li>
          For large trees or many concurrent writers, pass a native persistent <code>Vfs</code>{" "}
          (for example <code>cachedRemote</code> from <code>glove-vfs</code>) as the environment’s{" "}
          <code>filesystem</code> and let it own storage and locking. See{" "}
          <Link href="/docs/vfs">VFS</Link> and{" "}
          <Link href="/foundry/docs/working-environments">Working environments</Link>.
        </li>
        <li>
          Snapshots never contain credentials or host secret stores; supply those again each run.
          REPL variables are run-scoped and never persisted; put durable artifacts in the VFS.
        </li>
      </ul>

      <h2 id="run-queue">The run queue</h2>
      <p>
        Every message, schedule and event becomes a run in a queue, which the execution daemon
        works. The queue is in memory by default. That is enough for work the data adapter keeps a
        record of, since it is delivered again after a restart. Messages your application sends
        itself, and work an agent starts with <code>glove_foundry_spawn</code> or{" "}
        <code>glove_foundry_background</code>, have no such record: those that wait for their turn
        are lost with the process, and so is how earlier runs ended.
      </p>
      <p>
        To keep them, give the application a queue adapter of Station&apos;s. On one host, that is a
        SQLite file:
      </p>
      <CodeBlock filename="terminal" language="bash" code={`pnpm add station-adapter-sqlite`} />
      <CodeBlock filename="foundry.application.ts" language="typescript" code={`import { join } from "node:path";
import { FileFoundryDataAdapter, defineApplication } from "glove-foundry";
import { SqliteAdapter } from "station-adapter-sqlite";
import { dataDir } from "./lib/data-dir.js";

export default defineApplication({
  name: "Support",
  data: new FileFoundryDataAdapter({ file: join(dataDir, "foundry.json") }),
  runQueue: () => new SqliteAdapter({ dbPath: join(dataDir, "runs.sqlite") }),
});`} />
      <p>
        The adapter uses <code>better-sqlite3</code>, a native module: with pnpm, allow its build
        with <code>pnpm approve-builds</code>.
      </p>
      <p>
        <code>runQueue</code> is a function, which may be async: every process loads the
        application, and only the one that works the queue opens it: the
        daemon, or in single-process mode the runtime itself.
      </p>
      <p>
        In production, keep the queue in a database, like the rest. Station also has adapters for
        PostgreSQL, MySQL and Redis, and you can write your own by implementing its{" "}
        <code>SignalQueueAdapter</code>. As for every store Foundry relies on, a write it has
        confirmed must survive a crash: see{" "}
        <Link href="/foundry/docs/durability#database-requirements">what the database must provide</Link>.
      </p>
      <p>After a restart:</p>
      <ul>
        <li>
          Runs that waited go on under their own ids, in the order they came, one at a time per
          conversation.
        </li>
        <li>
          A run that was at work has failed, with the reason in its <code>error</code>. While it has
          attempts left (<code>execution.maxAttempts</code> is more than 1), it is tried again under
          the same id instead, so look at its status before you send the work again.
        </li>
        <li>
          Events and schedule occurrences come from the data adapter&apos;s journal, as they do
          without a lasting queue. Runs that waited for them are cancelled, so that nothing is done
          twice.
        </li>
        <li>
          A run that finished just as Foundry stopped counts as finished. What it owes is
          delivered: the result of a delegated task, or a reply to another agent.
        </li>
        <li>
          A <code>glove_foundry_background</code> task with <code>reconvene</code> still reports to
          the shared inbox when it ends, also when the restart cut it off.
        </li>
      </ul>
      <p>
        Use it with a data adapter that lasts: a waiting run whose agent or conversation is gone is
        cancelled. Give each runtime a queue of its own, because a runtime that starts takes
        whatever is in it for what its predecessor left. The queue holds the messages and results of
        runs, so protect it like your transcripts. Runs that ended are deleted after 30 days, and those of a{" "}
        <Link href="/foundry/docs/durable-subagents#lifecycle">durable worker</Link> when it is
        purged.
      </p>

      <h2 id="restart">What survives a restart</h2>
      <table>
        <thead><tr><th>State</th><th>After restart</th></tr></thead>
        <tbody>
          <tr><td>Instances, conversation records, subscriptions, workspace, inbox, tasks, VFS snapshots</td><td>Kept with a durable data adapter; lost with <code>MemoryFoundryDataAdapter</code>.</td></tr>
          <tr><td>Schedules and sleeps</td><td>Re-armed from each activation&apos;s stored <code>nextOccurrenceAt</code> at startup. Paused, completed and cancelled ones stay disarmed. Occurrences that came due but whose run had not finished are delivered again under the same occurrence id (with the bundled adapters, or yours if it has the occurrence methods).</td></tr>
          <tr><td>Transcripts and memory</td><td>Kept only with durable stores and memory adapters.</td></tr>
          <tr><td>Runs that were executing</td><td>Not resumed: the live job process is gone. Send the work again, unless a <a href="#run-queue">run queue</a> that lasts says the run is being tried again.</td></tr>
          <tr><td>Runs that were waiting</td><td>Go on with a <a href="#run-queue">run queue</a> that lasts. Lost otherwise, except for work the data adapter has a record of.</td></tr>
          <tr><td>Inbound events no run had finished with</td><td>Delivered again at startup, in arrival order, with a data adapter that keeps pending inbound events (<code>FileFoundryDataAdapter</code> does; a custom adapter implements the optional <code>putPendingInbound</code>, <code>deletePendingInbound</code> and <code>listPendingInbound</code>). Lost otherwise. The delivery claim still stops a retried webhook from running the event twice.</td></tr>
          <tr><td>Run list and status (<code>/api/runs</code>)</td><td>Kept with a <a href="#run-queue">run queue</a> that lasts; lost otherwise.</td></tr>
          <tr><td>Event history (<code>/api/events</code>)</td><td>Lost by default: the built-in buffer keeps the last <code>observability.maxEvents</code> (10,000) in memory.</td></tr>
          <tr><td>Pending approvals</td><td>Kept with a data adapter that stores approvals and the event journal (<code>FileFoundryDataAdapter</code> does). A run that was waiting on one is not resumed then; the decision, whenever it comes, resumes the conversation at the waiting call. See <Link href="/foundry/docs/approvals#durable">Durable approvals</Link>. Lost otherwise.</td></tr>
          <tr><td>Terminals, and answers no conversation has heard of</td><td>Kept with a data adapter that stores terminals (<code>FileFoundryDataAdapter</code> does). Links go on working once your application is back, and answers are told at startup. A button&apos;s tool call that was interrupted isn&apos;t made twice: the agent is told that nobody knows how it ended.</td></tr>
          <tr><td>Records in caches, secrets in a vault</td><td>Kept by their own stores. A question that a vault was waiting on may expire; the agent hears of it.</td></tr>
          <tr><td>Accounts, routes, bindings</td><td>Re-created from <code>foundry.application.ts</code>. Routes and bindings added at runtime through the API live in an in-memory store unless you supply a durable <code>services</code> layer.</td></tr>
        </tbody>
      </table>
      <p>
        Execution-daemon limits (no remote daemon, no job survival after the control process
        exits, no failover) are covered in{" "}
        <Link href="/foundry/docs/deploy#execution-daemon">Deploy &amp; security</Link>.
      </p>
    </article>
  );
}
