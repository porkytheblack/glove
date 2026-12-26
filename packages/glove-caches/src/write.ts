// Working a write out. Operations run in order on the records as they are,
// each seeing what the ones before it did, and nothing is kept here: what
// comes out is the whole change, or everything that is wrong with it.

import { given, isObject, listed, nameProblem, own, Problems, type Fields } from "./names.js";
import { recordId, type CacheCommit, type StoredCache } from "./store.js";
import type { CacheChange, CacheDefinition, CacheField, CacheOperation, CacheProblem, CacheRecord, CacheTable, CacheWrite } from "./types.js";
import { fitField, sameValue, show } from "./values.js";

const MEMBERS: Readonly<Record<CacheOperation["op"], ReadonlyArray<string>>> = {
  insert: ["op", "table", "row"],
  update: ["op", "table", "id", "set", "if"],
  upsert: ["op", "table", "row", "if"],
  delete: ["op", "table", "id", "if"],
};

const OPERATIONS = Object.keys(MEMBERS) as ReadonlyArray<CacheOperation["op"]>;

/** Read what `write` was given, as far as it can be read without the cache. */
export function readWrite(input: unknown): { readonly write: CacheWrite; readonly problems?: undefined } | { readonly problems: ReadonlyArray<CacheProblem> } {
  const problems = new Problems();
  if (!isObject(input)) {
    problems.add("write", `Give the write as an object with cache and write. This is ${show(input)}.`);
    return { problems: problems.found };
  }
  problems.unknown(input, ["cache", "key", "write"], "", "A write");
  const { cache, key, write } = input;
  if (typeof cache !== "string") problems.add("cache", `Name the cache. This is ${show(cache)}.`);
  else {
    const problem = nameProblem(cache, "cache");
    if (problem) problems.add("cache", problem);
  }
  const text = typeof key === "number" && Number.isFinite(key) ? String(key) : key;
  if (text !== undefined && text !== null && (typeof text !== "string" || !text.trim())) problems.add("key", `Give the key as text, or leave it out. This is ${show(key)}.`);
  readOperations(write, problems);
  if (problems.found.length) return { problems: problems.found };
  return { write: { cache: cache as string, ...(typeof text === "string" ? { key: text } : {}), write: write as ReadonlyArray<CacheOperation> } };
}

function readOperations(input: unknown, problems: Problems): ReadonlyArray<unknown> {
  if (Array.isArray(input) && input.length) return input;
  problems.add("write", `List what to write, such as { "op": "insert", "table": "…", "row": { … } }. This is ${Array.isArray(input) ? "an empty list" : show(input)}.`);
  return [];
}

/**
 * Check what a write says against the design, before its values are known: a
 * terminal's button or a playbook fills them in when it runs. Tables, fields
 * and operations have to exist, and a new record has to give what it needs.
 * What the fields hold is not looked at. `write` is the list of operations, or
 * the whole write.
 */
export function checkCacheWrite(definition: CacheDefinition, write: unknown): CacheProblem[] {
  const problems = new Problems();
  if (isObject(write)) {
    problems.unknown(write, ["cache", "key", "write"], "", "A write");
    if (write.cache !== undefined && write.cache !== definition.cache) problems.add("cache", `This is the cache "${definition.cache}", and the write is for ${show(write.cache)}.`);
  }
  readOperations(isObject(write) ? write.write : write, problems).forEach((operation, index) => {
    readOperation(definition, operation, `write[${index}]`, problems, true);
  });
  return problems.found;
}

/** An operation on a table that exists. */
interface Read {
  readonly op: CacheOperation["op"];
  readonly name: string;
  readonly table: CacheTable;
  readonly id: unknown;
  /** The fields that `row` or `set` gives, of those that the table has. */
  readonly values: Fields;
  /** Where they stand: `write[0].row` or `write[1].set`. */
  readonly at: string;
  readonly if?: Fields;
}

/** Text that is one hole and nothing else stands for a value that comes later, and that can be a whole object. */
const HOLE = /^\s*\{\{[^{}]*\}\}\s*$/;

/** Read one operation and say everything that is wrong with it, short of what its fields hold. */
function readOperation(definition: CacheDefinition, input: unknown, at: string, problems: Problems, holes = false): Read | undefined {
  if (!isObject(input)) {
    problems.add(at, `Give an operation as an object with op and table. This is ${show(input)}.`);
    return undefined;
  }
  const op = OPERATIONS.find((known) => known === input.op);
  if (!op) problems.add(`${at}.op`, `An operation is insert, update, upsert or delete. This is ${show(input.op)}.`);
  const name = input.table;
  const table = typeof name === "string" ? own(definition.tables, name) : undefined;
  if (!table) {
    const known = listed(Object.keys(definition.tables));
    problems.add(`${at}.table`, typeof name === "string" ? `The cache "${definition.cache}" has no table "${name}". It has ${known}.` : `Name the table. The cache "${definition.cache}" has ${known}.`);
  }
  if (!op || !table) return undefined;
  problems.unknown(input, MEMBERS[op], at, `${op === "delete" ? "A" : "An"} ${op}`);

  const adds = op === "insert" || op === "upsert";
  const key = adds ? isObject(input.row) ? own(input.row, table.key) : undefined : input.id;
  const place = { table: name as string, ...(typeof key === "string" || typeof key === "number" ? { id: String(key) } : {}) };
  /** The fields of a member, or nothing when they can't be read or aren't there yet. */
  const fields = (member: "row" | "set" | "if", what: string): Fields | undefined => {
    const value = input[member];
    if (holes && typeof value === "string" && HOLE.test(value)) return undefined;
    if (!isObject(value) || !given(value).length) {
      problems.add(`${at}.${member}`, `${what} This is ${isObject(value) ? "an object with no fields" : show(value)}.`, place);
      return undefined;
    }
    for (const [field] of given(value)) {
      if (!own(table.fields, field)) problems.add(`${at}.${member}.${field}`, `The table "${name}" has no field "${field}". It has ${listed(Object.keys(table.fields))}.`, { ...place, field });
    }
    return Object.fromEntries(given(value).filter(([field]) => own(table.fields, field)));
  };

  let values: Fields | undefined;
  if (adds) {
    values = fields("row", "Give the record in row, as an object with its fields.");
    // An upsert may find the record there, and then it needs the key and nothing else.
    const needed = Object.entries(table.fields).filter(([field, { optional, default: usual }]) => field === table.key || (op === "insert" && !optional && usual === undefined));
    for (const [field, { type }] of values ? needed : []) {
      if (!Object.hasOwn(values!, field)) problems.add(`${at}.row.${field}`, `A record of "${name}" needs this field, which is ${type}.`, { ...place, field });
    }
  } else if (input.id === undefined || input.id === null) {
    problems.add(`${at}.id`, `Say which record of "${name}", by its ${table.key}.`, place);
  }
  if (op === "update") {
    values = fields("set", "Say what to change in set, as an object with at least one field.");
    if (values && Object.hasOwn(values, table.key)) {
      problems.add(`${at}.set.${table.key}`, `"${table.key}" is the key of "${name}", and a record keeps its key. Leave it out of set. To give a record another key, delete it and insert it again.`, { ...place, field: table.key });
    }
  }
  // A condition whose value wasn't filled in can arrive empty. Reading that as
  // no condition would let through the write it was there to stop.
  const condition = op === "insert" || input.if === undefined ? undefined : fields("if", "Name the fields in if with the values they must still hold, or leave if out.");
  return { op, name: name as string, table, id: key, values: values ?? {}, at: `${at}.${op === "update" ? "set" : "row"}`, ...(condition ? { if: condition } : {}) };
}

/** What a write comes to. */
export interface WorkedOut extends Pick<CacheCommit, "put" | "remove"> {
  readonly changes: ReadonlyArray<CacheChange>;
  readonly problems?: undefined;
}

export interface Refused {
  readonly reason: "condition" | "invalid";
  readonly problems: ReadonlyArray<CacheProblem>;
}

/** Work a write out against the records as they are. */
export function workOut(stored: Pick<StoredCache, "definition" | "tables">, operations: ReadonlyArray<unknown>): WorkedOut | Refused {
  const work = new Work(stored);
  operations.forEach((operation, index) => work.run(operation, `write[${index}]`));
  return work.result();
}

type Place = Pick<CacheProblem, "table" | "id" | "field">;

class Work {
  private readonly problems = new Problems();
  /** Something is wrong that isn't an `if`. */
  private invalid = false;
  /** The records of each table by id, from when the table is first used. */
  private readonly before = new Map<string, Map<string, CacheRecord>>();
  /** What each record that was touched is now, or `null` when it is gone. */
  private readonly after = new Map<string, Map<string, CacheRecord | null>>();
  /** The records that were touched, in the order they were first. */
  private readonly touched: Array<{ readonly table: string; readonly id: string }> = [];
  /**
   * Records that an operation should have changed and couldn't. What a later
   * operation finds there means nothing, so nothing is said about it: one
   * mistake would otherwise read as several.
   */
  private readonly unsure = new Set<string>();
  /** An operation couldn't be read at all, so any record may be one that it should have changed. */
  private lost = false;

  constructor(private readonly stored: Pick<StoredCache, "definition" | "tables">) {}

  run(input: unknown, at: string): void {
    const found = this.problems.found.length;
    const operation = readOperation(this.stored.definition, input, at, this.problems);
    if (!operation) {
      this.invalid = this.lost = true;
      return;
    }
    const { op, name } = operation;
    const id = this.idOf(operation, at);
    const place = { table: name, ...(id === undefined ? {} : { id }) };
    const sure = id !== undefined && !this.lost && !this.unsure.has(`${name} ${id}`);
    const current = id === undefined ? undefined : this.find(name, id);

    if (sure && op === "insert" && current) {
      this.problems.add(`${operation.at}.${operation.table.key}`, `There is a record "${id}" in "${name}" already. Use update to change it, or upsert to do whichever is needed.`, { ...place, field: operation.table.key });
    }
    if (sure && (op === "update" || op === "delete") && !current) {
      this.problems.add(`${at}.id`, `There is no record "${id}" in "${name}".${op === "update" ? " Use insert or upsert to add one." : ""}`, place);
    }
    const record = op === "delete" ? null : this.record(operation, op === "insert" ? undefined : current, place);
    // An upsert that adds the record needs every field. With an `if` it can't
    // add one, because a record that isn't there holds no values.
    if (sure && op === "upsert" && !current && !operation.if) this.needEveryField(operation, place);
    const conditions = this.conditions(operation, `${at}.if`, place);
    const wrong = this.problems.found.length > found;
    this.invalid ||= wrong;

    if (sure && conditions.length) this.checkConditions(operation, conditions, current, `${at}.if`, place);
    if (id === undefined) return;
    if (wrong) this.unsure.add(`${name} ${id}`);
    // An `if` that doesn't hold refuses the write. What comes after it is still
    // judged as if it had held, because that is what it was written for. Only an
    // upsert that found no record changes nothing: its `if` can't hold there.
    else if (current || !operation.if) this.keep(name, id, record);
  }

  /** Which record an operation is about. */
  private idOf({ op, name, table, id }: Read, at: string): string | undefined {
    const adds = op === "insert" || op === "upsert";
    // `readOperation` has said so when none was given. In a row, one that is `null` was given.
    if (id === undefined || (id === null && !adds)) return undefined;
    const fitted = fitField(table.fields[table.key], id);
    if (fitted.problem === undefined && fitted.value !== "") return String(fitted.value);
    this.problems.add(adds ? `${at}.row.${table.key}` : `${at}.id`, fitted.problem ?? "The key of a record can't be empty.", { table: name, field: table.key });
    return undefined;
  }

  /** The record an operation makes: the fields it gives, over the ones that are there or over the defaults. */
  private record({ table, values, at }: Read, current: CacheRecord | undefined, place: Place): CacheRecord {
    return Object.fromEntries(Object.entries(table.fields).map(([field, description]) => {
      const value = own(values, field);
      if (value === undefined) return [field, (current ? own(current, field) : description.default) ?? null];
      // `idOf` has said what is wrong with a key.
      if (field === table.key) return [field, fitField(description, value).value ?? null];
      return [field, this.fit(description, value, `${at}.${field}`, { ...place, field }) ?? null];
    }));
  }

  private needEveryField({ name, table, values, at }: Read, place: Place): void {
    for (const [field, { type, optional, default: usual }] of Object.entries(table.fields)) {
      if (optional || usual !== undefined || field === table.key || Object.hasOwn(values, field)) continue;
      this.problems.add(`${at}.${field}`, `There is no record "${place.id}" in "${name}" yet, and a new one needs this field, which is ${type}.`, { ...place, field });
    }
  }

  private fit(field: CacheField, value: unknown, at: string, place: Place): unknown {
    const fitted = fitField(field, value);
    if (fitted.problem !== undefined) this.problems.add(at, fitted.problem, place);
    return fitted.value;
  }

  /** The values in `if`, in the form records are kept in so that they compare. */
  private conditions({ if: condition, table }: Read, at: string, place: Place): Array<[string, unknown]> {
    return Object.entries(condition ?? {}).flatMap(([field, value]): Array<[string, unknown]> => {
      const fitted = value === null ? null : this.fit(table.fields[field], value, `${at}.${field}`, { ...place, field });
      return fitted === undefined ? [] : [[field, fitted]];
    });
  }

  private checkConditions({ op, name }: Read, conditions: ReadonlyArray<[string, unknown]>, current: CacheRecord | undefined, at: string, place: Place): void {
    if (!current) {
      // For an update or a delete, the missing record has been reported.
      if (op === "upsert") this.problems.add(at, `There is no record "${place.id}" in "${name}", so it doesn't hold these values.`, place);
      return;
    }
    for (const [field, value] of conditions) {
      const held = own(current, field) ?? null;
      if (!sameValue(held, value)) this.problems.add(`${at}.${field}`, `The record holds ${show(held)} here, and not ${show(value)}.`, { ...place, field });
    }
  }

  private find(table: string, id: string): CacheRecord | undefined {
    const after = this.after.get(table)?.get(id);
    return after === undefined ? this.records(table).get(id) : after ?? undefined;
  }

  /** The records of a table as they were before this write. */
  private records(table: string): Map<string, CacheRecord> {
    let records = this.before.get(table);
    if (!records) {
      const description = this.stored.definition.tables[table];
      records = new Map((own(this.stored.tables, table) ?? []).map((record) => [recordId(description, record), record]));
      this.before.set(table, records);
    }
    return records;
  }

  private keep(table: string, id: string, record: CacheRecord | null): void {
    let records = this.after.get(table);
    if (!records) this.after.set(table, records = new Map());
    if (!records.has(id)) this.touched.push({ table, id });
    records.set(id, record);
  }

  /** The difference between the records before and after. One that was changed and changed back is no change. */
  result(): WorkedOut | Refused {
    if (this.problems.found.length) return { reason: this.invalid ? "invalid" : "condition", problems: this.problems.found };
    const changes: CacheChange[] = [];
    const put: Array<WorkedOut["put"][number]> = [];
    const remove: Array<WorkedOut["remove"][number]> = [];
    for (const { table, id } of this.touched) {
      const before = this.records(table).get(id);
      const record = this.after.get(table)!.get(id);
      if (record) {
        const fields = Object.keys(record).filter((field) => !before || !sameValue(before[field], record[field]));
        if (!fields.length) continue;
        put.push({ table, id, record });
        changes.push(before ? { table, op: "update", id, fields } : { table, op: "insert", id });
      } else if (before) {
        remove.push({ table, id });
        changes.push({ table, op: "delete", id });
      }
    }
    return { changes, put, remove };
  }
}
