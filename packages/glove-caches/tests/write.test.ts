import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkCacheWrite, createCaches, MemoryCacheStore, parseCacheDefinition, type Caches, type CacheWriteReply } from "../src/index.js";
import { accepted, bill, invoice, markAsPaid, openShop, PAYMENT, places, records, refused, said, SHOP } from "./support.js";

const PAID = "2026-12-26T09:12:00Z";

/** The shop with invoice INV-204, unpaid, and INV-205, paid. */
async function shop(): Promise<Caches> {
  const { caches } = await openShop();
  await bill(caches, invoice("INV-204"), invoice("INV-205", { status: "paid", paid_at: PAID }));
  return caches;
}

const write = (caches: Caches, ...operations: unknown[]): Promise<CacheWriteReply> => caches.write({ cache: "shop", write: operations });

/** What a write is refused for, after making sure that it changed nothing. */
async function refusal(caches: Caches, ...operations: unknown[]): Promise<{ reason: string; problems: string[] }> {
  const before = await state(caches);
  const { reason, problems } = refused(await write(caches, ...operations));
  assert.deepEqual(await state(caches), before, "a write that was refused changed something");
  return { reason, problems: said(problems) };
}

async function state(caches: Caches, cache = "shop"): Promise<unknown> {
  const summary = (await caches.list()).find((one) => one.cache === cache);
  assert.ok(summary);
  return { summary, records: await Promise.all(Object.keys(summary.definition.tables).map((table) => records(caches, table, cache))) };
}

describe("the write of the specification", () => {
  it("adds the payment and marks the invoice as paid", async () => {
    const caches = await shop();
    assert.deepEqual(await caches.write(PAYMENT), {
      ok: true, revision: 3,
      changes: [{ table: "payments", op: "insert", id: "P-8842" }, { table: "invoices", op: "update", id: "INV-204", fields: ["status", "paid_at"] }],
    });
    assert.deepEqual(await records(caches, "payments"), [{ id: "P-8842", invoice: "INV-204", amount: 4200, at: PAID }]);
    assert.deepEqual((await records(caches, "invoices"))[0], { id: "INV-204", customer: "Ann", total: 4200, due: "2026-12-30", status: "paid", paid_at: PAID });
  });

  it("the button that marks an invoice as paid works once", async () => {
    const caches = await shop();
    assert.deepEqual(accepted(await caches.write(markAsPaid("INV-204"))).changes, [{ table: "invoices", op: "update", id: "INV-204", fields: ["status"] }]);
    const late = refused(await caches.write(markAsPaid("INV-204")));
    assert.deepEqual([late.reason, said(late.problems)], ["condition", [`write[0].if.status: The record holds "paid" here, and not "unpaid".`]]);
  });
});

describe("insert", () => {
  it("adds the record in row, with the defaults for what it leaves out", async () => {
    const caches = await shop();
    const reply = accepted(await write(caches, { op: "insert", table: "invoices", row: invoice("INV-206", { total: "80.50" }) }));
    assert.deepEqual(reply, { ok: true, revision: 3, changes: [{ table: "invoices", op: "insert", id: "INV-206" }] });
    assert.deepEqual((await records(caches, "invoices"))[2], { id: "INV-206", customer: "Ann", total: 80.5, due: "2026-12-30", status: "unpaid", paid_at: null });
  });

  it("is refused when the key is already there", async () => {
    const caches = await shop();
    assert.deepEqual(await refusal(caches, { op: "insert", table: "invoices", row: invoice("INV-204") }), {
      reason: "invalid", problems: [`write[0].row.id: There is a record "INV-204" in "invoices" already. Use update to change it, or upsert to do whichever is needed.`],
    });
    assert.deepEqual((await refusal(caches, { op: "insert", table: "invoices", row: invoice("INV-1") }, { op: "insert", table: "invoices", row: invoice("INV-1") })).problems.length, 1);
  });

  it("is refused without a field that every record needs", async () => {
    const caches = await shop();
    assert.deepEqual((await refusal(caches, { op: "insert", table: "invoices", row: { customer: "Ann", due: null } })).problems, [
      `write[0].row.id: A record of "invoices" needs this field, which is text.`,
      `write[0].row.total: A record of "invoices" needs this field, which is number.`,
      "write[0].row.due: This field needs a value. Give a day as YYYY-MM-DD, such as 2026-12-26.",
    ]);
  });

  it("takes no if", async () => {
    assert.deepEqual((await refusal(await shop(), { op: "insert", table: "invoices", row: invoice("INV-1"), if: { status: "unpaid" } })).problems, [`write[0].if: An insert has no "if". It can have op, table and row.`]);
  });
});

describe("update", () => {
  it("changes the fields in set and nothing else", async () => {
    const caches = await shop();
    const reply = accepted(await write(caches, { op: "update", table: "invoices", id: "INV-205", set: { paid_at: null, status: "unpaid", customer: "Ann" } }));
    assert.deepEqual(reply.changes, [{ table: "invoices", op: "update", id: "INV-205", fields: ["status", "paid_at"] }], "Ann was there already");
    assert.deepEqual((await records(caches, "invoices"))[1], { id: "INV-205", customer: "Ann", total: 4200, due: "2026-12-30", status: "unpaid", paid_at: null });
  });

  it("is refused when there is no such record", async () => {
    assert.deepEqual(await refusal(await shop(), { op: "update", table: "invoices", id: "INV-9", set: { status: "paid" } }), {
      reason: "invalid", problems: [`write[0].id: There is no record "INV-9" in "invoices". Use insert or upsert to add one.`],
    });
  });

  it("can't change the key, whatever it says", async () => {
    const caches = await shop();
    for (const id of ["INV-300", "INV-204"]) {
      assert.deepEqual((await refusal(caches, { op: "update", table: "invoices", id: "INV-204", set: { id, status: "paid" } })).problems, [
        `write[0].set.id: "id" is the key of "invoices", and a record keeps its key. Leave it out of set. To give a record another key, delete it and insert it again.`,
      ]);
    }
  });

  it("needs an id, and something to change", async () => {
    const caches = await shop();
    const nothing = "write[0].set: Say what to change in set, as an object with at least one field.";
    assert.deepEqual((await refusal(caches, { op: "update", table: "invoices", set: { status: "paid" } })).problems, [`write[0].id: Say which record of "invoices", by its id.`]);
    assert.deepEqual((await refusal(caches, { op: "update", table: "invoices", id: "INV-204" })).problems, [`${nothing} This is empty.`]);
    assert.deepEqual((await refusal(caches, { op: "update", table: "invoices", id: "INV-204", set: {} })).problems, [`${nothing} This is an object with no fields.`]);
    assert.deepEqual((await refusal(caches, { op: "update", table: "invoices", id: "INV-204", set: [["status", "paid"]] })).problems, [`${nothing} This is a list.`]);
    assert.deepEqual((await refusal(caches, { op: "update", table: "invoices", id: "INV-204", row: { status: "paid" } })).problems, [
      `write[0].row: An update has no "row". It can have op, table, id, set and if.`, `${nothing} This is empty.`,
    ]);
  });
});

describe("upsert", () => {
  it("adds the record, or changes the fields it gives on the one that is there", async () => {
    const caches = await shop();
    assert.deepEqual(accepted(await write(caches, { op: "upsert", table: "invoices", row: invoice("INV-206", { status: "paid" }) })).changes, [{ table: "invoices", op: "insert", id: "INV-206" }]);
    assert.deepEqual(accepted(await write(caches, { op: "upsert", table: "invoices", row: { id: "INV-206", total: 10 } })).changes, [{ table: "invoices", op: "update", id: "INV-206", fields: ["total"] }]);
    // The status isn't put back to its default.
    assert.deepEqual((await records(caches, "invoices"))[2], { id: "INV-206", customer: "Ann", total: 10, due: "2026-12-30", status: "paid", paid_at: null });
  });

  it("needs every field when it adds the record", async () => {
    assert.deepEqual(await refusal(await shop(), { op: "upsert", table: "invoices", row: { id: "INV-9", total: 10 } }), {
      reason: "invalid", problems: [
        `write[0].row.customer: There is no record "INV-9" in "invoices" yet, and a new one needs this field, which is text.`,
        `write[0].row.due: There is no record "INV-9" in "invoices" yet, and a new one needs this field, which is date.`,
      ],
    });
    assert.deepEqual((await refusal(await shop(), { op: "upsert", table: "invoices", row: { total: 10 } })).problems, [`write[0].row.id: A record of "invoices" needs this field, which is text.`]);
  });
});

describe("delete", () => {
  it("removes the record", async () => {
    const caches = await shop();
    assert.deepEqual(accepted(await write(caches, { op: "delete", table: "invoices", id: "INV-204" })).changes, [{ table: "invoices", op: "delete", id: "INV-204" }]);
    assert.deepEqual((await records(caches, "invoices")).map((record) => record.id), ["INV-205"]);
  });

  it("is refused when there is no such record", async () => {
    assert.deepEqual(await refusal(await shop(), { op: "delete", table: "payments", id: "P-1" }), { reason: "invalid", problems: [`write[0].id: There is no record "P-1" in "payments".`] });
    assert.deepEqual((await refusal(await shop(), { op: "delete", table: "payments" })).problems, [`write[0].id: Say which record of "payments", by its id.`]);
  });
});

describe("if", () => {
  it("lets a change through while the record holds those values", async () => {
    const caches = await shop();
    accepted(await write(caches, { op: "update", table: "invoices", id: "INV-204", set: { total: 10 }, if: { status: "unpaid", total: "4200.0", paid_at: null, id: "INV-204" } }));
    accepted(await write(caches, { op: "upsert", table: "invoices", row: { id: "INV-204", total: 11 }, if: { total: 10 } }));
    accepted(await write(caches, { op: "delete", table: "invoices", id: "INV-205", if: { paid_at: "2026-12-26T12:12:00+03:00" } }));
    assert.deepEqual((await records(caches, "invoices")).map(({ id, total }) => [id, total]), [["INV-204", 11]]);
  });

  it("stops a change once it doesn't, for every operation that takes one", async () => {
    const caches = await shop();
    const holds = `The record holds "paid" here, and not "unpaid".`;
    for (const operation of [
      { op: "update", table: "invoices", id: "INV-205", set: { total: 1 }, if: { status: "unpaid" } },
      { op: "upsert", table: "invoices", row: { id: "INV-205", total: 1 }, if: { status: "unpaid" } },
      { op: "delete", table: "invoices", id: "INV-205", if: { status: "unpaid" } },
    ]) assert.deepEqual(await refusal(caches, operation), { reason: "condition", problems: [`write[0].if.status: ${holds}`] });
  });

  it("names every value that is another one now", async () => {
    assert.deepEqual(await refusal(await shop(), { op: "update", table: "invoices", id: "INV-205", set: { total: 1 }, if: { status: "unpaid", paid_at: null, total: 4200, customer: null } }), {
      reason: "condition", problems: [
        `write[0].if.status: The record holds "paid" here, and not "unpaid".`,
        `write[0].if.paid_at: The record holds "${PAID}" here, and not empty.`,
        `write[0].if.customer: The record holds "Ann" here, and not empty.`,
      ],
    });
  });

  it("doesn't hold for an upsert whose record isn't there", async () => {
    assert.deepEqual(await refusal(await shop(), { op: "upsert", table: "invoices", row: { id: "INV-9", status: "paid" }, if: { status: "unpaid" } }), {
      reason: "condition", problems: [`write[0].if: There is no record "INV-9" in "invoices", so it doesn't hold these values.`],
    });
  });

  it("is refused when it is empty, or can't be met", async () => {
    const caches = await shop();
    const named = "Name the fields in if with the values they must still hold, or leave if out.";
    const paid = { op: "update", table: "invoices", id: "INV-204", set: { status: "paid" } };
    assert.deepEqual(await refusal(caches, { ...paid, if: {} }), { reason: "invalid", problems: [`write[0].if: ${named} This is an object with no fields.`] });
    assert.deepEqual(await refusal(caches, { ...paid, if: null }), { reason: "invalid", problems: [`write[0].if: ${named} This is empty.`] });
    assert.deepEqual(await refusal(caches, { ...paid, if: { status: undefined } }), { reason: "invalid", problems: [`write[0].if: ${named} This is an object with no fields.`] });
    assert.deepEqual(await refusal(caches, { ...paid, if: { state: "unpaid" } }), { reason: "invalid", problems: [`write[0].if.state: The table "invoices" has no field "state". It has id, customer, total, due, status and paid_at.`] });
    assert.deepEqual(await refusal(caches, { ...paid, if: { status: "open" } }), { reason: "invalid", problems: [`write[0].if.status: Give one of "unpaid", "paid". This is "open".`] });
  });

  it("is `invalid` when something else is wrong too", async () => {
    const { reason, problems } = await refusal(await shop(),
      { op: "update", table: "invoices", id: "INV-205", set: { total: 1 }, if: { status: "unpaid" } },
      { op: "update", table: "invoices", id: "INV-204", set: { total: "lots" } },
    );
    assert.equal(reason, "invalid");
    assert.deepEqual(problems, [`write[0].if.status: The record holds "paid" here, and not "unpaid".`, `write[1].set.total: Give a number, such as 42.5. This is "lots".`]);
  });

  it("that doesn't hold doesn't hide what is wrong after it, or make more of it", async () => {
    const caches = await shop();
    const late = { op: "update", table: "invoices", id: "INV-205", set: { status: "paid", total: 1 }, if: { status: "unpaid" } };
    const says = `write[0].if.status: The record holds "paid" here, and not "unpaid".`;
    // There would be such a record either way, so this is a mistake of its own.
    assert.deepEqual(await refusal(caches, late, { op: "insert", table: "invoices", row: invoice("INV-205") }), {
      reason: "invalid", problems: [says, `write[1].row.id: There is a record "INV-205" in "invoices" already. Use update to change it, or upsert to do whichever is needed.`],
    });
    // These are right if the first one is, so they aren't mentioned.
    assert.deepEqual(await refusal(caches, late, { op: "update", table: "invoices", id: "INV-205", set: { total: 2 }, if: { total: 1 } }), { reason: "condition", problems: [says] });
    assert.deepEqual(await refusal(caches, { op: "delete", table: "invoices", id: "INV-205", if: { status: "unpaid" } }, { op: "insert", table: "invoices", row: invoice("INV-205") }), { reason: "condition", problems: [says] });
    // An upsert with an `if` never adds a record, so the update after it finds none.
    assert.equal((await refusal(caches, { op: "upsert", table: "invoices", row: invoice("INV-9"), if: { status: "unpaid" } }, { op: "update", table: "invoices", id: "INV-9", set: { total: 1 } })).reason, "invalid");
  });

  it("sees what the operations before it did", async () => {
    const caches = await shop();
    accepted(await write(caches,
      { op: "update", table: "invoices", id: "INV-204", set: { status: "paid" }, if: { status: "unpaid" } },
      { op: "update", table: "invoices", id: "INV-204", set: { total: 0 }, if: { status: "paid" } },
    ));
  });
});

describe("a write", () => {
  it("happens whole or not at all", async () => {
    const caches = await shop();
    const good = { op: "insert", table: "payments", row: { id: "P-1", invoice: "INV-204", amount: 1, at: PAID } };
    for (const bad of [
      { op: "update", table: "invoices", id: "INV-9", set: { status: "paid" } },
      { op: "update", table: "invoices", id: "INV-204", set: { status: "gone" } },
      { op: "delete", table: "invoices", id: "INV-205", if: { status: "unpaid" } },
      { op: "insert", table: "payments", row: { id: "P-1" } },
      { op: "nothing", table: "payments" },
    ]) {
      await refusal(caches, good, bad);
      await refusal(caches, bad, good);
    }
    assert.deepEqual(await records(caches, "payments"), []);
  });

  it("runs its operations in order, each on what the ones before it left", async () => {
    const caches = await shop();
    const reply = accepted(await write(caches,
      { op: "insert", table: "invoices", row: invoice("INV-206") },
      { op: "update", table: "invoices", id: "INV-206", set: { total: 5 } },
      { op: "delete", table: "invoices", id: "INV-204" },
      { op: "insert", table: "invoices", row: invoice("INV-204", { customer: "Ben" }) },
      { op: "insert", table: "invoices", row: invoice("INV-207") },
      { op: "delete", table: "invoices", id: "INV-207" },
      { op: "update", table: "invoices", id: "INV-205", set: { total: 1 } },
      { op: "update", table: "invoices", id: "INV-205", set: { total: 4200 } },
    ));
    // What each record is afterwards, against what it was before.
    assert.deepEqual(reply.changes, [{ table: "invoices", op: "insert", id: "INV-206" }, { table: "invoices", op: "update", id: "INV-204", fields: ["customer"] }]);
    assert.deepEqual((await records(caches, "invoices")).map(({ id, customer, total }) => [id, customer, total]), [["INV-204", "Ben", 4200], ["INV-205", "Ann", 4200], ["INV-206", "Ann", 5]]);
  });

  it("that leaves everything as it was is no change", async () => {
    const caches = await shop();
    const heard: unknown[] = [];
    caches.watch((event) => void heard.push(event));
    const before = await state(caches);
    assert.deepEqual(await write(caches, { op: "update", table: "invoices", id: "INV-204", set: { status: "unpaid", total: "4200" } }), { ok: true, revision: 2, changes: [] });
    assert.deepEqual(await write(caches, { op: "insert", table: "invoices", row: invoice("INV-9") }, { op: "delete", table: "invoices", id: "INV-9" }), { ok: true, revision: 2, changes: [] });
    assert.deepEqual([await state(caches), heard], [before, []]);
  });

  it("is told everything that is wrong with it, with the record and the field", async () => {
    const { problems } = refused(await write(await shop(),
      { op: "insert", table: "payments", row: { id: "P-1", invoice: "INV-204", amount: "lots", at: "today", note: "x" } },
      { op: "update", table: "invoices", id: "INV-204", set: { status: "gone" } },
    ));
    assert.deepEqual(problems, [
      { at: "write[0].row.note", problem: `The table "payments" has no field "note". It has id, invoice, amount and at.`, table: "payments", id: "P-1", field: "note" },
      { at: "write[0].row.amount", problem: `Give a number, such as 42.5. This is "lots".`, table: "payments", id: "P-1", field: "amount" },
      { at: "write[0].row.at", problem: `Give a moment with its zone, such as 2026-12-26T09:12:00Z. This is "today".`, table: "payments", id: "P-1", field: "at" },
      { at: "write[1].set.status", problem: `Give one of "unpaid", "paid". This is "gone".`, table: "invoices", id: "INV-204", field: "status" },
    ]);
  });

  it("one mistake isn't reported as several", async () => {
    const caches = await shop();
    // The insert fails, so the update after it would find nothing.
    assert.deepEqual((await refusal(caches, { op: "insert", table: "invoices", row: { id: "INV-9", customer: "Ann" } }, { op: "update", table: "invoices", id: "INV-9", set: { status: "paid" }, if: { status: "unpaid" } })).problems, [
      `write[0].row.total: A record of "invoices" needs this field, which is number.`, `write[0].row.due: A record of "invoices" needs this field, which is date.`,
    ]);
    // An operation nobody can read could have been about any record.
    assert.deepEqual((await refusal(caches, { op: "add", table: "invoices", row: invoice("INV-9") }, { op: "update", table: "invoices", id: "INV-9", set: { status: "paid" } })).problems, [
      `write[0].op: An operation is insert, update, upsert or delete. This is "add".`,
    ]);
    // What is wrong with the values is still said.
    assert.equal((await refusal(caches, { op: "add" }, { op: "update", table: "invoices", id: "INV-9", set: { total: "x" } })).problems.length, 3);
  });

  it("is refused when it can't be read", async () => {
    const caches = await shop();
    const listed = `List what to write, such as { "op": "insert", "table": "…", "row": { … } }.`;
    const cases: Array<[unknown, ...string[]]> = [
      [undefined, "write: Give the write as an object with cache and write. This is empty."],
      ["shop", `write: Give the write as an object with cache and write. This is "shop".`],
      [[PAYMENT], "write: Give the write as an object with cache and write. This is a list."],
      [{}, "cache: Name the cache. This is empty.", `write: ${listed} This is empty.`],
      [{ cache: "shop", write: [] }, `write: ${listed} This is an empty list.`],
      [{ cache: "shop", write: { op: "insert" } }, `write: ${listed} This is an object.`],
      [{ cache: "shop", writes: [], write: [{}] }, `writes: A write has no "writes". It can have cache, key and write.`],
      [{ cache: "shop", write: ["x"] }, `write[0]: Give an operation as an object with op and table. This is "x".`],
      [{ cache: "shop", write: [{}] }, "write[0].op: An operation is insert, update, upsert or delete. This is empty.", `write[0].table: Name the table. The cache "shop" has invoices and payments.`],
      [{ cache: "shop", write: [{ op: "insert", table: "customers", row: { id: "1" } }] }, `write[0].table: The cache "shop" has no table "customers". It has invoices and payments.`],
      [{ cache: "store", write: [{ op: "delete", table: "x", id: "1" }] }, `cache: There is no cache "store". There is shop.`],
      [{ cache: "../shop", write: [{ op: "delete", table: "x", id: "1" }] }, `cache: "../shop" can't be the name of a cache. Start with a lower-case letter, and use only lower-case letters, digits and _ or -.`],
      [{ ...PAYMENT, key: "" }, `key: Give the key as text, or leave it out. This is "".`],
      [{ ...PAYMENT, key: { id: 1 } }, "key: Give the key as text, or leave it out. This is an object."],
    ];
    for (const [input, ...expected] of cases) {
      const reply = refused(await caches.write(input));
      assert.deepEqual([reply.reason, said(reply.problems)], ["invalid", expected]);
    }
  });
});

describe("the key of a record", () => {
  it("is compared as text, because it arrives as a number and as text", async () => {
    const caches = createCaches({ store: new MemoryCacheStore(), agent: "a" });
    accepted(await caches.define({ cache: "c", version: 1, tables: { t: { fields: { id: "text", n: "integer" } }, u: { key: "nr", fields: { nr: "integer", n: "integer" } } } }));
    const change = (...operations: unknown[]) => caches.write({ cache: "c", write: operations });
    accepted(await change({ op: "insert", table: "t", row: { id: 204, n: 1 } }, { op: "insert", table: "u", row: { nr: "204", n: 1 } }));
    assert.deepEqual([await records(caches, "t", "c"), await records(caches, "u", "c")], [[{ id: "204", n: 1 }], [{ nr: 204, n: 1 }]]);
    assert.deepEqual(places(await change({ op: "insert", table: "t", row: { id: "204", n: 1 } }, { op: "insert", table: "u", row: { nr: 204, n: 1 } })), ["write[0].row.id", "write[1].row.nr"]);
    for (const id of [204, "204"]) {
      const reply = accepted(await change({ op: "update", table: "t", id, set: { n: 2 } }, { op: "update", table: "u", id, set: { n: 2 } }));
      if (reply.changes.length) assert.deepEqual(reply.changes, [{ table: "t", op: "update", id: "204", fields: ["n"] }, { table: "u", op: "update", id: "204", fields: ["n"] }]);
    }
    accepted(await change({ op: "delete", table: "u", id: "204.0" }));
    assert.deepEqual(said(refused(await change({ op: "delete", table: "u", id: "x" })).problems), [`write[0].id: Give a whole number, such as 42. This is "x".`]);
  });

  it("can't be empty", async () => {
    const caches = await shop();
    assert.deepEqual((await refusal(caches, { op: "insert", table: "invoices", row: invoice("") })).problems, ["write[0].row.id: The key of a record can't be empty."]);
    assert.deepEqual((await refusal(caches, { op: "delete", table: "invoices", id: "" })).problems, ["write[0].id: The key of a record can't be empty."]);
    assert.deepEqual((await refusal(caches, { op: "insert", table: "invoices", row: invoice("x", { id: null }) })).problems, ["write[0].row.id: This field needs a value. Give text."]);
    assert.deepEqual((await refusal(caches, { op: "delete", table: "invoices", id: { id: "INV-204" } })).problems, ["write[0].id: Give text. This is an object."]);
  });
});

describe("a key of a write", () => {
  it("is one write, however often it is sent", async () => {
    let now = Date.parse("2026-12-26T09:12:01Z");
    const { caches } = await openShop({ now: () => new Date(now) });
    await bill(caches, invoice("INV-204"));
    const first = accepted(await caches.write(PAYMENT));
    now += 60_000;
    const again = await caches.write(PAYMENT);
    assert.deepEqual(again, { ...first, repeated: true, writtenAt: "2026-12-26T09:12:01Z" });
    assert.equal((await records(caches, "payments")).length, 1);

    // It gives the reply of that time, though the cache has gone on and the write would say something else.
    accepted(await caches.write({ cache: "shop", write: [{ op: "delete", table: "payments", id: "P-8842" }] }));
    assert.deepEqual(await caches.write({ ...PAYMENT, write: [{ op: "delete", table: "invoices", id: "INV-204" }] }), again);
    assert.deepEqual([(await records(caches, "payments")).length, (await records(caches, "invoices")).length], [0, 1]);
  });

  it("without one, the same write is another write", async () => {
    const caches = await shop();
    const { key: _, ...payment } = PAYMENT;
    accepted(await caches.write(payment));
    assert.deepEqual(places(await caches.write(payment)), ["write[0].row.id", "write[1].if.status"]);
  });

  it("isn't used up by a write that was refused", async () => {
    const caches = await shop();
    const early = { ...PAYMENT, write: [{ op: "update", table: "invoices", id: "INV-206", set: { status: "paid" } }] };
    refused(await caches.write(early));
    refused(await caches.write({ ...PAYMENT, write: [markAsPaid("INV-205").write[0]] }));
    await bill(caches, invoice("INV-206"));
    const reply = accepted(await caches.write(early));
    assert.deepEqual([reply.repeated, reply.changes.length], [undefined, 1]);
  });

  it("is used up by a write that found everything as it was", async () => {
    const caches = await shop();
    const paid = { cache: "shop", key: "k", write: [{ op: "update", table: "invoices", id: "INV-205", set: { status: "paid" } }] };
    assert.deepEqual(await caches.write(paid), { ok: true, revision: 2, changes: [] });
    accepted(await caches.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-205", set: { status: "unpaid" } }] }));
    // Sent again it must not undo what happened since.
    assert.equal(accepted(await caches.write(paid)).repeated, true);
    assert.equal((await records(caches, "invoices"))[1].status, "unpaid");
  });

  it("belongs to one cache, and can be a number", async () => {
    const caches = await shop();
    accepted(await caches.define({ ...SHOP, cache: "shop-2" }));
    const payment = (cache: string, key: string | number) => caches.write({ cache, key, write: [{ op: "upsert", table: "invoices", row: invoice("INV-1") }] });
    assert.equal(accepted(await payment("shop", 8842)).repeated, undefined);
    assert.equal(accepted(await payment("shop-2", 8842)).repeated, undefined);
    assert.equal(accepted(await payment("shop", "8842")).repeated, true);
  });
});

describe("checkCacheWrite", () => {
  const { definition } = parseCacheDefinition(SHOP);
  assert.ok(definition);
  const check = (write: unknown) => said(checkCacheWrite(definition, write));

  it("finds nothing wrong with a button and a playbook whose values come later", () => {
    assert.deepEqual(check(markAsPaid("{{$item.id}}")), []);
    assert.deepEqual(check(markAsPaid("{{$item.id}}").write), []);
    assert.deepEqual(check({
      cache: "shop",
      write: [
        { op: "insert", table: "payments", row: { id: "{{$event.id}}", invoice: "{{$event.reference}}", amount: "{{$event.amount}}", at: "{{$event.at}}" } },
        { op: "update", table: "invoices", id: "{{$event.reference}}", set: { status: "paid", paid_at: "{{$event.at}}" }, if: { status: "unpaid" } },
      ],
    }), []);
    assert.deepEqual(check([{ op: "insert", table: "payments", row: "{{$event.payment}}" }, { op: "upsert", table: "payments", row: { id: "{{$event.id}}", amount: 5 } }]), []);
    assert.deepEqual(checkCacheWrite(definition, PAYMENT), []);
  });

  it("finds a table, a field or an operation that isn't there, and what is missing", () => {
    assert.deepEqual(check({
      cache: "store", when: "now",
      write: [
        { op: "add", table: "invoices" },
        { op: "update", table: "customers", id: "{{id}}", set: { name: "x" } },
        { op: "update", table: "invoices", set: { state: "paid", id: "{{id}}" }, if: { open: true } },
        { op: "insert", table: "payments", row: { id: "{{$event.id}}" } },
        { op: "delete", table: "payments", id: "{{$event.id}}", if: {} },
        { op: "insert", table: "payments", row: "{{a}} and {{b}}" },
        "x",
      ],
    }).map((line) => line.split(":")[0]), [
      "when", "cache", "write[0].op", "write[1].table", "write[2].id", "write[2].set.state", "write[2].set.id", "write[2].if.open",
      "write[3].row.invoice", "write[3].row.amount", "write[3].row.at", "write[4].if", "write[5].row", "write[6]",
    ]);
    assert.deepEqual(check([]), [`write: List what to write, such as { "op": "insert", "table": "…", "row": { … } }. This is an empty list.`]);
    assert.deepEqual(check(null).length, 1);
  });

  it("is there for the caches of an agent too, with their design as it is now", async () => {
    const caches = await shop();
    assert.deepEqual(await caches.check(markAsPaid("{{$item.id}}")), []);
    assert.deepEqual(said(await caches.check({ cache: "shop", write: [{ op: "delete", table: "customers", id: "{{$item.id}}" }] })), [
      'write[0].table: The cache "shop" has no table "customers". It has invoices and payments.',
    ]);
    assert.deepEqual(said(await caches.check({ ...markAsPaid("1"), cache: "store" })), ['cache: There is no cache "store". There is shop.']);
    assert.deepEqual(said(await caches.check({ ...markAsPaid("1"), cache: "../shop" })), ['cache: There is no cache "../shop". There is shop.']);
  });

  it("doesn't look at what the fields hold", () => {
    assert.deepEqual(check([{ op: "update", table: "invoices", id: "x", set: { total: "lots" } }]), []);
  });

  it("a hole that nobody filled in is refused when it is written", async () => {
    const { problems } = await refusal(await shop(), { op: "insert", table: "payments", row: "{{$event.payment}}" });
    assert.deepEqual(problems, [`write[0].row: Give the record in row, as an object with its fields. This is "{{$event.payment}}".`]);
  });
});
