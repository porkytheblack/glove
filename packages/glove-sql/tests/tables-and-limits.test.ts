import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryBackend } from "../src/index";

// Options for a caller that has its rows already and runs SQL it didn't write.

const people = {
  name: "people",
  columns: [{ name: "id", type: "text" }, { name: "age", type: "integer" }],
  rows: [{ id: "ada", age: 36 }, { id: "linus", age: null }],
};

test("tables: start with rows, without writing CREATE TABLE and INSERT", async () => {
  const db = await MemoryBackend.create({ tables: [people, { name: "empty", columns: [{ name: "x", type: "text" }], rows: [] }] });
  assert.deepEqual((await db.query(`SELECT * FROM people ORDER BY id`)).rows, [{ id: "ada", age: 36 }, { id: "linus", age: null }]);
  assert.deepEqual((await db.query(`SELECT * FROM empty`)), { rows: [], fields: [{ name: "x" }] });
  // The rows are the caller's own and not a copy.
  people.rows.push({ id: "grace", age: 85 });
  assert.equal((await db.query(`SELECT count(*) AS n FROM people`)).rows[0].n, 3);
  people.rows.pop();
});

test("now: the caller's clock, asked once per call", async () => {
  let asked = 0;
  const db = await MemoryBackend.create({ now: () => new Date(Date.UTC(2026, 11, 26, 9, 12, asked++)) });
  const { rows } = await db.query(`SELECT now() AS a, now() AS b, current_date AS today`);
  assert.deepEqual(rows, [{ a: "2026-12-26T09:12:00.000Z", b: "2026-12-26T09:12:00.000Z", today: "2026-12-26" }]);
  assert.equal(asked, 1);
  assert.equal((await db.query(`SELECT now() AS a`)).rows[0].a, "2026-12-26T09:12:01.000Z");
});

test("LIKE: a pattern with many % is answered at once", async () => {
  const db = await MemoryBackend.create();
  const like = async (text: string, pattern: string) => (await db.query(`SELECT $1 LIKE $2 AS yes`, [text, pattern])).rows[0].yes;
  const started = performance.now();
  assert.equal(await like("a".repeat(5_000), `${"%a".repeat(400)}%b`), false);
  assert.equal(await like("a".repeat(5_000), `${"%a".repeat(400)}%`), true);
  assert.ok(performance.now() - started < 1_000);
  // Each piece in its place, and no two of them over the same letters.
  for (const [text, pattern, yes] of [
    ["abcabc", "%abc", true], ["abcabc", "abc%abc", true], ["abc", "abc%abc", false], ["aba", "ab%ba", false], ["abba", "ab%ba", true],
    ["axbxc", "a_b%c", true], ["", "%", true], ["", "_%", false], ["a\nb", "a%b", true], ["a.c", "a.c", true], ["abc", "a.c", false],
    ["ab", "%a%b%", true], ["ba", "%a%b%", false], ["a%b", "a%%b", true], ["(x)", "%(_)", true],
  ] as const) assert.equal(await like(text, pattern), yes, `${text} LIKE ${pattern}`);
});

test("maxRowsRead: a join of everything with everything is stopped", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ id: i }));
  const db = await MemoryBackend.create({ maxRowsRead: 5_000, tables: [{ name: "t", columns: [{ name: "id", type: "bigint" }], rows }] });
  assert.equal((await db.query(`SELECT count(*) AS n FROM t`)).rows[0].n, 100);
  await assert.rejects(db.query(`SELECT count(*) FROM t a CROSS JOIN t b`), /this query was stopped after comparing 5000 rows/);
  await assert.rejects(db.query(`SELECT count(*) FROM t a WHERE EXISTS (SELECT 1 FROM t b WHERE b.id > a.id + 1000)`), /was stopped/);
  // The count is for one call, so the next query starts again from nothing.
  assert.equal((await db.query(`SELECT count(*) AS n FROM t`)).rows[0].n, 100);
});

test("a query that failed halfway leaves nothing behind for the next", async () => {
  const db = await MemoryBackend.create({ tables: [people] });
  await assert.rejects(db.query(`WITH people AS (SELECT 1 AS id) SELECT nope FROM people`), /column "nope" does not exist/);
  assert.deepEqual((await db.query(`SELECT id FROM people WHERE id IN (SELECT id FROM people) ORDER BY id`)).rows, [{ id: "ada" }, { id: "linus" }]);
});
