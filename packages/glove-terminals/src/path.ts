// Paths into live values, the holes they fill, and conditions on them.
//
// `unpaid.INV-204.total` is the total of the record with that id. A hole is a
// path in double braces inside text. The same functions run in the host and in
// a client that fills a full screen itself.

import type { Data, DataFields, TerminalCondition } from "./document";
import { isFields } from "./objects";

const STEP = "@?[A-Za-z0-9_-]+";
const PATH = `\\$?[A-Za-z0-9_-]+(?:\\.${STEP})*`;
const HOLE = new RegExp(`\\{\\{\\s*(${PATH})\\s*\\}\\}`, "g");
const WHOLE_HOLE = new RegExp(`^\\s*\\{\\{\\s*(${PATH})\\s*\\}\\}\\s*$`);
const PATH_ONLY = new RegExp(`^${PATH}$`);

/** What paths read from: `state` and `rows` keys, and `$item`, `$inputs` and the like where they apply. */
export type Scope = Readonly<Record<string, Data>>;

export function isPath(text: string): boolean {
  return PATH_ONLY.test(text);
}

/** The name a path starts with. */
export function firstName(path: string): string {
  return path.split(".", 1)[0]!;
}

/** The names that `@key` steps of a path use. */
export function keySteps(path: string): string[] {
  return path.split(".").slice(1).filter((step) => step.startsWith("@")).map((step) => step.slice(1));
}

/** The paths in a text's holes. */
export function holesIn(text: string): string[] {
  return [...text.matchAll(HOLE)].map((match) => match[1]!);
}

/** Every path in the holes of any text inside `value`. */
export function holesInData(value: Data): string[] {
  if (typeof value === "string") return holesIn(value);
  if (Array.isArray(value)) return value.flatMap(holesInData);
  if (isFields(value)) return Object.values(value).flatMap(holesInData);
  return [];
}

/** Rewrite the paths in a text's holes. */
export function mapHoles(text: string, change: (path: string) => string): string {
  return text.replace(HOLE, (written, path: string) => {
    const changed = change(path);
    return changed === path ? written : `{{${changed}}}`;
  });
}

function own(value: DataFields, name: string): Data {
  return Object.hasOwn(value, name) ? value[name] : undefined;
}

function step(value: Data, name: string): Data {
  if (Array.isArray(value)) {
    const byId = value.find((entry) => isFields(entry) && own(entry, "id") !== undefined && String(own(entry, "id")) === name);
    if (byId !== undefined) return byId;
    return /^\d+$/.test(name) ? value[Number(name)] : undefined;
  }
  return isFields(value) ? own(value, name) : undefined;
}

/** What a path leads to. Undefined when there is nothing there. */
export function readPath(path: string, scope: Scope): Data {
  const [first, ...steps] = path.split(".") as [string, ...string[]];
  let value = own(scope, first);
  for (const name of steps) {
    if (value === undefined || value === null) return undefined;
    if (name.startsWith("@")) {
      const key = own(scope, name.slice(1));
      if (typeof key !== "string" && typeof key !== "number") return undefined;
      value = step(value, String(key));
    } else value = step(value, name);
  }
  return value;
}

/** A value as people read it. */
export function writeOut(value: Data): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (Array.isArray(value)) return value.map(writeOut).join(", ");
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

/**
 * Fill the holes of a text people read. A hole that starts with a name nobody
 * declared stays as it was written, so braces in ordinary text survive. What
 * fills a hole is never searched for holes itself.
 */
export function fillText(text: string, scope: Scope): string {
  return text.replace(HOLE, (written, path: string) => Object.hasOwn(scope, firstName(path)) ? writeOut(readPath(path, scope)) : written);
}

/** What a text gives as a value: the value itself, when it is one hole and nothing else. */
export function fillValue(text: string, scope: Scope): Data {
  const whole = WHOLE_HOLE.exec(text)?.[1];
  if (whole !== undefined && Object.hasOwn(scope, firstName(whole))) return readPath(whole, scope);
  return fillText(text, scope);
}

/** Says that a hole in it found nothing, so the field it was for is left out. */
const NOTHING = Symbol("nothing");

/**
 * Fill the holes in data that goes to a tool, an event or a cache. A field
 * whose hole finds nothing is left out: "Paid by " with nobody after it is
 * worse than no field.
 */
export function fillData(value: Data, scope: Scope): Data {
  const filled = fillOrNothing(value, scope);
  return filled === NOTHING ? undefined : filled;
}

function fillOrNothing(value: Data, scope: Scope): Data | typeof NOTHING {
  if (typeof value === "string") {
    if (holesIn(value).some((path) => isEmpty(readPath(path, scope)))) return NOTHING;
    return fillValue(value, scope);
  }
  if (Array.isArray(value)) return value.map((entry) => fillOrNothing(entry, scope)).filter((entry) => entry !== NOTHING);
  if (isFields(value)) {
    const filled: DataFields = {};
    for (const [name, field] of Object.entries(value)) {
      const result = fillOrNothing(field, scope);
      if (result !== NOTHING) filled[name] = result;
    }
    return filled;
  }
  return value;
}

/**
 * Fill the holes in what a button writes to a cache. A condition is never
 * left out: where its hole finds nothing, the record has to hold nothing
 * there either. Without it the write would do what the condition prevents.
 */
export function fillWrite(write: ReadonlyArray<DataFields>, scope: Scope): DataFields[] {
  return write.map(({ if: condition, ...operation }) => ({
    ...fillData(operation, scope) as DataFields,
    ...(condition === undefined ? {} : { if: fillAll(condition, scope) }),
  }));
}

/** Fill the holes in data and keep every field: where a hole finds nothing, there is `null`. */
export function fillAll(value: Data, scope: Scope): Data {
  if (typeof value === "string") return fillValue(value, scope) ?? null;
  if (Array.isArray(value)) return value.map((entry) => fillAll(entry, scope));
  if (isFields(value)) return Object.fromEntries(Object.entries(value).map(([name, field]) => [name, fillAll(field, scope)]));
  return value;
}

/** Nothing there: a path that led nowhere, or a value nobody filled in. */
function isEmpty(value: Data): boolean {
  return value === undefined || value === null || value === "";
}

/** The two are the same. `2` and `"2"` are, because ids arrive as either. */
export function same(a: Data, b: Data): boolean {
  if (a === b) return true;
  if (a === null || a === undefined) return b === null || b === undefined;
  if (b === null || b === undefined) return false;
  if (typeof a !== "object" && typeof b !== "object") return String(a) === String(b);
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((entry, index) => same(entry, b[index]));
  if (!isFields(a) || !isFields(b)) return false;
  const names = Object.keys(a);
  return names.length === Object.keys(b).length && names.every((name) => Object.hasOwn(b, name) && same(a[name], b[name]));
}

export function holds(condition: TerminalCondition | undefined, scope: Scope): boolean {
  if (!condition) return true;
  if ("exists" in condition) {
    const value = readPath(condition.exists, scope);
    return !isEmpty(value) && value !== false && !(Array.isArray(value) && value.length === 0);
  }
  if ("equals" in condition) return same(readPath(condition.equals.path, scope), filledOperand(condition.equals.value, scope));
  if ("in" in condition) {
    const value = readPath(condition.in.path, scope);
    return condition.in.values.some((entry) => same(value, filledOperand(entry, scope)));
  }
  if ("not" in condition) return !holds(condition.not, scope);
  if ("all" in condition) return condition.all.every((part) => holds(part, scope));
  return condition.any.some((part) => holds(part, scope));
}

function filledOperand(value: Data, scope: Scope): Data {
  return typeof value === "string" ? fillValue(value, scope) : value;
}

/** The paths a condition reads. */
export function pathsOf(condition: TerminalCondition): string[] {
  if ("exists" in condition) return [condition.exists];
  if ("equals" in condition) return [condition.equals.path, ...holesInData(condition.equals.value)];
  if ("in" in condition) return [condition.in.path, ...holesInData(condition.in.values)];
  if ("not" in condition) return pathsOf(condition.not);
  return ("all" in condition ? condition.all : condition.any).flatMap(pathsOf);
}
