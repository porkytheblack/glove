// Names, and reading an object whose names an agent chose.

import { show } from "./values.js";
import type { CacheProblem } from "./types.js";

export type Fields = Readonly<Record<string, unknown>>;

export function isObject(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A member of an object that is its own. A table may be called `constructor`, which every object seems to have. */
export function own<T>(object: Readonly<Record<string, T>> | undefined, name: string): T | undefined {
  return object && Object.hasOwn(object, name) ? object[name] : undefined;
}

/** The names and values an object was given. One that is `undefined` was not given, as in JSON. */
export function given(object: Fields): Array<[string, unknown]> {
  return Object.entries(object).filter(([, value]) => value !== undefined);
}

const LONGEST = 64;

/**
 * What can't be the name of a table or a field, because a query could then
 * only say it in quotes. A test tries every word that SQL knows.
 */
const RESERVED: ReadonlySet<string> = new Set([
  "case", "current_date", "current_time", "current_timestamp", "distinct", "false", "not", "null", "on", "select", "true", "when", "with",
]);

/** What is wrong with a name, if anything is. */
export function nameProblem(name: string, kind: "cache" | "table" | "field" | "query" | "argument"): string | undefined {
  const pattern = kind === "cache" ? /^[a-z][a-z0-9_-]*$/ : /^[a-z][a-z0-9_]*$/;
  if (!pattern.test(name)) {
    return `${show(name)} can't be the name of a ${kind}. Start with a lower-case letter, and use only lower-case letters, digits and _${kind === "cache" ? " or -" : ""}.`;
  }
  if (name.length > LONGEST) return `This name has ${name.length} characters. Use at most ${LONGEST}.`;
  if ((kind === "table" || kind === "field") && RESERVED.has(name)) return `"${name}" means something in SQL, so a ${kind} can't be called that. Choose another name.`;
  return undefined;
}

/** `a, b and c`, for a sentence. A long list is cut. */
export function listed(names: ReadonlyArray<string>, last: "and" | "or" = "and"): string {
  if (names.length > MOST_LISTED) return `${names.slice(0, MOST_LISTED).join(", ")} ${last} ${names.length - MOST_LISTED} more`;
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} ${last} ${names[names.length - 1]}`;
}

const MOST_LISTED = 20;

/** Takes down what is wrong while something is read, so everything can be said at once. */
export class Problems {
  readonly found: CacheProblem[] = [];

  /** Where in the input this is, and which record and field it is about. */
  add(at: string, problem: string, place: Pick<CacheProblem, "table" | "id" | "field"> = {}): void {
    this.found.push({ at, problem, ...place });
  }

  /** Refuse the members that nothing reads: a misspelt name would otherwise be left out without a word. */
  unknown(object: Fields, known: ReadonlyArray<string>, at: string, what: string): void {
    for (const [name] of given(object)) {
      if (!known.includes(name)) this.add(at ? `${at}.${name}` : name, `${what} has no "${name}". It can have ${listed(known)}.`);
    }
  }
}
