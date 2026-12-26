// A description as it was written, before any field has said what it holds.
//
// `4.50` in a text field is the text 4.50, and in a number field the number
// 4.5. So a format's reader settles no types. It gives nodes that can be read
// as text, as a list, as fields or as free data, and whoever knows the field
// asks for the one it needs. That is also what lets four formats give one
// structure.

export type SourceFormat = "yaml" | "json" | "toml" | "xml";
export const SOURCE_FORMATS: ReadonlyArray<SourceFormat> = ["yaml", "json", "toml", "xml"];

export interface SourceNode {
  /** The line it starts on, counted from 1. Undefined for a value that never was text. */
  readonly line?: number;
  /** It was written as nothing: `null`, `~`, or left empty. */
  readonly nothing: boolean;
  /** The characters as they were written. Undefined for a list, for fields and for nothing. */
  text(): string | undefined;
  /** Its entries, when it can be a list. */
  entries(): ReadonlyArray<SourceNode> | undefined;
  /** Its fields by name, when it can hold fields. */
  fields(): ReadonlyMap<string, SourceNode> | undefined;
  /** What the format itself says it is, as plain JSON data: for fields that hold any data. */
  data(): unknown;
}

/** Text that can't be read in its format. */
export class SourceError extends Error {
  readonly name = "SourceError";
  constructor(message: string, readonly line?: number) {
    super(line === undefined ? message : `Line ${line}: ${message}`);
  }
}

/** Deeper than anything a person or a model writes, and shallow enough to read with recursion. */
export const MAX_DEPTH = 128;

export function checkDepth(depth: number, line?: number): void {
  if (depth > MAX_DEPTH) throw new SourceError(`Nested deeper than ${MAX_DEPTH} levels.`, line);
}

export class ScalarNode implements SourceNode {
  constructor(private readonly written: string, private readonly value: string | number | boolean | null, readonly line?: number) {}
  get nothing(): boolean { return this.value === null; }
  text(): string | undefined { return this.value === null ? undefined : this.written; }
  entries(): undefined { return undefined; }
  fields(): undefined { return undefined; }
  data(): unknown { return this.value; }
}

export class ListNode implements SourceNode {
  readonly nothing = false;
  constructor(private readonly items: ReadonlyArray<SourceNode>, readonly line?: number) {}
  text(): undefined { return undefined; }
  entries(): ReadonlyArray<SourceNode> { return this.items; }
  fields(): undefined { return undefined; }
  data(): unknown { return this.items.map((item) => item.data()); }
}

export class FieldsNode implements SourceNode {
  readonly nothing = false;
  constructor(private readonly named: ReadonlyMap<string, SourceNode>, readonly line?: number) {}
  text(): undefined { return undefined; }
  entries(): undefined { return undefined; }
  fields(): ReadonlyMap<string, SourceNode> { return this.named; }
  data(): unknown { return plainObject([...this.named].map(([name, node]) => [name, node.data()])); }
}

/** An object from its entries. `__proto__` is no field: it would change what the object is. */
export function plainObject(entries: Iterable<readonly [string, unknown]>): Record<string, unknown> {
  const object: Record<string, unknown> = {};
  for (const [name, value] of entries) if (name !== "__proto__") object[name] = value;
  return object;
}

/** A number as it was written. One too long to hold exactly stays text, so an id keeps its digits. */
export function exactNumber(written: string): number | string {
  const value = Number(written);
  if (!Number.isFinite(value)) return written;
  if (value === 0) return 0; // and never -0, which JSON can't keep
  return Number.isInteger(value) && !Number.isSafeInteger(value) && /^[+-]?\d+$/.test(written) ? written : value;
}

/** A node over data that is already parsed, such as the arguments of a tool call. */
export function dataSource(value: unknown, depth = 0): SourceNode {
  checkDepth(depth);
  if (value === null || value === undefined) return new ScalarNode("", null);
  if (Array.isArray(value)) return new ListNode(value.map((item) => dataSource(item, depth + 1)));
  if (typeof value === "object") {
    return new FieldsNode(new Map(Object.entries(value).filter(([, field]) => field !== undefined).map(([name, field]) => [name, dataSource(field, depth + 1)])));
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") return new ScalarNode(String(value), value);
  return new ScalarNode(String(value), String(value));
}
