/**
 * What a thread is shown before every model call: where it is, its tasks,
 * and the other threads it can talk to.
 */
import type { Session } from "./session.js";
import type { LetherThread } from "./threads.js";

/** Checks named on the package line, in this order, when the package has them. */
const PACKAGE_LINE_CHECKS = ["test", "typecheck"];

/** One line, bounded: names and commands come from manifests, which are repository content. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\u0000-\u001f<>]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** `package   @acme/api (packages/api)   test: pnpm --filter @acme/api test`, or the directory alone. */
async function packageLine(session: Session, dir: string): Promise<string> {
  let described;
  try {
    described = await session.packages.describe?.(dir);
  } catch {
    described = undefined;
  }
  if (!described) return `package   ${dir}`;
  const name = described.name ? `${oneLine(described.name, 60)} (${dir})` : dir;
  const checks = PACKAGE_LINE_CHECKS.filter((check) => described.checks[check]).map((check) => `${check}: ${oneLine(described.checks[check]!, 80)}`);
  return [`package   ${name}`, ...checks].join("   ");
}

export async function renderLocation(session: Session, thread: LetherThread): Promise<string> {
  const workbench = session.workbenchFor(thread);
  const lines = [`<location>`, `root      ${workbench.root}`, `cwd       ${workbench.cwd}`];
  const pkg = await session.packages.packageFor(workbench.cwd);
  if (pkg !== ".") lines.push(await packageLine(session, pkg));
  const scope = await session.defaultScope(thread.id);
  if (scope !== "." && scope !== pkg) lines.push(`working   ${scope} (verify runs here unless given a scope)`);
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
  const current = session.ledger.tasks.find((task) => task.status === "in_progress" && task.owner === thread.id);
  if (current) lines.push(`task      ${current.id} in_progress: ${current.title}`);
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
