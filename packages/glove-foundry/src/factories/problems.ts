// What is wrong with a factory file, all of it at once and with the lines.

import type { Document, LineCounter, Node } from "yaml";
import { z } from "zod";

export type Path = ReadonlyArray<string | number>;

export interface FactoryProblem {
  /** Where in the file, such as `agents.desk.tools[0]`. */
  readonly path: string;
  readonly line?: number;
  readonly message: string;
}

export class FactoryError extends Error {
  override readonly name = "FactoryError";

  constructor(readonly filePath: string, readonly problems: ReadonlyArray<FactoryProblem>) {
    const lines = problems.map(({ path, line, message }) => `  ${[line === undefined ? "" : `line ${line}`, path].filter(Boolean).join(", ")}${path || line !== undefined ? ": " : ""}${message}`);
    super(`${filePath} can't be used:\n${lines.join("\n")}`);
  }
}

const written = (path: Path): string =>
  path.map((step, index) => typeof step === "number" ? `[${step}]` : index === 0 ? step : `.${step}`).join("");

/** Collects what is wrong, so that somebody hears of it in one go. */
export class Problems {
  private readonly found: FactoryProblem[] = [];

  constructor(private readonly filePath: string, private readonly document?: Document, private readonly lines?: LineCounter) {}

  add(path: Path, message: string): void {
    const line = this.lineOf(path);
    const problem = { path: written(path), ...(line === undefined ? {} : { line }), message };
    if (!this.found.some((one) => one.path === problem.path && one.message === message)) this.found.push(problem);
  }

  /** Do one thing. When it fails, that is a problem of this place, and the rest goes on. What another agent of the file failed with is known already. */
  async attempt<T>(path: Path, act: () => T | Promise<T>): Promise<T | undefined> {
    try {
      return await act();
    } catch (error) {
      if (!(error instanceof FactoryError && error.filePath === this.filePath)) this.add(path, error instanceof Error ? error.message : String(error));
      return undefined;
    }
  }

  throwAny(): void {
    if (this.found.length > 0) throw new FactoryError(this.filePath, [...this.found].sort((one, other) => (one.line ?? 0) - (other.line ?? 0)));
  }

  /** The line of the nearest thing that is written there. */
  private lineOf(path: Path): number | undefined {
    for (let length = path.length; length > 0; length--) {
      const node = this.document?.getIn(path.slice(0, length), true) as Node | undefined;
      if (node?.range) return this.lines?.linePos(node.range[0]).line;
    }
    return undefined;
  }
}

/** The issues of the schema. For something that can be written in several ways, those of the way that was meant. */
export function* issuesOf(issues: ReadonlyArray<z.core.$ZodIssue>, base: Path = []): Generator<{ readonly path: Path; readonly message: string }> {
  for (const issue of issues) {
    const path = [...base, ...issue.path as Path];
    if (issue.code === "invalid_union") {
      const ways = issue.errors.filter((way) => !way.some(({ code, path }) => path.length === 0 && (code === "invalid_type" || code === "invalid_value")));
      const [meant] = ways.sort((one, other) => one.length - other.length || deepest(other) - deepest(one));
      if (meant?.length) yield* issuesOf(meant, path);
      else yield { path, message: issue.message };
    } else if (issue.code === "unrecognized_keys") {
      // Its message has a line for each.
      const messages = issue.message.split("\n");
      for (const [index, key] of issue.keys.entries()) yield { path: [...path, key], message: messages[index]! };
    } else if (issue.code === "invalid_key") {
      yield* issuesOf(issue.issues, path);
    } else {
      yield { path, message: issue.message };
    }
  }
}

const KINDS: Readonly<Record<string, string>> = { string: "a text", number: "a number", int: "a whole number", boolean: "true or false", array: "a list", object: "fields with their values", record: "names with their values", null: "empty" };
const kindOf = (value: unknown): string => KINDS[value === null ? "null" : Array.isArray(value) ? "array" : typeof value] ?? typeof value;

const notA = (wanted: string, value: unknown): string => `This has to be ${wanted}, and is ${kindOf(value)}.`;

/** What the schema finds, in words for somebody who writes YAML. What the schema itself says of a field comes first. */
export const inWords: z.core.$ZodErrorMap = (issue) => {
  if (issue.code === "invalid_union") {
    // What each of the ways would have taken, when that is all there is to say.
    const wanted = issue.errors.flatMap(([first]) => first?.code === "invalid_type" && !first.path.length ? [KINDS[first.expected] ?? first.expected] : []);
    return wanted.length && wanted.length === issue.errors.length ? notA([...new Set(wanted)].join(", or "), issue.input) : "This isn't one of the ways to write it.";
  }
  if (issue.code === "invalid_type") {
    if (issue.input === undefined) return "This is missing.";
    return notA(KINDS[issue.expected] ?? issue.expected, issue.input);
  }
  if (issue.code === "unrecognized_keys") {
    const known = issue.inst instanceof z.ZodObject ? Object.keys(issue.inst.shape as object) : [];
    return issue.keys.map((key) => {
      const meant = closest(key, known);
      return `There is no field ${JSON.stringify(key)} here.${meant ? ` Did you mean "${meant}"?` : ""}`;
    }).join("\n");
  }
  return undefined;
};

/** The word that somebody meant with this one. Undefined when none is close. */
function closest(word: string, words: ReadonlyArray<string>): string | undefined {
  const [best] = words.map((one) => ({ one, steps: stepsBetween(word.toLowerCase(), one.toLowerCase()) })).sort((a, b) => a.steps - b.steps);
  return best && best.steps <= Math.max(1, Math.floor(word.length / 3)) ? best.one : undefined;
}

/** How many letters have to be put in, taken out or changed. */
function stepsBetween(one: string, other: string): number {
  let row = Array.from({ length: other.length + 1 }, (_, index) => index);
  for (const [i, letter] of [...one].entries()) {
    const next = [i + 1];
    for (const [j, another] of [...other].entries()) next.push(Math.min(next[j]! + 1, row[j + 1]! + 1, row[j]! + (letter === another ? 0 : 1)));
    row = next;
  }
  return row.at(-1)!;
}

const deepest = (issues: ReadonlyArray<z.core.$ZodIssue>): number => Math.max(0, ...issues.map(({ path }) => path.length));
