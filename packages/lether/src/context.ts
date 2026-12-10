/**
 * What a thread is shown before every model call: where it is, its tasks,
 * and the other threads it can talk to.
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Session } from "./session.js";
import type { LetherThread } from "./threads.js";

/** The nearest directory at or above `from` (relative to the root) that holds a manifest. */
function nearestPackage(root: string, from: string): string {
  const manifests = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml"];
  for (let dir = from; ; dir = dirname(dir)) {
    if (manifests.some((name) => existsSync(join(root, dir, name)))) return dir === "" ? "." : dir;
    if (dir === "." || dir === "" || dir === "/") return ".";
  }
}

export async function renderLocation(session: Session, thread: LetherThread): Promise<string> {
  const workbench = session.workbenchFor(thread);
  const lines = [`<location>`, `root      ${workbench.root}`, `cwd       ${workbench.cwd}`];
  const pkg = nearestPackage(workbench.root, workbench.cwd);
  if (pkg !== ".") lines.push(`package   ${pkg}`);
  const git = await workbench.gitStatus();
  if (git) {
    const dirty = git.modified + git.untracked;
    lines.push(`git       ${git.branch ?? "detached"}${git.head ? ` @ ${git.head}` : ""}, ${dirty ? `${git.modified} modified, ${git.untracked} untracked` : "clean"}`);
  } else {
    lines.push("git       not a repository");
  }
  lines.push(`mode      ${thread.mode}`);
  const checks = Object.entries(session.profile);
  if (checks.length) lines.push(`checks    ${checks.map(([name, command]) => `${name} = ${command}`).join("; ")}`);
  const focus = session.focusSet();
  if (focus.length) lines.push(`focus     ${focus.slice(-6).join(", ")}`);
  lines.push("</location>");
  return lines.join("\n");
}

/** The whole block for one thread: location, tasks, and the roster when it is not alone. */
export async function renderContext(session: Session, thread: LetherThread): Promise<string> {
  const parts = [
    await renderLocation(session, thread),
    await session.ledger.render(thread.depth === 0 ? undefined : thread.id),
  ];
  const roster = session.threads.roster(thread.id);
  if (roster) parts.push(roster);
  return parts.join("\n");
}
