# glove-sql — SQL correctness audit

This file tracks a correctness audit of the engine. The method was an
LLM-driven adversarial sweep: ten agents, one per SQL dimension (aggregates,
joins, subqueries, windows, set-ops, NULL/type semantics, the scalar-function
library, predicates/jsonb, CTEs/parser, and realistic analytical queries), each
ran real queries against the engine and compared the output to Postgres
semantics, and a separate verifier agent re-ran and confirmed each claim. That
process produced **54 confirmed findings**; because several root causes were
reported independently by multiple dimension agents (e.g. DISTINCT-in-aggregates
surfaced under aggregates, joins, windows, *and* the realism dimension), they
**deduplicate to the distinct issues enumerated below**.

The method is an aid, not a proof — it is not itself reproducible by a reviewer.
The authoritative, reproducible artifact is `tests/sql-fixes.test.ts`, which
encodes the fixed items below as regression tests (run `pnpm --filter glove-sql test`).

## Fixed in this PR (`tests/sql-fixes.test.ts`)

- **DISTINCT inside aggregates** — `count/sum/avg(DISTINCT x)` were silently
  ignoring DISTINCT (returned the non-distinct value). Now deduped; composes with
  GROUP BY + FILTER.
- **ORDER BY after GROUP BY** sorted by misaligned pre-aggregation rows; now
  evaluates the sort key over each output row's group.
- **Three-valued NULL logic** — `=`/`<>`/arithmetic/`||` with a NULL operand now
  yield NULL (not false/NaN/`''`); `IN`/`NOT IN` honour NULL (`NOT IN (… NULL …)`
  → empty set).
- **jsonb/array/object equality** now compares by value, not JS reference.
- **CTE visibility** — CTEs are now visible inside scalar/IN/EXISTS subqueries
  (was a "relation does not exist" crash); `WITH … UNION …` applies CTEs to every
  branch (was silently ignored).
- **Scalar subquery cardinality** — a subquery returning >1 row now errors.
- **`%` modulo operator** added; **division/modulo by zero** raises a clear error.
- **Window functions over GROUP BY** now raise a clear error instead of crashing.

## Fixed behind `strict: true` (`tests/strict.test.ts`)

Fixing these changes what a query answers, so they are an option and the default
stays as it was:

- **Number vs numeric-string ordering**, and moments written in different ways,
  compare by value and not letter by letter.
- **`SELECT *` over `RIGHT/FULL JOIN` with an empty left table** keeps the left columns.
- **`CAST(float AS int)`** rounds, **`CAST(int AS boolean)`** takes any number but 0 as
  true, and text that doesn't hold what is asked for is an error.
- **`sqrt`/`power` of negatives**, `sum` over words and the like are an error and not `NaN`.
- **Three-valued `NOT`/`AND`/`OR` in a grouped query.** By default they take NULL as
  false there, so `HAVING NOT (max(x) > 5)` keeps a group whose `x` is all NULL.
- **Text or a number as a condition** is an error. By default `WHERE flag` finds
  nothing when `flag` holds the text `true`, and `WHERE NOT flag` finds everything.
- **JSON in `||`, `concat`, `lower` and the like** is written as JSON and not as
  `[object Object]`.
- **`'2026-01-31'::date + interval '1 month'`** is 28 February and not 3 March.
- **An `ORDER BY` that can't be worked out** is an error and not left out.
- **Unterminated quoted string / identifier / block comment** is an error.

`inspectQuery` refuses these whichever way the engine is set up, because it is there
to check a query before it is kept (`tests/inspect-query.test.ts`): `NULLS FIRST/LAST`
where it has an effect, `INTERSECT` after `UNION`, `INTERSECT ALL` / `EXCEPT ALL`,
set-op branches with different column counts, a JOIN with no `ON`, a trailing comma in
the SELECT list, a bare column in a `GROUP BY` query, and an interval such as
`'1.5 hours'`, of which the engine reads only `5 hours`.

## Tracked (follow-ups)

What is listed here is how the engine behaves by default.

### High
- [ ] Set-op precedence: `INTERSECT` should bind tighter than `UNION`/`EXCEPT`.
- [ ] Multiple unaliased output columns collide under the name `?column?`
      (breaks `UNION` dedup and column access). Make derived column names unique.

### Medium — correctness
- [ ] `ORDER BY … NULLS FIRST/LAST` parsed but ignored (also in window/set-op ORDER BY).
- [ ] `CAST(float AS int)` truncates instead of rounding to nearest.
- [ ] `CAST(int AS boolean)` maps only `1`→true (nonzero should be true).
- [ ] `round()` of negative half-values rounds toward zero, not away.
- [ ] `substr(s, start, len)` with `start < 1` returns too many chars.
- [ ] `trim/ltrim/rtrim` ignore the 2nd (character-set) argument.
- [ ] `sqrt`/`power` of negatives leak `NaN` (should error).
- [ ] Unquoted identifiers are case-sensitive (Postgres folds to lowercase).
- [ ] `->>` on a JSON object/array emits compact JSON, not Postgres' canonical text.
- [ ] `->` to a JSON `null` collapses to SQL NULL (so `IS NULL` is wrong).
- [ ] Set-op branches with mismatched column counts aren't validated.
- [ ] Number vs numeric-string ordering uses lexical compare.
- [ ] `SELECT *` over `RIGHT/FULL JOIN` with an empty left table drops left columns.
- [ ] `INTERSECT ALL` / `EXCEPT ALL` behave as DISTINCT (the `ALL` is ignored).

### Medium — gaps (feature additions)
- [ ] `string_agg` / `array_agg` / `bool_and` / `bool_or` aggregates.
- [ ] `JOIN … USING (col)`.
- [ ] CTE column-alias list `WITH cte(a, b) AS (…)`.
- [ ] Parenthesized `SELECT` branches in set operations.
- [ ] Window frame clauses `ROWS/RANGE BETWEEN … PRECEDING/FOLLOWING`.
- [ ] `substring(s FROM a FOR b)` / `position(sub IN str)` syntax.

### Won't-fix / limitation (documented)
- Integer division returns float — the engine erases int-vs-float at the value
  level, so it can't replicate Postgres's `int / int → int`.
- `SUM` over bigint loses precision above 2^53 (JS `number`).

### Low
- [ ] Negative array index after `->` (`-> -1`) throws a parse error.
- [ ] Unterminated quoted string / identifier / block comment accepted.
- [ ] Trailing comma in the SELECT list mis-parses.
- [ ] A non-`CROSS` JOIN with no `ON`/`USING` is treated as a cross join.
- [ ] Bare (non-grouped) column accepted in a GROUP BY query.
- [ ] Integer subscript via `->` on a JSON object.
