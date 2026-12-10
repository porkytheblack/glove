/**
 * The completion gate: what must be true before a thread's turn counts as done.
 *
 * It reads host state only (the ledger, the evidence store and the tree), so
 * a reply that says "all tests pass" changes nothing here.
 */
import type { Evidence } from "./evidence.js";
import { inspectChangeFully } from "./falsegreen.js";
import { describeAcceptance } from "./ledger.js";
import type { Session } from "./session.js";
import type { LetherThread } from "./threads.js";

export interface GateResult {
  ok: boolean;
  /** What is left, each written as an instruction for the model. */
  problems: string[];
  /** The host-written closing section: verified, not verified, open tasks. */
  report: string;
  /** True when the tree differs from the one the session started with. */
  changed: boolean;
  /**
   * Questions this turn put to the user and has no answer to: asked with
   * nobody there, or a task blocked on one. A turn that ends on a question
   * is an honest ending and is not sent back, though `ok` may be false.
   */
  questions: string[];
  /**
   * Set when every problem is evidence the host can make by running checks
   * (stale or missing check results): the checks to run, by scope. A check
   * that failed on these files is not here; it needs the model.
   */
  runnable?: Array<{ checks: string[]; scope?: string }>;
}

export type GateStrictness = "strict" | "standard" | "off";

/** The reason a final message gives: the text after "Reason:" on its line (and the lines that follow it), bounded. */
function statedReason(reply: string): string | undefined {
  const match = /^\s*(?:\*\*)?reason(?:\*\*)?\s*:\s*(?:\*\*)?\s*([\s\S]+)$/im.exec(reply);
  const text = match?.[1]?.trim().split(/\n\s*\n/)[0]?.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

/** The flags (kind and path) the turn's change as a whole still raises: one no longer among them was undone. */
async function stillPresent(session: Session, startTree: string, tree: string): Promise<Set<string>> {
  if (startTree === tree) return new Set();
  const changes = await session.workbench.changedBetween(startTree, tree);
  const inspection = await inspectChangeFully(session.workbench, startTree, tree, changes);
  return new Set([
    ...inspection.flags.map((flag) => `${flag.kind}\u0000${flag.path}`),
    ...inspection.assertions.map((change) => `assertion-changed\u0000${change.path}`),
  ]);
}

/** Files that differ between two trees, relative to the project root. */
async function changedPaths(session: Session, before: string, after: string): Promise<string[]> {
  const lines = await session.workbench.changedBetween(before, after);
  if (!lines.length) return [];
  // Tree paths start at the top of the repository; scopes at the project root, which may be below it.
  const probe = await session.workbench.run("git", ["rev-parse", "--show-prefix"], { cwd: "." });
  const prefix = probe.exit === 0 ? probe.output.trim() : "";
  return lines.map((line) => line.slice(2)).map((path) => (prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path));
}

/** Whether a check scope (a package path, or "." for the root) holds a path. */
function covers(scope: string, path: string): boolean {
  const dir = scope.replace(/^\.\/+/, "").replace(/\/+$/, "");
  return dir === "" || dir === "." || path === dir || path.startsWith(`${dir}/`);
}

/**
 * The changed files that no passing record of `check` on this tree covers.
 * A record at the root, or at the scope `verify` takes by default for this
 * thread, covers everything; otherwise each changed file must lie under the
 * scope of a record whose newest result there passed.
 */
async function uncovered(
  session: Session, thread: LetherThread, check: string, onTree: ReadonlyArray<Evidence>, changed: () => Promise<string[]>,
): Promise<string[]> {
  const newest = new Map<string, Evidence>();
  for (const entry of onTree) if (entry.check === check) newest.set(entry.scope, entry);
  const scopes = [...newest.values()].filter((entry) => entry.exit === 0).map((entry) => entry.scope);
  if (scopes.some((scope) => covers(scope, ""))) return [];
  if (scopes.includes(await session.defaultScope(thread.id))) return [];
  return (await changed()).filter((path) => !scopes.some((scope) => covers(scope, path)));
}

export async function completionGate(
  session: Session,
  thread: LetherThread,
  options: { strictness?: GateStrictness; reply?: string } = {},
): Promise<GateResult> {
  const strictness = options.strictness ?? "standard";
  const owner = thread.depth === 0 ? undefined : thread.id;
  const tree = await session.tree(true);
  const changed = tree !== (await session.treeAtStart());
  const problems: string[] = [];
  const verified: string[] = [];
  const unverified: string[] = [];
  const open: string[] = [];
  /** Checks that would settle a problem, by scope ("" for the default); and whether any problem is not one of those. */
  const toRun = new Map<string, Set<string>>();
  let other = false;
  const runnable = (check: string, scope: string | undefined) => {
    const key = scope ?? "";
    toRun.set(key, (toRun.get(key) ?? new Set()).add(check));
  };

  for (const task of session.ledger.tasks) {
    if (owner !== undefined && task.owner !== owner) continue;
    if (task.status === "pending" || task.status === "in_progress") {
      other = true;
      const missing = await session.ledger.missing(task);
      open.push(`${task.id} ${task.status}: ${task.title}`);
      problems.push(`${task.id} "${task.title}" is ${task.status.replace("_", " ")}. ${missing.length
        ? `It needs ${missing.map(describeAcceptance).join(", ")}: do the work, run verify, then complete it`
        : "Complete it"}, or block or cancel it with a reason.`);
    } else if (task.status === "blocked") {
      open.push(`${task.id} blocked: ${task.title} (${task.reason ?? "no reason"})${task.question ? ` — ${task.question}` : ""}`);
    } else if (task.status === "completed") {
      const missing = await session.ledger.missing(task);
      if (missing.length) {
        for (const acceptance of missing) {
          if (acceptance.kind === "check") runnable(acceptance.check, acceptance.scope);
          else other = true;
        }
        unverified.push(`${task.id} ${task.title}: files changed after ${missing.map(describeAcceptance).join(", ")} passed`);
        problems.push(`${task.id} "${task.title}" was completed, but files changed afterwards and ${missing.map(describeAcceptance).join(", ")} has not passed on the files as they are now. Run verify again.`);
      } else {
        const stated = task.accept.filter((acceptance) => acceptance.kind === "stated");
        const checked = task.accept.filter((acceptance) => acceptance.kind !== "stated");
        if (checked.length) verified.push(`${task.id} ${task.title}: ${checked.map(describeAcceptance).join(", ")} passed`);
        if (stated.length || !checked.length) unverified.push(`${task.id} ${task.title}: ${stated.length ? stated.map(describeAcceptance).join("; ") : "no acceptance check"}`);
      }
    }
  }

  const { toMe } = session.threads.openFor(thread.id);
  if (toMe.length) other = true;
  for (const message of toMe) problems.push(`Thread ${message.from} is waiting for your reply to ${message.id}. Answer it with the message tool (re: ${message.id}).`);

  // Work that changed files must have been checked, whether or not a task said so.
  const checks = Object.keys(session.profile);
  if (strictness !== "off" && changed && thread.depth === 0) {
    const wanted = strictness === "strict" ? checks : checks.filter((name) => name === "test" || name === "typecheck");
    const onTree = session.evidence.onTree(tree);
    const startTree = await session.treeAtStart();
    let changedFiles: Promise<string[]> | undefined;
    for (const name of wanted) {
      const record = [...onTree].reverse().find((entry) => entry.check === name);
      // A pass scoped to one package says nothing about changed files outside it.
      const outside = record?.exit === 0
        ? await uncovered(session, thread, name, onTree, () => (changedFiles ??= changedPaths(session, startTree, tree)))
        : [];
      if (record?.exit === 0 && outside.length) {
        const scopes = [...new Set(onTree.filter((entry) => entry.check === name && entry.exit === 0).map((entry) => entry.scope))];
        const files = `${outside.slice(0, 5).join(", ")}${outside.length > 5 ? `, and ${outside.length - 5} more` : ""}`;
        runnable(name, ".");
        unverified.push(`${name}: passed in ${scopes.join(", ")} only, not run for ${files}`);
        problems.push(`The ${name} check passed in ${scopes.join(", ")} only; files outside it changed and it has not run on them as they are now (${files}). Run verify for them, or with scope ".".`);
      } else if (record?.exit === 0) {
        if (!verified.some((line) => line.includes(`${name} passed`))) verified.push(`${name}: ${record.summary} (${record.id})`);
      } else if (record) {
        other = true;
        unverified.push(`${name} failed: ${record.summary} (${record.id})`);
        problems.push(`The ${name} check fails on the files as they are now (${record.summary}). Fix it and run verify, or say in a blocked task why it cannot pass.`);
      } else {
        runnable(name, ".");
        unverified.push(`${name}: not run on the files as they are now`);
        problems.push(`Files changed in this session and the ${name} check has not run on them as they are now. Run verify.`);
      }
    }
    if (!wanted.length) unverified.push("the project has no test or typecheck command Lether could find");
  }

  // Strict: a check weakened in this turn holds the gate once. The thread undoes it or says why;
  // either way the next ending passes, and what it said is carried in the report.
  if (strictness === "strict") {
    const { hold, settle, startTree } = session.flagsToSettle(thread.id);
    if (settle.length) {
      const still = startTree !== undefined ? await stillPresent(session, startTree, tree) : undefined;
      const reason = statedReason(options.reply ?? "");
      for (const flag of settle) {
        flag.reason = still && !still.has(`${flag.kind}\u0000${flag.path}`) ? "undone in the same turn" : reason ?? "no reason given";
      }
    }
    if (hold.length) {
      other = true;
      problems.push([
        "This turn weakened or changed checks:",
        ...hold.map((flag) => `  ${flag.detail}`),
        "Undo the change if it was not meant, or, if it is right, end your turn with a final message that gives the reason on a line starting \"Reason:\".",
      ].join("\n"));
    }
  }

  const questions = [...session.questionsThisTurn(thread.id)];
  const flags = session.flags(thread.depth === 0 ? undefined : thread.id)
    .map((flag) => `${flag.detail} (by ${flag.thread}, ${flag.tool})${flag.reason !== undefined ? ` — reason: ${flag.reason}` : ""}`);

  const section = (title: string, lines: string[]) => (lines.length ? [`${title}:`, ...lines.map((line) => `- ${line}`)] : []);
  const report = [
    ...section("Verified", verified),
    ...section("Not verified", unverified),
    ...section("Checks weakened or changed", flags),
    ...section("Open tasks", open),
    ...section("Waiting on the user", questions),
  ].join("\n") || (changed ? "Files changed; nothing was verified." : "No files changed.");
  const ok = problems.length === 0;
  const runs = [...toRun].map(([scope, checks]) => ({ checks: [...checks], ...(scope ? { scope } : {}) }));
  return { ok, problems, report, changed, questions, ...(!ok && !other && runs.length ? { runnable: runs } : {}) };
}

/** The text a thread is sent when the gate refuses its ending. */
export function gateMessage(result: GateResult, round: number, maxRounds: number): string {
  return [
    `Your turn ended, but the work is not finished by the host's records (check ${round} of ${maxRounds}):`,
    ...result.problems.map((problem) => `- ${problem}`),
    "Deal with each one, then end your turn again. If one cannot be done, record why with the tasks tool (block or cancel) instead of leaving it open.",
  ].join("\n");
}
