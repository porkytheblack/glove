import {
  commitToDocument, infoOf, oldestFirst, settleInDocument,
  type CacheCommit, type CacheDocument, type CacheInfo, type CacheReceipt, type CacheStore, type StoredCache,
} from "./store.js";

/**
 * Caches in memory, for tests and for work that is thrown away. The records
 * are gone when the process stops, and a cache is for records that last, so
 * an application keeps them in a file or a database.
 */
export class MemoryCacheStore implements CacheStore {
  readonly identifier = "memory";
  private readonly caches = new Map<string, CacheDocument>();

  async list(agent?: string): Promise<ReadonlyArray<CacheInfo>> {
    return structuredClone(this.of(agent).map(infoOf));
  }

  async info(agent: string, cache: string): Promise<CacheInfo | null> {
    const document = this.caches.get(keyOf(agent, cache));
    return document ? structuredClone(infoOf(document)) : null;
  }

  async load(agent: string, cache: string): Promise<StoredCache | null> {
    const document = this.caches.get(keyOf(agent, cache));
    if (!document) return null;
    const { receipts: _receipts, events: _events, ...stored } = document;
    return structuredClone(stored);
  }

  async receipt(agent: string, cache: string, key: string): Promise<CacheReceipt | null> {
    return structuredClone(this.caches.get(keyOf(agent, cache))?.receipts.find((receipt) => receipt.key === key) ?? null);
  }

  async commit(commit: CacheCommit): Promise<boolean> {
    const key = keyOf(commit.agent, commit.cache);
    const next = commitToDocument(this.caches.get(key), structuredClone(commit));
    if (next) this.caches.set(key, next);
    return next !== undefined;
  }

  async remove(agent: string, cache: string): Promise<boolean> {
    return this.caches.delete(keyOf(agent, cache));
  }

  async events(agent?: string): ReturnType<CacheStore["events"]> {
    return structuredClone(oldestFirst(this.of(agent).flatMap((document) => document.events.map((event) => ({ agent: document.agent, event })))));
  }

  async settle(agent: string, eventId: string): Promise<void> {
    for (const document of this.of(agent)) {
      if (document.events.some((event) => event.id === eventId)) this.caches.set(keyOf(agent, document.cache), settleInDocument(document, eventId));
    }
  }

  private of(agent: string | undefined): CacheDocument[] {
    return [...this.caches.values()].filter((document) => agent === undefined || document.agent === agent);
  }
}

function keyOf(agent: string, cache: string): string {
  return JSON.stringify([agent, cache]);
}
