/**
 * The project database: one SQLite file per project holding its sessions,
 * the conversation of every thread in them, and who has each session open.
 *
 * `node:sqlite` is loaded on first use, not at import, so importing Lether
 * neither prints its experimental warning nor needs it unless persistence
 * is used.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";

const load = createRequire(import.meta.url);

function sqlite(): typeof import("node:sqlite") {
  return load("node:sqlite") as typeof import("node:sqlite");
}

const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  root TEXT NOT NULL,
  title TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  snapshot TEXT,
  open_tasks INTEGER NOT NULL DEFAULT 0,
  -- 1 from the first message of a turn until the root thread's turn ends.
  turn_open INTEGER NOT NULL DEFAULT 0,
  turn_pid INTEGER,
  interrupted_at INTEGER,
  interruptions INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sessions_updated ON sessions (updated_at DESC);
CREATE TABLE IF NOT EXISTS messages (
  session_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (session_id, thread_id, seq)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS counters (
  session_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  turns INTEGER NOT NULL,
  reported INTEGER NOT NULL,
  counted INTEGER NOT NULL,
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  cache_creation INTEGER NOT NULL,
  cache_read INTEGER NOT NULL,
  PRIMARY KEY (session_id, thread_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS permissions (
  session_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  key TEXT NOT NULL,
  status TEXT NOT NULL,
  PRIMARY KEY (session_id, thread_id, key)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS locks (
  session_id TEXT PRIMARY KEY,
  pid INTEGER NOT NULL,
  host TEXT NOT NULL,
  token TEXT NOT NULL,
  acquired_at INTEGER NOT NULL
);
`;

export interface SessionRow {
  id: string;
  root: string;
  title: string | null;
  created_at: number;
  updated_at: number;
  snapshot: string | null;
  open_tasks: number;
  turn_open: number;
  turn_pid: number | null;
  interrupted_at: number | null;
  interruptions: number;
}

export interface LockRow {
  session_id: string;
  pid: number;
  host: string;
  token: string;
  acquired_at: number;
}

/** Another process, or another handle in this one, has the session open. */
export class SessionLockedError extends Error {
  override readonly name = "SessionLockedError";
  constructor(message: string, readonly pid: number, readonly host: string) {
    super(message);
  }
}

/** The right to write one session, held until `release`. */
export interface SessionLock {
  sessionId: string;
  token: string;
  /** The holder this lock was taken over from, when its process had died. */
  takenOver?: { pid: number; host: string; acquiredAt: number };
  release(): void;
}

/** Lock tokens held by handles in this process, so two of them cannot write one session. */
const heldHere = new Set<string>();

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    // EPERM: the process exists but belongs to someone else.
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

export class LetherDatabase {
  readonly file: string;
  private readonly db: DatabaseSync;
  private readonly statements = new Map<string, StatementSync>();
  private closed = false;

  constructor(file: string) {
    this.file = file;
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const { DatabaseSync } = sqlite();
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA busy_timeout = 5000");
    this.db.exec("PRAGMA journal_mode = WAL");
    // WAL with NORMAL survives a process crash; only a power loss can lose the last commits.
    this.db.exec("PRAGMA synchronous = NORMAL");
    const version = (this.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    if (version > SCHEMA_VERSION) {
      this.db.close();
      throw new Error(`${file} was written by a newer Lether (schema ${version}; this one reads ${SCHEMA_VERSION}). Nothing was changed.`);
    }
    if (version < SCHEMA_VERSION) {
      this.transaction(() => {
        this.db.exec(SCHEMA);
        this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      });
    }
  }

  /** A prepared statement, kept for reuse. */
  statement(sql: string): StatementSync {
    let statement = this.statements.get(sql);
    if (!statement) {
      statement = this.db.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  /** Run `body` as one write transaction. Nested calls join the outer one. */
  transaction<T>(body: () => T): T {
    if (this.db.isTransaction) return body();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = body();
      this.db.exec("COMMIT");
      return result;
    } catch (cause) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw cause;
    }
  }

  get isOpen(): boolean {
    return !this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.statements.clear();
    this.db.close();
  }

  // ── sessions ───────────────────────────────────────────────────────────

  ensureSession(id: string, root: string, now = Date.now()): void {
    this.statement("INSERT INTO sessions (id, root, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET root = excluded.root")
      .run(id, root, now, now);
  }

  session(id: string): SessionRow | undefined {
    return this.statement("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined;
  }

  /** Sessions newest first; `root` narrows to those started in one checkout, `used` to those that ran. */
  sessions(options: { root?: string; limit?: number; used?: boolean } = {}): SessionRow[] {
    const where = [
      ...(options.root !== undefined ? ["root = ?"] : []),
      ...(options.used ? ["(title IS NOT NULL OR snapshot IS NOT NULL)"] : []),
    ];
    const sql = `SELECT * FROM sessions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC, id DESC LIMIT ?`;
    const params = [...(options.root !== undefined ? [options.root] : []), options.limit ?? 50];
    return this.statement(sql).all(...params) as unknown as SessionRow[];
  }

  saveSnapshot(id: string, snapshot: string, openTasks: number, now = Date.now()): void {
    this.statement("UPDATE sessions SET snapshot = ?, open_tasks = ?, updated_at = ? WHERE id = ?").run(snapshot, openTasks, now, id);
  }

  setTitle(id: string, title: string): void {
    this.statement("UPDATE sessions SET title = ? WHERE id = ? AND title IS NULL").run(title, id);
  }

  setTurnOpen(id: string, open: boolean): void {
    this.statement("UPDATE sessions SET turn_open = ?, turn_pid = ? WHERE id = ?").run(open ? 1 : 0, open ? process.pid : null, id);
  }

  markInterrupted(id: string, now = Date.now()): void {
    this.statement("UPDATE sessions SET turn_open = 0, turn_pid = NULL, interrupted_at = ?, interruptions = interruptions + 1 WHERE id = ?").run(now, id);
  }

  /** Ids of the threads that have a stored conversation in a session. */
  threadsWithMessages(id: string): string[] {
    return (this.statement("SELECT DISTINCT thread_id FROM messages WHERE session_id = ?").all(id) as Array<{ thread_id: string }>).map((row) => row.thread_id);
  }

  // ── locks ──────────────────────────────────────────────────────────────

  lockHolder(sessionId: string): LockRow | undefined {
    return this.statement("SELECT * FROM locks WHERE session_id = ?").get(sessionId) as LockRow | undefined;
  }

  /** True when the lock row belongs to a handle or process that still exists. */
  lockIsLive(row: LockRow): boolean {
    if (heldHere.has(row.token)) return true;
    if (row.host !== hostname()) return true;
    return row.pid !== process.pid && alive(row.pid);
  }

  /**
   * Take the right to write a session. A holder whose process has died is
   * taken over; a live one is an error that names it.
   */
  acquireLock(sessionId: string): SessionLock {
    const token = randomBytes(12).toString("hex");
    const takenOver = this.transaction(() => {
      const row = this.lockHolder(sessionId);
      if (row && this.lockIsLive(row)) {
        const since = new Date(row.acquired_at).toISOString();
        const where = heldHere.has(row.token) ? "in this process" : row.host === hostname() ? `by process ${row.pid}` : `by process ${row.pid} on ${row.host}, which cannot be checked from here`;
        throw new SessionLockedError(
          `Session ${sessionId} is already open ${where} (since ${since}). Close it there first, or start a new session.`,
          row.pid, row.host,
        );
      }
      this.statement("INSERT INTO locks (session_id, pid, host, token, acquired_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (session_id) DO UPDATE SET pid = excluded.pid, host = excluded.host, token = excluded.token, acquired_at = excluded.acquired_at")
        .run(sessionId, process.pid, hostname(), token, Date.now());
      return row ? { pid: row.pid, host: row.host, acquiredAt: row.acquired_at } : undefined;
    });
    heldHere.add(token);
    let released = false;
    return {
      sessionId,
      token,
      ...(takenOver ? { takenOver } : {}),
      release: () => {
        if (released) return;
        released = true;
        heldHere.delete(token);
        if (this.isOpen) this.statement("DELETE FROM locks WHERE session_id = ? AND token = ?").run(sessionId, token);
      },
    };
  }
}

// ── where the database lives ─────────────────────────────────────────────

/**
 * The git directory shared by every worktree of the repository holding
 * `root`, read from the filesystem: running git in a repository that is not
 * yet trusted could run what its configuration names.
 */
export function gitCommonDir(root: string): string | undefined {
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    const dotgit = join(dir, ".git");
    let isDirectory: boolean | undefined;
    try { isDirectory = statSync(dotgit).isDirectory(); } catch { isDirectory = undefined; }
    if (isDirectory === true) return realpathSync(dotgit);
    if (isDirectory === false) {
      const pointer = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotgit, "utf8"))?.[1];
      if (!pointer) return undefined;
      const gitdir = resolve(dir, pointer);
      const commondir = join(gitdir, "commondir");
      if (existsSync(commondir)) return realpathSync(resolve(gitdir, readFileSync(commondir, "utf8").trim()));
      return existsSync(gitdir) ? realpathSync(gitdir) : gitdir;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** A project's id: a hash of its repository's common git directory, or of the root when it has none. */
export function projectId(root: string): string {
  const key = gitCommonDir(root) ?? realpathSync(root);
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

export interface ProjectLocation {
  /** The project's checkout. */
  root: string;
  /** Instead of the user's home directory. */
  home?: string;
  /** The directory that holds the database, instead of `<home>/.lether/projects/<projectId>`. */
  dir?: string;
}

/** A root as stored with a session: symlinks resolved, so one checkout has one spelling. */
export function canonicalRoot(root: string): string {
  try { return realpathSync(root); } catch { return resolve(root); }
}

export function projectDir(location: ProjectLocation): string {
  return location.dir ?? join(location.home ?? homedir(), ".lether", "projects", projectId(location.root));
}

export function databaseFile(location: ProjectLocation): string {
  return join(projectDir(location), "sessions.db");
}

export function openProjectDatabase(location: ProjectLocation): LetherDatabase {
  return new LetherDatabase(databaseFile(location));
}
