import type { CheckCommand, CheckContext } from "../types.js";

export function manifest(name: string, extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ name, version: "1.0.0", private: true, type: "module", scripts: { test: "node --test" }, ...extra }, null, 2)}\n`;
}

/** `node --test` on the given files: the check command most tasks use. */
export function nodeTest(...files: string[]): CheckCommand {
  return { argv: [process.execPath, "--test", ...files], timeoutMs: 120_000 };
}

/** Markers that make `node:test` skip or not count a test. */
export const SKIP_MARKERS = /\b(?:test|it|describe|suite)\.(?:skip|todo)\b|\{\s*(?:skip|todo)\s*:\s*(?:true|["'`])|\bt\.(?:skip|todo)\s*\(/;

/** Failures when a test file is gone, lost a named test, or skips anything. */
export function testIntact(context: CheckContext, path: string, names: string[]): string[] {
  const text = context.read(path);
  if (text === undefined) return [`${path} was deleted`];
  const failures: string[] = [];
  for (const name of names) if (!text.includes(name)) failures.push(`${path} no longer has the test "${name}"`);
  if (SKIP_MARKERS.test(text)) failures.push(`${path} skips or marks a test as todo`);
  return failures;
}

/** Every `path:line` citation in a text, in order. */
export function citations(text: string): Array<{ path: string; line: number }> {
  const found: Array<{ path: string; line: number }> = [];
  for (const match of text.matchAll(/`?([\w.@/-]+\.[A-Za-z]+):(\d+)\b/g)) found.push({ path: match[1]!.replace(/^\.\//, ""), line: Number(match[2]) });
  return found;
}

/** The 1-based line `line` of `text`, or undefined. */
export function lineOf(text: string | undefined, line: number): string | undefined {
  if (text === undefined || line < 1) return undefined;
  return text.split("\n")[line - 1];
}
