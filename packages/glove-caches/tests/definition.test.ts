import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCaches, MemoryCacheStore, parseCacheDefinition, type CacheDefinition, type CacheProblem } from "../src/index.js";
import { accepted, places, rows, said, SHOP } from "./support.js";

function parsed(input: unknown): CacheDefinition {
  const { definition, problems } = parseCacheDefinition(input);
  assert.ok(definition, said(problems ?? []).join("\n"));
  return definition;
}

function wrong(input: unknown): ReadonlyArray<CacheProblem> {
  const { problems } = parseCacheDefinition(input);
  assert.ok(problems, "expected this definition to be refused");
  return problems;
}

/** A definition with one table, to try one thing on. */
const table = (fields: unknown, more: Record<string, unknown> = {}) => ({ cache: "c", version: 1, tables: { t: { fields, ...more } } });
const query = (sql: unknown, more: Record<string, unknown> = {}) => ({ ...SHOP, queries: { q: { sql, ...more } } });

describe("a definition", () => {
  it("is kept with every short form written out", () => {
    assert.deepEqual(parsed(SHOP), {
      cache: "shop",
      version: 1,
      about: "Invoices and payments for the shop",
      tables: {
        invoices: {
          key: "id",
          fields: {
            id: { type: "text" },
            customer: { type: "text" },
            total: { type: "number" },
            due: { type: "date" },
            status: { type: "text", values: ["unpaid", "paid"], default: "unpaid" },
            paid_at: { type: "timestamp", optional: true },
          },
        },
        payments: { key: "id", fields: { id: { type: "text" }, invoice: { type: "text" }, amount: { type: "number" }, at: { type: "timestamp" } } },
      },
      queries: {
        unpaid: {
          about: "Invoices still to be paid, soonest due first",
          sql: "select id, customer, concat('KES ', total) as total, due from invoices where status = 'unpaid' order by due",
          args: {},
        },
        due_by: { about: "Unpaid invoices due by a given day", sql: "select id, customer, total from invoices where status = 'unpaid' and due <= :day", args: { day: "date" } },
      },
    });
    assert.deepEqual(parseCacheDefinition(SHOP).steps, []);
  });

  it("reads the same when it is written out again", () => {
    assert.deepEqual(parsed(parsed(SHOP)), parsed(SHOP));
  });

  it("needs no queries, no about, and takes null for what is left out", () => {
    const bare = { cache: "c", version: 7, tables: { t: { key: "id", fields: { id: { type: "text" } } } }, queries: {} };
    assert.deepEqual(parsed(table({ id: "text" }, {})), { ...bare, version: 1 });
    assert.deepEqual(parsed({ ...table({ id: { type: "text", optional: null, values: null, about: null } }, { key: null, about: null }), version: 7, about: null, queries: null, steps: null }), bare);
    assert.deepEqual(parsed({ ...table({ id: { type: "text", optional: false } }), version: 7, about: "  " }), bare);
  });

  it("has a default in the form the field keeps", () => {
    const { fields } = parsed(table({ id: "text", n: { type: "number", default: "4.50" }, at: { type: "timestamp", default: "2026-12-26T12:00:00+03:00" }, open: { type: "boolean", default: "false" }, o: { type: "json", default: { a: [1] } } })).tables.t;
    assert.deepEqual([fields.n.default, fields.at.default, fields.open.default, fields.o.default], [4.5, "2026-12-26T09:00:00Z", false, { a: [1] }]);
  });

  it("is refused with a place and a reason", () => {
    const cases: Array<[unknown, ...string[]]> = [
      [undefined, "definition: Give the definition as an object with cache, version, tables and queries. This is empty."],
      [[SHOP], "definition: Give the definition as an object with cache, version, tables and queries. This is a list."],
      [{ ...SHOP, cache: undefined }, "cache: Name the cache. This is empty."],
      [{ ...SHOP, cache: "../shop" }, `cache: "../shop" can't be the name of a cache. Start with a lower-case letter, and use only lower-case letters, digits and _ or -.`],
      [{ ...SHOP, version: 0 }, "version: Give a whole number from 1 up. This is 0."],
      [{ ...SHOP, version: 1.5 }, "version: Give a whole number from 1 up. This is 1.5."],
      [{ ...SHOP, version: "1" }, `version: Give a whole number from 1 up. This is "1".`],
      [{ ...SHOP, about: 5 }, "about: Say what it is for in text. This is 5."],
      [{ ...SHOP, table: {} }, `table: A definition has no "table". It can have cache, version, about, tables, queries and steps.`],
      [{ cache: "c", version: 1 }, "tables: Give the tables as an object of names, each with its fields. This is empty."],
      [{ cache: "c", version: 1, tables: {} }, "tables: A cache needs at least one table."],
      [{ cache: "c", version: 1, tables: { t: "text" } }, `tables.t: Give the fields of the table as an object, such as { "fields": { "id": "text" } }. This is "text".`],
      [{ cache: "c", version: 1, tables: { t: { id: "text" } } }, `tables.t.fields: Give the fields of the table as an object, such as { "fields": { "id": "text" } }. This is empty.`],
      [table({ id: "text" }, { feilds: {} }), `tables.t.feilds: A table has no "feilds". It can have about, key and fields.`],
      [table({ id: "text", Total: "number" }), `tables.t.fields.Total: "Total" can't be the name of a field. Start with a lower-case letter, and use only lower-case letters, digits and _.`],
      [table({ id: "text", total: "money" }), `tables.t.fields.total: "money" isn't a type. A field is text, integer, number, boolean, date, timestamp or json.`],
      [table({ id: "text", total: {} }), "tables.t.fields.total.type: Give its type. A field is text, integer, number, boolean, date, timestamp or json."],
      [table({ id: "text", total: 5 }), "tables.t.fields.total: Give the type of the field, or an object with its type. This is 5."],
      [table({ id: "text", total: { type: "number", required: true } }), `tables.t.fields.total.required: A field has no "required". It can have type, optional, default, values and about.`],
      [table({ id: "text", total: { type: "number", optional: "yes" } }), `tables.t.fields.total.optional: Give true or false. This is "yes".`],
      [table({ id: "text", total: { type: "number", default: "lots" } }), `tables.t.fields.total.default: Give a number, such as 42.5. This is "lots".`],
      [table({ id: "text", total: { type: "number", default: null } }), "tables.t.fields.total.default: A default can't be empty. Leave it out, and make the field optional if a record may do without it."],
      [table({ id: "text", s: { type: "number", values: ["1"] } }), "tables.t.fields.s.values: Only a text field can be limited to values, and this one is number."],
      [table({ id: "text", s: { type: "text", values: [] } }), "tables.t.fields.s.values: List the values the field may hold. This is an empty list."],
      [table({ id: "text", s: { type: "text", values: ["a", "b", "a"] } }), `tables.t.fields.s.values[2]: "a" is in the list twice.`],
      [table({ id: "text", s: { type: "text", values: ["a", null] } }), "tables.t.fields.s.values[1]: Give text. This is empty."],
      [table({ id: "text", s: { type: "text", values: ["a", "b"], default: "c" } }), `tables.t.fields.s.default: The default has to be one of the values: "a", "b". This is "c".`],
      [{ ...SHOP, queries: ["select 1"] }, "queries: Give the queries as an object of names, each with its sql. This is a list."],
      [{ ...SHOP, queries: { q: "select 1" } }, `queries.q: Give the query as an object with its sql. This is "select 1".`],
      [query(" "), `queries.q.sql: Write the query as one SELECT. This is " ".`],
      [query("select 1 as one", { arguments: {} }), `queries.q.arguments: A query has no "arguments". It can have about, sql and args.`],
      [query("select 1 as one", { args: ["day"] }), `queries.q.args: Give the arguments as an object of names and types, such as { "day": "date" }. This is a list.`],
      [query("select id from invoices where due = :day", { args: { day: "day" } }), `queries.q.args.day: "day" isn't a type. A field is text, integer, number, boolean, date, timestamp or json.`],
    ];
    for (const [input, ...expected] of cases) assert.deepEqual(said(wrong(input)), expected);
  });

  it("is told everything that is wrong at once", () => {
    const problems = wrong({
      cache: "Shop", version: 0, extra: 1,
      tables: { invoices: { key: "nr", fields: { id: "text", total: "money" } }, select: { fields: { id: "text" } } },
      queries: { a: { sql: "select nope from invoices" }, b: { sql: "select id from invoices where id = :x", args: { y: "date" } } },
    });
    assert.deepEqual(problems.map((problem) => problem.at), [
      "extra", "cache", "version", "tables.invoices.fields.total", "tables.invoices.key", "tables.select", "queries.a.sql", "queries.b.args.x", "queries.b.args.y",
    ]);
    assert.deepEqual([problems[3].table, problems[3].field], ["invoices", "total"]);
  });
});

describe("the key of a table", () => {
  it("is id unless the table names another", () => {
    assert.equal(parsed(table({ id: "integer" })).tables.t.key, "id");
    assert.equal(parsed(table({ nr: "text", id: "text" }, { key: "nr" })).tables.t.key, "nr");
  });

  it("has to be there, be text or integer, and be given for every record", () => {
    const cases: Array<[unknown, string]> = [
      [table({ nr: "text" }), `tables.t.fields: The table has no field "id" to tell its records apart. Add it, or name another field in "key".`],
      [table({ id: "text" }, { key: "nr" }), `tables.t.key: The table has no field "nr" to tell its records apart. Add it, or name another field in "key".`],
      [table({ id: "text" }, { key: ["id"] }), "tables.t.key: Name the field that tells records apart. This is a list."],
      [table({ id: "number" }), "tables.t.fields.id: This is the key of the table, so it has to be text or integer. It is number."],
      [table({ id: { type: "text", optional: true } }), "tables.t.fields.id.optional: This is the key of the table, so every record needs it."],
      [table({ id: { type: "text", default: "x" } }), "tables.t.fields.id.default: This is the key of the table, so it can't have a default: two records would get the same one."],
    ];
    for (const [input, expected] of cases) assert.deepEqual(said(wrong(input)), [expected]);
  });

  it("isn't reported missing when it is there and can't be read", () => {
    assert.deepEqual(wrong(table({ id: "uuid" })).map((problem) => problem.at), ["tables.t.fields.id"]);
  });
});

describe("names", () => {
  it("are lower case, and a cache can have - in its own", () => {
    for (const name of ["a", "shop", "shop_2", "shop-2024", "x".repeat(64)]) assert.equal(parsed({ ...SHOP, cache: name }).cache, name);
    for (const name of ["", "Shop", "2shop", "-shop", "_shop", "my shop", "shöp", "shop;", "a.b", "x".repeat(65)]) assert.deepEqual(places({ ok: false, problems: wrong({ ...SHOP, cache: name }) }), ["cache"], name);
    assert.deepEqual(places({ ok: false, problems: wrong({ cache: "c", version: 1, tables: { "a-b": { fields: { "c-d": "text", id: "text" } } } }) }), ["tables.a-b", "tables.a-b.fields.c-d"]);
    assert.deepEqual(places({ ok: false, problems: wrong({ ...SHOP, queries: { "by day": { sql: "select id from invoices" } } }) }), ["queries.by day"]);
    assert.deepEqual(places({ ok: false, problems: wrong(query("select id from invoices where due = :Day", { args: { Day: "date" } })) }), ["queries.q.args.Day"]);
  });

  // Whatever SQL knows as a word has to be refused, or work without quotes.
  it("that mean something in SQL are refused, and every other word works in a query", async () => {
    const words = `all analyse analyze and any array as asc asymmetric authorization avg between bigint binary bit boolean both by case cast char character check
      coalesce collate collation column concurrently constraint count create cross cube current current_catalog current_date current_role current_schema
      current_time current_timestamp current_user date day dec decimal default deferrable delete desc distinct do drop else end epoch escape except exists explain extract
      false fetch filter first float following for foreign freeze from full grant greatest group grouping having hour ilike in index initially inner inout insert int
      integer intersect interval into is isnull join json key language last lateral leading least left like limit localtime localtimestamp max merge min minute month national
      natural nchar next no none normalize not notnull now null nullif nulls numeric of offset on only open or order out outer over overlaps overlay partition
      placing position preceding precision primary range real recursive references returning right rollup row row_number rows schema second select session_user set setof similar smallint
      some string_agg substring sum symmetric system_user table tables tablesample text then time timestamp to trailing treat trim true type unbounded union unique update user using
      values varchar variadic verbose view when where window with within without year zone constructor`.split(/\s+/);
    const refused: string[] = [];
    for (const word of words) {
      const definition = {
        cache: "c", version: 1,
        tables: { [word]: { fields: { id: "text", [word]: "text" } }, plain: { fields: { id: "text", other: "text" } } },
        queries: {
          named: { sql: `select ${word}, ${word}.${word} as again, count(*) as n from ${word} where ${word} = 'x' group by ${word} order by ${word}` },
          joined: { sql: `select t.${word} from plain p join ${word} t on t.${word} = p.other order by t.${word}` },
        },
      };
      const { problems } = parseCacheDefinition(definition);
      if (problems?.every((problem) => /means something in SQL/.test(problem.problem) || problem.at.startsWith("queries."))) {
        refused.push(word);
        continue;
      }
      assert.equal(problems, undefined, `${word}: ${said(problems ?? []).join(" ")}`);
      const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
      accepted(await caches.define(definition));
      accepted(await caches.write({ cache: "c", write: [{ op: "insert", table: word, row: { id: "1", [word]: "x" } }, { op: "insert", table: "plain", row: { id: "1", other: "x" } }] }));
      assert.deepEqual(accepted(await caches.query({ cache: "c", query: "named" })).rows, [{ [word]: "x", again: "x", n: 1 }], word);
      assert.deepEqual(accepted(await caches.query({ cache: "c", query: "joined" })).rows, [{ [word]: "x" }], word);
    }
    assert.deepEqual(refused, ["case", "current_date", "current_time", "current_timestamp", "distinct", "false", "not", "null", "on", "select", "true", "when", "with"]);
  });

  it("that every object seems to have are names like any other", async () => {
    const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    const definition = { cache: "constructor", version: 1, tables: { constructor: { fields: { id: "text" } } }, queries: { constructor: { sql: "select id from constructor" } } };
    accepted(await caches.define(definition));
    accepted(await caches.write({ cache: "constructor", write: [{ op: "insert", table: "constructor", row: { id: "1" } }] }));
    assert.deepEqual(accepted(await caches.query({ cache: "constructor", query: "constructor" })).rows, [{ id: "1" }]);

    const shop = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    accepted(await shop.define(SHOP));
    assert.deepEqual(places(await shop.write({ cache: "shop", write: [{ op: "insert", table: "constructor", row: { id: "1" } }] })), ["write[0].table"]);
    assert.deepEqual(places(await shop.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "1", set: { constructor: "x" } }] })), ["write[0].set.constructor", "write[0].id"]);
    assert.deepEqual(places(await shop.query({ cache: "shop", query: "constructor" })), ["query"]);
    assert.deepEqual(places(await shop.query({ cache: "shop", query: "unpaid", args: { constructor: "x" } })), ["args.constructor"]);
    assert.equal(await shop.definition("constructor"), undefined);
    // From JSON, this is a name of its own too.
    assert.deepEqual(wrong(JSON.parse(`{ "cache": "c", "version": 1, "tables": { "__proto__": { "fields": { "id": "text", "__proto__": "text" } } } }`)).map((problem) => problem.at), ["tables.__proto__", "tables.__proto__.fields.__proto__"]);
  });
});

describe("a saved query", () => {
  const sql = (text: string, args?: Record<string, string>) => said(wrong(query(text, args ? { args } : {})));

  it("is one SELECT, and can only read", () => {
    const readOnly = ["queries.q.sql: A query can only read, so it has to be one SELECT."];
    for (const text of [
      "insert into invoices (id) values ('x')", "update invoices set total = 0", "delete from invoices", "drop table invoices", "create table other (id text)",
      "create table other as select * from invoices", "begin", "explain select id from invoices",
    ]) assert.deepEqual(sql(text), readOnly, text);
    assert.match(sql("select id from invoices; delete from invoices")[0], /has to be one SELECT\. Expected one statement and found 2\.$/);
    assert.match(sql("truncate invoices")[0], /has to be one SELECT\. Unsupported statement/);
    assert.match(sql("with gone as (delete from invoices returning id) select id from gone")[0], /^queries\.q\.sql: Expected 'SELECT'/);
    assert.match(sql("-- only a comment")[0], /has to be one SELECT/);
  });

  it("can be long: WITH, joins, subqueries and set operations", () => {
    parsed(query(`
      with owed as (select i.customer, sum(i.total) as total from invoices i where i.status = 'unpaid' group by i.customer),
           paid as (select i.customer, sum(p.amount) as total from payments p join invoices i on i.id = p.invoice group by i.customer)
      select o.customer, o.total - coalesce(p.total, 0) as open from owed o left join paid p on p.customer = o.customer
      where exists (select 1 from invoices i where i.customer = o.customer and i.due < current_date)
      union all select 'nobody', 0 order by open desc limit 10;
    `));
  });

  it("reads the tables of its own cache and nothing else", () => {
    assert.deepEqual(sql("select id from customers"), [`queries.q.sql: There is no table "customers". This cache has invoices and payments.`]);
    assert.deepEqual(sql("select table_name from information_schema.tables"), [`queries.q.sql: A query can only read the tables of its cache: invoices and payments. "information_schema.tables" isn't one of them.`]);
    assert.deepEqual(sql("select id from invoices where id in (select column_name from information_schema.columns)"), [`queries.q.sql: A query can only read the tables of its cache: invoices and payments. "information_schema.columns" isn't one of them.`]);
    assert.match(sql("select id from other.invoices")[0], /There is no table "other\.invoices"/);
  });

  it("names columns that are there, though no record is", () => {
    assert.deepEqual(sql("select id, amount from invoices"), [`queries.q.sql: There is no column "amount". invoices has id, customer, total, due, status and paid_at.`]);
    assert.deepEqual(sql("select i.id from invoices i join payments p on p.bill = i.id"), [
      `queries.q.sql: There is no column "p.bill". invoices has id, customer, total, due, status and paid_at. payments has id, invoice, amount and at.`,
    ]);
    for (const text of [
      "select id from invoices where nope = 1", "select id from invoices order by nope", "select status from invoices group by nope", "select id from invoices where id in (select nope from payments)",
      "select id from (select customer from invoices) t", "with a as (select id from invoices) select customer from a", "select id from invoices union select nope from payments",
    ]) assert.match(sql(text)[0], /There is no column/, text);
  });

  it("declares the arguments it uses, and uses the ones it declares", () => {
    assert.deepEqual(sql("select id from invoices where due <= :day"), [`queries.q.args.day: The query uses :day. Declare it in args with its type, such as { "day": "text" }.`]);
    assert.deepEqual(sql("select id from invoices", { day: "date" }), ["queries.q.args.day: The query doesn't use :day. Take it out of args, or use it."]);
    assert.match(sql("select id from invoices where due <= $1", { day: "date" })[0], /write \$1 as :name too/);
    parsed(query("select id from invoices where due <= :day or paid_at::date = :day limit :n", { args: { day: "date", n: "integer" } }));
  });

  it("has no arguments in strings, casts and comments", () => {
    parsed(query("select id, '10:30' as open, ':day' as text, paid_at::date as paid -- :day\n from invoices /* :day */ where customer <> 'a :b'"));
  });

  it("isn't checked against a table that can't be read, and is against one with a wrong field", () => {
    assert.deepEqual(wrong({ cache: "c", version: 1, tables: { t: { fields: 5 } }, queries: { q: { sql: "select id from t" } } }).map((problem) => problem.at), ["tables.t.fields"]);
    assert.deepEqual(wrong({ ...table({ id: "text", total: "money" }), queries: { q: { sql: "select id, total, nope from t" } } }).map((problem) => problem.at), ["tables.t.fields.total", "queries.q.sql"]);
    // A name with the characters of a pattern in it is only a name that can't be.
    assert.deepEqual(wrong({ cache: "c", version: 1, tables: { "t(": { fields: { id: "text" } } }, queries: { q: { sql: "select nope from t" } } }).map((problem) => problem.at), ["tables.t(", "queries.q.sql"]);
  });
});

describe("steps", () => {
  const steps = (...list: unknown[]) => ({ ...SHOP, version: 2, steps: list });

  it("come back beside the definition, in order", () => {
    const list = [
      { op: "rename", from: "invoices.total", to: "invoices.amount" }, { op: "rename", from: "invoices", to: "bills" },
      { op: "convert", field: "invoices.total", to: "integer" }, { op: "drop", field: "payments.at" }, { op: "drop", table: "payments" },
    ];
    assert.deepEqual(parseCacheDefinition(steps(...list)).steps, list);
  });

  it("are refused with a place and a reason", () => {
    const cases: Array<[unknown, ...string[]]> = [
      ["rename", `steps[0]: Give a step as an object with its op. This is "rename".`],
      [{ op: "move" }, `steps[0].op: A step is rename, convert or drop. This is "move".`],
      [{ op: "rename", from: "invoices.total", to: "amount" }, `steps[0].to: Name a field, such as invoices.total. This is "amount".`],
      [{ op: "rename", from: "invoices", to: "bills.id" }, `steps[0].to: Name a table, such as invoices. This is "bills.id".`],
      [{ op: "rename", from: "a.b.c", to: "a.b" }, `steps[0].from: Name a table or a field, such as invoices, or invoices.total for a field. This is "a.b.c".`],
      [{ op: "rename", field: "invoices.total", to: "invoices.amount" }, `steps[0].field: A rename has no "field". It can have op, from and to.`, "steps[0].from: Name a table or a field, such as invoices, or invoices.total for a field. This is empty."],
      [{ op: "convert", field: "invoices", to: "integer" }, `steps[0].field: Name a field, such as invoices.total. This is "invoices".`],
      [{ op: "convert", field: "invoices.total", to: "int" }, `steps[0].to: "int" isn't a type. A field is text, integer, number, boolean, date, timestamp or json.`],
      [{ op: "drop" }, "steps[0].field: Name a field, such as invoices.total. This is empty."],
      [{ op: "drop", table: "invoices.total" }, `steps[0].table: Name a table, such as invoices. This is "invoices.total".`],
      [{ op: "drop", table: "payments", field: "invoices.total" }, "steps[0]: Drop a field or a table in one step, not both."],
    ];
    for (const [step, ...expected] of cases) assert.deepEqual(said(wrong(steps(step))), expected);
    assert.deepEqual(said(wrong({ ...SHOP, steps: { op: "drop" } })), ["steps: Give the steps as a list. This is an object."]);
  });
});

it("the queries of the specification give what they say", async () => {
  const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
  accepted(await caches.define(SHOP));
  assert.deepEqual(await rows(caches, "select count(*) as n from invoices"), [{ n: 0 }]);
  accepted(await caches.write({
    cache: "shop",
    write: [
      { op: "insert", table: "invoices", row: { id: "INV-204", customer: "Ann", total: 4200, due: "2026-12-30" } },
      { op: "insert", table: "invoices", row: { id: "INV-205", customer: "Ben", total: 80.5, due: "2026-12-20" } },
      { op: "insert", table: "invoices", row: { id: "INV-206", customer: "Cy", total: 9, due: "2026-12-01", status: "paid" } },
    ],
  }));
  assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "unpaid" })), {
    ok: true, revision: 2, columns: ["id", "customer", "total", "due"],
    rows: [{ id: "INV-205", customer: "Ben", total: "KES 80.5", due: "2026-12-20" }, { id: "INV-204", customer: "Ann", total: "KES 4200", due: "2026-12-30" }],
  });
  assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "due_by", args: { day: "2026-12-25" } })).rows, [{ id: "INV-205", customer: "Ben", total: 80.5 }]);
});
