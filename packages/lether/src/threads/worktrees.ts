/**
 * Child threads in worktrees of their own: making one from the parent's
 * files as they are, saying what the host saw there, and finding it again
 * after a restart.
 */
import { escapeXml } from "glove-core";
import type { Session } from "../session.js";
import { ThreadError, type LetherThread } from "../threads.js";
import { checkRefName } from "../workbench/worktrees.js";

/** Identity for the commit that records the parent's files; the user's own is never needed or used. */
const IDENTITY = {
  GIT_AUTHOR_NAME: "Lether", GIT_AUTHOR_EMAIL: "lether@localhost",
  GIT_COMMITTER_NAME: "Lether", GIT_COMMITTER_EMAIL: "lether@localhost",
};

/** Most files a report or a record lists by name. */
const LISTED = 20;
const RECORDED = 500;

/** The worktree name for a thread: unique across sessions that share a state directory. */
export function worktreeName(session: Session, thread: LetherThread): string {
  return checkRefName("Worktree name", `${thread.id}-${session.id}`);
}

/**
 * Give `thread` a worktree that starts from `parent`'s working tree as it is
 * now, uncommitted and untracked (not ignored) files included. The tree is
 * read through the parent's private index and recorded as a commit on top of
 * HEAD with `git commit-tree`, so the user's index, stash and branches are
 * not touched; the worktree's branch starts there.
 */
export async function openChildWorktree(session: Session, parent: LetherThread, thread: LetherThread): Promise<void> {
  const primary = session.workbench;
  if (!(await primary.isRepository())) {
    throw new ThreadError(`isolation "worktree" needs a git repository, and ${primary.root} is not one. Run the thread with isolation "shared", or run git init and make a first commit.`);
  }
  const from = session.sessionFor(parent);
  const bench = from.workbench;
  const tree = await from.tree(true);
  const head = await bench.run("git", ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { cwd: "." });
  const headOid = head.exit === 0 ? head.output.trim() : undefined;
  let base: string;
  let dirtyBase: boolean;
  const headTree = headOid ? (await bench.run("git", ["rev-parse", `${headOid}^{tree}`], { cwd: "." })).output.trim() : undefined;
  if (headOid && headTree === tree) {
    base = headOid;
    dirtyBase = false;
  } else {
    const commit = await bench.run("git", ["commit-tree", tree, ...(headOid ? ["-p", headOid] : []), "-m", `Lether: the files of ${parent.id} when ${thread.id} started`], { cwd: ".", env: IDENTITY });
    if (commit.exit !== 0) throw new ThreadError(`Could not record your files for the worktree: ${commit.output.trim()}`);
    base = commit.output.trim();
    dirtyBase = true;
  }
  const name = worktreeName(session, thread);
  const child = await primary.createWorktree({ name, session: session.id, from: base });
  thread.worktree = { name, path: child.root, branch: `lether/${session.id}/${name}`, base, dirtyBase, state: "open", changed: [] };
  thread.checkout = child.root;
  thread.isolation = "worktree";
  session.adoptCheckout(thread.id, child);
}

/**
 * Find a restored thread's worktree again. A worktree whose directory is gone
 * marks the thread failed, with the reason on its record.
 */
export async function reopenChildWorktree(session: Session, thread: LetherThread): Promise<boolean> {
  const tree = thread.worktree;
  if (!tree || tree.state !== "open") return false;
  if (session.checkoutOf(thread.id)) return true;
  try {
    const bench = await session.workbench.worktree(tree.name);
    thread.checkout = bench.root;
    session.adoptCheckout(thread.id, bench);
    return true;
  } catch (cause) {
    tree.state = "missing";
    tree.reason = `its worktree ${tree.name} (${tree.path}) could not be opened after a restart: ${cause instanceof Error ? cause.message : String(cause)}`;
    if (thread.status !== "cancelled") thread.status = "failed";
    session.releaseCheckout(thread.id);
    return false;
  }
}

export interface WorktreeLook {
  /** `M path` lines, every file. */
  files: string[];
  /** The worktree's tree now. */
  tree: string;
  /** Lines for a report, bounded. */
  lines: string[];
}

/**
 * What the host sees in a thread's worktree now: the files it changed since
 * it started, a diff stat and the evidence recorded there since
 * `evidenceSince`. Also refreshes the record the roster and the integrate
 * tool's permission check read.
 */
export async function lookAtWorktree(session: Session, thread: LetherThread, evidenceSince = 0): Promise<WorktreeLook> {
  const record = thread.worktree!;
  const primary = session.workbench;
  const diff = await primary.worktreeDiff(record.name, { maxOutput: 2000 });
  record.changed = diff.files.slice(0, RECORDED);
  const stat = await primary.run("git", ["diff-tree", "-r", "--numstat", "--no-renames", diff.base, diff.tree], { cwd: ".", maxOutput: 40_000 });
  let added = 0;
  let removed = 0;
  const perFile: string[] = [];
  for (const line of stat.output.split("\n")) {
    const [plus, minus, ...path] = line.trim().split(/\s+/);
    if (!path.length) continue;
    const binary = plus === "-";
    if (!binary) { added += Number(plus) || 0; removed += Number(minus) || 0; }
    perFile.push(binary ? `${path.join(" ")} (binary)` : `${path.join(" ")} +${plus} -${minus}`);
  }
  const view = session.checkoutOf(thread.id);
  const evidence = view ? view.evidence.all().slice(evidenceSince) : [];
  const more = (count: number) => (count > LISTED ? `, and ${count - LISTED} more` : "");
  const unintegrated = diff.files.length > 0 && diff.tree !== record.integratedTree;
  const lines = [
    `<host-observed worktree="${escapeXml(record.name)}">`,
    `branch: ${escapeXml(record.branch)}, started from ${record.base.slice(0, 10)} (your files when it started${record.dirtyBase ? ", uncommitted changes included" : ""})`,
    `files changed: ${diff.files.length ? escapeXml(diff.files.slice(0, LISTED).join(", ")) + more(diff.files.length) : "none"}`,
    ...(perFile.length ? [`diff stat: ${escapeXml(perFile.slice(0, LISTED).join(", "))}${more(perFile.length)}; +${added} -${removed} in all`] : []),
    `evidence recorded there: ${evidence.length
      ? evidence.map((entry) => `${entry.id} ${escapeXml(entry.check)} ${entry.exit === 0 ? "passed" : "failed"}${entry.tree === diff.tree ? "" : " (stale: files changed since)"}`).join(", ")
      : "none"}. It holds in that worktree only.`,
    ...(unintegrated
      ? [`not integrated: bring it into your checkout with integrate({ thread: "${thread.id}" }), or drop it with agent({ discard: ["${thread.id}"] }).`]
      : []),
    "</host-observed>",
  ];
  return { files: diff.files, tree: diff.tree, lines };
}

/**
 * Whether a thread's worktree holds work its parent has not brought in:
 * `none` (no open worktree, or nothing unintegrated), `work` (with the
 * changed files as `M path` lines) or `unknown` when the worktree could not
 * be inspected (a stale lock on its index, a broken checkout). Unknown is
 * never taken for none: the worktree may hold work, so it is kept.
 */
export type WorktreeWork =
  | { state: "none" }
  | { state: "work"; files: string[] }
  | { state: "unknown"; reason: string };

export async function worktreeWork(session: Session, thread: LetherThread): Promise<WorktreeWork> {
  const record = thread.worktree;
  if (!record || record.state !== "open") return { state: "none" };
  try {
    const diff = await session.workbench.worktreeDiff(record.name, { maxOutput: 200 });
    record.changed = diff.files.slice(0, RECORDED);
    return diff.files.length > 0 && diff.tree !== record.integratedTree ? { state: "work", files: diff.files } : { state: "none" };
  } catch (cause) {
    const message = (cause instanceof Error ? cause.message : String(cause)).split("\n")[0]!.trim();
    return { state: "unknown", reason: message.length > 200 ? `${message.slice(0, 199)}…` : message };
  }
}

/**
 * True when the worktree holds, or may hold, work its parent has not brought
 * in: a worktree that cannot be inspected counts, so nothing treats it as
 * empty. `worktreeWork` tells the two apart.
 */
export async function hasUnintegratedWork(session: Session, thread: LetherThread): Promise<boolean> {
  return (await worktreeWork(session, thread)).state !== "none";
}
