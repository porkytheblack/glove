/**
 * Opening a saved session: pick it, lock it, repair what a dead process left
 * behind, and hand back what `createLether` needs to continue it.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import type { Message, ToolCall } from "glove-core";
import { Ledger, type LedgerOp } from "../ledger.js";
import type { SessionSnapshot } from "../session.js";
import { LetherDatabase, canonicalRoot, databaseFile, type ProjectLocation, type SessionRow } from "./database.js";
import { LetherStore } from "./lether-store.js";
import { persistenceExtension, type PersistenceExtension } from "./persistence.js";
import type { CacheAccounting } from "./pressure.js";

export interface OpenSessionOptions extends ProjectLocation {
  /** "new" (default), "latest" (the newest session started in this root, or a new one), or a session id. */
  session?: "new" | "latest" | (string & {});
  debounceMs?: number;
  cacheAccounting?: CacheAccounting;
}

/** What a run that stopped mid-turn left, and what was done about it. */
export interface Interruption {
  /** The process that had the turn open, when it was recorded. */
  pid: number | null;
  /** When the session was last written before it stopped. */
  at: string;
  /** Tasks that were in progress; each got a note through the ledger. */
  tasks: string[];
  /** Child threads that were running; they are marked failed. */
  threads: string[];
  /** Tool calls that had no result; each now has an aborted one. */
  calls: number;
}

export interface OpenedSession {
  sessionId: string;
  /** Pass as `restore` to `createLether`; absent for a new session. */
  restore?: SessionSnapshot;
  /** Pass in `extensions` to `createLether`. Its dispose releases the lock and the database. */
  extension: PersistenceExtension;
  database: LetherDatabase;
  /** Set when the previous run stopped in the middle of a turn. */
  interrupted?: Interruption;
  /** Release the session without building a Lether. */
  close(): void;
}

export interface SessionSummary {
  id: string;
  /** The first request, truncated; null before one was made. */
  title: string | null;
  root: string;
  createdAt: string;
  updatedAt: string;
  openTasks: number;
  /** True while a live process has it open. */
  inUse: boolean;
  /** True when the last run stopped mid-turn and nothing has resumed it yet. */
  interrupted: boolean;
}

export function newSessionId(): string {
  return `s_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
}

const ABORTED = "The process running this turn stopped before this call finished. It may have partly run: check its effects before repeating it.";

/**
 * Tool calls at the end of a conversation that never got a result. A model
 * API refuses a conversation that has them, so they get aborted results.
 */
export function unansweredCalls(messages: ReadonlyArray<Message>): ToolCall[] {
  let step = -1;
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.sender === "agent" && messages[index]!.tool_calls?.length) { step = index; break; }
  }
  if (step < 0) return [];
  const after = messages.slice(step + 1);
  // Once the conversation moved past the step, its calls were settled one way or another.
  if (after.some((message) => !message.tool_results?.length)) return [];
  const answered = new Set(after.flatMap((message) => (message.tool_results ?? []).map((result) => result.call_id)));
  const calls = messages[step]!.tool_calls!;
  if (calls.some((call) => !call.id)) return after.length ? [] : [...calls];
  return calls.filter((call) => !answered.has(call.id));
}

/**
 * Mark what a dead run left: a note on each task it had in progress, written
 * through the ledger's own operations so it is in the history, and its
 * running children marked failed. Returns a new snapshot.
 */
export async function recoverInterrupted(snapshot: SessionSnapshot, cause: { pid: number | null; at: string }): Promise<{ snapshot: SessionSnapshot; tasks: string[]; threads: string[] }> {
  const ledger = Ledger.from(snapshot.ledger);
  const inProgress = ledger.tasks.filter((task) => task.status === "in_progress");
  const owners = [...new Set(inProgress.map((task) => task.owner))];
  const note = `Interrupted: the process running this session${cause.pid ? ` (pid ${cause.pid})` : ""} stopped in the middle of a turn, last saved at ${cause.at}. This task was in progress, so its work may be partly done; check the files before continuing.`;
  for (const owner of owners) {
    const ops: LedgerOp[] = inProgress.filter((task) => task.owner === owner).map((task) => ({ op: "note", id: task.id, note }));
    const result = await ledger.apply(ops, ledger.revision, owner);
    if (!result.ok) throw new Error(`Could not note the interrupted tasks of ${owner}: ${result.error}`);
  }
  const threads: string[] = [];
  const restored = snapshot.threads.threads.map((thread) => {
    if (thread.depth === 0 || thread.status !== "running") return { ...thread };
    threads.push(thread.id);
    return { ...thread, status: "failed" as const };
  });
  return {
    snapshot: { ...snapshot, ledger: ledger.toJSON(), threads: { threads: restored, messages: snapshot.threads.messages } },
    tasks: inProgress.map((task) => task.id),
    threads,
  };
}

function notice(interruption: Interruption): string {
  const parts = [
    `<resumed>`,
    `The previous run of this session stopped in the middle of a turn (last saved ${interruption.at}). The conversation above is what was saved; anything after it was lost.`,
  ];
  if (interruption.tasks.length) parts.push(`Tasks it had in progress: ${interruption.tasks.join(", ")}. Each has a note saying so; their work may be partly done.`);
  if (interruption.threads.length) parts.push(`Child threads that were running are marked failed: ${interruption.threads.join(", ")}. Continue one with the agent tool if its work is still needed.`);
  if (interruption.calls) parts.push(`${interruption.calls} tool call${interruption.calls === 1 ? "" : "s"} had not finished and ${interruption.calls === 1 ? "is" : "are"} recorded as aborted.`);
  parts.push("Check the state of the files before carrying on.", "</resumed>");
  return parts.join("\n");
}

function pickSession(db: LetherDatabase, root: string, wanted: string): { id: string; row?: SessionRow } {
  if (wanted === "new") return { id: newSessionId() };
  if (wanted === "latest") {
    const [row] = db.sessions({ root, limit: 1 });
    return row ? { id: row.id, row } : { id: newSessionId() };
  }
  const row = db.session(wanted);
  if (!row) throw new Error(`There is no session ${wanted} in this project's database (${db.file}).`);
  return { id: row.id, row };
}

/**
 * Open a session of the project at `root` for writing. Spread the result
 * into `createLether`: `restore` as the option of that name and `extension`
 * among the extensions. A session open in a live process is an error that
 * names it; one left by a dead process is taken over.
 */
export async function openSession(options: OpenSessionOptions): Promise<OpenedSession> {
  const root = canonicalRoot(options.root);
  const db = new LetherDatabase(databaseFile({ ...options, root }));
  try {
    const picked = pickSession(db, root, options.session ?? "new");
    const lock = db.acquireLock(picked.id);
    try {
      // The row exists from here on, so the id can be opened again even before a turn has run.
      if (!picked.row) db.ensureSession(picked.id, root);
      // Read again under the lock: the holder may have written since.
      const row = db.session(picked.id);
      let restore = row?.snapshot ? (JSON.parse(row.snapshot) as SessionSnapshot) : undefined;
      let interrupted: Interruption | undefined;
      const notices = new Map<string, string>();
      if (row && row.turn_open) {
        const at = new Date(row.updated_at).toISOString();
        let tasks: string[] = [];
        let threads: string[] = [];
        if (restore) ({ snapshot: restore, tasks, threads } = await recoverInterrupted(restore, { pid: row.turn_pid, at }));
        let calls = 0;
        db.transaction(() => {
          for (const thread of db.threadsWithMessages(picked.id)) {
            const store = new LetherStore(db, { session: picked.id, thread });
            const missing = unansweredCalls(store.peek());
            if (!missing.length) continue;
            calls += missing.length;
            store.append([{
              sender: "user",
              text: "tool results",
              tool_results: missing.map((call) => ({
                tool_name: call.tool_name,
                ...(call.id ? { call_id: call.id } : {}),
                result: { status: "aborted" as const, message: ABORTED, data: null },
              })),
            }]);
          }
          if (restore) db.saveSnapshot(picked.id, JSON.stringify(restore), restore.ledger.tasks.filter((task) => ["pending", "in_progress", "blocked"].includes(task.status)).length);
          db.markInterrupted(picked.id);
        });
        interrupted = { pid: row.turn_pid, at, tasks, threads, calls };
        const text = notice(interrupted);
        const rootThread = restore?.threads.threads.find((thread) => thread.depth === 0)?.id ?? "th_1";
        notices.set(rootThread, text);
        for (const thread of threads) notices.set(thread, text);
      }
      const extension = persistenceExtension({
        db, sessionId: picked.id, lock, ownsDatabase: true, notices,
        ...(options.debounceMs !== undefined ? { debounceMs: options.debounceMs } : {}),
        ...(options.cacheAccounting ? { cacheAccounting: options.cacheAccounting } : {}),
      });
      return {
        sessionId: picked.id,
        ...(restore ? { restore } : {}),
        extension,
        database: db,
        ...(interrupted ? { interrupted } : {}),
        close: () => extension.release(),
      };
    } catch (cause) {
      lock.release();
      throw cause;
    }
  } catch (cause) {
    db.close();
    throw cause;
  }
}

/** Sessions of a project for a `--continue` / `--resume` picker, newest first. */
export function listSessions(options: ProjectLocation & { allRoots?: boolean; limit?: number }): SessionSummary[] {
  const root = canonicalRoot(options.root);
  const file = databaseFile({ ...options, root });
  if (!existsSync(file)) return [];
  const db = new LetherDatabase(file);
  try {
    // A session opened but never used has nothing to offer a picker.
    const rows = db.sessions({ ...(options.allRoots ? {} : { root }), limit: options.limit ?? 50, used: true });
    return rows.map((row) => {
      const holder = db.lockHolder(row.id);
      return {
        id: row.id,
        title: row.title,
        root: row.root,
        createdAt: new Date(row.created_at).toISOString(),
        updatedAt: new Date(row.updated_at).toISOString(),
        openTasks: row.open_tasks,
        inUse: holder ? db.lockIsLive(holder) : false,
        interrupted: row.turn_open === 1 && !(holder && db.lockIsLive(holder)),
      };
    });
  } finally {
    db.close();
  }
}
