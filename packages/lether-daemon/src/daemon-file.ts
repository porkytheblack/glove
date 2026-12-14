/**
 * `~/.lether/daemon.json` and the lock beside it.
 *
 * The lock (`daemon.lock`, holding a pid) is taken before the daemon listens,
 * so a second daemon for the same home refuses to start. A lock whose process
 * is dead is taken over. The daemon file is written once the port is known:
 * to a private temporary file with mode 0600, then renamed into place, so a
 * reader never sees a half-written file or one with wider permissions.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export interface DaemonInfo {
  pid: number;
  port: number;
  /** Host the API listens on; clients connect to it. */
  host: string;
  token: string;
  startedAt: string;
  version: string;
  /** The Foundry server's port, when the Foundry bridge is running. Same token. */
  foundryPort?: number;
}

export const daemonInfoSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65535),
  host: z.string().min(1).max(255),
  token: z.string().regex(/^[0-9a-f]{64}$/),
  startedAt: z.string().max(40),
  version: z.string().max(40),
  foundryPort: z.number().int().min(1).max(65535).optional(),
});

export class DaemonRunningError extends Error {
  override readonly name = "DaemonRunningError";
  constructor(readonly pid: number, readonly file: string) {
    super(`Another letherd (pid ${pid}) already runs for this home (${file}). Stop it first, or use it.`);
  }
}

export function letherDir(home: string): string {
  return join(home, ".lether");
}

export function daemonFile(home: string): string {
  return join(letherDir(home), "daemon.json");
}

export function lockFile(home: string): string {
  return join(letherDir(home), "daemon.lock");
}

/** True while a process with this pid exists (one we may not signal counts). */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code === "EPERM";
  }
}

function ensureDir(home: string): void {
  mkdirSync(letherDir(home), { recursive: true, mode: 0o700 });
}

function writeExclusive(path: string, content: string): void {
  const fd = openSync(path, "wx", 0o600);
  try {
    writeSync(fd, content);
  } finally {
    closeSync(fd);
  }
  // The process umask can only narrow 0600; set it anyway so the mode is exact.
  chmodSync(path, 0o600);
}

function readPid(path: string): number | undefined {
  try {
    const pid = Number.parseInt(readFileSync(path, "utf8").trim(), 10);
    return Number.isInteger(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

export interface DaemonLock {
  readonly file: string;
  /** The pid of the dead daemon whose lock was taken over, if any. */
  readonly tookOverFrom?: number;
  release(): void;
}

/** Take the lock for `home`, or throw `DaemonRunningError` while a live daemon holds it. */
export function acquireLock(home: string): DaemonLock {
  ensureDir(home);
  const file = lockFile(home);
  let tookOverFrom: number | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      writeExclusive(file, `${process.pid}\n`);
      let released = false;
      return {
        file,
        ...(tookOverFrom !== undefined ? { tookOverFrom } : {}),
        release() {
          if (released) return;
          released = true;
          if (readPid(file) === process.pid) rmSync(file, { force: true });
        },
      };
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    }
    const holder = readPid(file);
    if (holder !== undefined && processAlive(holder)) throw new DaemonRunningError(holder, file);
    // A dead holder: move its lock aside under a unique name, so of two daemons
    // taking over at once only one wins the exclusive create that follows.
    tookOverFrom = holder;
    const aside = `${file}.stale-${randomBytes(6).toString("hex")}`;
    try {
      renameSync(file, aside);
      rmSync(aside, { force: true });
    } catch {
      // Someone else moved it first; the next attempt sees their lock.
    }
    // A stale daemon file names a dead process's port and token: remove it with the lock.
    const info = readDaemonFile(home);
    if (info && !processAlive(info.pid)) rmSync(daemonFile(home), { force: true });
  }
  throw new Error(`Could not take the letherd lock at ${file}.`);
}

/** Write `daemon.json` atomically with mode 0600. */
export function writeDaemonFile(home: string, info: DaemonInfo): string {
  ensureDir(home);
  const file = daemonFile(home);
  const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeExclusive(temporary, `${JSON.stringify(info, null, 2)}\n`);
    renameSync(temporary, file);
  } catch (cause) {
    rmSync(temporary, { force: true });
    throw cause;
  }
  return file;
}

/** The daemon file, validated; undefined when it is missing or not one. */
export function readDaemonFile(home: string): DaemonInfo | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(daemonFile(home), "utf8"));
  } catch {
    return undefined;
  }
  const parsed = daemonInfoSchema.safeParse(raw);
  return parsed.success ? (parsed.data as DaemonInfo) : undefined;
}

/** Remove the daemon file if it is still ours. */
export function removeDaemonFile(home: string, token: string): void {
  const info = readDaemonFile(home);
  if (!info || info.token === token) rmSync(daemonFile(home), { force: true });
}
