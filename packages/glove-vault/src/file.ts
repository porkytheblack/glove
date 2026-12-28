// A vault kept in files on this computer, for one program or several that
// share the folder. Node only.

import { createHash } from "node:crypto";
import { mkdir, open, readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { JsonFile } from "glove-core/json-file";
import type { VaultCallReply, VaultLogEntry } from "./protocol.js";
import { logPage, type LogOptions, type StateChange, type StoredCall, type VaultState, type VaultStore } from "./store.js";

/** How often to look whether another process changed the state. */
const LOOK_EVERY = 400;

/**
 * Files in `folder`, readable by this operating-system user alone. For each
 * owner there is a folder with `state.json`, `log.jsonl` with one line for
 * each entry, and `calls/` with one small file for each tool call.
 */
export class FileVaultStore implements VaultStore {
  readonly identifier: string;
  private readonly folder: string;
  private readonly states = new Map<string, JsonFile<VaultState>>();
  private readonly watched = new Map<string, Watched>();

  constructor(folder: string) {
    if (!folder.trim()) throw new Error("FileVaultStore needs a folder.");
    this.folder = resolve(folder);
    this.identifier = `file:${this.folder}`;
  }

  read(owner: string): Promise<VaultState | undefined> {
    return this.state(owner).read();
  }

  async update<R>(owner: string, change: (state: VaultState | undefined) => StateChange<R>): Promise<R> {
    await this.prepare(owner);
    let changed = false;
    const result = await this.state(owner).update((state) => {
      const outcome = change(state);
      changed = outcome.next !== undefined;
      return outcome;
    });
    if (changed) this.watched.get(owner)?.tell();
    return result;
  }

  async keepCall(owner: string, call: StoredCall): Promise<StoredCall> {
    await this.prepare(owner);
    return this.call(owner, call.uid).update((kept) => kept ? { result: kept } : { next: call, result: call });
  }

  getCall(owner: string, uid: string): Promise<StoredCall | undefined> {
    return this.call(owner, uid).read();
  }

  settleCall(owner: string, uid: string, reply: VaultCallReply): Promise<StoredCall> {
    return this.call(owner, uid).update((kept) => {
      if (!kept) throw new Error("There is no such call.");
      const next = { ...kept, reply };
      return kept.reply ? { result: kept } : { next, result: next };
    });
  }

  async append(owner: string, entry: VaultLogEntry): Promise<void> {
    await this.prepare(owner);
    // "a" makes every write go to the end, also when two processes write at once.
    const file = await open(join(this.path(owner), "log.jsonl"), "a+", 0o600);
    try {
      const { size } = await file.stat();
      const last = Buffer.alloc(1);
      if (size) await file.read(last, 0, 1, size - 1);
      // A program that was stopped in the middle of a line must not take the next line with it.
      const cut = size > 0 && last[0] !== 0x0a;
      await file.appendFile(`${cut ? "\n" : ""}${JSON.stringify(entry)}\n`);
      await file.sync();
    } finally {
      await file.close();
    }
  }

  async readLog(owner: string, options?: LogOptions): Promise<ReadonlyArray<VaultLogEntry>> {
    const text = await readFile(join(this.path(owner), "log.jsonl"), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    return logPage(text.split("\n").flatMap((line) => {
      try {
        return line ? [JSON.parse(line) as VaultLogEntry] : [];
      } catch {
        return [];
      }
    }), options);
  }

  onChange(owner: string, listener: () => void): () => void {
    const watched = this.watched.get(owner) ?? new Watched(join(this.path(owner), "state.json"));
    this.watched.set(owner, watched);
    return watched.add(listener);
  }

  /**
   * Leave out the results of calls that ended before a time, to save space.
   * Their ids stay, so none of them can run again. Returns how many there were.
   */
  async trimCalls(owner: string, before: Date): Promise<number> {
    const folder = join(this.path(owner), "calls");
    const names = await readdir(folder).catch(() => [] as string[]);
    let trimmed = 0;
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      trimmed += await new JsonFile<StoredCall>(join(folder, name)).update((call) => {
        if (!call?.reply?.ok || Date.parse(call.at) >= before.getTime()) return { result: 0 };
        return { next: { ...call, reply: { ok: false, code: "failed", message: "This call was made before, and its result was not kept. It is not made again." } }, result: 1 };
      });
    }
    return trimmed;
  }

  private state(owner: string): JsonFile<VaultState> {
    let file = this.states.get(owner);
    if (!file) this.states.set(owner, file = new JsonFile<VaultState>(join(this.path(owner), "state.json")));
    return file;
  }

  private call(owner: string, uid: string): JsonFile<StoredCall> {
    return new JsonFile<StoredCall>(join(this.path(owner), "calls", `${digest(uid)}.json`));
  }

  private path(owner: string): string {
    // Some file systems take `Jo` and `jo` for one name, so only small letters are used as they are.
    return join(this.folder, /^[a-z0-9][a-z0-9_-]{0,63}$/.test(owner) ? owner : `owner-${digest(owner)}`);
  }

  private async prepare(owner: string): Promise<void> {
    await mkdir(join(this.path(owner), "calls"), { recursive: true, mode: 0o700 });
  }
}

/** Looks at one file now and then, while anybody wants to know. */
class Watched {
  private readonly path: string;
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;
  private last: string | undefined;

  constructor(path: string) {
    this.path = path;
  }

  add(listener: () => void): () => void {
    // An object of its own, so that the same function can be added twice and taken away once.
    const entry = () => listener();
    this.listeners.add(entry);
    if (!this.timer) {
      this.timer = setInterval(() => void this.look(), LOOK_EVERY);
      this.timer.unref();
      void this.look();
    }
    return () => {
      this.listeners.delete(entry);
      if (this.listeners.size) return;
      clearInterval(this.timer);
      this.timer = undefined;
      this.last = undefined;
    };
  }

  tell(): void {
    for (const listener of [...this.listeners]) queueMicrotask(listener);
  }

  private async look(): Promise<void> {
    // Every change puts a new file in place, so its number changes even when its size and time do not.
    const now = await stat(this.path, { bigint: true }).then(({ ino, mtimeNs, size }) => `${ino} ${mtimeNs} ${size}`, () => "none");
    const changed = this.last !== undefined && this.last !== now;
    this.last = now;
    if (changed) this.tell();
  }
}

function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 40);
}
