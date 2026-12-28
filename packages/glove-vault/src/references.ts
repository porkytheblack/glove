// References: how an agent names a secret it can't see. There are three ways
// to write one, and they mean the same:
//
//   { "$vault": "vlt_8Q2F", "field": "password" }             instead of a whole argument
//   { "$vaultText": ["Bearer ", { "$vault": "vlt_3MZX" }] }   inside a longer text
//   vault://vlt_8Q2F/password                                  a whole text of its own
//
// They are looked for in the arguments of a call the agent made and nowhere
// else. The same words in a page, an email or a result are plain text.

import { isPlainObject } from "./canonical.js";
import { VaultError } from "./errors.js";
import { isId } from "./ids.js";
import { markAt, pathText, type ArgumentPath, type Marks } from "./marks.js";
import type { VaultMark } from "./protocol.js";

export interface Reference {
  readonly item: string;
  /** Absent means the item's main secret. */
  readonly field?: string;
}

export interface FoundReference extends Reference {
  readonly path: ArgumentPath;
  /** The mark that lets it stand there. */
  readonly mark: VaultMark;
}

export type ReadArguments =
  | {
      readonly ok: true;
      /** The arguments with every reference in its object form. */
      readonly args: unknown;
      readonly references: ReadonlyArray<FoundReference>;
    }
  | {
      readonly ok: false;
      readonly code: "malformed" | "not_accepted";
      readonly message: string;
      /** The item named in a place that takes none, when the reference itself can be read. */
      readonly item?: string;
    };

const URI = /^vault:\/\/(vlt_[A-Za-z0-9]{1,64})(?:\/([a-z][a-z0-9_]{0,63}))?$/;
const URI_INSIDE = /vault:\/\/vlt_[A-Za-z0-9]/;
/** The object form, written into a text instead of being an object of its own. */
const OBJECT_INSIDE = /"\$vault(?:Text)?"\s*:/;
const FIELD = /^[a-z][a-z0-9_]{0,63}$/;
const DEEPEST = 64;

class Refusal extends Error {
  readonly code: "malformed" | "not_accepted";
  readonly item: string | undefined;
  constructor(code: "malformed" | "not_accepted", message: string, item?: string) {
    super(message);
    this.code = code;
    this.item = item;
  }
}

/**
 * Find every reference in a call's arguments. Refuses one that isn't written
 * exactly right, and one in a place no mark covers, instead of guessing what
 * the agent meant.
 */
export function readArguments(args: unknown, marks: Marks): ReadArguments {
  const references: FoundReference[] = [];
  try {
    return { ok: true, args: read(args, [], marks, references), references };
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    return { ok: false, code: error.code, message: error.message, ...(error.item ? { item: error.item } : {}) };
  }
}

function read(value: unknown, path: ArgumentPath, marks: Marks, found: FoundReference[]): unknown {
  if (path.length > DEEPEST) throw new Refusal("malformed", "The arguments are nested too deeply.");
  if (typeof value === "string") return readText(value, path, marks, found);
  if (Array.isArray(value)) return value.map((entry, at) => read(entry, [...path, at], marks, found));
  if (!isPlainObject(value)) return value;
  if (Object.hasOwn(value, "$vault")) return keep(parseReference(value, path), path, marks, found);
  if (Object.hasOwn(value, "$vaultText")) return readParts(value, path, marks, found);
  // `fromEntries` defines each name as the object's own, so an argument named `__proto__` stays an argument.
  return Object.fromEntries(Object.entries(value).map(([name, entry]) => {
    const uri = URI.exec(name);
    if (uri) throw new Refusal("not_accepted", "A reference can't be the name of an argument, only its value.", uri[1]);
    return [name, read(entry, [...path, name], marks, found)];
  }));
}

function readText(text: string, path: ArgumentPath, marks: Marks, found: FoundReference[]): unknown {
  const uri = URI.exec(text);
  if (uri) return keep({ item: uri[1]!, ...(uri[2] ? { field: uri[2] } : {}) }, path, marks, found);
  // Outside a marked place a text that only mentions a reference is plain text.
  if (!markAt(marks, path)) return text;
  if (/^vault:/i.test(text)) {
    throw new Refusal("malformed", `The reference in "${pathText(path)}" isn't written correctly. Write it as vault://vlt_…/field.`);
  }
  if (URI_INSIDE.test(text)) {
    throw new Refusal(
      "malformed",
      `"${pathText(path)}" has a reference inside a longer text. Write it as {"$vaultText": ["text before ", {"$vault": "vlt_…"}]}.`,
    );
  }
  if (OBJECT_INSIDE.test(text)) {
    throw new Refusal("malformed", `"${pathText(path)}" is a text with a reference written into it. Give the object itself, not a text of it.`);
  }
  return text;
}

function readParts(value: Record<string, unknown>, path: ArgumentPath, marks: Marks, found: FoundReference[]): unknown {
  const parts = value.$vaultText;
  if (Object.keys(value).length !== 1) throw new Refusal("malformed", `"${pathText(path)}" has "$vaultText" next to other names. It must stand alone.`);
  if (!Array.isArray(parts)) throw new Refusal("malformed", `"$vaultText" in "${pathText(path)}" must be a list of texts and references.`);
  const before = found.length;
  const kept = parts.map((part: unknown) => {
    if (typeof part === "string") return readText(part, path, marks, found);
    if (isPlainObject(part) && Object.hasOwn(part, "$vault")) return keep(parseReference(part, path), path, marks, found);
    throw new Refusal("malformed", `"$vaultText" in "${pathText(path)}" may hold only texts and references.`);
  });
  if (found.length === before) throw new Refusal("malformed", `"$vaultText" in "${pathText(path)}" holds no reference. Write a plain text instead.`);
  return { $vaultText: kept };
}

function parseReference(value: Record<string, unknown>, path: ArgumentPath): Reference {
  const where = path.length ? ` in "${pathText(path)}"` : "";
  const unknown = Object.keys(value).filter((name) => name !== "$vault" && name !== "field");
  if (unknown.length) {
    throw new Refusal("malformed", `The reference${where} has a name it can't have: ${unknown.map((name) => JSON.stringify(name.slice(0, 40))).join(", ")}. Only "$vault" and "field" are allowed.`);
  }
  if (!isId("vlt", value.$vault)) throw new Refusal("malformed", `"$vault"${where} must be the id of an item, such as "vlt_8Q2F".`);
  if (Object.hasOwn(value, "field") && !(typeof value.field === "string" && FIELD.test(value.field))) {
    throw new Refusal("malformed", `"field"${where} must be the name of one of the item's fields.`);
  }
  return { item: value.$vault, ...(value.field === undefined ? {} : { field: value.field as string }) };
}

function keep(reference: Reference, path: ArgumentPath, marks: Marks, found: FoundReference[]): Record<string, string> {
  const mark = markAt(marks, path);
  if (!mark) {
    throw new Refusal(
      "not_accepted",
      path.length ? `"${pathText(path)}" doesn't take references to secrets. Use a tool or an argument that does.` : "This doesn't take references to secrets.",
      reference.item,
    );
  }
  found.push({ ...reference, path, mark });
  return writeReference(reference);
}

/** A reference in its object form. */
export function writeReference(reference: Reference): Record<string, string> {
  return { $vault: reference.item, ...(reference.field ? { field: reference.field } : {}) };
}

/**
 * Copy arguments that `readArguments` returned, with something else in place
 * of each reference. `replace` is given the parts of the text the reference
 * stands in: one reference alone when it stands for the whole argument.
 */
export function mapReferences(args: unknown, replace: (parts: ReadonlyArray<string | Reference>, path: ArgumentPath) => unknown, path: ArgumentPath = []): unknown {
  if (Array.isArray(args)) return args.map((entry, at) => mapReferences(entry, replace, [...path, at]));
  if (!isPlainObject(args)) return args;
  if (Object.hasOwn(args, "$vault")) return replace([toReference(args)], path);
  if (Object.hasOwn(args, "$vaultText")) {
    return replace((args.$vaultText as ReadonlyArray<unknown>).map((part) => typeof part === "string" ? part : toReference(part as Record<string, unknown>)), path);
  }
  return Object.fromEntries(Object.entries(args).map(([name, entry]) => [name, mapReferences(entry, replace, [...path, name])]));
}

function toReference(value: Record<string, unknown>): Reference {
  if (!isId("vlt", value.$vault)) throw new VaultError("malformed", "A reference lost its shape on the way.");
  return { item: value.$vault, ...(typeof value.field === "string" ? { field: value.field } : {}) };
}
