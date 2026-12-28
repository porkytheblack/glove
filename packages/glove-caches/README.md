# glove-caches

Tables an agent designs for itself, for records that last: a shop's invoices, a
team's tasks, the bookings of a week. The agent says which tables and fields there
are. From then on every record is checked against them, a write happens whole or not
at all, and saved queries read the records when no agent is running.

Records stay until somebody deletes them, and they may exist nowhere else. Keep them
where you keep things you can't lose. Terminals of
[`glove-terminals`](../glove-terminals/README.md) show them to people.

```sh
pnpm add glove-caches
```

The protocol itself is in [docs/caches.md](./docs/caches.md), with a table of where the
code keeps each of its rules.

In `glove-foundry`, `caches: true` on a definition does what `mountCaches` does here.
Playbooks can write to an agent's caches there, and follow what changes in them. See
[terminals and caches in Foundry](../glove-foundry/docs/terminals.md).

## An agent that keeps records

```ts
import { Glove } from "glove-core";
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
await glove.processRequest("Ann owes us 4,200 for INV-204, due on 30 December.");
```

`agent` says whose caches these are. An agent never sees those of another, so give each
person or customer an id of their own if their records are theirs alone.

The model gets three tools, and before each request one short line for each cache it has:

| Tool | What the agent does with it |
| --- | --- |
| `glove_cache_define` | Makes a cache, or changes its design |
| `glove_cache_write` | Adds, changes and deletes records |
| `glove_cache_query` | Lists its caches, runs a saved query, or one `SELECT` of its own |

`mountCaches` returns the same caches for your code. These options are there too:

| Option | |
| --- | --- |
| `context` | A function that says what a call belongs to: `{ cause, chain }`. See [Hearing of changes](#hearing-of-changes) |
| `checkDesign` | Asked before a new design is kept. Say what would stop working, such as an open screen, and the change is refused. With [glove-terminals](../glove-terminals/README.md) that is `(design) => terminals.checkDesign(design)` |
| `keepEvents` | Keep every change in the store until you say it was handed on |
| `prime` | Tell the model which caches it has, one short line for each, before every request. On unless you pass `false`. The system prompt stays as you wrote it |
| `delivery` | How those lines reach the model, as in `addContextProvider`. Default `"request"` |
| `include`, `filter` | Which of the tools are offered, as for any tool |

An agent that should use its caches and not design them gets
`include: (tool) => tool.name !== "glove_cache_define"`, and your code calls `define`.
`cacheTools(caches)` gives the three tools alone, for a host that mounts them itself.

## The same without a model

```ts
import { createCaches } from "glove-caches";

const store = new FileCacheStore({ directory: "./data/caches" });
const books = createCaches({ store, agent: "books" });

const made = await books.define({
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
});
if (!made.ok) throw new Error(made.problems.map(({ at, problem }) => `${at}: ${problem}`).join("\n"));

await books.write({
  cache: "shop",
  write: [{ op: "insert", table: "invoices", row: { id: "INV-204", customer: "Ann", total: 4200, due: "2026-12-30" } }],
});

const paid = await books.write({
  cache: "shop",
  key: "payment-8842",
  write: [
    { op: "insert", table: "payments", row: { id: "P-8842", invoice: "INV-204", amount: 4200, at: "2026-12-26T09:12:00Z" } },
    { op: "update", table: "invoices", id: "INV-204", set: { status: "paid", paid_at: "2026-12-26T09:12:00Z" }, if: { status: "unpaid" } },
  ],
});

const unpaid = await books.query({ cache: "shop", query: "unpaid" });
const soon = await books.query({ cache: "shop", query: "due_by", args: { day: "2026-12-31" } });
const sum = await books.query({ cache: "shop", sql: "select sum(amount) as total from payments where invoice = :id", args: { id: "INV-204" } });
```

`define`, `write` and `query` answer with `ok: true`, or with `ok: false` and everything
that is wrong, each with its place. They throw only when the store fails.

```ts
const refused = await books.write({
  cache: "shop",
  write: [{ op: "insert", table: "invoices", row: { id: "INV-205", customer: "Ben", total: "lots", due: "soon" } }],
});
// { ok: false, reason: "invalid", problems: [
//   { at: "write[0].row.total", problem: "Give a number, such as 42.5. This is \"lots\".", table: "invoices", id: "INV-205", field: "total" },
//   { at: "write[0].row.due", problem: "Give a day as YYYY-MM-DD, such as 2026-12-26. This is \"soon\".", table: "invoices", id: "INV-205", field: "due" },
// ] }
```

## Tables and fields

A field is a type, or an object when it needs more: `{ type, optional, default, values, about }`.
It is required unless it is `optional` or has a `default`. `values` limits a text field
to a list. The field `id` tells records apart, unless the table names another one in `key`.
The key is `text` or `integer`, and ids are compared as text: `204` and `"204"` are one record.

| Type | Takes | Keeps |
| --- | --- | --- |
| `text` | Text, a number, true or false | Text |
| `integer` | A whole number, or text that is one: `"42"` | A number |
| `number` | A number, or text that is one: `"4.50"` | A number |
| `boolean` | true or false, or `"true"` and `"false"` | true or false |
| `date` | A day that exists, as `2026-12-26` | The same |
| `timestamp` | A moment with its zone, as `2026-12-26T12:12:00+03:00` | The moment in UTC: `2026-12-26T09:12:00Z` |
| `json` | Any JSON value | The same |

`null` means no value, which an optional field may have. Anything else is refused, and
so is a field the table doesn't have. Names take lower-case letters, digits and `_`, and
that of a cache `-` too. A few words of SQL, such as `select`, can't be names.

## Writing

| Operation | Does | Refused when |
| --- | --- | --- |
| `{ op: "insert", table, row }` | Adds the record | The key is already there |
| `{ op: "update", table, id, set, if? }` | Changes the fields in `set` | There is no such record |
| `{ op: "upsert", table, row, if? }` | Adds the record, or changes those fields of the one that is there | |
| `{ op: "delete", table, id, if? }` | Removes the record | There is no such record |

- **All or nothing.** The operations of one write run in order, each on what the ones
  before it left, and nothing is kept until all of them fit.
- **`key`** makes a write safe to send again. The second time nothing is written, and the
  first reply comes back with `repeated: true` and `writtenAt`. A write that was refused
  doesn't use up its key. `FileCacheStore` remembers keys for 30 days.
- **`if`** lets a change through only while the record still holds those values. When it
  doesn't, `reason` is `"condition"`. For everything else it is `"invalid"`, also when
  both happen.
- A write that leaves every record as it was is `ok` with no `changes`, and no event.

## Reading

`query` runs a saved query by its name, or one `SELECT` in `sql`. Both can only read, and
only the tables of that cache. Arguments are written `:day` and reach the query as
values, never as part of it. `limit` cuts the rows, and then `truncated` and `total` say
how many there were.

The SQL is the part of Postgres that [glove-sql](../glove-sql/README.md) knows: joins,
subqueries, `WITH`, `UNION`, `GROUP BY`, `CASE`, window functions, dates and intervals.
Moments compare by time, whatever their zone. Next to a number, text is read as one, and
a word there is an error and not a wrong answer. Days and moments come back as text.

`now()` and `current_date` are in UTC. For somebody's own day, pass the day as an argument.

A query is checked when it is saved: that it parses, that every table and column exists,
that every argument is declared and used, and that it runs on a few made-up records. A
screen that shows it later doesn't have to find out.

## Changing the design

Send the whole definition again with the next `version`. Any other number is refused, so
two runs can't overwrite each other's design. What happens to records that are there goes
in `steps`, which run in order:

| Change | Step |
| --- | --- |
| A new table or query, or a new field that is `optional` or has a `default` | None. The default fills the records that are there |
| Another name | `{ op: "rename", from: "invoices.total", to: "invoices.amount" }`, or two table names |
| Another type | `{ op: "convert", field: "invoices.total", to: "integer" }` |
| A field or a table taken away | `{ op: "drop", field: "payments.at" }` or `{ op: "drop", table: "payments" }` |

A change without its step is refused, and so is one where a record doesn't convert
exactly, where a record doesn't fit the new design, or where a saved query would stop
working. Until all of it has worked, nothing changes.

```ts
const changed = await books.define({
  cache: "shop",
  version: 2,
  about: "Invoices for the shop",
  tables: {
    invoices: {
      fields: {
        id: "text",
        customer: "text",
        amount: "integer",
        due: "date",
        status: { type: "text", values: ["unpaid", "paid"], default: "unpaid" },
        paid_at: { type: "timestamp", optional: true },
        currency: { type: "text", default: "KES" },
      },
    },
  },
  queries: {
    unpaid: { sql: "select id, customer, amount, currency from invoices where status = 'unpaid' order by due" },
  },
  steps: [
    { op: "rename", from: "invoices.total", to: "invoices.amount" },
    { op: "convert", field: "invoices.amount", to: "integer" },
    { op: "drop", table: "payments" },
  ],
});
```

## Hearing of changes

```ts
const stop = books.watch(async (event) => {
  if (event.kind === "cache.changed") console.log(event.id, event.changes, event.cause, event.chain);
});
```

`watch` hears of every change this process makes to these caches through the same store
object, after it is stored. Make one store and share it. `write` answers once the
listeners are done, so a screen that follows a query is up to date by then. A listener
that fails undoes nothing.

An event names the records and fields that changed, and never what they hold. `cause` says
what began the change, and `chain` lists everything that led to it. Pass both when you
write, and use `extendChain` so that nothing sets itself off again:

```ts
import { extendChain } from "glove-caches";

books.watch(async (event) => {
  if (event.kind !== "cache.changed") return;
  const chain = extendChain(event.chain, "playbook:tidy-up");
  if (!chain) return; // It ran in this chain already.
  await books.write(
    { cache: "shop", write: [{ op: "upsert", table: "invoices", row: { id: "INV-204", customer: "Ann B." } }] },
    { cause: { kind: "playbook", name: "tidy-up" }, chain },
  );
});
```

For changes that another process makes, set `keepEvents`. Each change is then stored in
the same step as its event, so none is lost when a process stops. Read them with
`store.events()`, hand them on, and call `store.settle(agent, event.id)` for each. An event
can reach you twice if the process stops in between, so give what you write a `key`. If
nothing settles them they pile up.

## Checking without a cache

`parseCacheDefinition(input)` reads a definition and gives `{ definition, steps }` or
`{ problems }`. `checkCacheWrite(definition, write)` finds tables, fields and operations
that don't exist in a write whose values come later, such as the one behind a button.
`check({ cache, write })` on your caches does the same against the design as it is now, and
with a `definition` against that one instead.

```ts
import { checkCacheWrite, parseCacheDefinition } from "glove-caches";

const { definition } = parseCacheDefinition({ cache: "tasks", version: 1, tables: { tasks: { fields: { id: "text", done: { type: "boolean", default: false } } } } });
const problems = checkCacheWrite(definition!, [{ op: "update", table: "tasks", id: "{{$item.id}}", set: { finished: true } }]);
// [{ at: "write[0].set.finished", problem: "The table \"tasks\" has no field \"finished\". It has id and done.", … }]
```

## Where caches are kept

There is no default, so nobody finds out late that their records were only in memory.

- **`FileCacheStore`** from `glove-caches/file` keeps one JSON file for each cache. Several
  processes on one machine can use it at once.
- **`MemoryCacheStore`** is for tests and for work that is thrown away.

For anything bigger, write a store on your database. It keeps what it is given and knows
nothing of types, queries or conditions. Only `commit` is hard, because all of it has to
go in, or none of it, and only while the cache is still at the revision `from`. When it
says `false` the change is worked out again on what is there now, which is how two
processes never lose each other's writes. A commit holds the rows that changed, and not
the whole cache, unless the design changed.

This one is for Postgres:

```sql
create table caches (
  agent text, cache text, revision integer not null, definition json not null,
  created text not null, updated text not null,
  primary key (agent, cache)
);
create table cache_records (
  agent text, cache text, name text, id text, place bigserial, record json not null,
  primary key (agent, cache, name, id),
  foreign key (agent, cache) references caches on delete cascade
);
create table cache_receipts (
  agent text, cache text, key text, receipt json not null,
  primary key (agent, cache, key),
  foreign key (agent, cache) references caches on delete cascade
);
create table cache_events (
  agent text, cache text, id text, place bigserial, event json not null,
  primary key (agent, id),
  foreign key (agent, cache) references caches on delete cascade
);
```

```ts
import type { Pool } from "pg";
import { recordId, type CacheCommit, type CacheStore } from "glove-caches";

export class PostgresCacheStore implements CacheStore {
  readonly identifier = "postgres";

  constructor(private readonly pool: Pool) {}

  async commit({ agent, cache, from, revision, at, put, remove, definition, tables, receipt, event }: CacheCommit): Promise<boolean> {
    const client = await this.pool.connect();
    const run = async (sql: string, ...values: unknown[]) => (await client.query(sql, values)).rowCount ?? 0;
    const add = (name: string, id: string, record: unknown) => run(
      `insert into cache_records (agent, cache, name, id, record) values ($1, $2, $3, $4, $5)
       on conflict (agent, cache, name, id) do update set record = excluded.record`, agent, cache, name, id, JSON.stringify(record));
    let done = false;
    try {
      await run("begin");
      // This locks the row. A commit that comes at the same moment waits for it, and then finds another revision.
      const current = from === null
        ? await run("insert into caches values ($1, $2, $3, $4, $5, $5) on conflict do nothing", agent, cache, revision, JSON.stringify(definition), at)
        : await run("update caches set revision = $4, updated = $5, definition = coalesce($6, definition) where agent = $1 and cache = $2 and revision = $3",
          agent, cache, from, revision, at, definition ? JSON.stringify(definition) : null);
      if (!current) return false;
      if (receipt && !await run("insert into cache_receipts values ($1, $2, $3, $4) on conflict do nothing", agent, cache, receipt.key, JSON.stringify(receipt))) return false;
      if (definition && tables) {
        await run("delete from cache_records where agent = $1 and cache = $2", agent, cache);
        for (const [name, records] of Object.entries(tables)) {
          for (const record of records) await add(name, recordId(definition.tables[name], record), record);
        }
      }
      for (const { table, id, record } of put) await add(table, id, record);
      for (const { table, id } of remove) await run("delete from cache_records where agent = $1 and cache = $2 and name = $3 and id = $4", agent, cache, table, id);
      if (event) await run("insert into cache_events (agent, cache, id, event) values ($1, $2, $3, $4)", agent, cache, event.id, JSON.stringify(event));
      done = true;
      return true;
    } finally {
      await run(done ? "commit" : "rollback").finally(() => client.release());
    }
  }

  /** One statement reads one moment, so the records are never of another revision than the cache. */
  async load(agent: string, cache: string) {
    const { rows: [row] } = await this.pool.query(
      `select c.*, (select json_agg(json_build_array(name, record) order by place) from cache_records r where r.agent = c.agent and r.cache = c.cache) as list
       from caches c where agent = $1 and cache = $2`, [agent, cache]);
    if (!row) return null;
    const { list, ...stored } = row;
    const tables = Object.fromEntries(Object.keys(stored.definition.tables).map((name): [string, Record<string, unknown>[]] => [name, []]));
    for (const [name, record] of list ?? []) tables[name].push(record);
    return { ...stored, tables };
  }

  async list(agent?: string, cache?: string) {
    const { rows } = await this.pool.query(
      `select c.*, (select json_object_agg(name, n) from (
         select name, count(*) as n from cache_records r where r.agent = c.agent and r.cache = c.cache group by name) counted) as counts
       from caches c where ($1::text is null or agent = $1) and ($2::text is null or cache = $2)`, [agent ?? null, cache ?? null]);
    return rows.map(({ counts, ...info }) => ({ ...info, records: Object.fromEntries(Object.keys(info.definition.tables).map((name) => [name, counts?.[name] ?? 0])) }));
  }

  async info(agent: string, cache: string) {
    return (await this.list(agent, cache))[0] ?? null;
  }

  async receipt(agent: string, cache: string, key: string) {
    const { rows } = await this.pool.query("select receipt from cache_receipts where agent = $1 and cache = $2 and key = $3", [agent, cache, key]);
    return rows[0]?.receipt ?? null;
  }

  async remove(agent: string, cache: string) {
    return (await this.pool.query("delete from caches where agent = $1 and cache = $2", [agent, cache])).rowCount === 1;
  }

  async events(agent?: string) {
    return (await this.pool.query("select agent, event from cache_events where $1::text is null or agent = $1 order by (event->>'at')::timestamptz, place", [agent ?? null])).rows;
  }

  async settle(agent: string, eventId: string) {
    await this.pool.query("delete from cache_events where agent = $1 and id = $2", [agent, eventId]);
  }
}
```

- Use `json` and not `jsonb`, which gives an object back with its fields in another order.
- An agent chooses the names, ids and keys, so always pass them as parameters.
- `info` can be left out. With it, a cache that hasn't changed isn't loaded again.
- A key has to be kept for 30 days or more. Delete older ones when it suits you.

[`tests/store-contract.ts`](./tests/store-contract.ts) checks everything a store has to do.
Run your own through it.

## What an agent should know

The tools tell the model this already. It is here for whoever writes instructions of their own.

- A cache is for things there are many of and that change. A note or a preference belongs
  in memory.
- Use `if` when a change rests on something that was read earlier. When it no longer
  holds, look at the record again before deciding. Don't send the write without the `if`.
- Give a `key` to a write that comes from something that can arrive twice, and name it
  after that thing: `payment-8842`. Never use one again for something new.
- Let the query count and add up. The model is shown 200 rows at most.
- Phone numbers and order numbers are `text`. For money that has to add up to the cent,
  keep cents in an `integer`.
- Look at the design before changing it, and send all of it back.

## Limits

- `FileCacheStore` reads and writes a whole cache at a time. It suits one machine and
  thousands of records, not millions. With 10,000 records in a cache, a write takes about
  25 ms on a laptop and a query about 10 ms.
- Queries run in your process, on all the records of the cache in memory, whatever the
  store. One that would read more than 3 million rows, or pairs of rows, is stopped, which
  takes about a second. Regular expressions (`~`) are refused, because a short one can hold
  the process for hours. `LIKE` and `ILIKE` can't.
- glove-sql is a part of Postgres and not all of it. Dividing two integers gives a
  fraction, for one. Its [AUDIT.md](../glove-sql/AUDIT.md) lists the differences.
- Numbers are JavaScript numbers. A whole number with more digits than they can keep is
  refused, and the far decimals of a fraction are rounded.
- A `json` field is replaced whole. An operation can't change a part of it.
- `cache.designed`, the event of a new design, reaches the listeners in this process and
  isn't kept for others.
- Whoever holds a `Caches` can read and write every cache of that agent. Who may see,
  correct, export or delete records is up to your application. `store.remove(agent, cache)`
  deletes a cache, and an agent has no tool for that.
- What is wrong with a write is said with the value that didn't fit, so mind where you log it.
