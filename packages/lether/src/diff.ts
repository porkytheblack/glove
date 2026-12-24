/**
 * Diffs for tool results and briefs: a line diff of two strings in memory,
 * and a bounded `git diff` between two tree oids.
 */
import { join } from "node:path";
import type { HostWorkbench } from "./workbench.js";

/** Cut text to `max` characters at a line boundary, saying how much was left out. */
export function boundLines(text: string, max: number, hint = "narrow the request to see it"): string {
  if (text.length <= max) return text;
  const cut = text.lastIndexOf("\n", max);
  const kept = text.slice(0, cut > 0 ? cut : max);
  const dropped = text.slice(kept.length).split("\n").filter(Boolean).length;
  return `${kept}\n… ${dropped} more line${dropped === 1 ? "" : "s"} not shown; ${hint} …`;
}

type Op = { kind: " " | "-" | "+"; line: string };

/** Line operations turning `a` into `b`: longest common subsequence, or one replaced block when that would be too costly. */
function lineOps(a: string[], b: string[]): Op[] {
  if (a.length * b.length > 4_000_000) {
    return [...a.map((line) => ({ kind: "-" as const, line })), ...b.map((line) => ({ kind: "+" as const, line }))];
  }
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { ops.push({ kind: " ", line: a[i]! }); i++; j++; }
    else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) ops.push({ kind: "-", line: a[i++]! });
    else ops.push({ kind: "+", line: b[j++]! });
  }
  while (i < a.length) ops.push({ kind: "-", line: a[i++]! });
  while (j < b.length) ops.push({ kind: "+", line: b[j++]! });
  return ops;
}

/**
 * A unified diff of one file's change, with `context` lines around each hunk,
 * bounded to `maxChars`. Empty when nothing changed.
 */
export function unifiedDiff(path: string, before: string, after: string, options: { context?: number; maxChars?: number } = {}): string {
  if (before === after) return "";
  const context = options.context ?? 2;
  const a = before.split("\n");
  const b = after.split("\n");
  // Only the differing middle needs the quadratic part.
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const ops: Op[] = [
    ...a.slice(0, prefix).map((line) => ({ kind: " " as const, line })),
    ...lineOps(a.slice(prefix, a.length - suffix), b.slice(prefix, b.length - suffix)),
    ...a.slice(a.length - suffix).map((line) => ({ kind: " " as const, line })),
  ];

  const changed = ops.map((op, index) => (op.kind === " " ? -1 : index)).filter((index) => index >= 0);
  const hunks: Array<[number, number]> = [];
  for (const index of changed) {
    const start = Math.max(0, index - context);
    const end = Math.min(ops.length, index + context + 1);
    const last = hunks[hunks.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end); else hunks.push([start, end]);
  }
  const lines = [`--- a/${path}`, `+++ b/${path}`];
  for (const [start, end] of hunks) {
    let oldLine = 1;
    let newLine = 1;
    for (let k = 0; k < start; k++) { if (ops[k]!.kind !== "+") oldLine++; if (ops[k]!.kind !== "-") newLine++; }
    const slice = ops.slice(start, end);
    const oldCount = slice.filter((op) => op.kind !== "+").length;
    const newCount = slice.filter((op) => op.kind !== "-").length;
    lines.push(`@@ -${oldLine},${oldCount} +${newLine},${newCount} @@`);
    for (const op of slice) lines.push(`${op.kind}${op.line}`);
  }
  return boundLines(lines.join("\n"), options.maxChars ?? 4000, "read the file to see the rest");
}

/**
 * `git diff` between two tree oids, bounded. Trees live in the checkout's
 * repository, or in the workbench's shadow repository when the project is
 * not one.
 */
export async function treeDiff(workbench: HostWorkbench, before: string, after: string, options: { maxChars?: number; paths?: string[] } = {}): Promise<string> {
  if (before === after) return "";
  const result = await workbench.run("git", ["diff", "--no-color", "--no-ext-diff", before, after, "--", ...(options.paths ?? [])], {
    cwd: ".", env: await treeGitEnv(workbench), maxOutput: 2_000_000,
  });
  if (result.exit !== 0) return "";
  return boundLines(result.output.trimEnd(), options.maxChars ?? 12_000, "read the files to see the rest");
}

/** A file's content in a tree, or undefined when it is not there. */
export async function fileInTree(workbench: HostWorkbench, tree: string, path: string): Promise<string | undefined> {
  const result = await workbench.run("git", ["cat-file", "blob", `${tree}:${path}`], { cwd: ".", env: await treeGitEnv(workbench), maxOutput: 2_000_000 });
  return result.exit === 0 ? result.output : undefined;
}

/**
 * Where tree objects live. A project that is not a repository keeps them in
 * the workbench's shadow repository beside its state.
 */
async function treeGitEnv(workbench: HostWorkbench): Promise<Record<string, string>> {
  return (await workbench.isRepository()) ? {} : { GIT_DIR: join(workbench.stateDir, "shadow.git"), GIT_WORK_TREE: workbench.root };
}
