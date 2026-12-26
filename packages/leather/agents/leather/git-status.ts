import { runShell } from "../../src/shell.js";
import type { Workspace } from "../../src/workspace.js";

/**
 * The working tree as it is when a request starts: branch and changed files.
 * Runtime context, frozen per request, so the system prompt stays cacheable.
 */
export async function gitStatus(ws: Workspace, signal?: AbortSignal): Promise<string> {
  const result = await runShell("git status --short --branch --untracked-files=normal", { cwd: ws.root, signal, timeoutMs: 10_000, maxOutput: 6_000 });
  if (result.exitCode !== 0) return "The project is not a git repository: there is no undo for edits, so be careful with them.";
  const lines = result.output.trim().split("\n");
  const branch = lines[0]?.replace(/^## /, "") ?? "";
  const changes = lines.slice(1);
  const shown = changes.slice(0, 40).join("\n");
  const more = changes.length > 40 ? `\n… and ${changes.length - 40} more` : "";
  return changes.length
    ? `<git-status branch="${branch}">\n${shown}${more}\n</git-status>`
    : `<git-status branch="${branch}">clean</git-status>`;
}
