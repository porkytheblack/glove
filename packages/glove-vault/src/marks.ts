// Marks: where in a tool's arguments a reference may stand. A mark is written
// at a path, covers everything below it, and shows up in the tool's JSON
// Schema as `x-vault`.

import { isPlainObject } from "./canonical.js";
import { VaultError } from "./errors.js";
import type { VaultItemKind, VaultMark } from "./protocol.js";

export type Marks = Readonly<Record<string, VaultMark>>;
/** The way to a value: names and positions from the arguments down. */
export type ArgumentPath = ReadonlyArray<string | number>;

const KINDS: ReadonlyArray<VaultItemKind> = ["login", "secret", "card", "key", "passkey"];

export function isItemKind(value: unknown): value is VaultItemKind {
  return (KINDS as ReadonlyArray<unknown>).includes(value);
}

export function pathText(path: ArgumentPath): string {
  return path.join(".");
}

/** Throws `malformed` when marks could not mean what they seem to. They may come from another process, so their shape is checked too. */
export function checkMarks(marks: unknown): asserts marks is Marks {
  if (!isPlainObject(marks)) throw wrong("The marks must be an object.");
  for (const [path, mark] of Object.entries(marks)) {
    if (path.split(".").some((name) => name === "")) throw wrong("A mark needs the path of an argument.");
    if (!isPlainObject(mark) || mark.version !== "0.1") throw wrong(`The mark on "${path}" is not one this version knows.`);
    if (!Array.isArray(mark.kinds) || !mark.kinds.length || !mark.kinds.every(isItemKind)) throw wrong(`The mark on "${path}" names no kinds of item.`);
    if (typeof mark.destination !== "string" || !mark.destination) throw wrong(`The mark on "${path}" names no destination.`);
    if (mark.kinds.includes("key") && mark.kinds.length > 1) {
      // A key's destination is the data to sign and everything else's is a place, so one mark can't stand for both.
      throw wrong(`The mark on "${path}" mixes keys with other kinds. Give keys an argument of their own.`);
    }
  }
}

/** The mark that covers a path: the longest one, and among those the one with the fewest `*`. */
export function markAt(marks: Marks, path: ArgumentPath): VaultMark | undefined {
  let best: { mark: VaultMark; length: number; exact: number } | undefined;
  for (const [text, mark] of Object.entries(marks)) {
    const names = text.split(".");
    if (names.length > path.length || !names.every((name, at) => name === "*" || name === String(path[at]))) continue;
    const exact = names.filter((name) => name !== "*").length;
    if (!best || names.length > best.length || (names.length === best.length && exact > best.exact)) {
      best = { mark, length: names.length, exact };
    }
  }
  return best?.mark;
}

/** The value at a path without `*`, or undefined. */
export function valueAt(value: unknown, path: string): unknown {
  let current = value;
  for (const name of path.split(".")) {
    if (Array.isArray(current)) current = /^\d+$/.test(name) ? (current as unknown[])[Number(name)] : undefined;
    else if (isPlainObject(current) && Object.hasOwn(current, name)) current = current[name];
    else return undefined;
  }
  return current;
}

type JsonSchema = Record<string, unknown>;

/**
 * A copy of a tool's JSON Schema with `x-vault` on each marked argument, and
 * with every text below a mark widened so that a model may write a reference
 * there. The object form is described in words, not declared as properties:
 * some model providers refuse a schema whose property names hold a `$`.
 */
export function markSchema(schema: Readonly<JsonSchema>, marks: Marks): JsonSchema {
  const copy = structuredClone(schema) as JsonSchema;
  for (const [path, mark] of Object.entries(marks)) {
    const at = schemaAt(copy, path.split("."));
    if (!at) throw new VaultError("malformed", `The tool has no argument at "${path}" to mark.`);
    const widened = widen(at);
    for (const key of Object.keys(at)) delete at[key];
    Object.assign(at, widened, { "x-vault": { version: mark.version, kinds: [...mark.kinds], destination: mark.destination } });
  }
  return copy;
}

const REFERENCE_WORDS =
  'A reference to a saved secret: {"$vault": "vlt_…", "field": "…"}, or inside a longer text {"$vaultText": ["Bearer ", {"$vault": "vlt_…"}]}. Leave "field" out for the main secret.';

/** Follow names down `properties`, `items` and `additionalProperties`. */
function schemaAt(schema: JsonSchema, names: ReadonlyArray<string>): JsonSchema | undefined {
  let current: JsonSchema | undefined = schema;
  for (const name of names) {
    const { properties, items, additionalProperties }: JsonSchema = current;
    let next: unknown;
    if (isPlainObject(properties) && Object.hasOwn(properties, name)) next = properties[name];
    else if (isPlainObject(items) && (name === "*" || /^\d+$/.test(name))) next = items;
    else if (isPlainObject(additionalProperties)) next = additionalProperties;
    if (!isPlainObject(next)) return undefined;
    current = next;
  }
  return current;
}

function widen(schema: JsonSchema): JsonSchema {
  if (schema.type === "string") {
    return { anyOf: [{ ...schema }, { type: "object", description: REFERENCE_WORDS }], ...(schema.description ? { description: schema.description } : {}) };
  }
  const wide: JsonSchema = { ...schema };
  if (isPlainObject(wide.properties)) {
    wide.properties = Object.fromEntries(Object.entries(wide.properties).map(([name, value]) => [name, isPlainObject(value) ? widen(value) : value]));
  }
  for (const key of ["items", "additionalProperties"] as const) {
    if (isPlainObject(wide[key])) wide[key] = widen(wide[key]);
  }
  for (const key of ["anyOf", "oneOf"] as const) {
    if (!Array.isArray(wide[key])) continue;
    // A widened text is itself a choice of two, and joins the choices around it instead of nesting in them.
    wide[key] = (wide[key] as unknown[]).flatMap((value) => {
      if (!isPlainObject(value)) return [value];
      const wider = widen(value);
      return value.type === "string" && Object.keys(wider).length === 1 ? wider.anyOf as unknown[] : [wider];
    });
  }
  return wide;
}

function wrong(message: string): VaultError {
  return new VaultError("malformed", message);
}
