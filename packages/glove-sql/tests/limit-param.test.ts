import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryBackend } from "../src/index";

// LIMIT and OFFSET take their count from a parameter, so a page size never has
// to be written into the SQL.

async function numbers(): Promise<MemoryBackend> {
  const db = await MemoryBackend.create();
  await db.exec(`CREATE TABLE t (id bigint); INSERT INTO t VALUES (1),(2),(3),(4),(5)`);
  return db;
}
const ids = async (db: MemoryBackend, sql: string, params?: unknown[]) => (await db.query(sql, params)).rows.map((r) => r.id);

test("LIMIT and OFFSET take a parameter", async () => {
  const db = await numbers();
  assert.deepEqual(await ids(db, `SELECT id FROM t ORDER BY id LIMIT $1`, [2]), [1, 2]);
  assert.deepEqual(await ids(db, `SELECT id FROM t ORDER BY id OFFSET $1`, [3]), [4, 5]);
  assert.deepEqual(await ids(db, `SELECT id FROM t WHERE id > $1 ORDER BY id LIMIT $2 OFFSET $3`, [1, 2, 1]), [3, 4]);
  assert.deepEqual(await ids(db, `SELECT id FROM t ORDER BY id LIMIT $1`, [0]), []);
  // One written in the query and one given.
  assert.deepEqual(await ids(db, `SELECT id FROM t ORDER BY id LIMIT 2 OFFSET $1`, [2]), [3, 4]);
});

test("a count given as text is read as a number, and NULL means there is no limit", async () => {
  const db = await numbers();
  assert.deepEqual(await ids(db, `SELECT id FROM t ORDER BY id LIMIT $1`, ["2"]), [1, 2]);
  assert.deepEqual(await ids(db, `SELECT id FROM t ORDER BY id LIMIT $1 OFFSET $2`, [null, null]), [1, 2, 3, 4, 5]);
});

test("in a subquery, a CTE and after a set operation", async () => {
  const db = await numbers();
  assert.deepEqual(await ids(db, `SELECT id FROM t WHERE id IN (SELECT id FROM t ORDER BY id DESC LIMIT $1) ORDER BY id`, [2]), [4, 5]);
  assert.deepEqual(await ids(db, `WITH top AS (SELECT id FROM t ORDER BY id LIMIT $1) SELECT id FROM top ORDER BY id DESC`, [2]), [2, 1]);
  assert.deepEqual(await ids(db, `SELECT id FROM t UNION ALL SELECT id FROM t ORDER BY id LIMIT $1 OFFSET $2`, [3, 1]), [1, 2, 2]);
});

test("a count that isn't a whole number from 0 up is refused by name", async () => {
  const db = await numbers();
  await assert.rejects(ids(db, `SELECT id FROM t LIMIT $1`, [-1]), /LIMIT takes a whole number from 0 up, and \$1 is -1/);
  await assert.rejects(ids(db, `SELECT id FROM t LIMIT $1`, [1.5]), /LIMIT takes a whole number/);
  await assert.rejects(ids(db, `SELECT id FROM t OFFSET $1`, ["2; DROP TABLE t"]), /OFFSET takes a whole number from 0 up, and \$1 is "2; DROP TABLE t"/);
  await assert.rejects(ids(db, `SELECT id FROM t LIMIT $2`, [1]), /missing bind parameter \$2/);
  await assert.rejects(ids(db, `SELECT id FROM t LIMIT all`), /LIMIT expects a number/);
});
