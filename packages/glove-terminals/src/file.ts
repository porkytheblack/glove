// Terminals, saved templates and files in a folder. Node only.
//
// Each terminal is a file of its own, changed under a lock and put in place
// in one step. Several processes on one machine can share the folder: the one
// that runs the agent and the one that serves the links, for example.

import { mkdir, open, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { JsonFile } from "glove-core/json-file";
import type { StoredFile, TerminalFiles } from "./host";
import { matches, type TerminalFilter, type TerminalStore } from "./store";
import type { TemplateStore, TerminalTemplate } from "./template";
import type { StoredTerminal } from "./terminal";

/** Ids become file names, so nothing else may be in them. */
const NAME = /^[A-Za-z0-9_-]{1,120}$/;
const JSON_FILE = /^([A-Za-z0-9_-]+)\.json$/;
/** Files that are read at the same moment while listing. */
const AT_ONCE = 16;
const DAY_MS = 24 * 60 * 60_000;

export interface FileTerminalStoreOptions {
  /** The folder the terminals are kept in. It is made when it isn't there. */
  readonly directory: string;
}

export class FileTerminalStore implements TerminalStore {
  readonly identifier: string;
  /** What each file held when it was last read. A file that is written gets a new place on the disk, so it can be told that it changed. */
  private readonly known = new Map<string, { readonly version: string; readonly terminal: StoredTerminal }>();

  constructor({ directory }: FileTerminalStoreOptions) {
    this.identifier = resolve(directory);
  }

  async create(terminal: StoredTerminal): Promise<boolean> {
    return this.file(terminal.id).update<boolean>((current) => current ? { result: false } : { next: terminal, result: true });
  }

  async get(id: string): Promise<StoredTerminal | null> {
    return NAME.test(id) ? await this.file(id).read() ?? null : null;
  }

  async replace(terminal: StoredTerminal, revision: number): Promise<boolean> {
    return this.file(terminal.id).update<boolean>((current) => current?.revision === revision ? { next: terminal, result: true } : { result: false });
  }

  async list(filter?: TerminalFilter): Promise<StoredTerminal[]> {
    const names = await readdir(this.identifier).catch(orWhenMissing<string[]>([]));
    const ids = names.flatMap((name) => JSON_FILE.exec(name)?.[1] ?? []);
    const found: StoredTerminal[] = [];
    for (let at = 0; at < ids.length; at += AT_ONCE) {
      for (const terminal of await Promise.all(ids.slice(at, at + AT_ONCE).map((id) => this.current(id)))) {
        if (terminal && matches(terminal, filter)) found.push(structuredClone(terminal));
      }
    }
    if (this.known.size > ids.length) {
      const present = new Set(ids);
      for (const id of this.known.keys()) if (!present.has(id)) this.known.delete(id);
    }
    return found;
  }

  /** Delete a terminal. Its link leads nowhere from then on. False when there is none. */
  async remove(id: string): Promise<boolean> {
    this.known.delete(id);
    return NAME.test(id) && this.file(id).remove();
  }

  /**
   * Delete the terminals that ended this many days ago or more, and return
   * how many there were. Ones the agent hasn't been told of stay. Keep them
   * for a day at least: until then a client may send a request once more.
   */
  async prune(days: number): Promise<number> {
    if (!(days >= 1)) throw new Error("Keep ended terminals for a day at least.");
    const before = Date.now() - days * DAY_MS;
    let gone = 0;
    for (const { id, status, ended_at, wake } of await this.list()) {
      if (status === "open" || (wake && wake.state !== "done") || !ended_at || Date.parse(ended_at) > before) continue;
      if (await this.remove(id)) gone++;
    }
    return gone;
  }

  private file(id: string): JsonFile<StoredTerminal> {
    if (!NAME.test(id)) throw new Error(`${JSON.stringify(id)} can't be the id of a terminal.`);
    return new JsonFile(join(this.identifier, `${id}.json`));
  }

  private async current(id: string): Promise<StoredTerminal | undefined> {
    const path = join(this.identifier, `${id}.json`);
    const { ino, mtimeMs, size } = await stat(path).catch(orWhenMissing({ ino: 0, mtimeMs: 0, size: 0 }));
    const version = `${ino}:${mtimeMs}:${size}`;
    const known = this.known.get(id);
    if (known?.version === version) return known.terminal;
    const terminal = await this.file(id).read();
    if (terminal) this.known.set(id, { version, terminal });
    return terminal;
  }
}

/** The templates agents saved, in one file. */
export class FileTemplateStore implements TemplateStore {
  private readonly file: JsonFile<Record<string, TerminalTemplate[]>>;

  constructor(path: string) {
    this.file = new JsonFile(path, { pretty: true });
  }

  async list(agent: string): Promise<ReadonlyArray<TerminalTemplate>> {
    return own(await this.file.read(), agent);
  }

  put(agent: string, template: TerminalTemplate): Promise<void> {
    return this.file.update((current) => ({
      next: { ...current, [agent]: [...own(current, agent).filter((one) => one.template !== template.template), template] },
      result: undefined,
    }));
  }

  remove(agent: string, name: string): Promise<boolean> {
    return this.file.update<boolean>((current) => {
      const before = own(current, agent);
      const left = before.filter((one) => one.template !== name);
      return left.length === before.length ? { result: false } : { next: { ...current, [agent]: left }, result: true };
    });
  }
}

const own = (all: Record<string, TerminalTemplate[]> | undefined, agent: string): TerminalTemplate[] => all && Object.hasOwn(all, agent) ? all[agent]! : [];

interface FileFacts {
  readonly name?: string;
  readonly type: string;
  /** The terminal it was given on. */
  readonly terminal?: string;
  readonly at: string;
}

/** The files people give, in a folder. Ids can't be guessed, and say nothing about what a file holds. */
export class FileTerminalFiles implements TerminalFiles {
  private readonly directory: string;

  constructor({ directory }: { readonly directory: string }) {
    this.directory = resolve(directory);
  }

  /** Keep a file. Leave the terminal out for one that an agent wants to show. */
  async keep(file: StoredFile, terminal?: Pick<StoredTerminal, "id">): Promise<string> {
    const id = `file_${randomUUID().replaceAll("-", "")}`;
    await mkdir(this.directory, { recursive: true });
    await writeWhole(join(this.directory, id), file.bytes);
    const facts: FileFacts = { ...(file.name ? { name: file.name } : {}), type: file.type, ...(terminal ? { terminal: terminal.id } : {}), at: new Date().toISOString() };
    // It counts once its facts are there.
    await writeWhole(join(this.directory, `${id}.json`), new TextEncoder().encode(JSON.stringify(facts)));
    return id;
  }

  async read(id: string): Promise<StoredFile | null> {
    const facts = await this.facts(id);
    const bytes = facts && await readFile(join(this.directory, id)).catch(orWhenMissing(undefined));
    return bytes ? { bytes: new Uint8Array(bytes), type: facts.type, ...(facts.name ? { name: facts.name } : {}) } : null;
  }

  async remove(id: string): Promise<boolean> {
    if (!await this.facts(id)) return false;
    await rm(join(this.directory, `${id}.json`), { force: true });
    await rm(join(this.directory, id), { force: true });
    return true;
  }

  private async facts(id: string): Promise<FileFacts | undefined> {
    if (!NAME.test(id)) return undefined;
    const text = await readFile(join(this.directory, `${id}.json`), "utf8").catch(orWhenMissing(undefined));
    return text === undefined ? undefined : JSON.parse(text) as FileFacts;
  }
}

/** A file that is there whole or not at all, and that only its owner can read. */
async function writeWhole(path: string, bytes: Uint8Array): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temporary, path);
}

const orWhenMissing = <T>(value: T) => (error: unknown): T => {
  if ((error as { code?: string }).code === "ENOENT") return value;
  throw error;
};
