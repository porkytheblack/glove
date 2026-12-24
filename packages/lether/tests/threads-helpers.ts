import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createLether, type Lether, type LetherOptions } from "../src/index.js";
import { BUGGY_PROJECT, tempProject, tempState, type Step, type View } from "./helpers.js";

/** BUGGY_PROJECT plus a plain text file several threads edit. */
export const PROJECT: Record<string, string> = {
  ...BUGGY_PROJECT,
  "notes.txt": "one\ntwo\nthree\nfour\n",
};

export const OPTIONS = {
  mode: "accept-edits" as const,
  rules: { allow: ["shell(node --test)", "shell(sleep *)"] },
  checks: { test: "node --test" },
};

export function project(files: Record<string, string> = PROJECT): { root: string; stateDir: string } {
  return { root: tempProject(files), stateDir: tempState() };
}

export function lether(model: LetherOptions["model"], where: { root: string; stateDir: string }, options: Partial<LetherOptions> = {}): Lether {
  return createLether({ ...where, model, ...OPTIONS, ...options });
}

export function read(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

export function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: root, stdio: "pipe" }).toString();
}

/** The newest tool results as the model read them: each result's text, one after another. */
export function results(view: View): string {
  const [, ...lines] = view.lastResult.split("\n");
  return lines.map((line) => {
    try {
      const result = JSON.parse(line) as { data?: unknown; message?: string };
      return typeof result.data === "string" ? result.data : result.message ?? "";
    } catch {
      return line;
    }
  }).join("\n");
}

/** The ledger revision a thread last saw, from a tool result or the context block. */
export function seenRevision(view: View): number {
  const all = [...`${view.transcript}\n${view.lastResult}`.matchAll(/<tasks revision=\\?"(\d+)\\?">/g)];
  return Math.max(0, ...all.map((match) => Number(match[1])));
}

/**
 * A script driven by a list of actions that retries a tasks call the ledger
 * refused as stale (another thread changed it first), with the revision the
 * refusal showed. `ids` collects task ids the ledger assigned, in order.
 */
export function retrying(actions: Array<(view: View, ids: string[]) => Step>, length = 120): Step[] {
  let at = 0;
  let last: Step | undefined;
  const ids: string[] = [];
  return Array.from({ length }, () => (view: View): Step => {
    if (last && "call" in last && last.call === "tasks") {
      if (/Nothing was changed/.test(view.lastResult)) return (last = actions[at - 1]!(view, ids));
      for (const match of view.lastResult.matchAll(/Added (T\d+)/g)) ids.push(match[1]!);
    }
    const action = actions[at++];
    if (!action) throw new Error("the script ran out of actions");
    return (last = action(view, ids));
  });
}

/** Wait until `check` holds, polling; fails after `ms`. */
export async function until(check: () => boolean, ms = 20_000, what = "condition"): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Processes whose command line contains `marker`, other than the search itself. */
export function processesMatching(marker: string): string[] {
  try {
    return execFileSync("pgrep", ["-af", marker], { stdio: "pipe" }).toString().split("\n").filter((line) => line.trim() && !line.includes("pgrep"));
  } catch {
    return [];
  }
}
