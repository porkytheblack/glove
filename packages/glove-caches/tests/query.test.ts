import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCaches, MemoryCacheStore, type CacheFieldType, type Caches } from "../src/index.js";
import { accepted, bill, invoice, openShop, places, records, refused, rows, said, SHOP } from "./support.js";

async function shop(): Promise<Caches> {
  const { caches } = await openShop();
  await bill(caches,
    invoice("INV-1", { customer: "Ann", total: 100, due: "2026-12-30" }),
    invoice("INV-2", { customer: "Ben", total: 20.5, due: "2026-12-20" }),
    invoice("INV-3", { customer: "Cy", total: 9, due: "2026-11-30", status: "paid", paid_at: "2026-12-01T21:30:00Z" }),
  );
  return caches;
}

/** Strings that have broken into queries before. */
const ATTACKS = [
  "' or '1'='1", "'; delete from invoices; --", "x' union select id, customer, total from invoices --", "\\' or 1=1 --", "$1", ":day", ":x", "%", "_", "'", "''", "\"", "/*", "--", "\0", "é", "$$", "E'\\x27'", "INV-1' --",
];

describe("arguments", () => {
  it("are values, whatever they hold", async () => {
    const caches = await shop();
    const before = await records(caches, "invoices");
    for (const attack of ATTACKS) {
      assert.deepEqual(await rows(caches, "select id from invoices where customer = :x or id = :x", { x: attack }), [], attack);
      assert.deepEqual(await rows(caches, "select :x as said", { x: attack }), [{ said: attack }]);
      assert.deepEqual(await rows(caches, "select concat(:x, ':x', customer) as said from invoices where id = 'INV-2'", { x: attack }), [{ said: `${attack}:xBen` }]);
      // A write keeps the same text, and a query finds it again.
      accepted(await caches.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-1", set: { customer: attack } }] }));
      assert.deepEqual(await rows(caches, "select id from invoices where customer = :x", { x: attack }), [{ id: "INV-1" }]);
    }
    accepted(await caches.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-1", set: { customer: "Ann" } }] }));
    assert.deepEqual(await records(caches, "invoices"), before);
  });

  it("of a saved query are checked and converted by the type they are declared with", async () => {
    const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    const types: CacheFieldType[] = ["text", "integer", "number", "boolean", "date", "timestamp", "json"];
    accepted(await caches.define({
      cache: "c", version: 1, tables: { t: { fields: { id: "text" } } },
      queries: Object.fromEntries(types.map((type) => [`a_${type}`, { args: { x: type }, sql: "select :x as x" }])),
    }));
    const ask = (type: CacheFieldType, x: unknown) => caches.query({ cache: "c", query: `a_${type}`, args: { x } });
    for (const [type, given, value] of [
      ["text", 204, "204"], ["integer", "42", 42], ["number", "4.50", 4.5], ["boolean", "true", true], ["date", "2026-12-26", "2026-12-26"], ["timestamp", "2026-12-26T12:00:00+03:00", "2026-12-26T09:00:00Z"], ["json", { a: [1] }, { a: [1] }],
    ] as const) assert.deepEqual(accepted(await ask(type, given)).rows, [{ x: value }], type);
    for (const [type, given] of [["integer", "4.5"], ["number", "1 or 1=1"], ["boolean", 1], ["date", "tomorrow"], ["timestamp", "2026-12-26"], ["text", { a: 1 }]] as const) {
      assert.deepEqual(places(await ask(type, given)), ["args.x"], type);
    }
    assert.deepEqual(accepted(await ask("date", null)).rows, [{ x: null }]);
  });

  it("that are missing or that nobody asked for are refused", async () => {
    const caches = await shop();
    const ask = async (input: object) => said(refused(await caches.query({ cache: "shop", ...input })).problems);
    assert.deepEqual(await ask({ query: "due_by" }), ["args.day: The query needs :day, which is date."]);
    assert.deepEqual(await ask({ query: "due_by", args: { dya: "2026-12-26" } }), ["args.day: The query needs :day, which is date.", `args.dya: The query has no argument "dya". It has day.`]);
    assert.deepEqual(await ask({ query: "unpaid", args: { day: "2026-12-26" } }), [`args.day: The query has no argument "day". It has none.`]);
    assert.deepEqual(await ask({ query: "due_by", args: "2026-12-26" }), [`args: Give the arguments as an object of names and values. This is "2026-12-26".`, "args.day: The query needs :day, which is date."]);
    assert.deepEqual(await ask({ sql: "select id from invoices where due <= :day" }), ["args.day: The query uses :day. Give it a value."]);
    assert.deepEqual(await ask({ sql: "select id from invoices", args: { day: "x" } }), [`args.day: The query has no argument "day". It has none.`]);
    assert.deepEqual(await ask({ sql: "select :f as f", args: { f: () => 1 } }), ["args.f: JSON has no value for a function."]);
  });

  it("can stand in LIMIT, in LIKE, in IN and more than once", async () => {
    const caches = await shop();
    assert.deepEqual(await rows(caches, "select id from invoices order by id limit :n offset :from", { n: 1, from: "1" }), [{ id: "INV-2" }]);
    assert.deepEqual(await rows(caches, "select id from invoices where customer like :who || '%'", { who: "A" }), [{ id: "INV-1" }]);
    assert.deepEqual(await rows(caches, "select id from invoices where id in (:a, :b) and :a <> :b order by id", { a: "INV-1", b: "INV-3" }), [{ id: "INV-1" }, { id: "INV-3" }]);
    assert.match(said(refused(await caches.query({ cache: "shop", sql: "select id from invoices limit :n", args: { n: -1 } })).problems)[0], /^sql: LIMIT/);
  });
});

describe("a query", () => {
  it("can only read, whichever way it comes", async () => {
    const caches = await shop();
    const before = await records(caches, "invoices");
    for (const sql of [
      "delete from invoices", "update invoices set total = 0", "insert into invoices (id) values ('x')", "drop table invoices", "create table x (id text)", "truncate invoices",
      "select 1 as one; delete from invoices", "with gone as (delete from invoices returning *) select * from gone", "begin", "commit",
    ]) assert.deepEqual(places(await caches.query({ cache: "shop", sql })), ["sql"], sql);
    assert.deepEqual(await records(caches, "invoices"), before);
  });

  it("sees no cache but its own, and nothing about the engine", async () => {
    const caches = await shop();
    accepted(await caches.define({ cache: "other", version: 1, tables: { secrets: { fields: { id: "text" } } } }));
    for (const sql of ["select * from secrets", "select * from other.secrets", "select * from information_schema.tables", "select * from pg_catalog.pg_tables"]) {
      assert.deepEqual(places(await caches.query({ cache: "shop", sql })), ["sql"], sql);
    }
  });

  it("gives back days and moments as text, numbers as numbers, and null for no value", async () => {
    const caches = createCaches({ store: new MemoryCacheStore(), agent: "a", now: () => new Date("2026-12-26T22:30:00Z") });
    accepted(await caches.define({ cache: "c", version: 1, tables: { t: { fields: { id: "integer", n: "number", b: "boolean", d: "date", at: "timestamp", j: "json", x: { type: "text", optional: true } } } } }));
    accepted(await caches.write({ cache: "c", write: [{ op: "insert", table: "t", row: { id: "7", n: "4.50", b: "false", d: "2026-12-26", at: "2026-12-26T12:12:00+03:00", j: { city: "Nairobi", n: [1] } } }] }));
    const reply = accepted(await caches.query({ cache: "c", sql: "select * from t" }));
    assert.deepEqual(reply, {
      ok: true, revision: 2, columns: ["id", "n", "b", "d", "at", "j", "x"],
      rows: [{ id: 7, n: 4.5, b: false, d: "2026-12-26", at: "2026-12-26T09:12:00Z", j: { city: "Nairobi", n: [1] }, x: null }],
    });
    assert.deepEqual(accepted(await caches.query({ cache: "c", sql: "select current_date as today, now() as now, d + 7 as week, at::date as day, j->>'city' as city, now() - interval '1 day' > at as old from t" })).rows, [
      { today: "2026-12-26", now: "2026-12-26T22:30:00.000Z", week: "2027-01-02", day: "2026-12-26", city: "Nairobi", old: false },
    ]);
    // What comes back is the caller's own.
    (reply.rows[0].j as { n: number[] }).n.push(2);
    assert.deepEqual(accepted(await caches.query({ cache: "c", sql: "select j from t" })).rows, [{ j: { city: "Nairobi", n: [1] } }]);
  });

  it("compares by what is meant, and says when it can't", async () => {
    const caches = await shop();
    // Letter by letter, 100 would come before 9.
    assert.deepEqual(await rows(caches, "select id from invoices where total > '9' order by total"), [{ id: "INV-2" }, { id: "INV-1" }]);
    assert.deepEqual(await rows(caches, "select id from invoices where paid_at >= '2026-12-02T00:00:00+03:00'"), [{ id: "INV-3" }]);
    for (const [sql, says] of [
      ["select sum(customer) as s from invoices", /sum\(\) can't work with the text "Ann"/], ["select id from invoices where total > 'lots'", /the text "lots"/], ["select id from invoices where customer", /A condition has to be true or false/],
      ["select 'KES ' + total as t from invoices", /operator does not exist/i], ["select id from invoices order by nope", /There is no column "nope"/], ["selec id from invoices", /A query has to be one SELECT/], ["select id from invoices where", /./], ["", /./],
    ] as const) assert.match(said(refused(await caches.query({ cache: "shop", sql })).problems)[0], says, sql);
  });

  it("names its columns apart when two would have one name", async () => {
    const caches = await shop();
    accepted(await caches.write({ cache: "shop", write: [{ op: "insert", table: "payments", row: { id: "P-1", invoice: "INV-3", amount: 9, at: "2026-12-01T21:30:00Z" } }] }));
    const reply = accepted(await caches.query({ cache: "shop", sql: "select i.id, p.id from invoices i join payments p on p.invoice = i.id" }));
    assert.deepEqual([reply.columns, reply.rows], [["id", "id_2"], [{ id: "INV-3", id_2: "P-1" }]]);
    assert.deepEqual(places(await caches.query({ cache: "shop", sql: `select id as "__proto__" from invoices` })), ["sql"]);
  });

  it("that would hold everything up is stopped", async () => {
    const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    accepted(await caches.define({ cache: "c", version: 1, tables: { t: { fields: { id: "integer" } } } }));
    accepted(await caches.write({ cache: "c", write: Array.from({ length: 300 }, (_, id) => ({ op: "insert", table: "t", row: { id } })) }));
    const [line] = said(refused(await caches.query({ cache: "c", sql: "select count(*) as n from t a, t b, t c, t d" })).problems);
    assert.match(line, /^sql: .*was stopped/);
  });

  it("takes no regular expression, whose text could be a person's, and answers LIKE at once whatever it is asked", async () => {
    const caches = await shop();
    for (const sql of ["select id from invoices where customer ~ :x", "select id from invoices where customer !~* 'x'", "select regexp_replace(customer, 'a', 'b') as x from invoices"]) {
      assert.match(said(refused(await caches.query({ cache: "shop", sql, args: sql.includes(":x") ? { x: "(a+)+$" } : {} })).problems)[0], /^sql: A query can't use a regular expression/, sql);
    }
    const saved = { ...SHOP, version: 2, queries: { ...SHOP.queries, search: { args: { x: "text" }, sql: "select id from invoices where customer ~ :x" } } };
    assert.deepEqual(places(await caches.define(saved)), ["queries.search.sql"]);

    accepted(await caches.write({ cache: "shop", write: [{ op: "insert", table: "invoices", row: { id: "long", customer: "a".repeat(3_000), total: 1, due: "2026-12-30" } }] }));
    const started = performance.now();
    assert.deepEqual(accepted(await caches.query({ cache: "shop", sql: "select id from invoices where customer like :x", args: { x: `${"%a".repeat(300)}%b` } })).rows, []);
    assert.ok(performance.now() - started < 1_000);
  });
});

describe("the limit", () => {
  it("cuts the rows, and says how many there were", async () => {
    const caches = await shop();
    const cut = accepted(await caches.query({ cache: "shop", sql: "select id from invoices order by id", limit: 2 }));
    assert.deepEqual([cut.rows, cut.truncated, cut.total], [[{ id: "INV-1" }, { id: "INV-2" }], true, 3]);
    const whole = accepted(await caches.query({ cache: "shop", query: "unpaid", limit: 2 }));
    assert.deepEqual([whole.rows.length, "truncated" in whole, "total" in whole], [2, false, false]);
    assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "unpaid", limit: 0 })).total, 2);
    for (const limit of [-1, 1.5, NaN, "2" as unknown as number]) assert.deepEqual(places(await caches.query({ cache: "shop", query: "unpaid", limit })), ["limit"]);
  });
});

describe("asking", () => {
  it("names a cache, and a saved query or a SELECT", async () => {
    const caches = await shop();
    const either = `query: Give the name of a saved query in query, or a SELECT in sql, and not both. "shop" has the queries unpaid and due_by.`;
    const cases: Array<[unknown, ...string[]]> = [
      [undefined, "cache: Give an object with cache, and query or sql. This is empty."],
      [{ query: "unpaid" }, "cache: Name the cache. This is empty."],
      [{ cache: "store", query: "unpaid" }, `cache: There is no cache "store". There is shop.`],
      [{ cache: "../shop", query: "unpaid" }, `cache: "../shop" can't be the name of a cache. Start with a lower-case letter, and use only lower-case letters, digits and _ or -.`],
      [{ cache: "shop" }, either],
      [{ cache: "shop", query: "unpaid", sql: "select 1 as one" }, either],
      [{ cache: "shop", query: "paid" }, `query: "shop" has no saved query "paid". It has unpaid and due_by.`],
      [{ cache: "shop", sql: 5 }, "sql: Write the query as one SELECT. This is 5."],
      [{ cache: "shop", query: "unpaid", arguments: {} }, `arguments: A query has no "arguments". It can have cache, query, sql, args and limit.`],
    ];
    for (const [input, ...expected] of cases) assert.deepEqual(said(refused(await caches.query(input as { cache: string })).problems), expected);
    const none = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    assert.deepEqual(said(refused(await none.query({ cache: "shop", query: "unpaid" })).problems), [`cache: There is no cache "shop". There are none yet.`]);
    accepted(await none.define({ ...SHOP, queries: {} }));
    assert.deepEqual(said(refused(await none.query({ cache: "shop", query: "unpaid" })).problems), [`query: "shop" has no saved query "unpaid". It has none.`]);
  });
});
