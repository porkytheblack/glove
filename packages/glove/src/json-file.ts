// A JSON file that several processes can change without losing each other's
// work: the building block for file-backed stores. Node only.
//
// Every change is made under a lock file, worked out from what is on disk at
// that moment, and put in place with a rename, so a reader sees the old
// content or the new content and never half of either.

import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, resolve } from "node:path";

export interface JsonFileOptions {
  /** File permissions. Default `0o600`: the owner only. */
  readonly mode?: number;
  /** How long to wait for another process that is changing the file. Default 10 s. */
  readonly lockTimeoutMs?: number;
  /** When a lock counts as abandoned, if its process can't be checked. Default 30 s. */
  readonly staleLockMs?: number;
  /** Write indented JSON, for files a person reads. Default false. */
  readonly pretty?: boolean;
}

/** What a change comes to: the new content, and what `update` returns. Leave `next` out to write nothing. */
export interface JsonFileChange<T, R> {
  readonly next?: T;
  readonly result: R;
}

/** Changes made in this process, by path, so they queue here instead of spinning on the lock file. */
const queues = new Map<string, Promise<unknown>>();

export class JsonFile<T> {
  readonly path: string;
  private readonly lockPath: string;
  private readonly options: Required<JsonFileOptions>;

  constructor(path: string, options: JsonFileOptions = {}) {
    if (!path.trim()) throw new Error("JsonFile needs a path.");
    this.path = resolve(path);
    this.lockPath = `${this.path}.lock`;
    this.options = {
      mode: options.mode ?? 0o600,
      lockTimeoutMs: options.lockTimeoutMs ?? 10_000,
      staleLockMs: options.staleLockMs ?? 30_000,
      pretty: options.pretty ?? false,
    };
  }

  /** The content, or undefined when there is no file yet. Throws when it isn't JSON. */
  async read(): Promise<T | undefined> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (error) {
      if (codeOf(error) === "ENOENT") return undefined;
      throw error;
    }
    try {
      return JSON.parse(text) as T;
    } catch (cause) {
      throw new Error(`"${this.path}" does not hold readable JSON.`, { cause });
    }
  }

  /**
   * Change the file in one step. `change` is given the content as it is now
   * and says what it should be; nothing else changes the file in between.
   * When `change` throws, or gives no `next`, the file is left alone.
   */
  update<R>(change: (current: T | undefined) => JsonFileChange<T, R> | Promise<JsonFileChange<T, R>>): Promise<R> {
    return this.exclusive(async (held) => {
      const { next, result } = await change(await this.read());
      if (next !== undefined) await this.replace(next, held);
      return result;
    });
  }

  /** Delete the file. False when there was none. */
  remove(): Promise<boolean> {
    return this.exclusive(async () => {
      try {
        await unlink(this.path);
        return true;
      } catch (error) {
        if (codeOf(error) === "ENOENT") return false;
        throw error;
      }
    });
  }

  private async exclusive<R>(run: (held: string) => Promise<R>): Promise<R> {
    const locked = async () => {
      const held = await this.lock();
      try {
        return await run(held);
      } finally {
        await this.unlock(held);
      }
    };
    const turn = (queues.get(this.path) ?? Promise.resolve()).then(locked, locked);
    const settled = turn.then(() => undefined, () => undefined);
    queues.set(this.path, settled);
    try {
      return await turn;
    } finally {
      if (queues.get(this.path) === settled) queues.delete(this.path);
    }
  }

  private async replace(content: T, held: string): Promise<void> {
    const temporary = `${this.path}.${process.pid}.${randomUUID()}.tmp`;
    const file = await open(temporary, "wx", this.options.mode);
    try {
      await file.writeFile(`${JSON.stringify(content, null, this.options.pretty ? 2 : undefined)}\n`, "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      // A process paused for longer than the stale limit may have lost its lock to another.
      if (await this.holder() !== held) throw new Error(`Lost the lock on "${this.path}" before the change was saved. Nothing was written.`);
      await rename(temporary, this.path);
    } catch (error) {
      await unlink(temporary).catch(() => undefined);
      throw error;
    }
    await syncDirectory(dirname(this.path));
  }

  private async lock(): Promise<string> {
    await mkdir(dirname(this.path), { recursive: true });
    const held = `${process.pid} ${hostname()} ${randomUUID()}`;
    const deadline = Date.now() + this.options.lockTimeoutMs;
    for (;;) {
      try {
        const file = await open(this.lockPath, "wx", 0o600);
        try {
          await file.writeFile(held, "utf8");
        } finally {
          await file.close();
        }
        return held;
      } catch (error) {
        if (codeOf(error) !== "EEXIST") throw error;
      }
      if (await this.clearAbandonedLock()) continue;
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for "${this.lockPath}": another process is changing the file.`);
      await new Promise((done) => setTimeout(done, 5 + Math.random() * 20));
    }
  }

  private async unlock(held: string): Promise<void> {
    if (await this.holder() === held) await unlink(this.lockPath).catch(() => undefined);
  }

  private async holder(): Promise<string | undefined> {
    return readFile(this.lockPath, "utf8").catch(() => undefined);
  }

  /** Remove a lock whose process is gone, or that is older than the stale limit. True when it is worth trying again at once. */
  private async clearAbandonedLock(): Promise<boolean> {
    try {
      const held = await readFile(this.lockPath, "utf8");
      const age = Date.now() - (await stat(this.lockPath)).mtimeMs;
      const [pid, host] = held.split(" ");
      // An empty lock is one being written at this moment, unless it is old.
      const gone = Boolean(pid) && host === hostname() && !isRunning(Number(pid));
      if (!gone && age <= this.options.staleLockMs) return false;
      // Another process may have cleared it and taken the lock since it was read.
      if (await this.holder() !== held) return true;
      await unlink(this.lockPath);
      return true;
    } catch (error) {
      if (codeOf(error) === "ENOENT") return true;
      throw error;
    }
  }
}

function isRunning(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it runs, as someone else.
    return codeOf(error) !== "ESRCH";
  }
}

/** Make a rename survive a power cut. Not every system lets a folder be synced. */
async function syncDirectory(directory: string): Promise<void> {
  try {
    const handle = await open(directory, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // The content itself was synced; only the entry in the folder may be late.
  }
}

function codeOf(error: unknown): string | undefined {
  return error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : undefined;
}
