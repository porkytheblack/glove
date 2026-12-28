# glove-sql

A **zero-dependency, pure-JS Postgres-subset SQL engine.** Tables are built at
runtime from whatever data you ingest (no fixed schema), and a small engine —
tokenizer → recursive-descent parser → evaluator — runs a defined subset of
Postgres over them. The whole store serialises to bytes and back ("computation as
a value"), with none of a real database's data-dir overhead.

It is the default backend for [`glove-scratchpad`](../glove-scratchpad), extracted
into its own package so the SQL surface can be tested and grown independently.

```ts
import { MemoryBackend } from "glove-sql";

const db = await MemoryBackend.create();
await db.exec(`CREATE TABLE "t" ("id" bigint, "name" text, "score" double precision)`);
await db.query(`INSERT INTO "t" VALUES ($1,$2,$3),($4,$5,$6)`, [1, "Ada", 9.5, 2, "Linus", 8.0]);

const { rows } = await db.query(
  `SELECT name, ROW_NUMBER() OVER (ORDER BY score DESC) AS rank FROM "t"`,
);
// → [{ name: "Ada", rank: 1 }, { name: "Linus", rank: 2 }]

const bytes = await db.dump();                     // serialise…
const restored = await MemoryBackend.create({ load: bytes }); // …and restore
```

## What it covers

| Area | Supported |
| --- | --- |
| **DDL** | `CREATE TABLE [IF NOT EXISTS]`, `CREATE TABLE … AS <select>`, `DROP TABLE [IF EXISTS] … [CASCADE]` |
| **DML** | `INSERT … VALUES (…), (…)`, `DELETE … [WHERE …]` (with `$n` params) |
| **Joins** | `INNER` / `LEFT` / `RIGHT` / `FULL` / `CROSS` |
| **Clauses** | `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY`, `LIMIT`, `OFFSET` (ORDER/GROUP by alias or ordinal; `LIMIT $n` and `OFFSET $n` take a parameter), `WITH` (CTEs) |
| **Set ops** | `UNION` / `UNION ALL` / `INTERSECT` / `EXCEPT` |
| **Subqueries** | scalar `(SELECT …)`, `IN (SELECT …)`, `EXISTS` / `NOT EXISTS` — including correlated |
| **Expressions** | `CASE`, `BETWEEN`, `IN`, `IS [NOT] NULL`, `CAST(x AS t)` / `::t`, jsonb `->` / `->>` |
| **Aggregates** | `count` / `sum` / `avg` / `min` / `max`, with `FILTER (WHERE …)` |
| **Windows** | `row_number`, `rank`, `dense_rank`, aggregate `OVER (PARTITION BY … ORDER BY …)`, `lag` / `lead`, `first_value` |
| **Functions** | `coalesce`, `nullif`, `round`, `floor`, `ceil`, `abs`, `sqrt`, `power`, `mod`, `greatest`, `least`, `lower`, `upper`, `length`, `trim`, `substr`, `replace`, `concat`, `strpos`, … |

Anything outside the subset throws a clear error rather than silently
mis-answering. For the long tail (recursive CTEs, `GROUPING SETS`, `DISTINCT ON`,
explicit window frames, …) bring a real Postgres backend.

## API

```ts
interface SqlBackend {
  query(sql: string, params?: unknown[]): Promise<SqlResult>;
  exec(sql: string): Promise<void>;
  dump(): Promise<Uint8Array>;
  close(): Promise<void>;
}
interface SqlResult { rows: Record<string, unknown>[]; fields: { name: string }[] }

class MemoryBackend implements SqlBackend {
  static create(opts?: {
    load?: Uint8Array;                 // what dump() gave
    tables?: MemoryTable[];            // start with { name, columns, rows }, without CREATE TABLE and INSERT
    now?: () => Date;                  // what now() and current_date answer, asked once per query
    strict?: boolean;                  // answer as Postgres does; see below
    maxRowsRead?: number;              // stop a query that reads more rows than this
    catalogProvider?: () => CatalogTable[];
  }): Promise<MemoryBackend>;
}

function inspectQuery(sql: string, tables: QueryTable[]): QueryShape;
function namedParameters(sql: string): { sql: string; names: string[] };
```

### Queries you didn't write: `strict` and `maxRowsRead`

By default a few things are answered in the engine's own way: text compares letter
by letter whatever it holds, so `total > '9'` leaves out 10, and `sum` over a word
is `NaN`. With `strict: true` those follow Postgres, or are an error:

- Text is read by what it holds. Next to a number, `'9'` is a number, and a word is
  an error. Moments compare by time (`'2026-12-26T12:00:00+03:00'` equals
  `'2026-12-26T09:00:00Z'`), `at::date` gives the day, and `due + 7` and
  `current_date - due` count in days.
- A condition is true, false or NULL. `WHERE data->>'open'` is text, so it is an
  error: write `data->>'open' = 'true'`.
- `NOT`, `AND` and `OR` over NULL stay NULL in a grouped query, a `RIGHT` or `FULL
  JOIN` works with no rows on the left, and a cast to an integer rounds.
- Joins and subqueries on `a.x = b.y` look rows up and don't compare every pair, so
  joining two tables of a few thousand rows by id takes milliseconds.

`maxRowsRead` stops a query that would hold the process for long, such as a `CROSS
JOIN` of two big tables. Joins count every pair they compare. It can't stop a regular
expression, and a short one can take hours, so look at `regularExpressions` in what
`inspectQuery` gives before you run one that somebody else wrote.

### Checking a query without running it

`inspectQuery` parses one statement and looks up every name in it: aliases, joins,
CTEs, subqueries and what they take from outside, set operations, `*`, and output
names in `ORDER BY` and `GROUP BY`. It throws an error that names the first thing
that is missing or can't work, whether or not the tables hold any rows, which makes
it the check for a query that is saved now and run later.

```ts
import { inspectQuery, namedParameters } from "glove-sql";

const tables = [{ name: "invoices", columns: [{ name: "id" }, { name: "due" }] }];

inspectQuery("SELECT id FROM invoices WHERE due <= $1", tables);
// → { kind: "select", columns: ["id"], tables: ["invoices"], params: [1] }
inspectQuery("SELECT id FROM invoices ORDER BY dew", tables);
// throws: MemoryBackend: column "dew" does not exist
```

It also refuses what the engine reads and then answers in another way than Postgres,
such as `INTERSECT ALL` or `DESC NULLS LAST`, and says what to write instead.

`namedParameters` turns `:name` into `$1`, `$2` and so on, and tells which name each
stands for. It reads the SQL as the engine does, so `'10:30'`, `::date` and comments
are left alone.

```ts
namedParameters("SELECT id FROM invoices WHERE due <= :day LIMIT :n");
// → { sql: "SELECT id FROM invoices WHERE due <= $1 LIMIT $2", names: ["day", "n"] }
```

## License

MIT
