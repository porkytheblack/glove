// Moving records to a new design. The steps run in order on the old design,
// and what they leave has to be the new one: anything that is gone, renamed or
// of another type without a step is refused, and so is a record that doesn't
// fit. Nothing is changed here; what comes out is every record in its new form.

import { listed, own, Problems } from "./names.js";
import type { StoredCache } from "./store.js";
import type { CacheDefinition, CacheField, CacheFieldType, CacheProblem, CacheRecord, CacheStep, CacheTable } from "./types.js";
import { convertExactly, fitField, show } from "./values.js";

export type Redesigned =
  | { readonly tables: Readonly<Record<string, ReadonlyArray<CacheRecord>>>; readonly problems?: undefined }
  | { readonly problems: ReadonlyArray<CacheProblem> };

/** Every record as the new design has it, or what stands in the way. */
export function changeDesign(stored: Pick<StoredCache, "definition" | "tables">, next: CacheDefinition, steps: ReadonlyArray<CacheStep>): Redesigned {
  const move = new Move(stored);
  steps.forEach((step, index) => move.take(step, `steps[${index}]`));
  // After a step that failed, everything it should have done would look forgotten.
  if (move.problems.found.length) return { problems: move.problems.found };
  const tables = move.fit(next);
  return move.problems.found.length ? { problems: move.problems.found } : { tables };
}

/** The values of one field, a place for each record. */
interface Column {
  readonly type: CacheFieldType;
  readonly values: ReadonlyArray<unknown>;
}

/** A table on its way to the new design. It is kept by field, so renaming one or taking it away touches no record. */
interface Moving {
  key: string;
  readonly count: number;
  readonly fields: Map<string, Column>;
}

/** How many of the records that don't fit are named, for each field. */
const MOST_NAMED = 5;

class Move {
  readonly problems = new Problems();
  private readonly tables: Map<string, Moving>;

  constructor({ definition, tables }: Pick<StoredCache, "definition" | "tables">) {
    this.tables = new Map(Object.entries(definition.tables).map(([name, { key, fields }]): [string, Moving] => {
      const records = own(tables, name) ?? [];
      return [name, {
        key,
        count: records.length,
        fields: new Map(Object.entries(fields).map(([field, { type }]) => [field, { type, values: records.map((record) => own(record, field) ?? null) }])),
      }];
    }));
  }

  take(step: CacheStep, at: string): void {
    if (step.op === "rename") return step.from.includes(".") ? this.renameField(step.from, step.to, at) : this.renameTable(step.from, step.to, at);
    if (step.op === "convert") return this.convert(step.field, step.to, at);
    if ("table" in step) {
      if (this.table(step.table, `${at}.table`)) this.tables.delete(step.table);
      return;
    }
    const found = this.field(step.field, `${at}.field`);
    if (!found) return;
    if (found.table.key === found.field) this.problems.add(`${at}.field`, `"${found.field}" is the key of "${found.name}", and records can't be told apart without it.`);
    else found.table.fields.delete(found.field);
  }

  private renameTable(from: string, to: string, at: string): void {
    const table = this.table(from, `${at}.from`);
    if (!table) return;
    if (this.tables.has(to)) return this.problems.add(`${at}.to`, `There is a table "${to}" already.`);
    this.tables.delete(from);
    this.tables.set(to, table);
  }

  private renameField(from: string, to: string, at: string): void {
    const found = this.field(from, `${at}.from`);
    if (!found) return;
    const { table, name, field, column } = found;
    const [target, renamed] = to.split(".");
    if (target !== name) return this.problems.add(`${at}.to`, `A field stays in its table, so its new name begins with "${name}.". This is ${show(to)}.`);
    if (table.fields.has(renamed)) return this.problems.add(`${at}.to`, `"${name}" has a field "${renamed}" already.`);
    table.fields.delete(field);
    table.fields.set(renamed, column);
    if (table.key === field) table.key = renamed;
  }

  private convert(path: string, to: CacheFieldType, at: string): void {
    const found = this.field(path, `${at}.field`);
    if (!found) return;
    const { table, name, field, column } = found;
    if (column.type === to) return this.problems.add(at, `${path} is ${to} already. Leave this step out.`);
    const failed: Array<{ place: number; problem: string }> = [];
    const values = column.values.map((value, place) => {
      const converted = value === null ? { value } : convertExactly(to, value);
      if (converted.problem !== undefined) failed.push({ place, problem: `The record holds ${show(value)}, which doesn't convert to ${to} exactly.` });
      return converted.value;
    });
    if (table.key === field && !failed.length) {
      const ids = new Set<string>();
      values.forEach((value, place) => {
        if (ids.has(String(value))) failed.push({ place, problem: `Another record would have the same key, ${show(value)}.` });
        ids.add(String(value));
      });
    }
    if (failed.length) this.name(failed, table, name, field, at);
    else table.fields.set(field, { type: to, values });
  }

  /** Name the first few records that something is wrong with, and count the rest. */
  private name(failed: ReadonlyArray<{ place: number; problem: string }>, table: Moving, name: string, field: string, at: string): void {
    const ids = table.fields.get(table.key)!.values;
    for (const { place, problem } of failed.slice(0, MOST_NAMED)) this.problems.add(at, problem, { table: name, id: String(ids[place]), field });
    const rest = failed.length - MOST_NAMED;
    if (rest > 0) this.problems.add(at, `The same goes for ${rest} more ${rest === 1 ? "record" : "records"} of "${name}".`, { table: name, field });
  }

  private table(name: string, at: string): Moving | undefined {
    const table = this.tables.get(name);
    if (!table) this.problems.add(at, `There is no table "${name}" at this step. There is ${listed([...this.tables.keys()]) || "none left"}. Steps run in order, each on what the ones before it left.`);
    return table;
  }

  private field(path: string, at: string): { table: Moving; name: string; field: string; column: Column } | undefined {
    const [name, field] = path.split(".");
    const table = this.table(name, at);
    const column = table?.fields.get(field);
    if (table && !column) this.problems.add(at, `"${name}" has no field "${field}" at this step. It has ${listed([...table.fields.keys()])}. Steps run in order, each on what the ones before it left.`);
    return table && column && { table, name, field, column };
  }

  /** Check that what the steps left is the new design, and write its records out. */
  fit(next: CacheDefinition): Record<string, ReadonlyArray<CacheRecord>> {
    const added = Object.keys(next.tables).filter((name) => !this.tables.has(name));
    for (const [name, table] of this.tables) {
      if (own(next.tables, name)) continue;
      const renamed = added.find((other) => sameFields(table, next.tables[other])) ?? added[0];
      this.problems.add(`tables.${name}`, gone(`The table "${name}"${table.count ? ` with its ${counted(table.count)}` : ""}`, `"table": "${name}"`, name, renamed), { table: name });
    }
    return Object.fromEntries(Object.entries(next.tables).map(([name, table]) => {
      const moving = this.tables.get(name);
      return [name, moving ? this.fitTable(name, moving, table) : []];
    }));
  }

  private fitTable(name: string, moving: Moving, table: CacheTable): ReadonlyArray<CacheRecord> {
    const at = `tables.${name}`;
    const added = Object.keys(table.fields).filter((field) => !moving.fields.has(field));
    const renamed = new Set<string>();
    for (const [field, { type }] of moving.fields) {
      if (own(table.fields, field)) continue;
      const other = added.find((one) => table.fields[one].type === type && !renamed.has(one));
      if (other !== undefined) renamed.add(other);
      this.problems.add(`${at}.fields.${field}`, gone(`The field "${field}"`, `"field": "${name}.${field}"`, `${name}.${field}`, other && `${name}.${other}`), { table: name, field });
    }
    // No step can give a table another key or a new field its values. Without
    // records there is nothing to lose, and then both are fine.
    const rekeyed = moving.count > 0 && moving.key !== table.key && !renamed.has(table.key);
    if (rekeyed) {
      this.problems.add(`${at}.key`, `The key of "${name}" is "${moving.key}" and can't become "${table.key}", because it is what tells the records apart. Make a new table with that key, and write the records into it.`, { table: name });
    }
    const columns = Object.entries(table.fields).map(([field, description]): [string, ReadonlyArray<unknown>] => {
      const column = moving.fields.get(field);
      if (column) return [field, this.fitColumn(name, moving, field, column, description)];
      const reported = renamed.has(field) || (rekeyed && field === table.key);
      if (moving.count && !description.optional && description.default === undefined && !reported) {
        this.problems.add(`${at}.fields.${field}`, `This field is new, and the ${counted(moving.count)} in "${name}" would have no value for it. Make it optional, or give it a default.`, { table: name, field });
      }
      return [field, []];
    });
    return Array.from({ length: moving.count }, (_, place) =>
      Object.fromEntries(columns.map(([field, values]) => [field, moving.fields.has(field) ? values[place] : table.fields[field].default ?? null])));
  }

  /** Records that were right stay right, unless the field now takes less than it did. */
  private fitColumn(name: string, moving: Moving, field: string, column: Column, description: CacheField): ReadonlyArray<unknown> {
    const at = `tables.${name}.fields.${field}`;
    if (column.type !== description.type) {
      this.problems.add(at, `This field was ${column.type} and is ${description.type} now. Add { "op": "convert", "field": "${name}.${field}", "to": "${description.type}" } to steps.`, { table: name, field });
      return column.values;
    }
    const failed = column.values.flatMap((value, place) => fitField(description, value).problem === undefined ? [] : [{
      place,
      problem: value === null
        ? "The record has no value here, and the new design needs one. Give it one first, or keep the field optional."
        : `The record holds ${show(value)}, which isn't one of the values in the new design. Change the record first, or keep the value in the list.`,
    }]);
    if (failed.length) this.name(failed, moving, name, field, at);
    return column.values;
  }
}

function gone(what: string, dropped: string, from: string, to: string | undefined): string {
  return `${what} is not in the new definition, and no step says what becomes of it. Put it back, or add { "op": "drop", ${dropped} } to steps`
    + `${to === undefined ? ", or a rename if it has another name now." : `. If it is called ${to} now, add { "op": "rename", "from": "${from}", "to": "${to}" }.`}`;
}

function sameFields(table: Moving, next: CacheTable): boolean {
  return table.fields.size === Object.keys(next.fields).length && [...table.fields.keys()].every((field) => Object.hasOwn(next.fields, field));
}

function counted(count: number): string {
  return count === 1 ? "1 record" : `${count} records`;
}
