// Live records in a terminal: what the queries it names give back.

import type { DataFields, TerminalDocument, TerminalProblem } from "./document";
import type { TerminalCaches } from "./host";
import { firstName, fillData, holesInData } from "./path";
import { scopeOf } from "./present";
import type { StoredTerminal } from "./terminal";

/** The most records one query puts on a terminal. All of them are stored with it. */
const MOST_RECORDS = 1_000;

export type Rows = NonNullable<StoredTerminal["rows"]>;

export interface RanRows {
  readonly rows: Rows;
  /** Everything a query was refused for. */
  readonly problems: ReadonlyArray<TerminalProblem>;
  /** Those that nothing a person chose could bring about. */
  readonly broken: ReadonlyArray<TerminalProblem>;
  readonly leftOut: ReadonlyArray<TerminalProblem>;
}

/**
 * Run the queries of a document, with what its state holds now. Where one
 * fails, the records in `rows` stay, because an empty list would say that
 * there are none.
 */
export async function runRows(live: Pick<StoredTerminal, "document" | "state" | "data" | "rows">, caches: TerminalCaches): Promise<RanRows> {
  const scope = scopeOf({ state: live.state, data: live.data });
  const problems: TerminalProblem[] = [];
  const broken: TerminalProblem[] = [];
  const leftOut: TerminalProblem[] = [];
  const results = await Promise.all(Object.entries(live.document.rows ?? {}).map(async ([name, { cache, query, args = {} }]) => {
    const given = fillData(args, scope) as DataFields;
    // Something the query asks for hasn't been chosen yet.
    if (Object.keys(args).some((arg) => !Object.hasOwn(given, arg))) return [name, []] as const;
    const reply = await caches.query({ cache, query, args: given, limit: MOST_RECORDS });
    if (!reply.ok) {
      const said = reply.problems.map(({ at, problem }) => ({ at: [`rows.${name}`, at].filter(Boolean).join("."), problem }));
      problems.push(...said);
      // Somebody typed what isn't a day, say, and nothing matches that.
      if (reply.problems.every(({ at }) => at.startsWith("args."))) return [name, []] as const;
      broken.push(...said);
      return [name, live.rows?.[name] ?? []] as const;
    }
    if (reply.truncated) leftOut.push({ at: `rows.${name}`, problem: `Only the first ${MOST_RECORDS} records are shown.` });
    return [name, reply.rows as ReadonlyArray<DataFields>] as const;
  }));
  return { rows: Object.fromEntries(results), problems, broken, leftOut };
}

/** The records a terminal shows now. A query that fails is told to `failed`. */
export async function readRows(live: Parameters<typeof runRows>[0], caches: TerminalCaches, failed: (error: Error) => void): Promise<Rows> {
  const { rows, broken } = await runRows(live, caches);
  if (broken.length) failed(new Error(broken.map(({ at, problem }) => `${at}: ${problem}`).join("\n")));
  return rows;
}

/** The keys of the state that a document's queries read. */
export function keysOfRows(document: TerminalDocument): Set<string> {
  return new Set(Object.values(document.rows ?? {}).flatMap(({ args }) => holesInData(args).map(firstName)));
}

/** The rows it had, when nothing in them is different now. */
export function sameRows(before: Rows | undefined, after: Rows): Rows {
  return before && JSON.stringify(before) === JSON.stringify(after) ? before : after;
}
