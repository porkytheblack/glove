// What is wrong with a factory file, all of it at once and with the lines.

import type { Document, LineCounter, Node } from "yaml";
import type { z } from "zod";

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
      else yield { path, message: "This isn't one of the ways to write it." };
    } else if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) yield { path: [...path, key], message: `There is no field "${key}" here.` };
    } else if (issue.code === "invalid_key") {
      yield* issuesOf(issue.issues, path);
    } else {
      yield { path, message: issue.message };
    }
  }
}

const deepest = (issues: ReadonlyArray<z.core.$ZodIssue>): number => Math.max(0, ...issues.map(({ path }) => path.length));
