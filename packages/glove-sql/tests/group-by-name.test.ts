import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryBackend } from "../src/index";

async function sales(): Promise<MemoryBackend> {
  const db = await MemoryBackend.create();
  await db.exec(`CREATE TABLE s (id bigint, customer text, total numeric, due date)`);
  await db.exec(`INSERT INTO s VALUES (1,'Ann',5,'2026-01-03'),(2,'ann',7,'2026-01-20'),(3,'Bob',1,'2026-02-01')`);
  return db;
}
const rows = async (db: MemoryBackend, sql: string) => (await db.query(sql)).rows;

test("GROUP BY an output name", async () => {
  const db = await sales();
  assert.deepEqual(await rows(db, `SELECT lower(customer) AS who, sum(total) AS total FROM s GROUP BY who ORDER BY who`), [
    { who: "ann", total: 12 },
    { who: "bob", total: 1 },
  ]);
  assert.deepEqual(await rows(db, `SELECT date_part('month', due) AS month, count(*) AS n FROM s GROUP BY month ORDER BY month`), [
    { month: 1, n: 2 },
    { month: 2, n: 1 },
  ]);
});

test("a column wins over an output name, as in Postgres", async () => {
  const db = await sales();
  // `total` is the column here, so there is one group per total and not per rounded total.
  assert.equal((await rows(db, `SELECT count(*) AS n, round(total / 10) AS total2 FROM s GROUP BY total, total2`)).length, 3);
  await assert.rejects(rows(db, `SELECT lower(customer) AS total FROM s GROUP BY total`), /"customer" must appear in the GROUP BY clause/);
});

test("an aggregate can't be grouped by, by name either", async () => {
  const db = await sales();
  await assert.rejects(rows(db, `SELECT sum(total) AS sum_total FROM s GROUP BY sum_total`), /column "sum_total" does not exist/);
});

test("an output name can't be used by another item, and that is still said when there is a row", async () => {
  const db = await sales();
  const sql = (where: string) => `SELECT total + 1 AS n, n AS m FROM s ${where} GROUP BY n`;
  await assert.rejects(rows(db, sql("")), /column "n" does not exist/);
  assert.deepEqual(await rows(db, sql("WHERE total < 0")), []);
});

test("a column can be written with and without its table", async () => {
  const db = await sales();
  assert.equal((await rows(db, `SELECT s.customer, count(*) AS n FROM s GROUP BY customer`)).length, 3);
  assert.equal((await rows(db, `SELECT customer, count(*) AS n FROM s GROUP BY s.customer`)).length, 3);
});

test("a grouped subquery can use a column of the query around it", async () => {
  const db = await sales();
  assert.deepEqual(await rows(db, `SELECT id, (SELECT concat(a.customer, ': ', count(*)) FROM s b WHERE b.total <= a.total) AS rank FROM s a ORDER BY id`), [
    { id: 1, rank: "Ann: 2" },
    { id: 2, rank: "ann: 3" },
    { id: 3, rank: "Bob: 1" },
  ]);
});
