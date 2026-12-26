// Running saved queries before a design is kept. A terminal runs them when no
// agent is there to notice, so a query that can only fail has to be found when
// it is sent, and not when the first record arrives.

import { own } from "./names.js";
import { checkQuery, namesOf, openRecords, runQuery } from "./query.js";
import type { CacheDefinition, CacheFieldType, CacheProblem, CacheQuery, CacheRecord } from "./types.js";
import { sameValue } from "./values.js";

type Tables = Readonly<Record<string, ReadonlyArray<CacheRecord>>>;

/**
 * What fails whatever the records hold: an operator that doesn't take these
 * types, or text or a number as a condition. Other errors can depend on what a
 * record says, such as text that isn't a number, and made-up records prove
 * nothing about those.
 */
const ALWAYS_FAILS = /operator does not exist|a timestamp minus a timestamp|a condition has to be true or false, and this one is (?:the text|-?\d)/i;

/** Try every saved query on a few records made up from the design. */
export async function tryQueries(definition: CacheDefinition, now: () => Date): Promise<CacheProblem[]> {
  if (!Object.keys(definition.queries).length) return [];
  const records = await openRecords(definition, madeUp(definition), now);
  const problems: CacheProblem[] = [];
  for (const [name, query] of Object.entries(definition.queries)) {
    const problem = await failure(records, definition, query);
    if (problem && ALWAYS_FAILS.test(problem)) problems.push({ at: `queries.${name}.sql`, problem: `This can't work, whatever the records hold. ${problem}` });
  }
  return problems;
}

/** The saved queries that work on the records as they are, and would fail on them as the new design makes them. */
export async function stoppedQueries(previous: CacheDefinition, before: Tables, next: CacheDefinition, after: Tables, now: () => Date): Promise<CacheProblem[]> {
  const kept = Object.entries(next.queries).filter(([name, { sql, args }]) => {
    const query = own(previous.queries, name);
    return query?.sql === sql && sameValue(query.args, args);
  });
  if (!kept.length) return [];
  const [old, changed] = await Promise.all([openRecords(previous, before, now), openRecords(next, after, now)]);
  const problems: CacheProblem[] = [];
  for (const [name, query] of kept) {
    const problem = await failure(changed, next, query);
    if (problem && !(await failure(old, previous, query))) problems.push({ at: `queries.${name}.sql`, problem: `This query works now, and would stop working with the new design. ${problem}` });
  }
  return problems;
}

async function failure(records: Awaited<ReturnType<typeof openRecords>>, definition: CacheDefinition, { sql, args }: CacheQuery): Promise<string | undefined> {
  const checked = checkQuery(sql, namesOf(definition));
  if (checked.problem !== undefined) return checked.problem;
  return (await runQuery(records, checked, Object.fromEntries(Object.entries(args).map(([name, type]) => [name, example(type, 0)])))).problem;
}

/** Enough records that a condition on a status, a day or a yes and no lets one of them through. */
function madeUp(definition: CacheDefinition): Tables {
  return Object.fromEntries(Object.entries(definition.tables).map(([name, { fields }]) => {
    const most = Math.max(2, ...Object.values(fields).map((field) => field.values?.length ?? 0));
    return [name, Array.from({ length: Math.min(most, 10) }, (_, index) =>
      Object.fromEntries(Object.entries(fields).map(([field, { type, values }]) => [field, values ? values[index % values.length] : example(type, index)])))];
  }));
}

function example(type: CacheFieldType, index: number): unknown {
  switch (type) {
    case "text": return "text";
    case "integer":
    case "number": return index + 1;
    case "boolean": return index % 2 === 0;
    case "date": return index % 2 === 0 ? "2001-01-01" : "2099-12-31";
    case "timestamp": return index % 2 === 0 ? "2001-01-01T00:00:00Z" : "2099-12-31T00:00:00Z";
    case "json": return {};
  }
}
