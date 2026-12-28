// Reading a cache with SQL. Every query goes through `checkQuery`, a saved one
// and one an agent makes up on the spot alike: it is one `SELECT` over the
// tables of this cache, and what it is given reaches the engine as values.

import { inspectQuery, MemoryBackend, namedParameters } from "glove-sql";
import { isObject, given, listed, own, type Fields, type Problems } from "./names.js";
import type { CacheDefinition, CacheFieldType, CacheRecord } from "./types.js";
import { copyJson, fitType, show } from "./values.js";

/** A query that can run, or what is wrong with it. */
export type CheckedQuery =
  | {
      /** The query with `$1`, `$2` and so on in the place of its arguments. */
      readonly sql: string;
      /** The name of the argument that each of them stands for, in order. */
      readonly args: ReadonlyArray<string>;
      readonly columns: ReadonlyArray<string>;
      readonly problem?: undefined;
    }
  | {
      readonly problem: string;
      /** The table or column that isn't there, when that is the problem. */
      readonly missing?: string;
    };

/** Check a query against the names of the tables and their fields, whether or not there are records. */
export function checkQuery(sql: string, tables: Readonly<Record<string, ReadonlyArray<string>>>): CheckedQuery {
  let args: ReadonlyArray<string> = [];
  try {
    const named = namedParameters(sql);
    args = named.names;
    const shape = inspectQuery(named.sql, Object.entries(tables).map(([name, fields]) => ({ name, columns: fields.map((field) => ({ name: field })) })));
    if (shape.kind !== "select") return { problem: "A query can only read, so it has to be one SELECT." };
    // What a person types into a terminal can be an argument here, and a short
    // expression can hold the process for hours.
    if (shape.regularExpressions) return { problem: "A query can't use a regular expression (~ or regexp_replace), because some never finish. Use LIKE, ILIKE, position, split_part or replace." };
    const outside = shape.tables.find((table) => !Object.hasOwn(tables, table));
    if (outside !== undefined) return { problem: `A query can only read the tables of its cache: ${listed(Object.keys(tables))}. "${outside}" isn't one of them.` };
    // A row is a plain object, and this name would set what it inherits from.
    if (shape.columns.includes("__proto__")) return { problem: `A column can't be called "__proto__". Give it another name with AS.` };
    return { sql: named.sql, args, columns: shape.columns };
  } catch (error) {
    return explainMissing(error, sql, tables) ?? { problem: explain(error, args) };
  }
}

/** The tables of a cache with the names of their fields, as `checkQuery` takes them. */
export function namesOf(definition: CacheDefinition): Record<string, string[]> {
  return Object.fromEntries(Object.entries(definition.tables).map(([name, table]) => [name, Object.keys(table.fields)]));
}

function explainMissing(error: unknown, sql: string, tables: Readonly<Record<string, ReadonlyArray<string>>>): CheckedQuery | undefined {
  const [, kind, missing] = /(relation|column) "([^"]+)" does not exist/.exec(messageOf(error)) ?? [];
  if (!missing) return undefined;
  if (kind === "relation") return { problem: `There is no table "${missing}". This cache has ${listed(Object.keys(tables))}.`, missing };
  const words = new Set(sql.toLowerCase().split(/[^a-z0-9_]+/));
  const read = Object.entries(tables).filter(([name]) => words.has(name));
  return { problem: [`There is no column "${missing}".`, ...read.map(([name, fields]) => `${name} has ${listed(fields)}.`)].join(" "), missing };
}

/** An error of the engine as a sentence, with the arguments under the names they have in the query. */
function explain(error: unknown, args: ReadonlyArray<string>): string {
  const text = messageOf(error)
    .replace(/^MemoryBackend(?: SQL parse error)?: /, "")
    .replace(/\$(\d+)/g, (written, number) => args[number - 1] === undefined ? written : `:${args[number - 1]}`);
  const sentence = `${/^[a-z]+ /.test(text) ? text[0].toUpperCase() + text.slice(1) : text}${/[.?!]$/.test(text) ? "" : "."}`;
  return /^(Unsupported|Expected one) statement/.test(sentence) ? `A query has to be one SELECT. ${sentence}` : sentence;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Fit the arguments of a saved query to the types it declares. */
export function fitArgs(types: Readonly<Record<string, CacheFieldType>>, input: unknown, problems: Problems): Record<string, unknown> {
  const args = readArgs(input, problems);
  const values: Record<string, unknown> = {};
  for (const [name, type] of Object.entries(types)) {
    const value = own(args, name);
    if (value === undefined) problems.add(`args.${name}`, `The query needs :${name}, which is ${type}.`);
    else if (value === null) values[name] = null;
    else {
      const fitted = fitType(type, value);
      if (fitted.problem !== undefined) problems.add(`args.${name}`, fitted.problem);
      else values[name] = fitted.value;
    }
  }
  refuseOthers(args, Object.keys(types), problems);
  return values;
}

/** Take the arguments of a query that declares no types. */
export function takeArgs(names: ReadonlyArray<string>, input: unknown, problems: Problems): Record<string, unknown> {
  const args = readArgs(input, problems);
  const values: Record<string, unknown> = {};
  for (const name of names) {
    const value = own(args, name);
    const fitted = value === undefined ? { problem: `The query uses :${name}. Give it a value.` } : fitType("json", value);
    if (fitted.problem !== undefined) problems.add(`args.${name}`, fitted.problem);
    else values[name] = fitted.value;
  }
  refuseOthers(args, names, problems);
  return values;
}

function readArgs(input: unknown, problems: Problems): Fields {
  if (input === undefined || input === null || isObject(input)) return (input ?? {}) as Fields;
  problems.add("args", `Give the arguments as an object of names and values. This is ${show(input)}.`);
  return {};
}

function refuseOthers(args: Fields, names: ReadonlyArray<string>, problems: Problems): void {
  for (const [name] of given(args)) {
    if (!names.includes(name)) problems.add(`args.${name}`, `The query has no argument "${name}". ${names.length ? `It has ${listed(names)}.` : "It has none."}`);
  }
}

/** A query that joins every record of big tables with every other would hold the process for a long time. This is about a second. */
const MOST_ROWS_READ = 3_000_000;

/** Records that queries can run on. They are used as they are, and a query never changes them. */
export function openRecords(definition: CacheDefinition, tables: Readonly<Record<string, ReadonlyArray<CacheRecord>>>, now: () => Date): Promise<MemoryBackend> {
  return MemoryBackend.create({
    tables: Object.entries(definition.tables).map(([name, { fields }]) => ({
      name,
      columns: Object.entries(fields).map(([field, { type }]) => ({ name: field, type })),
      rows: tables[name] as Array<Record<string, unknown>>,
    })),
    now,
    // Text that holds a number or a moment compares by what it means, and what
    // can't be answered is an error and not a wrong answer.
    strict: true,
    maxRowsRead: MOST_ROWS_READ,
  });
}

export interface QueryRows {
  readonly columns: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<Readonly<Record<string, unknown>>>;
  /** How many there were before they were cut to the limit. */
  readonly total: number;
  readonly problem?: undefined;
}

/** Run a query that was checked. The rows are the caller's own: changing one changes nothing here. */
export async function runQuery(records: MemoryBackend, query: CheckedQuery & { problem?: undefined }, values: Fields, limit = Infinity): Promise<QueryRows | { readonly problem: string }> {
  try {
    const { rows } = await records.query(query.sql, query.args.map((name) => values[name]));
    return {
      columns: query.columns,
      rows: rows.slice(0, limit).map((row) => Object.fromEntries(query.columns.map((column) => [column, copyJson(row[column] ?? null)]))),
      total: rows.length,
    };
  } catch (error) {
    return { problem: explain(error, query.args) };
  }
}
