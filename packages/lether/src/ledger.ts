/**
 * The task ledger: a versioned list of tasks with acceptance criteria.
 *
 * The model sends operations, never a whole list. The host enforces the rules
 * here whatever the model sends: one task in progress per owner, nothing is
 * deleted, and a task completes only when its machine-checkable acceptance
 * criteria have fresh evidence.
 */

export type TaskStatus = "pending" | "in_progress" | "blocked" | "completed" | "cancelled";

export type Acceptance =
  /** A named check from the project's check profile, e.g. "test". */
  | { kind: "check"; check: string; scope?: string }
  /** A command that must exit 0. */
  | { kind: "command"; command: string }
  /** A verifier pass with no blocking findings. */
  | { kind: "review" }
  /** Cannot be checked by machine; reported as unverified. */
  | { kind: "stated"; statement: string };

export interface LedgerTask {
  /** T1, T2 … assigned once, never reused. */
  id: string;
  title: string;
  detail?: string;
  status: TaskStatus;
  /** A thread id. */
  owner: string;
  dependsOn: string[];
  accept: Acceptance[];
  /** Evidence ids that satisfied `accept` when the task was completed. */
  evidence: string[];
  /** Required for blocked and cancelled. */
  reason?: string;
  /** A question for whoever can unblock the task. */
  question?: string;
  notes: string[];
}

export type LedgerOp =
  | { op: "add"; title: string; detail?: string; dependsOn?: string[]; accept?: Acceptance[]; owner?: string; start?: boolean }
  | { op: "start"; id: string }
  | { op: "complete"; id: string }
  | { op: "block"; id: string; reason: string; question?: string }
  | { op: "cancel"; id: string; reason: string }
  | { op: "note"; id: string; note: string }
  | { op: "reorder"; order: string[] };

export interface LedgerDeps {
  /**
   * The id of fresh, passing evidence for one acceptance criterion, or
   * undefined when there is none on the current tree.
   */
  evidenceFor?: (acceptance: Acceptance, task: LedgerTask) => Promise<string | undefined> | string | undefined;
  /** Acceptance given to a task added without any. */
  defaultAcceptance?: (task: Pick<LedgerTask, "title" | "detail" | "owner">) => Acceptance[];
  /** True when `actor` may act on a task owned by `owner` (a parent on its child's task). */
  mayActFor?: (actor: string, owner: string) => boolean;
  /**
   * Asked when a completion has its evidence and is about to be recorded.
   * Return a reason to refuse it; the whole batch is then refused.
   */
  beforeComplete?: (task: LedgerTask, by: string) => Promise<string | undefined> | string | undefined;
  /** The call that would produce the missing evidence ("Run verify {…}"), for the refusal. */
  howToVerify?: (missing: ReadonlyArray<Acceptance>, task: LedgerTask) => string | undefined;
}

export interface LedgerResult {
  ok: boolean;
  revision: number;
  /** Why the operations were refused. Nothing was applied. */
  error?: string;
  /** Ids of tasks the operations added, in order. */
  added?: string[];
}

export interface LedgerSnapshot {
  revision: number;
  nextId: number;
  tasks: LedgerTask[];
  history: Array<{ revision: number; by: string; at: string; ops: LedgerOp[] }>;
}

const OPEN: ReadonlySet<TaskStatus> = new Set(["pending", "in_progress", "blocked"]);

/** Tasks one call may add. A plan longer than this is steps, not units of change. */
export const MAX_ADDS_PER_CALL = 8;
/** Open tasks one owner may have at once. */
export const MAX_OPEN_TASKS = 20;
/** Characters a title may have; the rest belongs in `detail`. */
export const MAX_TITLE_CHARS = 200;

/** How an operation is named in an error: "op 2 (complete T1)". */
export function describeOp(op: LedgerOp, index: number): string {
  const what = op.op === "add" ? `add "${op.title.length > 40 ? `${op.title.slice(0, 39)}…` : op.title}"` : op.op === "reorder" ? "reorder" : `${op.op} ${op.id}`;
  return `op ${index + 1} (${what})`;
}

export function describeAcceptance(acceptance: Acceptance): string {
  switch (acceptance.kind) {
    case "check": return acceptance.scope && acceptance.scope !== "." ? `${acceptance.check} (${acceptance.scope})` : acceptance.check;
    case "command": return `\`${acceptance.command}\``;
    case "review": return "review";
    case "stated": return `stated: ${acceptance.statement}`;
  }
}

const NOTE_CHARS = 200;

function shortNote(note: string): string {
  const flat = note.replace(/\s+/g, " ").trim();
  return flat.length > NOTE_CHARS ? `${flat.slice(0, NOTE_CHARS - 1)}…` : flat;
}

export class Ledger {
  private revisionNumber = 0;
  private nextId = 1;
  private list: LedgerTask[] = [];
  private log: LedgerSnapshot["history"] = [];
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: LedgerDeps = {}) {}

  get revision(): number { return this.revisionNumber; }
  get tasks(): ReadonlyArray<LedgerTask> { return this.list; }
  get history(): LedgerSnapshot["history"] { return this.log; }
  /** The id the next added task will get. */
  get nextTaskId(): string { return `T${this.nextId}`; }

  /** Called after every applied change. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get(id: string): LedgerTask | undefined {
    return this.list.find((task) => task.id === id);
  }

  /** Tasks not yet completed or cancelled, optionally one owner's. */
  open(owner?: string): LedgerTask[] {
    return this.list.filter((task) => OPEN.has(task.status) && (owner === undefined || task.owner === owner));
  }

  /** Machine-checkable acceptance criteria of `task` with no fresh evidence. */
  async missing(task: LedgerTask): Promise<Acceptance[]> {
    const missing: Acceptance[] = [];
    for (const acceptance of task.accept) {
      if (acceptance.kind === "stated") continue;
      if (!(await this.deps.evidenceFor?.(acceptance, task))) missing.push(acceptance);
    }
    return missing;
  }

  /** Completed tasks whose evidence no longer covers the current tree. */
  async stale(owner?: string): Promise<LedgerTask[]> {
    const stale: LedgerTask[] = [];
    for (const task of this.list) {
      if (task.status !== "completed" || (owner !== undefined && task.owner !== owner)) continue;
      if ((await this.missing(task)).length) stale.push(task);
    }
    return stale;
  }

  /**
   * Apply operations as one change. A stale `base` revision, or any operation
   * that breaks a rule, refuses the whole batch and changes nothing.
   *
   * Applies run one at a time. Completing a task waits for evidence and
   * hooks between checking the revision and writing the list, so two that
   * overlapped would both pass the check and the later write would drop the
   * earlier one's change; queued, the second sees the new revision and is
   * refused as stale.
   */
  apply(ops: ReadonlyArray<LedgerOp>, base: number, by: string): Promise<LedgerResult> {
    const next = this.queue.then(() => this.applyNow(ops, base, by));
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async applyNow(ops: ReadonlyArray<LedgerOp>, base: number, by: string): Promise<LedgerResult> {
    if (base !== this.revisionNumber) {
      return this.refuse(`The ledger is at revision ${this.revisionNumber}, not ${base}. Read it below and send the operations again with the current revision.`);
    }
    if (!ops.length) return this.refuse("No operations.");
    const draft = this.list.map((task) => ({ ...task, dependsOn: [...task.dependsOn], accept: [...task.accept], evidence: [...task.evidence], notes: [...task.notes] }));
    let nextId = this.nextId;
    const added: string[] = [];
    const find = (id: string) => draft.find((task) => task.id === id);
    const may = (task: LedgerTask) => task.owner === by || this.deps.mayActFor?.(by, task.owner) === true;

    const addCount = ops.filter((op) => op.op === "add").length;
    if (addCount > MAX_ADDS_PER_CALL) {
      return this.refuse(`${addCount} tasks in one call is too many (at most ${MAX_ADDS_PER_CALL}). A task is a unit of change that one check can show done, not a step; add only those.`);
    }
    const start = (task: LedgerTask): string | undefined => {
      const waiting = task.dependsOn.map(find).filter((dep) => dep && dep.status !== "completed" && dep.status !== "cancelled");
      if (waiting.length) return `${task.id} depends on ${waiting.map((dep) => dep!.id).join(", ")}, which ${waiting.length === 1 ? "is" : "are"} not done.`;
      const active = draft.find((other) => other.owner === task.owner && other.status === "in_progress" && other.id !== task.id);
      if (active) return `${task.owner} already has ${active.id} in progress. Complete, block or cancel it first.`;
      task.status = "in_progress";
      delete task.reason;
      delete task.question;
      return undefined;
    };

    for (const [index, op] of ops.entries()) {
      const fail = (why: string) => this.refuse(`${describeOp(op, index)}: ${why}`);
      if (op.op === "add") {
        const title = op.title.trim();
        if (!title) return fail("A task needs a title.");
        if (title.length > MAX_TITLE_CHARS) return fail(`The title has ${title.length} characters; keep it under ${MAX_TITLE_CHARS} and put the rest in detail.`);
        const owner = op.owner ?? by;
        if (owner !== by && this.deps.mayActFor?.(by, owner) !== true) {
          return fail(`${by} cannot add a task for ${owner}.`);
        }
        const same = draft.find((task) => OPEN.has(task.status) && task.owner === owner && task.title.toLowerCase() === title.toLowerCase());
        if (same) return fail(`${same.id} already has this title and is ${same.status.replace("_", " ")}. Use ${same.id} instead of adding it again.`);
        if (draft.filter((task) => OPEN.has(task.status) && task.owner === owner).length >= MAX_OPEN_TASKS) {
          return fail(`${owner} already has ${MAX_OPEN_TASKS} open tasks. Complete, block or cancel some before adding more.`);
        }
        const dependsOn = op.dependsOn ?? [];
        const unknown = dependsOn.find((id) => !find(id));
        if (unknown) return fail(`dependsOn names ${unknown}, which does not exist. Name an existing task, or one added earlier in this call.`);
        const base = { title, ...(op.detail ? { detail: op.detail } : {}), owner };
        const accept = op.accept ?? this.deps.defaultAcceptance?.(base) ?? [];
        const id = `T${nextId++}`;
        const task: LedgerTask = { id, ...base, status: "pending", dependsOn: [...dependsOn], accept: [...accept], evidence: [], notes: [] };
        draft.push(task);
        added.push(id);
        if (op.start) {
          const problem = start(task);
          if (problem) return fail(`It cannot start: ${problem}`);
        }
        continue;
      }
      if (op.op === "reorder") {
        // The ids listed come first, in that order; the rest keep their order after them.
        const ids = new Set(draft.map((task) => task.id));
        const missing = op.order.find((id) => !ids.has(id));
        if (missing) return fail(`${missing} does not exist.`);
        if (new Set(op.order).size !== op.order.length) return fail("An id is listed twice.");
        const rank = (id: string) => (op.order.includes(id) ? op.order.indexOf(id) : op.order.length);
        const before = draft.map((task) => task.id);
        draft.sort((a, b) => rank(a.id) - rank(b.id) || before.indexOf(a.id) - before.indexOf(b.id));
        continue;
      }
      const task = find(op.id);
      if (!task) return fail(`Task ${op.id} does not exist.`);
      if (!may(task)) return fail(`Task ${task.id} is owned by ${task.owner}; ${by} cannot change it.`);
      if (op.op === "note") {
        if (!op.note.trim()) return fail("A note needs text.");
        task.notes.push(op.note.trim());
        continue;
      }
      if (task.status === "completed" || task.status === "cancelled") {
        return fail(`Task ${task.id} is already ${task.status}. Add a new task instead.`);
      }
      if (op.op === "start") {
        const problem = start(task);
        if (problem) return fail(problem);
        continue;
      }
      if (op.op === "block") {
        if (!op.reason.trim()) return fail("Blocking a task needs a reason.");
        task.status = "blocked";
        task.reason = op.reason.trim();
        if (op.question?.trim()) task.question = op.question.trim(); else delete task.question;
        continue;
      }
      if (op.op === "cancel") {
        if (!op.reason.trim()) return fail("Cancelling a task needs a reason.");
        task.status = "cancelled";
        task.reason = op.reason.trim();
        continue;
      }
      // complete
      const evidence: string[] = [];
      const missing: Acceptance[] = [];
      for (const acceptance of task.accept) {
        if (acceptance.kind === "stated") continue;
        const id = await this.deps.evidenceFor?.(acceptance, task);
        if (id) evidence.push(id); else missing.push(acceptance);
      }
      if (missing.length) {
        return fail(`Task ${task.id} cannot be completed: no passing evidence on the current tree for ${missing.map(describeAcceptance).join(", ")}. ${this.deps.howToVerify?.(missing, task) ?? "Run the check"}, or block the task with a reason.`);
      }
      const veto = await this.deps.beforeComplete?.(task, by);
      if (veto) return fail(`Task ${task.id} cannot be completed: ${veto}`);
      task.status = "completed";
      task.evidence = evidence;
      delete task.reason;
      delete task.question;
    }

    this.list = draft;
    this.nextId = nextId;
    this.revisionNumber += 1;
    this.log.push({ revision: this.revisionNumber, by, at: new Date().toISOString(), ops: ops.map((op) => ({ ...op })) });
    for (const listener of this.listeners) listener();
    return { ok: true, revision: this.revisionNumber, ...(added.length ? { added } : {}) };
  }

  private refuse(error: string): LedgerResult {
    return { ok: false, revision: this.revisionNumber, error };
  }

  /** The compact form shown to the model before every call. */
  async render(owner?: string): Promise<string> {
    const tasks = owner === undefined ? this.list : this.list.filter((task) => task.owner === owner);
    const lines = [`<tasks revision="${this.revisionNumber}">`];
    if (!tasks.length) lines.push("(none)");
    for (const task of tasks) {
      let line = `${task.id} ${task.status}: ${task.title}`;
      if (owner === undefined) line += ` [${task.owner}]`;
      if (task.dependsOn.length) line += ` (after ${task.dependsOn.join(", ")})`;
      if (task.status === "blocked" || task.status === "cancelled") line += ` (${task.reason ?? "no reason"})`;
      if (OPEN.has(task.status)) {
        const missing = await this.missing(task);
        if (missing.length) line += ` (needs: ${missing.map(describeAcceptance).join(", ")})`;
      }
      lines.push(line);
      // The newest note of a task being worked on or waiting: what an interrupted run or a
      // compaction would otherwise leave only in history. One short line.
      const note = task.notes[task.notes.length - 1];
      if (note && (task.status === "in_progress" || task.status === "blocked")) lines.push(`  note: ${shortNote(note)}`);
    }
    lines.push("</tasks>");
    return lines.join("\n");
  }

  toJSON(): LedgerSnapshot {
    return { revision: this.revisionNumber, nextId: this.nextId, tasks: this.list.map((task) => ({ ...task })), history: this.log.map((entry) => ({ ...entry })) };
  }

  static from(snapshot: LedgerSnapshot, deps: LedgerDeps = {}): Ledger {
    const ledger = new Ledger(deps);
    ledger.revisionNumber = snapshot.revision;
    ledger.nextId = snapshot.nextId;
    ledger.list = snapshot.tasks.map((task) => ({ ...task }));
    ledger.log = snapshot.history.map((entry) => ({ ...entry }));
    return ledger;
  }
}
