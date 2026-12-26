import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryBackend, type MemoryTable } from "../src/index";

// `strict` answers as Postgres does where the engine by default answers something else.

const columns = (...names: string[]) => names.map((name) => ({ name, type: "text" }));
const invoices = (): MemoryTable => ({
  name: "invoices",
  columns: columns("id", "customer", "total", "due", "paid", "paid_at"),
  rows: [
    { id: "1", customer: "Ann", total: 9, due: "2026-01-31", paid: true, paid_at: "2026-12-26T09:00:00Z" },
    { id: "2", customer: "Bob", total: 10, due: "2026-02-28", paid: false, paid_at: null },
    { id: "3", customer: "Ann", total: 100, due: null, paid: null, paid_at: "2026-12-26T23:30:00.5Z" },
  ],
});
const payments = (rows: MemoryTable["rows"] = []): MemoryTable => ({ name: "payments", columns: columns("id", "invoice", "amount"), rows });
const now = () => new Date("2026-12-26T09:12:00Z");
const strict = (...tables: MemoryTable[]) => MemoryBackend.create({ strict: true, now, tables: tables.length ? tables : [invoices()] });

const rows = async (db: MemoryBackend, sql: string, params?: unknown[]) => (await db.query(sql, params)).rows;
const ids = async (db: MemoryBackend, sql: string, params?: unknown[]) => (await rows(db, sql, params)).map((r) => r.id).join("");
const value = async (db: MemoryBackend, sql: string, params?: unknown[]) => Object.values((await rows(db, sql, params))[0])[0];

test("text that is a number counts as one next to a number", async () => {
  const db = await strict();
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE total > '9'`), "23");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE total > $1`, ["9"]), "23");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE total BETWEEN '9' AND '50'`), "12");
  assert.equal(await value(db, `SELECT greatest(9, '10')`), "10");
  // Two texts still compare as text.
  assert.equal(await value(db, `SELECT '9' > '10'`), true);
});

test("a number next to any other text is an error, and not a guess", async () => {
  const db = await strict();
  await assert.rejects(rows(db, `SELECT id FROM invoices WHERE customer > 5`), /cannot compare the text "Ann" with 5/);
  await assert.rejects(rows(db, `SELECT sum(customer) FROM invoices`), /sum\(\) can't work with the text "Ann"/);
  await assert.rejects(rows(db, `SELECT -customer FROM invoices`), /a minus sign can't work with the text "Ann"/);
  await assert.rejects(rows(db, `SELECT abs(customer) FROM invoices`), /abs\(\) can't work with the text "Ann"/);
  await assert.rejects(rows(db, `SELECT sqrt(-1)`), /sqrt\(\) can't work with -1/);
  await assert.rejects(rows(db, `SELECT customer::numeric FROM invoices`), /invalid input syntax for type numeric: the text "Ann"/);
  await assert.rejects(rows(db, `SELECT max(customer) * 2 FROM invoices`), /invalid input syntax for type numeric: "Bob"/);
  await assert.rejects(rows(db, `SELECT to_char(total, 'FM999') FROM invoices`), /invalid input syntax for type timestamp: "9"/);
  // Sorting puts them in some order, because it has to.
  assert.equal((await rows(db, `SELECT CASE WHEN paid THEN total ELSE customer END AS x FROM invoices ORDER BY x`)).length, 3);
});

test("casts to an integer round, and take only text that is a whole number", async () => {
  const db = await strict();
  assert.deepEqual(await rows(db, `SELECT 2.5::int AS a, (-2.5)::int AS b, 2.4::int AS c, '12'::int AS d, NULL::int AS e`), [{ a: 3, b: -3, c: 2, d: 12, e: null }]);
  await assert.rejects(rows(db, `SELECT '12.7'::int`), /invalid input syntax for type int: the text "12.7"/);
  assert.deepEqual(await rows(db, `SELECT 'yes'::boolean AS a, 'off'::boolean AS b, 2::boolean AS c`), [{ a: true, b: false, c: true }]);
  await assert.rejects(rows(db, `SELECT 'maybe'::boolean`), /invalid input syntax for type boolean/);
});

test("moments compare by time, however they are written", async () => {
  const db = await strict();
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at = '2026-12-26T12:00:00+03:00'`), "1");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at = '2026-12-26 09:00:00.000'`), "1");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at < '2026-12-26T12:30:00+03:00'`), "1");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at >= '2026-12-26' AND paid_at < '2026-12-27'`), "13");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at IN ('2026-12-26T09:00:00.000Z')`), "1");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at IS DISTINCT FROM '2026-12-26T09:00:00.000Z' ORDER BY id`), "23");
  assert.equal(await value(db, `SELECT CASE paid_at WHEN '2026-12-26T11:00:00+02:00' THEN 'same' END FROM invoices WHERE id = '1'`), "same");
  // Written with and without a fraction, the letters would sort the other way round.
  assert.equal(await value(db, `SELECT '2026-12-26T09:00:00.5Z' > '2026-12-26T09:00:00Z'`), true);
});

test("casts between days and moments", async () => {
  const db = await strict();
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at::date = '2026-12-26' ORDER BY id`), "13");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at::date = current_date ORDER BY id`), "13");
  assert.equal(await value(db, `SELECT '2026-12-26T01:00:00+03:00'::date`), "2026-12-25");
  assert.equal(await value(db, `SELECT '2026-12-26'::timestamptz`), "2026-12-26T00:00:00.000Z");
  assert.equal(await value(db, `SELECT CAST('2026-12-26T12:00:00+03:00' AS timestamp)`), "2026-12-26T09:00:00.000Z");
  await assert.rejects(rows(db, `SELECT '2026-02-30'::date`), /invalid input syntax for type date: the text "2026-02-30"/);
  await assert.rejects(rows(db, `SELECT '2026-02-30T00:00:00Z'::timestamptz`), /invalid input syntax/);
});

test("days move by days, and months end where they end", async () => {
  const db = await strict();
  assert.equal(await value(db, `SELECT due + 7 FROM invoices WHERE id = '2'`), "2026-03-07");
  assert.equal(await value(db, `SELECT 7 + due FROM invoices WHERE id = '2'`), "2026-03-07");
  assert.equal(await value(db, `SELECT due - 28 FROM invoices WHERE id = '2'`), "2026-01-31");
  assert.equal(await value(db, `SELECT current_date - due FROM invoices WHERE id = '2'`), 301);
  assert.equal(await value(db, `SELECT due + interval '1 month' FROM invoices WHERE id = '1'`), "2026-02-28");
  assert.equal(await value(db, `SELECT '2026-03-31'::date - interval '1 month 1 day'`), "2026-02-27");
  assert.equal(await value(db, `SELECT due + interval '3 hours' FROM invoices WHERE id = '1'`), "2026-01-31T03:00:00.000Z");
  assert.equal(await value(db, `SELECT max(paid_at) + interval '1 hour' FROM invoices`), "2026-12-27T00:30:00.500Z");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at > now() - interval '7 days' ORDER BY id`), "13");
  await assert.rejects(rows(db, `SELECT now() - paid_at FROM invoices WHERE id = '1'`), /Cast both to date/);
  await assert.rejects(rows(db, `SELECT '9999-12-31'::date + 1`), /date out of range/);
});

test("the machine's time zone has no part in it", async () => {
  const db = await strict();
  assert.equal(await value(db, `SELECT date_part('hour', '2026-12-26T09:12:00')`), 9);
  assert.equal(await value(db, `SELECT date_trunc('day', '2026-12-26 23:30:00')`), "2026-12-26T00:00:00.000Z");
});

test("a grouped query has the operators of a plain one, and NULL stays NULL", async () => {
  const db = await strict();
  const by = (having: string) => rows(db, `SELECT customer FROM invoices GROUP BY customer HAVING ${having} ORDER BY customer`);
  assert.deepEqual(await by(`customer LIKE 'A%'`), [{ customer: "Ann" }]);
  assert.deepEqual(await by(`max(paid_at) IS DISTINCT FROM NULL`), [{ customer: "Ann" }]);
  // Bob has no paid_at, so neither the condition nor its opposite holds.
  assert.deepEqual(await by(`max(paid_at) > '2026-01-01'`), [{ customer: "Ann" }]);
  assert.deepEqual(await by(`NOT (max(paid_at) > '2026-01-01')`), []);
  assert.deepEqual(await rows(db, `SELECT max(due) > '2026-01-01' AND NULL AS x FROM invoices`), [{ x: null }]);
});

test("RIGHT and FULL joins give NULLs for a left side without rows", async () => {
  const db = await strict(invoices(), payments());
  const { rows: joined, fields } = await db.query(`SELECT * FROM payments RIGHT JOIN invoices ON payments.invoice = invoices.id ORDER BY total`);
  assert.deepEqual(fields.map((f) => f.name), ["id", "invoice", "amount", "id_2", "customer", "total", "due", "paid", "paid_at"]);
  assert.deepEqual([joined[0].id, joined[0].amount, joined[0].id_2], [null, null, "1"]);
  assert.equal((await rows(db, `SELECT i.id FROM payments p FULL JOIN invoices i ON p.invoice = i.id WHERE p.id IS NULL`)).length, 3);
});

test("an ORDER BY that can't be worked out is an error", async () => {
  const db = await strict();
  await assert.rejects(rows(db, `SELECT id FROM invoices ORDER BY nope`), /column "nope" does not exist/);
  await assert.rejects(rows(db, `SELECT id FROM invoices ORDER BY 1 / (total - 9)`), /division by zero/);
});

test("SQL that never ends is an error", async () => {
  const db = await strict();
  await assert.rejects(rows(db, `SELECT 'x`), /the string that starts at 7 in SQL never ends/);
  await assert.rejects(rows(db, `SELECT "x`), /the quoted name that starts at 7 in SQL never ends/);
  await assert.rejects(rows(db, `SELECT 1 /* x`), /the comment that starts at 9 in SQL never ends/);
  await assert.rejects(rows(db, `SELECT 1.2.3`), /"1\.2\.3" at 7 in SQL is not a number/);
});

test("looking equal values up gives what comparing every pair gives", async () => {
  const paid = payments([
    { id: "a", invoice: "2", amount: 4 },
    { id: "b", invoice: "1", amount: 5 },
    { id: "c", invoice: "2", amount: 6 },
    { id: "d", invoice: null, amount: 7 },
    { id: "e", invoice: "9", amount: 8 },
  ]);
  const db = await strict(invoices(), paid);
  // Inside concat() the engine doesn't see that two columns are compared, so this way it tries every pair.
  const hidden = "concat(p.invoice) = concat(i.id) AND p.invoice IS NOT NULL";
  for (const type of ["JOIN", "LEFT JOIN", "RIGHT JOIN", "FULL JOIN"]) {
    for (const more of ["", " AND p.amount > 4", " AND i.total < 10"]) {
      const join = (on: string) => rows(db, `SELECT i.id AS i, p.id AS p FROM invoices i ${type} payments p ON ${on}${more}`);
      assert.deepEqual(await join("p.invoice = i.id"), await join(hidden), `${type}${more}`);
      assert.deepEqual(await join("i.id = p.invoice"), await join(hidden), `${type}${more}, the other way round`);
    }
  }
  const sums = (on: string) => rows(db, `SELECT id, (SELECT sum(amount) FROM payments p WHERE ${on}) AS paid FROM invoices i ORDER BY id`);
  assert.deepEqual(await sums("p.invoice = i.id"), [{ id: "1", paid: 5 }, { id: "2", paid: 10 }, { id: "3", paid: null }]);
  assert.deepEqual(await sums("p.invoice = i.id"), await sums(hidden));
});

test("values of different types that are equal are found too", async () => {
  const mixed: MemoryTable = { name: "mixed", columns: columns("id", "x"), rows: [{ id: "a", x: "5" }, { id: "b", x: 5 }, { id: "c", x: "05" }, { id: "d", x: "2026-12-26T12:00:00+03:00" }] };
  const other: MemoryTable = { name: "other", columns: columns("y"), rows: [{ y: 5 }, { y: "5" }, { y: "2026-12-26T09:00:00Z" }] };
  const db = await strict(mixed, other);
  assert.deepEqual(
    (await rows(db, `SELECT id, y FROM other JOIN mixed ON x = y`)).map((r) => [r.id, r.y]),
    [["a", 5], ["b", 5], ["c", 5], ["a", "5"], ["b", "5"], ["d", "2026-12-26T09:00:00Z"]],
  );
});

test("a join by id over thousands of rows compares only what can match", async () => {
  const size = 3_000;
  const many = { ...payments(Array.from({ length: size }, (_, i) => ({ id: `p${i}`, invoice: `i${i}`, amount: 1 }))) };
  const left: MemoryTable = { name: "invoices", columns: columns("id"), rows: Array.from({ length: size }, (_, i) => ({ id: `i${i}` })) };
  // Comparing every pair would read nine million rows.
  const db = await MemoryBackend.create({ strict: true, maxRowsRead: 20_000, tables: [left, many] });
  assert.equal(await value(db, `SELECT count(*) FROM invoices i JOIN payments p ON p.invoice = i.id`), size);
  assert.equal(await value(db, `SELECT count(*) FROM invoices i WHERE EXISTS (SELECT 1 FROM payments p WHERE p.invoice = i.id AND p.amount = 1)`), size);
});

test("a subquery that needs nothing from outside runs once, and one that does runs for each row", async () => {
  const db = await MemoryBackend.create({ strict: true, maxRowsRead: 20, tables: [invoices(), payments(Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, invoice: String(i), amount: i })))] });
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE id IN (SELECT invoice FROM payments WHERE amount < 3) ORDER BY id`), "12");
  await assert.rejects(rows(db, `SELECT id FROM invoices i WHERE id IN (SELECT invoice FROM payments WHERE amount < i.total)`), /was stopped/);
  // A CTE inside the outer subquery is another one for each row, though the inner subquery names nothing from outside.
  const small = await strict(invoices(), payments([{ id: "a", invoice: "1", amount: 4 }, { id: "b", invoice: "2", amount: 6 }]));
  assert.deepEqual(
    await rows(small, `SELECT id, (WITH mine AS (SELECT amount FROM payments WHERE invoice = i.id) SELECT count(*) FROM payments WHERE amount IN (SELECT amount FROM mine)) AS n FROM invoices i ORDER BY id`),
    [{ id: "1", n: 1 }, { id: "2", n: 1 }, { id: "3", n: 0 }],
  );
});

test("a condition is true, false or NULL, and text in its place is an error", async () => {
  const db = await strict({ name: "tasks", columns: columns("id", "open", "said", "data"), rows: [
    { id: "1", open: true, said: "true", data: { open: true } }, { id: "2", open: false, said: "false", data: { open: false } }, { id: "3", open: null, said: null, data: null },
  ] });
  assert.equal(await ids(db, `SELECT id FROM tasks WHERE open`), "1");
  assert.equal(await ids(db, `SELECT id FROM tasks WHERE NOT open`), "2");
  assert.equal(await ids(db, `SELECT id FROM tasks WHERE data->'open'`), "1");
  assert.equal(await ids(db, `SELECT id FROM tasks WHERE data->>'open' = 'true' OR said = 'false'`), "12");
  assert.equal(await ids(db, `SELECT id FROM tasks WHERE said::boolean`), "1");
  const text = /MemoryBackend: a condition has to be true or false, and this one is the text "true"$/;
  for (const sql of [
    `SELECT id FROM tasks WHERE said`, `SELECT id FROM tasks WHERE NOT said`, `SELECT id FROM tasks WHERE data->>'open'`, `SELECT id FROM tasks WHERE open AND said`, `SELECT id FROM tasks WHERE said OR open`,
    `SELECT CASE WHEN said THEN 1 END FROM tasks`, `SELECT count(*) FILTER (WHERE said) FROM tasks`, `SELECT a.id FROM tasks a JOIN tasks b ON b.said`, `SELECT count(*) FROM tasks GROUP BY said HAVING max(said)`,
  ]) await assert.rejects(rows(db, sql), text, sql);
  await assert.rejects(rows(db, `SELECT id FROM tasks WHERE 1`), /this one is 1$/);
  await assert.rejects(rows(db, `SELECT id FROM tasks WHERE data`), /this one is \{"open":true\}$/);
});

test("JSON is written as JSON where text is asked for", async () => {
  const db = await strict({ name: "notes", columns: columns("id", "data"), rows: [{ id: "1", data: { city: "Nairobi" } }, { id: "2", data: ["a", "b"] }, { id: "3", data: null }] });
  assert.equal(await value(db, `SELECT 'in ' || data FROM notes WHERE id = '1'`), 'in {"city":"Nairobi"}');
  assert.equal(await value(db, `SELECT concat('in ', data) FROM notes WHERE id = '2'`), 'in ["a","b"]');
  assert.equal(await value(db, `SELECT concat('in ', data) FROM notes WHERE id = '3'`), "in ");
  assert.equal(await value(db, `SELECT upper(data) FROM notes WHERE id = '1'`), '{"CITY":"NAIROBI"}');
  assert.equal(await value(db, `SELECT string_agg(data, ' ') FROM notes`), '{"city":"Nairobi"} ["a","b"]');
  assert.equal(await value(db, `SELECT max('x' || data) FROM notes WHERE id = '2' GROUP BY id`), 'x["a","b"]');
  assert.equal(await ids(db, `SELECT id FROM notes WHERE data LIKE '%Nairobi%' OR data ~ '^.."b|"b"'`), "12");
  assert.deepEqual(await value(db, `SELECT coalesce(data, 'none') FROM notes WHERE id = '1'`), { city: "Nairobi" });
});

test("without `strict` a query keeps the answer it had", async () => {
  const db = await MemoryBackend.create({ now, tables: [invoices()] });
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE total > '9'`), "");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE paid_at = '2026-12-26T12:00:00+03:00'`), "");
  assert.equal(await value(db, `SELECT paid_at::date FROM invoices WHERE id = '1'`), "2026-12-26T09:00:00Z");
  assert.equal(await value(db, `SELECT due + interval '1 month' FROM invoices WHERE id = '1'`), "2026-03-03");
  assert.equal(await value(db, `SELECT 2.5::int`), 2);
  assert.ok(Number.isNaN(await value(db, `SELECT sum(customer) FROM invoices`)));
  assert.equal(await value(db, `SELECT 'x`), "x");
  assert.equal(await ids(db, `SELECT id FROM invoices WHERE NOT customer`), "123");
  assert.equal(await ids(db, `SELECT id FROM invoices ORDER BY nope`), "123");
});
