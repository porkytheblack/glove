import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryBackend, namedParameters } from "../src/index";

// `:name` is found by reading the SQL, so nothing that only looks like one is taken for a parameter.

test("each name gets a number, and a name used twice keeps its own", () => {
  assert.deepEqual(namedParameters(`SELECT id FROM t WHERE due <= :day AND total > :min AND seen < :day LIMIT :n`), {
    sql: `SELECT id FROM t WHERE due <= $1 AND total > $2 AND seen < $1 LIMIT $3`,
    names: ["day", "min", "n"],
  });
  assert.deepEqual(namedParameters(`SELECT 1`), { sql: `SELECT 1`, names: [] });
});

test("strings, casts, quoted names and comments are left alone", () => {
  const sql = `SELECT '10:30' AS a, 'it''s :x' AS b, due::date, ":y" -- :z\n/* :w */ FROM t WHERE at = :at::timestamp`;
  assert.deepEqual(namedParameters(sql), { sql: sql.replace(":at::", "$1::"), names: ["at"] });
});

test("a colon that starts no name is an error, as it is in the engine", () => {
  assert.throws(() => namedParameters(`SELECT : FROM t`), /unexpected character ':'/);
  assert.throws(() => namedParameters(`SELECT :1 FROM t`), /unexpected character ':'/);
});

test("the two ways of writing a parameter don't mix", () => {
  assert.throws(() => namedParameters(`SELECT id FROM t WHERE a = :a AND b = $1`), /write \$1 as :name too/);
});

test("a string that never ends is an error and not a parameter", () => {
  assert.throws(() => namedParameters(`SELECT id FROM t WHERE a = 'x AND b = :b`), /the string that starts at \d+ in SQL never ends/);
});

test("what is given for a name is a value and never SQL", async () => {
  const db = await MemoryBackend.create();
  await db.exec(`CREATE TABLE t (id text); INSERT INTO t VALUES ('a'),('b')`);
  const { sql, names } = namedParameters(`SELECT id FROM t WHERE id = :id`);
  assert.deepEqual(names, ["id"]);
  assert.deepEqual((await db.query(sql, ["a"])).rows, [{ id: "a" }]);
  assert.deepEqual((await db.query(sql, ["a' OR '1'='1"])).rows, []);
  assert.deepEqual((await db.query(sql, ["a'; DROP TABLE t; --"])).rows, []);
  assert.equal((await db.query(`SELECT count(*) AS n FROM t`)).rows[0].n, 2);
});
