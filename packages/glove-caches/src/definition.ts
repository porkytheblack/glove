// Reading a definition: every short form written out, and everything that is
// wrong with it said at once. Nothing here needs a store.

import { given, isObject, listed, nameProblem, own, Problems, type Fields } from "./names.js";
import { checkQuery } from "./query.js";
import type { CacheDefinition, CacheField, CacheFieldType, CacheProblem, CacheQuery, CacheStep, CacheTable } from "./types.js";
import { FIELD_TYPES, fitType, isFieldType, sameValue, show } from "./values.js";

/** A definition that can be kept, with the steps sent beside it, or everything that is wrong with it. */
export type ParsedCacheDefinition =
  | { readonly definition: CacheDefinition; readonly steps: ReadonlyArray<CacheStep>; readonly problems?: undefined }
  | { readonly problems: ReadonlyArray<CacheProblem>; readonly definition?: undefined; readonly steps?: undefined };

/**
 * Check a definition and write out its short forms. Its saved queries are
 * checked too: that each is one `SELECT`, that every table and column it
 * names exists, and that its arguments are the ones declared.
 */
export function parseCacheDefinition(input: unknown): ParsedCacheDefinition {
  const { definition, steps, problems } = readDefinition(input);
  return definition && !problems.length ? { definition, steps } : { problems };
}

/**
 * Read a definition and say what is wrong. When that is only its queries, the
 * design can still be compared with the one before, so there is a definition
 * then too, without the queries that can't run.
 */
export function readDefinition(input: unknown): { readonly definition?: CacheDefinition; readonly steps: ReadonlyArray<CacheStep>; readonly problems: ReadonlyArray<CacheProblem> } {
  const problems = new Problems();
  if (!isObject(input)) {
    problems.add("definition", `Give the definition as an object with cache, version, tables and queries. This is ${show(input)}.`);
    return { steps: [], problems: problems.found };
  }
  problems.unknown(input, ["cache", "version", "about", "tables", "queries", "steps"], "", "A definition");

  const { cache, version } = input;
  if (typeof cache !== "string") problems.add("cache", `Name the cache. This is ${show(cache)}.`);
  else named(cache, "cache", "cache", problems);
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) {
    problems.add("version", `Give a whole number from 1 up. This is ${show(version)}.`);
  }
  const about = readAbout(input.about, "about", problems);
  const tables = readTables(input.tables, problems);
  const steps = readSteps(input.steps, problems);
  const comparable = !problems.found.length;
  const queries = readQueries(input.queries, input.tables, steps, problems);
  return {
    ...(comparable ? { definition: { cache: cache as string, version: version as number, ...about, tables, queries } } : {}),
    steps,
    problems: problems.found,
  };
}

/** Two definitions say the same. The order of the names in them doesn't count. */
export function sameDefinition(a: CacheDefinition, b: CacheDefinition): boolean {
  return sameValue(a, b);
}

/** A definition as an agent would write it, with the short forms, so it can be shown and sent back changed. */
export function shortDefinition(definition: CacheDefinition): Fields {
  const { tables, queries, ...rest } = definition;
  return {
    ...rest,
    tables: mapNames(tables, ({ about, key, fields }) => ({
      ...(about === undefined ? {} : { about }),
      ...(key === "id" ? {} : { key }),
      fields: mapNames(fields, (field) => Object.keys(field).length === 1 ? field.type : field),
    })),
    queries: mapNames(queries, ({ about, sql, args }) => ({
      ...(about === undefined ? {} : { about }),
      ...(Object.keys(args).length ? { args } : {}),
      sql,
    })),
  };
}

function mapNames<T, R>(object: Readonly<Record<string, T>>, change: (value: T) => R): Record<string, R> {
  return Object.fromEntries(Object.entries(object).map(([name, value]) => [name, change(value)]));
}

function named(name: string, kind: Parameters<typeof nameProblem>[1], at: string, problems: Problems, place?: Pick<CacheProblem, "table" | "field">): void {
  const problem = nameProblem(name, kind);
  if (problem) problems.add(at, problem, place);
}

function readAbout(value: unknown, at: string, problems: Problems, place?: Pick<CacheProblem, "table" | "field">): { about?: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "string") problems.add(at, `Say what it is for in text. This is ${show(value)}.`, place);
  return typeof value === "string" && value.trim() ? { about: value.trim() } : {};
}

function readTables(input: unknown, problems: Problems): Record<string, CacheTable> {
  const tables: Record<string, CacheTable> = {};
  if (!isObject(input)) {
    problems.add("tables", `Give the tables as an object of names, each with its fields. This is ${show(input)}.`);
    return tables;
  }
  if (!given(input).length) problems.add("tables", "A cache needs at least one table.");
  for (const [table, value] of given(input)) {
    const at = `tables.${table}`;
    named(table, "table", at, problems, { table });
    if (!isObject(value) || !isObject(value.fields)) {
      problems.add(isObject(value) ? `${at}.fields` : at, `Give the fields of the table as an object, such as { "fields": { "id": "text" } }. This is ${show(isObject(value) ? value.fields : value)}.`, { table });
      continue;
    }
    problems.unknown(value, ["about", "key", "fields"], at, "A table");
    const fields: Record<string, CacheField> = {};
    for (const [field, description] of given(value.fields)) {
      const place = { table, field };
      named(field, "field", `${at}.fields.${field}`, problems, place);
      const read = readField(description, `${at}.fields.${field}`, place, problems);
      if (read) fields[field] = read;
    }
    tables[table] = { ...readAbout(value.about, `${at}.about`, problems, { table }), key: readKey(value, fields, table, at, problems), fields };
  }
  return tables;
}

function readField(input: unknown, at: string, place: { table: string; field: string }, problems: Problems): CacheField | undefined {
  const description = typeof input === "string" ? { type: input } : input;
  if (!isObject(description)) {
    problems.add(at, `Give the type of the field, or an object with its type. This is ${show(input)}.`, place);
    return undefined;
  }
  problems.unknown(description, ["type", "optional", "default", "values", "about"], at, "A field");
  const { type } = description;
  const [optional, values] = [description.optional ?? undefined, description.values ?? undefined];
  if (!isFieldType(type)) {
    problems.add(typeof input === "string" ? at : `${at}.type`, notAType(type), place);
    return undefined;
  }
  if (optional !== undefined && typeof optional !== "boolean") problems.add(`${at}.optional`, `Give true or false. This is ${show(optional)}.`, place);
  const limited = values === undefined ? undefined : readValues(type, values, `${at}.values`, place, problems);
  return {
    type,
    ...(optional === true ? { optional } : {}),
    ...readDefault(type, limited, description.default, `${at}.default`, place, problems),
    ...(limited ? { values: limited } : {}),
    ...readAbout(description.about, `${at}.about`, problems, place),
  };
}

function notAType(type: unknown): string {
  return `${type === undefined ? "Give its type" : `${show(type)} isn't a type`}. A field is ${listed(FIELD_TYPES, "or")}.`;
}

function readValues(type: CacheFieldType, input: unknown, at: string, place: { table: string; field: string }, problems: Problems): string[] | undefined {
  if (type !== "text") {
    problems.add(at, `Only a text field can be limited to values, and this one is ${type}.`, place);
    return undefined;
  }
  if (!Array.isArray(input) || !input.length) {
    problems.add(at, `List the values the field may hold. This is ${Array.isArray(input) ? "an empty list" : show(input)}.`, place);
    return undefined;
  }
  const values: string[] = [];
  input.forEach((entry, index) => {
    const fitted = entry === null || entry === undefined ? { problem: `Give text. This is ${show(entry)}.` } : fitType("text", entry);
    if (fitted.problem !== undefined) problems.add(`${at}[${index}]`, fitted.problem, place);
    else if (values.includes(fitted.value as string)) problems.add(`${at}[${index}]`, `${show(fitted.value)} is in the list twice.`, place);
    else values.push(fitted.value as string);
  });
  return values;
}

function readDefault(type: CacheFieldType, values: string[] | undefined, input: unknown, at: string, place: { table: string; field: string }, problems: Problems): { default?: unknown } {
  if (input === undefined) return {};
  if (input === null) {
    problems.add(at, "A default can't be empty. Leave it out, and make the field optional if a record may do without it.", place);
    return {};
  }
  const fitted = fitType(type, input);
  if (fitted.problem !== undefined) problems.add(at, fitted.problem, place);
  else if (values && !values.includes(fitted.value as string)) problems.add(at, `The default has to be one of the values: ${values.map(show).join(", ")}. This is ${show(fitted.value)}.`, place);
  else return { default: fitted.value };
  return {};
}

/** The key tells records apart, so every record has to have one, and it has to compare as text. */
function readKey(table: Fields, fields: Record<string, CacheField>, name: string, at: string, problems: Problems): string {
  const key = table.key ?? "id";
  if (typeof key !== "string") {
    problems.add(`${at}.key`, `Name the field that tells records apart. This is ${show(key)}.`, { table: name });
    return "id";
  }
  const place = { table: name, field: key };
  const field = own(fields, key);
  if (!field) {
    // A field that is there and couldn't be read has been reported already.
    if (own(table.fields as Fields, key) === undefined) {
      problems.add(table.key === undefined ? `${at}.fields` : `${at}.key`, `The table has no field "${key}" to tell its records apart. Add it, or name another field in "key".`, place);
    }
    return key;
  }
  if (field.type !== "text" && field.type !== "integer") problems.add(`${at}.fields.${key}`, `This is the key of the table, so it has to be text or integer. It is ${field.type}.`, place);
  if (field.optional) problems.add(`${at}.fields.${key}.optional`, "This is the key of the table, so every record needs it.", place);
  if (field.default !== undefined) problems.add(`${at}.fields.${key}.default`, "This is the key of the table, so it can't have a default: two records would get the same one.", place);
  return key;
}

function readQueries(input: unknown, tables: unknown, steps: ReadonlyArray<CacheStep>, problems: Problems): Record<string, CacheQuery> {
  const queries: Record<string, CacheQuery> = {};
  if (input === undefined || input === null) return queries;
  if (!isObject(input)) {
    problems.add("queries", `Give the queries as an object of names, each with its sql. This is ${show(input)}.`);
    return queries;
  }
  const names = fieldNames(tables);
  for (const [query, value] of given(input)) {
    const at = `queries.${query}`;
    named(query, "query", at, problems);
    if (!isObject(value)) {
      problems.add(at, `Give the query as an object with its sql. This is ${show(value)}.`);
      continue;
    }
    problems.unknown(value, ["about", "sql", "args"], at, "A query");
    const args = readArgs(value.args, `${at}.args`, problems);
    if (typeof value.sql !== "string" || !value.sql.trim()) {
      problems.add(`${at}.sql`, `Write the query as one SELECT. This is ${show(value.sql)}.`);
      continue;
    }
    const sql = value.sql.trim();
    if (names) checkSaved(sql, names, isObject(value.args) ? value.args : {}, steps, at, problems);
    queries[query] = { ...readAbout(value.about, `${at}.about`, problems), sql, args };
  }
  return queries;
}

function readArgs(input: unknown, at: string, problems: Problems): Record<string, CacheFieldType> {
  const args: Record<string, CacheFieldType> = {};
  if (input === undefined || input === null) return args;
  if (!isObject(input)) {
    problems.add(at, `Give the arguments as an object of names and types, such as { "day": "date" }. This is ${show(input)}.`);
    return args;
  }
  for (const [name, type] of given(input)) {
    named(name, "argument", `${at}.${name}`, problems);
    if (isFieldType(type)) args[name] = type;
    else problems.add(`${at}.${name}`, notAType(type));
  }
  return args;
}

/**
 * The names a query can use, or nothing when the tables can't be read. A
 * field whose description is wrong still counts, because its query is right.
 */
function fieldNames(tables: unknown): Record<string, string[]> | undefined {
  if (!isObject(tables)) return undefined;
  const names: Record<string, string[]> = {};
  for (const [table, value] of given(tables)) {
    if (!isObject(value) || !isObject(value.fields)) return undefined;
    names[table] = given(value.fields).map(([field]) => field);
  }
  return names;
}

function checkSaved(sql: string, tables: Record<string, string[]>, declared: Fields, steps: ReadonlyArray<CacheStep>, at: string, problems: Problems): void {
  const checked = checkQuery(sql, tables);
  if (checked.problem !== undefined) {
    problems.add(`${at}.sql`, [checked.problem, checked.missing && movedAway(checked.missing, steps)].filter(Boolean).join(" "));
    return;
  }
  const types = new Map(given(declared));
  for (const name of checked.args) {
    if (!types.has(name)) problems.add(`${at}.args.${name}`, `The query uses :${name}. Declare it in args with its type, such as { "${name}": "text" }.`);
  }
  for (const name of types.keys()) {
    if (!checked.args.includes(name)) problems.add(`${at}.args.${name}`, `The query doesn't use :${name}. Take it out of args, or use it.`);
  }
}

/** Steps move records and leave queries alone, so say where the missing name went. */
function movedAway(missing: string, steps: ReadonlyArray<CacheStep>): string | undefined {
  const name = missing.split(".").at(-1)!;
  for (const step of steps) {
    if (step.op === "rename" && step.from.split(".").at(-1) === name) return `A step renames ${step.from} to ${step.to}. Change the query to match.`;
    if (step.op === "drop" && ("table" in step ? step.table : step.field).split(".").at(-1) === name) return `A step drops ${"table" in step ? step.table : step.field}. Change the query to do without it, or leave the query out.`;
  }
  return undefined;
}

function readSteps(input: unknown, problems: Problems): CacheStep[] {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) {
    problems.add("steps", `Give the steps as a list. This is ${show(input)}.`);
    return [];
  }
  return input.flatMap((value: unknown, index) => readStep(value, `steps[${index}]`, problems) ?? []);
}

function readStep(input: unknown, at: string, problems: Problems): CacheStep | undefined {
  if (!isObject(input)) {
    problems.add(at, `Give a step as an object with its op. This is ${show(input)}.`);
    return undefined;
  }
  const before = problems.found.length;
  /** A place in the design: `invoices`, or `invoices.total`. */
  const place = (member: "from" | "to" | "field" | "table", what: "a table" | "a field" | "either"): string => {
    const value = input[member];
    const parts = typeof value === "string" ? value.split(".") : [];
    const fits = parts.length === 2 ? what !== "a table" : parts.length === 1 && what !== "a field";
    if (!fits || parts.some((part) => !part)) {
      const example = what === "a table" ? "invoices" : what === "a field" ? "invoices.total" : "invoices, or invoices.total for a field";
      problems.add(`${at}.${member}`, `Name ${what === "either" ? "a table or a field" : what}, such as ${example}. This is ${show(value)}.`);
    }
    return value as string;
  };
  let step: CacheStep | undefined;
  switch (input.op) {
    case "rename": {
      problems.unknown(input, ["op", "from", "to"], at, "A rename");
      const from = place("from", "either");
      const to = place("to", typeof from !== "string" ? "either" : from.includes(".") ? "a field" : "a table");
      step = { op: "rename", from, to };
      break;
    }
    case "convert":
      problems.unknown(input, ["op", "field", "to"], at, "A convert");
      if (!isFieldType(input.to)) problems.add(`${at}.to`, notAType(input.to));
      step = { op: "convert", field: place("field", "a field"), to: input.to as CacheFieldType };
      break;
    case "drop":
      problems.unknown(input, ["op", "field", "table"], at, "A drop");
      if (input.field !== undefined && input.table !== undefined) problems.add(at, "Drop a field or a table in one step, not both.");
      step = input.table !== undefined ? { op: "drop", table: place("table", "a table") } : { op: "drop", field: place("field", "a field") };
      break;
    default:
      problems.add(`${at}.op`, `A step is rename, convert or drop. This is ${show(input.op)}.`);
  }
  return problems.found.length > before ? undefined : step;
}
