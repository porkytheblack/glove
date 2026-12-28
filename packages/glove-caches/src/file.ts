// Caches in files, one for each cache. Node only.

import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { JsonFile } from "glove-core/json-file";
import { nameProblem } from "./names.js";
import {
  commitToDocument, infoOf, oldestFirst, settleInDocument,
  type CacheCommit, type CacheDocument, type CacheInfo, type CacheReceipt, type CacheStore, type StoredCache,
} from "./store.js";

/** The names Windows keeps for devices, which no file there can have. */
const DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;

/**
 * Caches in a folder: `<directory>/<agent>/<cache>.json`. Several processes on
 * one machine can use it at once, and a change is there whole or not at all.
 *
 * It reads and writes a whole cache at a time, which suits thousands of
 * records. For more, or for several machines, write a store on a database.
 */
export class FileCacheStore implements CacheStore {
  readonly identifier: string;
  private readonly directory: string;

  constructor(options: { readonly directory: string }) {
    if (typeof options?.directory !== "string" || !options.directory.trim()) throw new Error("FileCacheStore needs the directory to keep caches in.");
    this.directory = resolve(options.directory);
    this.identifier = `file:${this.directory}`;
  }

  async list(agent?: string): Promise<ReadonlyArray<CacheInfo>> {
    return (await this.documents(agent)).map(infoOf);
  }

  async load(agent: string, cache: string): Promise<StoredCache | null> {
    const document = await this.file(agent, cache)?.read();
    if (!document) return null;
    const { receipts: _receipts, events: _events, ...stored } = document;
    return stored;
  }

  async receipt(agent: string, cache: string, key: string): Promise<CacheReceipt | null> {
    return (await this.file(agent, cache)?.read())?.receipts.find((receipt) => receipt.key === key) ?? null;
  }

  async commit(commit: CacheCommit): Promise<boolean> {
    const file = this.file(commit.agent, commit.cache);
    if (!file) throw new Error(`"${commit.cache}" can't be the name of a cache.`);
    // The file is locked while it changes, so what is read here is what is replaced.
    return file.update((document) => {
      const next = commitToDocument(document, commit);
      return next ? { next, result: true } : { result: false };
    });
  }

  async remove(agent: string, cache: string): Promise<boolean> {
    return await this.file(agent, cache)?.remove() ?? false;
  }

  async events(agent?: string): ReturnType<CacheStore["events"]> {
    return oldestFirst((await this.documents(agent)).flatMap((document) => document.events.map((event) => ({ agent: document.agent, event }))));
  }

  async settle(agent: string, eventId: string): Promise<void> {
    const file = this.file(agent, eventId.slice(0, eventId.lastIndexOf(":")));
    if (!(await file?.read())?.events.some((event) => event.id === eventId)) return;
    await file!.update((document) => ({ ...(document ? { next: settleInDocument(document, eventId) } : {}), result: undefined }));
  }

  /** The file of a cache, or nothing for what can't be the name of one, such as a path that leads elsewhere. */
  private file(agent: string, cache: string): JsonFile<CacheDocument> | undefined {
    if (nameProblem(cache, "cache")) return undefined;
    return new JsonFile<CacheDocument>(join(this.directory, folderOf(agent), `${DEVICE.test(cache) ? "_" : ""}${cache}.json`));
  }

  private async documents(agent: string | undefined): Promise<CacheDocument[]> {
    const folders = agent === undefined ? await namesIn(this.directory) : [folderOf(agent)];
    const documents: CacheDocument[] = [];
    for (const folder of folders) {
      for (const name of await namesIn(join(this.directory, folder))) {
        // Next to a cache there can be its lock, and what a process that stopped halfway left behind.
        if (!/^[a-z_][a-z0-9_-]*\.json$/.test(name)) continue;
        const document = await new JsonFile<CacheDocument>(join(this.directory, folder, name)).read();
        if (document) documents.push(document);
      }
    }
    return documents;
  }
}

/** An id can hold anything, so the readable part of the name is a help and the digest is what tells two apart. */
function folderOf(agent: string): string {
  const readable = agent.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `${readable || "agent"}-${createHash("sha256").update(agent).digest("hex").slice(0, 16)}`;
}

async function namesIn(directory: string): Promise<string[]> {
  try {
    return (await readdir(directory)).sort();
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}
