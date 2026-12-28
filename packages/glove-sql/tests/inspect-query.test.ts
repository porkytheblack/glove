import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryBackend, inspectQuery, type MemoryTable } from "../src/index";

// inspectQuery says whether a query can work without running it, so the answer
// is the same for a table with a million rows and for one with none.

const table = (name: string, columns: string[], rows: MemoryTable["rows"]): MemoryTable => ({
  name,
  columns: columns.map((column) => ({ name: column, type: "text" })),
  rows,
});
const tables = [
  table("invoices", ["id", "customer", "total", "due", "status"], [
    { id: "1", customer: "Ann", total: 5, due: "2026-01-01", status: "paid" },
    { id: "2", customer: "Bob", total: 7, due: "2026-02-01", status: "unpaid" },
    { id: "3", customer: "Ann", total: 9, due: null, status: "unpaid" },
  ]),
  table("payments", ["id", "invoice", "amount"], [{ id: "p1", invoice: "1", amount: 5 }]),
];
const empty = tables.map((t) => ({ ...t, rows: [] }));

test("what it says about a statement", () => {
  assert.deepEqual(inspectQuery(`SELECT i.id, sum(p.amount) AS paid FROM invoices i JOIN payments p ON p.invoice = i.id WHERE i.total > $2 GROUP BY i.id LIMIT $1`, tables), {
    kind: "select",
    columns: ["id", "paid"],
    tables: ["invoices", "payments"],
    params: [1, 2],
    regularExpressions: false,
  });
  assert.deepEqual(inspectQuery(`SELECT 1`, []), { kind: "select", columns: ["?column?"], tables: [], params: [], regularExpressions: false });
});

test("it says when a query uses a regular expression, wherever that stands", () => {
  const uses = (sql: string) => inspectQuery(sql, tables).regularExpressions;
  for (const op of ["~", "~*", "!~", "!~*"]) assert.equal(uses(`SELECT id FROM invoices WHERE customer ${op} $1`), true, op);
  assert.equal(uses(`SELECT regexp_replace(customer, 'a', 'b') FROM invoices`), true);
  assert.equal(uses(`SELECT id FROM invoices WHERE id IN (SELECT invoice FROM payments WHERE id ~ 'x')`), true);
  assert.equal(uses(`WITH p AS (SELECT id ~ 'x' AS y FROM payments) SELECT y FROM p`), true);
  assert.equal(uses(`SELECT id FROM invoices WHERE customer LIKE '%~%' OR customer = 'regexp_replace'`), false);
});

/** Queries that work, with the columns they give. Each also runs, with rows and without, and must give the same columns. */
const works: Array<[sql: string, columns: string[]]> = [
  // `*`, aliases and names
  [`SELECT * FROM invoices`, ["id", "customer", "total", "due", "status"]],
  [`SELECT i.*, p.amount FROM invoices i LEFT JOIN payments p ON p.invoice = i.id`, ["id", "customer", "total", "due", "status", "amount"]],
  [`SELECT * FROM invoices CROSS JOIN payments`, ["id", "customer", "total", "due", "status", "id_2", "invoice", "amount"]],
  [`SELECT total * 2, count(*) OVER (), lower(customer), id AS "Id" FROM invoices`, ["?column?", "count", "lower", "Id"]],
  [`SELECT ID, Invoices.Customer FROM INVOICES`, ["ID", "Customer"]],
  [`SELECT "id" FROM public.invoices`, ["id"]],
  // Joins
  [`SELECT a.id, b.id FROM invoices a, invoices b WHERE a.id < b.id`, ["id", "id_2"]],
  [`SELECT customer, amount FROM payments RIGHT JOIN invoices ON invoice = invoices.id`, ["customer", "amount"]],
  // CTEs and subqueries, and what they take from the query around them
  [`WITH open AS (SELECT id, total FROM invoices WHERE status = 'unpaid'), big AS (SELECT id FROM open WHERE total > 6) SELECT * FROM big ORDER BY id`, ["id"]],
  [`WITH invoices AS (SELECT 1 AS one) SELECT one FROM invoices`, ["one"]],
  [`SELECT x.n FROM (SELECT count(*) AS n FROM payments) x`, ["n"]],
  [`SELECT id, (SELECT sum(amount) FROM payments WHERE invoice = invoices.id) AS paid FROM invoices`, ["id", "paid"]],
  [`SELECT id FROM invoices i WHERE EXISTS (SELECT 1 FROM payments p WHERE p.invoice = i.id AND p.amount = total)`, ["id"]],
  [`SELECT id FROM invoices WHERE id NOT IN (SELECT invoice FROM payments)`, ["id"]],
  [`SELECT customer, (SELECT count(*) FROM payments WHERE invoice = customer) AS n FROM invoices GROUP BY customer`, ["customer", "n"]],
  // Set operations
  [`SELECT id FROM invoices UNION SELECT invoice FROM payments ORDER BY id`, ["id"]],
  [`SELECT id, total FROM invoices EXCEPT SELECT invoice, amount FROM payments ORDER BY 2 DESC LIMIT 1`, ["id", "total"]],
  [`SELECT id FROM invoices INTERSECT SELECT invoice FROM payments UNION ALL SELECT id FROM payments`, ["id"]],
  // Output names in GROUP BY and ORDER BY
  [`SELECT date_trunc('month', due) AS month, sum(total) AS total FROM invoices WHERE due IS NOT NULL GROUP BY month ORDER BY total DESC, month`, ["month", "total"]],
  [`SELECT concat(customer, '!') AS name FROM invoices ORDER BY name`, ["name"]],
  [`SELECT customer, count(*) FROM invoices GROUP BY 1 ORDER BY 2 DESC, 1`, ["customer", "count"]],
  [`SELECT i.customer, max(total) FROM invoices i GROUP BY customer HAVING count(*) > 1 AND i.customer LIKE 'A%'`, ["customer", "max"]],
  [`SELECT DISTINCT ON (customer) customer, id FROM invoices ORDER BY customer, total DESC`, ["customer", "id"]],
  [`SELECT id FROM invoices ORDER BY due DESC NULLS FIRST, total ASC NULLS LAST`, ["id"]],
  // Expressions
  [`SELECT CASE WHEN total BETWEEN 1 AND 6 THEN 'small' ELSE 'big' END AS size, total::text || '!' AS t FROM invoices`, ["size", "t"]],
  [`SELECT count(DISTINCT customer) FILTER (WHERE status = 'paid') AS n, string_agg(customer, ', ') AS names FROM invoices`, ["n", "names"]],
  [`SELECT id, row_number() OVER (PARTITION BY customer ORDER BY total DESC) AS place, lag(total, 1, 0) OVER (ORDER BY id) AS before FROM invoices`, ["id", "place", "before"]],
  [`SELECT id FROM invoices WHERE due > current_date - interval '1 month 3 days'`, ["id"]],
  [`SELECT table_name FROM information_schema.tables`, ["table_name"]],
  [`SELECT id FROM invoices -- a comment with a ; in it\n;`, ["id"]],
];

test("a query that works gives its columns, the same as when it runs", async () => {
  const full = await MemoryBackend.create({ strict: true, tables });
  const none = await MemoryBackend.create({ strict: true, tables: empty });
  for (const [sql, columns] of works) {
    assert.deepEqual(inspectQuery(sql, tables).columns, columns, sql);
    assert.deepEqual((await full.query(sql)).fields.map((f) => f.name), columns, `with rows: ${sql}`);
    assert.deepEqual((await none.query(sql)).fields.map((f) => f.name), columns, `without rows: ${sql}`);
  }
});

/** Queries that can't work, with what the error says. The engine lets many of these through when there are no rows. */
const refused: Array<[sql: string, error: RegExp]> = [
  // A column or table that isn't there, wherever it is written
  [`SELECT nope FROM invoices`, /column "nope" does not exist/],
  [`SELECT i.nope FROM invoices i`, /column "i\.nope" does not exist/],
  [`SELECT id FROM invoices i WHERE invoices.id = '1'`, /column "invoices\.id" does not exist/],
  [`SELECT id FROM nope`, /relation "nope" does not exist/],
  [`SELECT id FROM invoices WHERE nope = 1`, /column "nope" does not exist/],
  [`SELECT id FROM invoices WHERE status = 'paid' OR nope = 1`, /column "nope" does not exist/],
  [`SELECT i.id FROM invoices i JOIN payments p ON p.nope = i.id`, /column "p\.nope" does not exist/],
  [`SELECT i.id FROM invoices i JOIN payments p ON p.invoice = q.id JOIN invoices q ON q.id = i.id`, /column "q\.id" does not exist/],
  [`SELECT id FROM invoices ORDER BY nope`, /column "nope" does not exist/],
  [`SELECT customer FROM invoices GROUP BY customer, nope`, /column "nope" does not exist/],
  [`SELECT customer FROM invoices GROUP BY customer HAVING max(nope) > 1`, /column "nope" does not exist/],
  [`SELECT id FROM invoices WHERE id IN (SELECT nope FROM payments)`, /column "nope" does not exist/],
  [`SELECT id FROM invoices WHERE EXISTS (SELECT 1 FROM payments WHERE nope = 1)`, /column "nope" does not exist/],
  [`WITH a AS (SELECT id FROM invoices) SELECT total FROM a`, /column "total" does not exist/],
  [`SELECT x.total FROM (SELECT id FROM invoices) x`, /column "x\.total" does not exist/],
  [`SELECT x.id FROM invoices i JOIN (SELECT i.id) x ON x.id = i.id`, /column "i\.id" does not exist/],
  [`SELECT id FROM invoices UNION SELECT nope FROM payments`, /column "nope" does not exist/],
  [`SELECT id FROM invoices UNION SELECT invoice FROM payments ORDER BY total`, /column "total" does not exist/],
  [`SELECT sum(total) FILTER (WHERE nope) FROM invoices`, /column "nope" does not exist/],
  [`SELECT rank() OVER (ORDER BY nope) FROM invoices`, /column "nope" does not exist/],
  // A name that could be two columns
  [`SELECT id FROM invoices JOIN payments ON invoice = invoices.id`, /column reference "id" is ambiguous\. Write invoices\.id or payments\.id/],
  [`SELECT 1 FROM invoices JOIN invoices ON true`, /FROM has "invoices" more than once/],
  // Grouping
  [`SELECT customer, total FROM invoices GROUP BY customer`, /"total" must appear in the GROUP BY clause/],
  [`SELECT customer, count(*) FROM invoices`, /"customer" must appear in the GROUP BY clause/],
  [`SELECT customer FROM invoices GROUP BY customer ORDER BY total`, /"total" must appear in the GROUP BY clause/],
  [`SELECT customer, (SELECT count(*) FROM payments WHERE amount = total) FROM invoices GROUP BY customer`, /"total" must appear in the GROUP BY clause/],
  [`SELECT count(*) AS n FROM invoices GROUP BY n`, /aggregate functions are not allowed in GROUP BY, and "n" is one/],
  [`SELECT id FROM invoices GROUP BY 2`, /GROUP BY position 2 is not in the SELECT list/],
  [`SELECT id FROM invoices HAVING total > 1`, /HAVING needs GROUP BY/],
  [`SELECT * FROM invoices GROUP BY id`, /'\*' is not valid in an aggregate select/],
  [`SELECT id FROM invoices WHERE sum(total) > 1`, /aggregate functions are not allowed in WHERE/],
  [`SELECT max(sum(total)) FROM invoices`, /aggregate functions are not allowed in max\(\)/],
  [`SELECT id FROM invoices ORDER BY sum(total)`, /aggregate functions are not allowed in ORDER BY/],
  // Sorting
  [`SELECT id FROM invoices ORDER BY 2`, /ORDER BY position 2 is not in the SELECT list/],
  [`SELECT id FROM invoices ORDER BY 'total'`, /ORDER BY needs a column, and this is one value that is the same for every row/],
  [`SELECT id FROM invoices ORDER BY $1`, /ORDER BY needs a column/],
  [`SELECT total * 2 AS twice FROM invoices ORDER BY twice + 1`, /ORDER BY can use an output column on its own, but not inside an expression/],
  [`SELECT total * 2 AS "Twice" FROM invoices ORDER BY twice`, /ORDER BY finds the output column "Twice" only when it is written the same/],
  [`SELECT id FROM invoices ORDER BY due DESC NULLS LAST`, /Write ORDER BY due IS NULL, due DESC/],
  [`SELECT id FROM invoices ORDER BY i.due NULLS FIRST`, /Write ORDER BY i\.due IS NOT NULL, i\.due ASC/],
  // Windows
  [`SELECT id FROM invoices WHERE rank() OVER (ORDER BY total) = 1`, /window functions are not allowed in WHERE/],
  [`SELECT customer, rank() OVER (ORDER BY sum(total)) FROM invoices GROUP BY customer`, /window functions over a GROUP BY result are not supported/],
  [`SELECT rank() FROM invoices`, /rank\(\) is a window function and needs OVER/],
  // Functions and values
  [`SELECT md5(customer) FROM invoices`, /unsupported function 'md5\(\)'/],
  [`SELECT round() FROM invoices`, /round\(\) takes 1 to 2 arguments, and here it has 0/],
  [`SELECT lower(customer, status) FROM invoices`, /lower\(\) takes 1 argument, and here it has 2/],
  [`SELECT sum(*) FROM invoices`, /only count\(\) takes '\*'/],
  [`SELECT lower(DISTINCT customer) FROM invoices`, /DISTINCT is for aggregate functions/],
  [`SELECT date_part('epoch', due) FROM invoices`, /date_part does not support field "epoch"/],
  [`SELECT total::uuid FROM invoices`, /a cast to "uuid" is not supported/],
  [`SELECT due + interval '1.5 days' FROM invoices`, /invalid interval "1\.5 days"/],
  [`SELECT (SELECT id, total FROM invoices) FROM payments`, /a subquery used as a value must give one column, and this gives 2/],
  // What the engine would quietly answer in another way
  [`SELECT id FROM invoices JOIN payments`, /the JOIN with "payments" needs ON/],
  [`SELECT id FROM invoices UNION SELECT id, amount FROM payments`, /need the same number of columns, and these have 1 and 2/],
  [`SELECT id FROM invoices INTERSECT ALL SELECT id FROM payments`, /INTERSECT ALL is not supported/],
  [`SELECT id FROM invoices UNION SELECT id FROM payments INTERSECT SELECT invoice FROM payments`, /INTERSECT after UNION or EXCEPT is not supported/],
  [`SELECT id, FROM invoices`, /there is a comma just before FROM/],
  [`SELECT id FROM invoices WHERE customer = 'Ann`, /the string that starts at 41 in SQL never ends/],
  [`SELECT id FROM invoices; SELECT id FROM payments`, /expected one statement and found 2/],
  [``, /expected one statement and found 0/],
  [`SELEC id FROM invoices`, /SQL parse error/],
];

test("a query that can't work is refused, and the error names what is wrong", () => {
  for (const [sql, error] of refused) {
    assert.throws(() => inspectQuery(sql, tables), error, sql);
    // Rows make no difference.
    assert.throws(() => inspectQuery(sql, empty), error, sql);
  }
});

test("statements that change a table are checked too", () => {
  const kinds = (sql: string) => { const { kind, tables: used, columns } = inspectQuery(sql, tables); return [kind, used.join(), columns.join()]; };
  assert.deepEqual(kinds(`INSERT INTO payments (id, invoice) VALUES ($1, $2) ON CONFLICT (id) DO UPDATE SET invoice = excluded.invoice RETURNING id`), ["insert", "payments", "id"]);
  assert.deepEqual(kinds(`INSERT INTO payments SELECT id, id, total FROM invoices`), ["insert", "payments,invoices", ""]);
  assert.deepEqual(kinds(`UPDATE invoices SET status = 'paid' WHERE id IN (SELECT invoice FROM payments)`), ["update", "invoices,payments", ""]);
  assert.deepEqual(kinds(`DELETE FROM payments WHERE amount < 1 RETURNING *`), ["delete", "payments", "id,invoice,amount"]);
  assert.deepEqual(kinds(`CREATE TABLE late AS SELECT id FROM invoices WHERE due < current_date`), ["createTable", "invoices", ""]);
  assert.deepEqual(kinds(`DROP TABLE payments`), ["dropTable", "payments", ""]);
  assert.deepEqual(kinds(`EXPLAIN SELECT id FROM invoices`), ["explain", "invoices", "QUERY PLAN"]);
  assert.throws(() => inspectQuery(`INSERT INTO payments (id, nope) VALUES (1, 2)`, tables), /column "nope" of relation "payments" does not exist/);
  assert.throws(() => inspectQuery(`INSERT INTO payments (id, invoice) VALUES (1)`, tables), /column\/value count mismatch/);
  assert.throws(() => inspectQuery(`UPDATE invoices SET nope = 1`, tables), /column "nope" of relation "invoices" does not exist/);
  assert.throws(() => inspectQuery(`UPDATE invoices SET total = nope`, tables), /column "nope" does not exist/);
  assert.throws(() => inspectQuery(`DELETE FROM payments WHERE nope = 1`, tables), /column "nope" does not exist/);
  assert.throws(() => inspectQuery(`DROP TABLE nope`, tables), /relation "nope" does not exist/);
  assert.throws(() => inspectQuery(`CREATE TABLE payments (id text)`, tables), /already exists/);
});

test("nothing is run and the tables stay as they are", () => {
  const before = JSON.stringify(tables);
  inspectQuery(`DELETE FROM invoices`, tables);
  inspectQuery(`UPDATE invoices SET total = 0`, tables);
  assert.equal(JSON.stringify(tables), before);
});
