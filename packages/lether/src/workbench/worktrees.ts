/**
 * Helpers for git worktrees: names, the porcelain listing, conflict lines.
 */

/** Thrown for a workbench request that cannot be carried out; the message says why and what to do. */
export class WorkbenchError extends Error {
  override readonly name = "WorkbenchError";
}

/** A name safe as a directory and as a git ref component. */
export function checkRefName(kind: string, value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) || value.includes("..") || value.endsWith(".lock") || value.endsWith(".")) {
    throw new WorkbenchError(`${kind} "${value}" is not usable: use 1-64 letters, digits, dot, dash or underscore, starting with a letter or digit.`);
  }
  return value;
}

export interface WorktreeInfo {
  name: string;
  /** Absolute path of the checkout. */
  path: string;
  branch?: string;
  head?: string;
  /** The commit it branched from, when Lether created it. */
  base?: string;
  session?: string;
}

export interface WorktreeMeta {
  name: string;
  session: string;
  branch: string;
  base: string;
}

/** Parse `git worktree list --porcelain`. */
export function parseWorktreeList(text: string): Array<{ path: string; head?: string; branch?: string }> {
  const out: Array<{ path: string; head?: string; branch?: string }> = [];
  for (const block of text.split(/\n\s*\n/)) {
    const entry: { path?: string; head?: string; branch?: string } = {};
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) entry.path = line.slice(9);
      else if (line.startsWith("HEAD ")) entry.head = line.slice(5);
      else if (line.startsWith("branch ")) entry.branch = line.slice(7).replace(/^refs\/heads\//, "");
    }
    if (entry.path) out.push(entry as { path: string; head?: string; branch?: string });
  }
  return out;
}

/** Files named in `git apply` errors. */
export function applyConflicts(output: string): string[] {
  const files = new Set<string>();
  for (const line of output.split("\n")) {
    const match = /^error: (?:patch failed: (.+?):\d+|(.+?): (?:patch does not apply|already exists in working directory|does not exist in index|No such file or directory))/.exec(line.trim());
    const file = match?.[1] ?? match?.[2];
    if (file) files.add(file);
  }
  return [...files].sort();
}
