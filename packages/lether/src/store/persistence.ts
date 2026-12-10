/**
 * `persistenceExtension`: keeps a session in the project database while a
 * Lether runs, so another process can continue it.
 *
 * Conversations are written message by message as Glove appends them. The
 * session snapshot (ledger, evidence, threads, reads) is written after every
 * turn and, during a turn, shortly after the ledger changes or a tool call
 * finishes, so a process that dies mid-turn loses little.
 */
import type { Message } from "glove-core";
import type { LetherExtension } from "../extension.js";
import type { Session } from "../session.js";
import type { LetherThread } from "../threads.js";
import { canonicalRoot, type LetherDatabase, type SessionLock } from "./database.js";
import { LetherStore } from "./lether-store.js";
import type { CacheAccounting } from "./pressure.js";

export interface PersistenceOptions {
  db: LetherDatabase;
  sessionId: string;
  /** A lock already taken on the session; absent, one is taken now and an open session is an error. */
  lock?: SessionLock;
  /** Close the database on dispose. */
  ownsDatabase?: boolean;
  /** How long a change waits before the snapshot is written, so bursts are written once. Default 200 ms. */
  debounceMs?: number;
  cacheAccounting?: CacheAccounting;
  /** Text shown to a thread before its model calls until its next turn ends; used after an interrupted run. */
  notices?: ReadonlyMap<string, string>;
}

export interface SaveStats {
  saves: number;
  totalMs: number;
  maxMs: number;
  lastBytes: number;
}

export interface PersistenceExtension extends LetherExtension {
  readonly sessionId: string;
  /** Write the snapshot now, if there is a session to write. */
  flush(): void;
  /** How long snapshot writes have taken. */
  stats(): SaveStats;
  /** Give up the lock (and the database, when owned) without a Lether. Dispose does this too. */
  release(): void;
}

const TITLE_LENGTH = 80;

/** A message a person wrote, as opposed to tool results, events or summaries. */
export function isUserRequest(message: Message): boolean {
  return message.sender === "user" && !message.tool_results?.length && !message.framework_context
    && !message.is_compaction && !message.is_compaction_request && !message.is_skill_injection;
}

export function titleFrom(text: string): string {
  const request = text.split("\n\n<hook-context>")[0]!.replace(/\s+/g, " ").trim();
  return request.length > TITLE_LENGTH ? `${request.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : request;
}

function openTaskCount(session: Session): number {
  return session.ledger.open().length;
}

export function persistenceExtension(options: PersistenceOptions): PersistenceExtension {
  const { db, sessionId } = options;
  const lock = options.lock ?? db.acquireLock(sessionId);
  const debounceMs = options.debounceMs ?? 200;
  const notices = new Map(options.notices ?? []);
  const stores = new Map<string, LetherStore>();
  const unsubscribe: Array<() => void> = [];
  const stats: SaveStats = { saves: 0, totalMs: 0, maxMs: 0, lastBytes: 0 };
  let current: Session | undefined;
  let timer: NodeJS.Timeout | undefined;
  let turnOpen = false;
  let released = false;

  const flush = () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    if (!current || released) return;
    const started = performance.now();
    const snapshot = JSON.stringify(current.toJSON());
    db.saveSnapshot(sessionId, snapshot, openTaskCount(current));
    const took = performance.now() - started;
    stats.saves++;
    stats.totalMs += took;
    stats.maxMs = Math.max(stats.maxMs, took);
    stats.lastBytes = snapshot.length;
  };

  const schedule = () => {
    if (timer || released) return;
    timer = setTimeout(flush, debounceMs);
    // A pending write must not keep a finished process alive; dispose flushes it.
    timer.unref();
  };

  const release = () => {
    if (released) return;
    if (timer) { clearTimeout(timer); timer = undefined; }
    released = true;
    for (const stop of unsubscribe.splice(0)) stop();
    lock.release();
    if (options.ownsDatabase) db.close();
  };

  return {
    name: "persistence",
    sessionId,

    setup(session) {
      if (released) throw new Error(`The persistence for session ${sessionId} was released; open the session again.`);
      if (current && current !== session) throw new Error("One persistence extension cannot serve two Lethers. Open the session again for the second.");
      current = session;
      db.ensureSession(sessionId, canonicalRoot(session.workbench.root));
      unsubscribe.push(session.ledger.onChange(schedule));
      for (const event of ["PostToolUse", "PostToolUseFailure", "SubagentStop"] as const) {
        unsubscribe.push(session.hooks.on(event, () => { schedule(); }, { name: `persistence:${event}` }));
      }
      flush();
    },

    store(thread) {
      let store = stores.get(thread.id);
      if (!store) {
        store = new LetherStore(db, {
          session: sessionId,
          thread: thread.id,
          ...(options.cacheAccounting ? { cacheAccounting: options.cacheAccounting } : {}),
          onAppend: (messages) => {
            if (released) return;
            if (thread.depth === 0) {
              const request = messages.find(isUserRequest);
              if (request?.text.trim()) db.setTitle(sessionId, titleFrom(request.text));
            }
          },
        });
        stores.set(thread.id, store);
      }
      return store;
    },

    context(_session, thread: LetherThread) {
      return notices.get(thread.id);
    },

    beforeTurn(_session, thread) {
      // Marked before the first model call, so a process that dies anywhere in the turn leaves it open.
      if (thread.depth === 0 && !turnOpen && !released) {
        turnOpen = true;
        db.setTurnOpen(sessionId, true);
      }
    },

    turnFailed() {
      // The turn stays marked open: the next process to open the session repairs what it left
      // (calls without results) and says it was interrupted. What is known now is written.
      flush();
    },

    afterTurn(_session, thread) {
      notices.delete(thread.id);
      flush();
      if (thread.depth === 0 && turnOpen && !released) {
        turnOpen = false;
        db.setTurnOpen(sessionId, false);
      }
    },

    dispose() {
      // A turn that threw is still marked open, so the next process resumes it as interrupted.
      flush();
      release();
    },

    flush,
    stats: () => ({ ...stats }),
    release,
  };
}
