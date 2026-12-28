import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createCaches, MemoryCacheStore, type Caches, type CacheDefineReply } from "../src/index.js";
import { accepted, bill, invoice, openShop, PAYMENT, places, records, refused, rows, said, SHOP } from "./support.js";

/** The shop with one invoice that is unpaid and one that was paid with P-8842. */
async function shop(options: Parameters<typeof openShop>[0] = {}): Promise<Caches> {
  const { caches } = await openShop(options);
  await bill(caches, invoice("INV-204"), invoice("INV-205", { customer: "Ben", total: 80 }));
  accepted(await caches.write(PAYMENT));
  return caches;
}

type Fields = Record<string, unknown>;

/** The shop's next design, with other fields, tables or queries where they are given. `undefined` takes one away. */
function next(change: { version?: number; invoices?: Fields; payments?: Fields | null; tables?: Fields; queries?: Fields; steps?: unknown[] } = {}): Record<string, unknown> {
  const merge = (from: Fields, to: Fields = {}) => Object.fromEntries(Object.entries({ ...from, ...to }).filter(([, value]) => value !== undefined));
  return {
    ...SHOP,
    version: change.version ?? 2,
    tables: merge({
      invoices: { fields: merge(SHOP.tables.invoices.fields, change.invoices) },
      ...(change.payments === null ? {} : { payments: { fields: merge(SHOP.tables.payments.fields, change.payments) } }),
    }, change.tables),
    queries: merge(SHOP.queries, change.queries),
    ...(change.steps ? { steps: change.steps } : {}),
  };
}

/** What a design is refused for, after making sure that nothing changed. */
async function refusal(caches: Caches, definition: unknown, cache = "shop"): Promise<string[]> {
  const before = await everything(caches, cache);
  const { problems } = refused(await caches.define(definition));
  assert.deepEqual(await everything(caches, cache), before, "a design that was refused changed something");
  return said(problems);
}

async function everything(caches: Caches, cache: string): Promise<unknown> {
  const summary = (await caches.list()).find((one) => one.cache === cache);
  return summary && { summary, records: await Promise.all(Object.keys(summary.definition.tables).map((table) => records(caches, table, cache))) };
}

const holdsUp = (caches: Caches): Promise<unknown> => caches.query({ cache: "shop", query: "unpaid" }).then(accepted);

/** A cache with one table `t` and these records, to change the design of. */
async function small(fields: Fields, ...list: Fields[]): Promise<{ caches: Caches; to(fields: Fields, steps?: unknown[], more?: Fields): Promise<CacheDefineReply>; refusal(fields: Fields, steps?: unknown[], more?: Fields): Promise<string[]>; records(): Promise<unknown> }> {
  const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
  accepted(await caches.define({ cache: "c", version: 1, tables: { t: { fields: { id: "text", ...fields } } } }));
  if (list.length) accepted(await caches.write({ cache: "c", write: list.map((row, index) => ({ op: "insert", table: "t", row: { id: `r${index + 1}`, ...row } })) }));
  const definition = (changed: Fields, steps: unknown[] = [], more: Fields = {}) => ({ cache: "c", version: 2, tables: { t: { fields: { id: "text", ...changed }, ...more } }, steps });
  return {
    caches,
    to: (...change) => caches.define(definition(...change)),
    refusal: (...change) => refusal(caches, definition(...change), "c"),
    records: () => records(caches, "t", "c"),
  };
}

describe("the version", () => {
  it("of a new cache is any whole number, and each later one is exactly the next", async () => {
    const { caches } = await openShop();
    const higher = accepted(await caches.define({ ...SHOP, cache: "copied", version: 7 }));
    assert.deepEqual([higher.created, higher.revision], [true, 1]);
    assert.deepEqual(await refusal(caches, next({ version: 3 })), [`version: "shop" is at version 1, so the next one is 2. This is 3.`]);
    assert.deepEqual(await refusal(caches, next({ version: 9 })), [`version: "shop" is at version 1, so the next one is 2. This is 9.`]);
    assert.deepEqual(await refusal(caches, { ...SHOP, cache: "copied", version: 6 }, "copied"), [`version: "copied" is at version 7, so the next one is 8. This is 6.`]);
    const reply = accepted(await caches.define(next({ invoices: { note: { type: "text", optional: true } } })));
    assert.deepEqual([reply.created, reply.revision, reply.definition.version], [false, 2, 2]);
  });

  it("that is kept already is fine when it says the same, and refused when it doesn't", async () => {
    const caches = await shop();
    const before = await everything(caches, "shop");
    const again = accepted(await caches.define({ ...SHOP, about: ` ${SHOP.about} `, tables: { ...SHOP.tables, invoices: { key: "id", fields: { ...SHOP.tables.invoices.fields, id: { type: "text" } } } } }));
    assert.deepEqual([again.created, again.revision, await everything(caches, "shop")], [false, 3, before]);
    const says = `version: Version 1 of "shop" is kept already, and says something else. Look at it first, and send your change as version 2.`;
    assert.deepEqual(await refusal(caches, { ...SHOP, about: "Other" }), [says]);
    assert.deepEqual(await refusal(caches, { ...SHOP, tables: { invoices: SHOP.tables.invoices } }), [says]);
  });

  it("lets only one of two runs change the design", async () => {
    const caches = await shop();
    const [first, second] = await Promise.all([
      caches.define(next({ invoices: { note: { type: "text", optional: true } } })),
      caches.define(next({ invoices: { phone: { type: "text", optional: true } } })),
    ]);
    accepted(first);
    assert.deepEqual(places(second), ["version"]);
    assert.ok((await caches.definition("shop"))!.tables.invoices.fields.note);
    assert.equal((await caches.definition("shop"))!.tables.invoices.fields.phone, undefined);
  });
});

describe("a new table, a new query, and a new field that is optional or has a default", () => {
  it("need no step", async () => {
    const caches = await shop();
    const reply = accepted(await caches.define(next({
      invoices: { note: { type: "text", optional: true }, currency: { type: "text", default: "KES" }, sent: { type: "boolean", default: false } },
      tables: { customers: { key: "phone", fields: { phone: "text", name: "text" } } },
      queries: { paid: { sql: "select id from invoices where status = 'paid'" } },
    })));
    assert.equal(reply.revision, 4);
    // The default fills the records that were there.
    assert.deepEqual((await records(caches, "invoices")).map(({ id, total, note, currency, sent }) => ({ id, total, note, currency, sent })), [
      { id: "INV-204", total: 4200, note: null, currency: "KES", sent: false }, { id: "INV-205", total: 80, note: null, currency: "KES", sent: false },
    ]);
    assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "paid" })).rows, [{ id: "INV-204" }]);
    assert.deepEqual(await records(caches, "customers"), []);
    accepted(await caches.write({ cache: "shop", write: [{ op: "insert", table: "customers", row: { phone: 254700, name: "Ann" } }] }));
  });

  it("a new field that every record needs is refused while there are records", async () => {
    assert.deepEqual(await refusal(await shop(), next({ invoices: { currency: "text" } })), [
      `tables.invoices.fields.currency: This field is new, and the 2 records in "invoices" would have no value for it. Make it optional, or give it a default.`,
    ]);
    const { caches } = await openShop();
    accepted(await caches.define(next({ invoices: { currency: "text" } })));
    assert.deepEqual(places(await caches.write({ cache: "shop", write: [{ op: "insert", table: "invoices", row: invoice("INV-1") }] })), ["write[0].row.currency"]);
  });

  it("a query can be changed or taken away without a step", async () => {
    const caches = await shop();
    accepted(await caches.define(next({ queries: { due_by: undefined, unpaid: { sql: "select id from invoices where status = 'unpaid'" } } })));
    assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "unpaid" })).rows, [{ id: "INV-205" }]);
    assert.deepEqual(places(await caches.query({ cache: "shop", query: "due_by" })), ["query"]);
  });
});

describe("another name", () => {
  const amount = { total: undefined, amount: "number" };
  const queries = {
    unpaid: { sql: "select id, customer, concat('KES ', amount) as total, due from invoices where status = 'unpaid' order by due" },
    due_by: { args: { day: "date" }, sql: "select id, customer, amount from invoices where status = 'unpaid' and due <= :day" },
  };
  const rename = { op: "rename", from: "invoices.total", to: "invoices.amount" };

  it("of a field keeps its values", async () => {
    const caches = await shop();
    accepted(await caches.define(next({ invoices: amount, queries, steps: [rename] })));
    assert.deepEqual((await records(caches, "invoices")).map((record) => [record.id, record.amount]), [["INV-204", 4200], ["INV-205", 80]]);
    assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "unpaid" })).rows, [{ id: "INV-205", customer: "Ben", total: "KES 80", due: "2026-12-30" }]);
  });

  it("without its step is refused, and the step is given", async () => {
    assert.deepEqual(await refusal(await shop(), next({ invoices: amount, queries })), [
      `tables.invoices.fields.total: The field "total" is not in the new definition, and no step says what becomes of it. Put it back, or add { "op": "drop", "field": "invoices.total" } to steps. If it is called invoices.amount now, add { "op": "rename", "from": "invoices.total", "to": "invoices.amount" }.`,
    ]);
  });

  it("isn't changed inside saved queries, and the ones to change are named", async () => {
    const caches = await shop();
    const problems = await refusal(caches, next({ invoices: amount, steps: [rename] }));
    assert.deepEqual(problems.map((line) => line.split(":")[0]), ["queries.unpaid.sql", "queries.due_by.sql"]);
    for (const line of problems) assert.match(line, /There is no column "total"\..* A step renames invoices\.total to invoices\.amount\. Change the query to match\.$/);
    await holdsUp(caches);
  });

  it("of a table keeps its records", async () => {
    const caches = await shop();
    const tables = { payments: undefined, receipts: SHOP.tables.payments };
    assert.deepEqual(await refusal(caches, next({ tables })), [
      `tables.payments: The table "payments" with its 1 record is not in the new definition, and no step says what becomes of it. Put it back, or add { "op": "drop", "table": "payments" } to steps. If it is called receipts now, add { "op": "rename", "from": "payments", "to": "receipts" }.`,
    ]);
    accepted(await caches.define(next({ tables, steps: [{ op: "rename", from: "payments", to: "receipts" }] })));
    assert.deepEqual((await records(caches, "receipts")).map((record) => record.id), ["P-8842"]);
  });

  it("of the key is a rename like any other", async () => {
    const { to, records: all, caches } = await small({ n: "integer" }, { n: 1 }, { n: 2 });
    const definition = { cache: "c", version: 2, tables: { t: { key: "code", fields: { code: "text", n: "integer" } } } };
    assert.deepEqual(places(await caches.define(definition)), ["tables.t.fields.id"]);
    accepted(await caches.define({ ...definition, steps: [{ op: "rename", from: "t.id", to: "t.code" }] }));
    assert.deepEqual(await all(), [{ code: "r1", n: 1 }, { code: "r2", n: 2 }]);
    accepted(await caches.write({ cache: "c", write: [{ op: "update", table: "t", id: "r2", set: { n: 3 } }] }));
    refused(await to({ n: "integer" }));
  });

  it("two fields can trade their names, by way of a third", async () => {
    const { to, records: all } = await small({ a: "integer", b: "integer" }, { a: 1, b: 2 });
    accepted(await to({ a: "integer", b: "integer" }, [{ op: "rename", from: "t.a", to: "t.spare" }, { op: "rename", from: "t.b", to: "t.a" }, { op: "rename", from: "t.spare", to: "t.b" }]));
    assert.deepEqual(await all(), [{ id: "r1", a: 2, b: 1 }]);
  });

  it("is refused when it can't be done", async () => {
    const { refusal: why } = await small({ a: "integer", b: "integer" }, { a: 1, b: 2 });
    const cases: Array<[unknown, string]> = [
      [{ op: "rename", from: "t.a", to: "t.b" }, `steps[0].to: "t" has a field "b" already.`],
      [{ op: "rename", from: "t.c", to: "t.d" }, `steps[0].from: "t" has no field "c" at this step. It has id, a and b. Steps run in order, each on what the ones before it left.`],
      [{ op: "rename", from: "u.a", to: "u.b" }, `steps[0].from: There is no table "u" at this step. There is t. Steps run in order, each on what the ones before it left.`],
      [{ op: "rename", from: "t.a", to: "u.a" }, `steps[0].to: A field stays in its table, so its new name begins with "t.". This is "u.a".`],
      [{ op: "rename", from: "t", to: "t" }, `steps[0].to: There is a table "t" already.`],
      [{ op: "rename", from: "t.a", to: "t.a" }, `steps[0].to: "t" has a field "a" already.`],
    ];
    for (const [step, expected] of cases) assert.deepEqual(await why({ a: "integer", b: "integer" }, [step]), [expected]);
    // The step is right, and the new design doesn't have what it makes.
    assert.deepEqual((await why({ a: "integer", b: "integer" }, [{ op: "rename", from: "t.a", to: "t.c" }])).map((line) => line.split(":")[0]), ["tables.t.fields.c"]);
  });
});

describe("another type", () => {
  const convert = (to: string, field = "t.x") => [{ op: "convert", field, to }];

  it("without its step is refused, and the step is given", async () => {
    const { refusal: why } = await small({ x: "number" }, { x: 1 });
    const says = [`tables.t.fields.x: This field was number and is integer now. Add { "op": "convert", "field": "t.x", "to": "integer" } to steps.`];
    assert.deepEqual(await why({ x: "integer" }), says);
    const empty = await small({ x: "number" });
    assert.deepEqual(await empty.refusal({ x: "integer" }), says, "also while there are no records");
  });

  it("converts every record, or none", async () => {
    const cases: Array<[from: string, to: string, given: unknown[], kept: unknown[]]> = [
      ["text", "integer", ["12", "-3", "4.0"], [12, -3, 4]],
      ["text", "number", ["12.50", "1e2"], [12.5, 100]],
      ["text", "boolean", ["true", "false"], [true, false]],
      ["text", "date", ["2026-12-26"], ["2026-12-26"]],
      ["text", "timestamp", ["2026-12-26T12:12:00+03:00"], ["2026-12-26T09:12:00Z"]],
      ["text", "json", ["12", "{}"], ["12", "{}"]],
      ["number", "integer", [4, -0], [4, 0]],
      ["integer", "number", [4], [4]],
      ["integer", "text", [204], ["204"]],
      ["boolean", "text", [true], ["true"]],
      ["date", "text", ["2026-12-26"], ["2026-12-26"]],
      ["json", "text", ["a", 5, true], ["a", "5", "true"]],
      ["json", "integer", [5, "6"], [5, 6]],
    ];
    for (const [from, type, given, kept] of cases) {
      const { to, records: all } = await small({ x: { type: from, optional: true } }, ...given.map((x) => ({ x })), {});
      accepted(await to({ x: { type, optional: true } }, convert(type)));
      assert.deepEqual(((await all()) as Fields[]).map((record) => record.x), [...kept, null], `${from} to ${type}`);
    }
  });

  it("is refused with the records that don't convert", async () => {
    const cases: Array<[from: string, to: string, good: unknown, bad: unknown, shown: string]> = [
      ["number", "integer", 12, 12.5, "12.5"], ["text", "integer", "12", "a dozen", `"a dozen"`], ["text", "date", "2026-12-26", "26 December", `"26 December"`],
      ["text", "timestamp", "2026-12-26T09:12:00Z", "2026-12-26", `"2026-12-26"`], ["text", "boolean", "true", "yes", `"yes"`], ["text", "number", "1", "0.1234567890123456789", `"0.1234567890123456789"`],
      ["json", "text", "a", { a: 1 }, "an object"], ["json", "number", 1, [1], "a list"],
    ];
    for (const [from, type, good, bad, shown] of cases) {
      const { refusal: why, caches } = await small({ x: from }, { x: good }, { x: bad });
      assert.deepEqual(await why({ x: type }, convert(type)), [`steps[0]: The record holds ${shown}, which doesn't convert to ${type} exactly.`], `${from} to ${type}`);
      const [problem] = refused(await caches.define({ cache: "c", version: 2, tables: { t: { fields: { id: "text", x: type } } }, steps: convert(type) })).problems;
      assert.deepEqual([problem.table, problem.id, problem.field], ["t", "r2", "x"]);
    }
  });

  it("names the first few records, and counts the rest", async () => {
    const { caches } = await small({ x: "text" }, ...Array.from({ length: 12 }, (_, index) => ({ x: index % 2 ? "no" : "1" })), { x: "no" });
    const { problems } = refused(await caches.define({ cache: "c", version: 2, tables: { t: { fields: { id: "text", x: "integer" } } }, steps: convert("integer") }));
    assert.deepEqual(problems.map((problem) => problem.id), ["r2", "r4", "r6", "r8", "r10", undefined]);
    assert.equal(problems[5].problem, `The same goes for 2 more records of "t".`);
  });

  it("of the key keeps records apart, or is refused", async () => {
    const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    const define = (version: number, id: string, steps: unknown[] = []) => caches.define({ cache: "c", version, tables: { t: { fields: { id } } }, steps });
    accepted(await define(1, "text"));
    accepted(await caches.write({ cache: "c", write: ["1", "1.0", "2"].map((id) => ({ op: "insert", table: "t", row: { id } })) }));
    assert.deepEqual(said(refused(await define(2, "integer", convert("integer", "t.id"))).problems), ["steps[0]: Another record would have the same key, 1."]);
    accepted(await caches.write({ cache: "c", write: [{ op: "delete", table: "t", id: "1.0" }] }));
    accepted(await define(2, "integer", convert("integer", "t.id")));
    assert.deepEqual(await records(caches, "t", "c"), [{ id: 1 }, { id: 2 }]);
    accepted(await caches.write({ cache: "c", write: [{ op: "delete", table: "t", id: "1" }] }));
  });

  it("is refused for a field that has that type, and for one that isn't there", async () => {
    const { refusal: why } = await small({ x: "integer" }, { x: 1 });
    assert.deepEqual(await why({ x: "integer" }, convert("integer")), ["steps[0]: t.x is integer already. Leave this step out."]);
    assert.deepEqual((await why({ x: "integer" }, convert("integer", "t.y"))).map((line) => line.split(":")[0]), ["steps[0].field"]);
  });
});

describe("a field or a table taken away", () => {
  it("needs its step", async () => {
    const caches = await shop();
    assert.deepEqual(await refusal(caches, next({ payments: { at: undefined } })), [
      `tables.payments.fields.at: The field "at" is not in the new definition, and no step says what becomes of it. Put it back, or add { "op": "drop", "field": "payments.at" } to steps, or a rename if it has another name now.`,
    ]);
    assert.deepEqual(await refusal(caches, next({ payments: null })), [
      `tables.payments: The table "payments" with its 1 record is not in the new definition, and no step says what becomes of it. Put it back, or add { "op": "drop", "table": "payments" } to steps, or a rename if it has another name now.`,
    ]);
    // Also when there is nothing in it: whoever takes it away should mean to.
    assert.deepEqual((await refusal((await openShop()).caches, next({ payments: null }))).length, 1);

    accepted(await caches.define(next({ payments: { at: undefined }, steps: [{ op: "drop", field: "payments.at" }] })));
    assert.deepEqual(await records(caches, "payments"), [{ id: "P-8842", invoice: "INV-204", amount: 4200 }]);
    accepted(await caches.define(next({ version: 3, payments: null, steps: [{ op: "drop", table: "payments" }] })));
    assert.deepEqual(Object.keys((await caches.definition("shop"))!.tables), ["invoices"]);
    assert.deepEqual(places(await caches.query({ cache: "shop", sql: "select id from payments" })), ["sql"]);
  });

  it("is refused when the new design still has it", async () => {
    const caches = await shop();
    // The step says to throw the values away, and the design says to keep the field: one of them is a mistake.
    assert.deepEqual(await refusal(caches, next({ steps: [{ op: "drop", field: "payments.at" }] })), [
      `tables.payments.fields.at: This field is new, and the 1 record in "payments" would have no value for it. Make it optional, or give it a default.`,
    ]);
  });

  it("a field can be dropped and made anew", async () => {
    const caches = await shop();
    accepted(await caches.define(next({ payments: { at: { type: "date", optional: true } }, steps: [{ op: "drop", field: "payments.at" }] })));
    assert.deepEqual(await records(caches, "payments"), [{ id: "P-8842", invoice: "INV-204", amount: 4200, at: null }]);
  });

  it("can't be the key", async () => {
    const { refusal: why, caches } = await small({ nr: "integer" }, { nr: 1 });
    assert.deepEqual(await why({ nr: "integer" }, [{ op: "drop", field: "t.id" }]), [`steps[0].field: "id" is the key of "t", and records can't be told apart without it.`]);
    const rekeyed = { cache: "c", version: 2, tables: { t: { key: "nr", fields: { id: "text", nr: "integer" } } } };
    assert.deepEqual(said(refused(await caches.define(rekeyed)).problems), [
      `tables.t.key: The key of "t" is "id" and can't become "nr", because it is what tells the records apart. Make a new table with that key, and write the records into it.`,
    ]);
    // With no records there is nothing to tell apart.
    const empty = await small({ nr: "integer" });
    accepted(await empty.caches.define(rekeyed));
    accepted(await empty.caches.write({ cache: "c", write: [{ op: "insert", table: "t", row: { id: "same", nr: 1 } }, { op: "insert", table: "t", row: { id: "same", nr: 2 } }] }));
  });
});

describe("a design that takes less than before", () => {
  it("is checked against every record", async () => {
    const caches = await shop();
    const status = (values: string[], usual = "unpaid") => ({ status: { type: "text", values, default: usual } });
    assert.deepEqual(await refusal(caches, next({ invoices: status(["unpaid", "void"]) })), [
      `tables.invoices.fields.status: The record holds "paid", which isn't one of the values in the new design. Change the record first, or keep the value in the list.`,
    ]);
    accepted(await caches.define(next({ invoices: status(["unpaid", "paid", "void"]) })));

    const { refusal: why, to, caches: other } = await small({ x: { type: "text", optional: true } }, { x: "a" }, {});
    assert.deepEqual(await why({ x: "text" }), ["tables.t.fields.x: The record has no value here, and the new design needs one. Give it one first, or keep the field optional."]);
    assert.deepEqual((await why({ x: { type: "text", values: ["b"], optional: true } })).length, 1);
    accepted(await other.write({ cache: "c", write: [{ op: "update", table: "t", id: "r2", set: { x: "b" } }] }));
    accepted(await to({ x: { type: "text", values: ["a", "b"] } }));
  });

  it("an optional field that becomes required keeps no gaps, though it has a default", async () => {
    // A default is for records that don't give the field. These were given as they are, and filling them in would change what they say.
    const { refusal: why } = await small({ x: { type: "text", optional: true } }, {});
    assert.equal((await why({ x: { type: "text", default: "a" } })).length, 1);
  });
});

describe("steps", () => {
  it("run in the order they are given", async () => {
    const { to, records: all, refusal: why } = await small({ total: "text", note: "text" }, { total: "12", note: "x" });
    const steps = [
      { op: "rename", from: "t.total", to: "t.amount" }, { op: "convert", field: "t.amount", to: "integer" }, { op: "drop", field: "t.note" }, { op: "rename", from: "t.amount", to: "t.note" },
    ];
    assert.deepEqual((await why({ note: "integer" }, [steps[1], ...steps]))[0].slice(0, 58), `steps[0].field: "t" has no field "amount" at this step. It`);
    accepted(await to({ note: "integer" }, steps));
    assert.deepEqual(await all(), [{ id: "r1", note: 12 }]);
  });

  it("on a table use the name it has by then", async () => {
    const caches = await shop();
    accepted(await caches.define(next({
      tables: { payments: undefined, receipts: { fields: { id: "text", invoice: "text", amount: "integer", at: "timestamp" } } },
      steps: [{ op: "rename", from: "payments", to: "receipts" }, { op: "convert", field: "receipts.amount", to: "integer" }],
    })));
    assert.equal((await records(caches, "receipts"))[0].amount, 4200);
  });

  it("on a cache that isn't there yet are refused", async () => {
    const { caches } = await openShop();
    assert.deepEqual(said(refused(await caches.define({ ...SHOP, cache: "new", steps: [{ op: "drop", table: "payments" }] })).problems), [
      `steps: There is no cache "new" yet, so there is nothing for steps to change. Leave them out.`,
    ]);
  });
});

describe("what a new design would stop", () => {
  it("a saved query that names what is gone", async () => {
    const caches = await shop();
    const problems = await refusal(caches, next({ invoices: { due: undefined }, steps: [{ op: "drop", field: "invoices.due" }] }));
    assert.deepEqual(problems.map((line) => line.split(":")[0]), ["queries.unpaid.sql", "queries.due_by.sql"]);
    for (const line of problems) assert.match(line, /There is no column "due"/);
    await holdsUp(caches);
  });

  it("a saved query that only works with the type there was", async () => {
    const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    const design = (version: number, open: string, sql: string) => ({
      cache: "c", version, tables: { t: { fields: { id: "text", open } } }, queries: { open: { sql } }, ...(version > 1 ? { steps: [{ op: "convert", field: "t.open", to: open }] } : {}),
    });
    accepted(await caches.define(design(1, "boolean", "select id from t where open")));
    accepted(await caches.write({ cache: "c", write: [{ op: "insert", table: "t", row: { id: "1", open: true } }, { op: "insert", table: "t", row: { id: "2", open: false } }] }));
    // As text it would find nothing at all from then on.
    const [line] = await refusal(caches, design(2, "text", "select id from t where open"), "c");
    assert.match(line, /^queries\.open\.sql: This can't work, whatever the records hold\. A condition has to be true or false, and this one is the text "text"\.$/);
    accepted(await caches.define(design(2, "text", "select id from t where open = 'true'")));
    assert.deepEqual(accepted(await caches.query({ cache: "c", query: "open" })).rows, [{ id: "1" }]);
  });

  it("a saved query that works on the records there are, and wouldn't on what they become", async () => {
    const caches = await shop();
    const queries = { sum: { sql: "select sum(total) as total from invoices" } };
    accepted(await caches.define(next({ queries })));
    // Every column is still there, but `total` is another field now, with words in it.
    const other = { invoices: { total: { type: "text", default: "unknown" } }, steps: [{ op: "drop", field: "invoices.total" }] };
    assert.deepEqual(await refusal(caches, next({ version: 3, queries, ...other })), [
      `queries.sum.sql: This query works now, and would stop working with the new design. sum() can't work with the text "unknown".`,
    ]);
    // Without the query, or with one that takes words, it goes through.
    accepted(await caches.define(next({ version: 3, queries: { sum: { sql: "select string_agg(total, ' ') as total from invoices" } }, ...other })));
    assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "sum" })).rows, [{ total: "unknown unknown" }]);
  });

  it("not a query that failed before, which is no reason to keep the design", async () => {
    const caches = await shop();
    const queries = { sum: { sql: "select sum(customer) as total from invoices" } };
    accepted(await caches.define(next({ queries })));
    refused(await caches.query({ cache: "shop", query: "sum" }));
    accepted(await caches.define(next({ version: 3, queries, invoices: { note: { type: "text", optional: true } } })));
  });

  it("a saved query that can't work, whatever the records hold", async () => {
    const { caches } = await openShop();
    for (const sql of ["select 'KES ' + total as total from invoices", "select now() - paid_at as since from invoices where status = 'paid'"]) {
      const [line] = await refusal(caches, next({ queries: { bad: { sql } } }));
      assert.match(line, /^queries\.bad\.sql: This can't work, whatever the records hold\. /);
    }
  });

  it("what the host says, such as an open terminal", async () => {
    const asked: Array<[number, number]> = [];
    let open = true;
    const caches = await shop({
      checkDesign: async (definition, previous) => {
        asked.push([definition.version, previous.version]);
        return open && !definition.queries.unpaid ? [`The terminal "Unpaid invoices" is open and shows the query "unpaid". Close it first, or keep the query.`] : [];
      },
    });
    assert.deepEqual(asked, [], "a new cache can't stop anything");
    const without = next({ queries: { unpaid: undefined } });
    assert.deepEqual(await refusal(caches, without), [`definition: The terminal "Unpaid invoices" is open and shows the query "unpaid". Close it first, or keep the query.`]);
    open = false;
    accepted(await caches.define(without));
    assert.deepEqual(asked, [[2, 1], [2, 1]]);
  });
});

it("the steps of the specification do what its table says", async () => {
  const caches = await shop();
  accepted(await caches.define(next({
    invoices: { total: undefined, amount: "integer" },
    payments: null,
    queries: {
      unpaid: { sql: "select id, amount from invoices where status = 'unpaid'" },
      due_by: undefined,
    },
    steps: [
      { op: "convert", field: "invoices.total", to: "integer" },
      { op: "rename", from: "invoices.total", to: "invoices.amount" },
      { op: "drop", field: "payments.at" },
      { op: "drop", table: "payments" },
    ],
  })));
  assert.deepEqual(accepted(await caches.query({ cache: "shop", query: "unpaid" })).rows, [{ id: "INV-205", amount: 80 }]);
  assert.deepEqual((await rows(caches, "select * from invoices order by id"))[0], { id: "INV-204", customer: "Ann", due: "2026-12-30", status: "paid", paid_at: "2026-12-26T09:12:00Z", amount: 4200 });
});
