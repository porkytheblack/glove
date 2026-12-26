// Where caches are kept: what a store has to do, and the rules for one that
// keeps a cache as a single document.

import type { CacheChanged, CacheDefinition, CacheRecord, CacheSummary, CacheTable, CacheWritten } from "./types.js";

/** A cache with every record. */
export interface StoredCache {
  readonly agent: string;
  readonly cache: string;
  readonly definition: CacheDefinition;
  readonly revision: number;
  /** The records of every table, in the order they were first added. A table with none is an empty list. */
  readonly tables: Readonly<Record<string, ReadonlyArray<CacheRecord>>>;
  /** When the first commit was made, from its `at`. */
  readonly created: string;
  /** When the newest one was made. */
  readonly updated: string;
}

/** A cache without its records. */
export interface CacheInfo extends CacheSummary {
  readonly agent: string;
}

/** The memory of a write that had a key: when it went through, and what it was told. */
export interface CacheReceipt {
  readonly key: string;
  readonly at: string;
  readonly reply: CacheWritten;
}

/**
 * One change to one cache. It names the records that changed and not the whole
 * cache, so a database writes only those rows.
 */
export interface CacheCommit {
  readonly agent: string;
  readonly cache: string;
  /** The revision this was worked out from. `null`: there was no such cache. */
  readonly from: number | null;
  /**
   * The revision the cache has afterwards. It is one more than `from`, or 1 for
   * a new cache. It is the same as `from` when a write with a key changed
   * nothing: then only the receipt is kept.
   */
  readonly revision: number;
  /** When. It becomes `updated`, and `created` too when the cache is new. */
  readonly at: string;
  /** Records to add, or to put in the place of the one with this id. A record is always given whole. */
  readonly put: ReadonlyArray<{ readonly table: string; readonly id: string; readonly record: CacheRecord }>;
  /** Records to take away. */
  readonly remove: ReadonlyArray<{ readonly table: string; readonly id: string }>;
  /** A new cache or a new design. It takes the place of the one before, and `tables` comes with it. */
  readonly definition?: CacheDefinition;
  /**
   * Every record the cache has from now on, by table. All the records from
   * before go, those of tables that aren't named here too. `put` and `remove`
   * are empty. {@link recordId} gives the id of each.
   */
  readonly tables?: Readonly<Record<string, ReadonlyArray<CacheRecord>>>;
  /** Keep this for at least 30 days. */
  readonly receipt?: CacheReceipt;
  /** Keep this until {@link CacheStore.settle} is called with its id. */
  readonly event?: CacheChanged;
}

/**
 * Where caches are kept. A store holds what it is given and gives it back the
 * same; it needs to know nothing about types, queries or conditions.
 *
 * Every name and id reaches it as a value, and an agent can choose any of
 * them, so a database adapter passes them as parameters.
 */
export interface CacheStore {
  /** Which store this is, for logs. */
  readonly identifier: string;
  /** The caches of one agent, or of all, without their records. */
  list(agent?: string): Promise<ReadonlyArray<CacheInfo>>;
  /**
   * The same as `list`, for one cache. Optional. With it, a cache that hasn't
   * changed since it was last read isn't loaded again, which is worth having
   * where loading means a trip to a database.
   */
  info?(agent: string, cache: string): Promise<CacheInfo | null>;
  /** A cache with every record, all from the same revision. */
  load(agent: string, cache: string): Promise<StoredCache | null>;
  receipt(agent: string, cache: string, key: string): Promise<CacheReceipt | null>;
  /**
   * Keep everything in the commit or nothing, in one atomic step.
   *
   * False, with nothing kept, when the cache isn't at `from` any more, when
   * `from` is `null` and the cache exists, or when there is already a receipt
   * with this key. The caller then reads the cache again and works the change
   * out afresh, which is how two processes never lose each other's writes.
   * Throw when the store itself fails.
   */
  commit(commit: CacheCommit): Promise<boolean>;
  /**
   * Delete a cache with its records, receipts and events. For the application:
   * an agent has no way to ask for it. A cache made again under the same name
   * starts at revision 1, so its events have ids that were used before.
   */
  remove(agent: string, cache: string): Promise<boolean>;
  /** Events kept and not yet handed on, oldest first. */
  events(agent?: string): Promise<ReadonlyArray<{ readonly agent: string; readonly event: CacheChanged }>>;
  /** This event was handed on. Nothing happens when it isn't there. */
  settle(agent: string, eventId: string): Promise<void>;
}

/** The id of a record: its key as text, so `204` and `"204"` are one record. */
export function recordId(table: CacheTable, record: CacheRecord): string {
  return String(record[table.key]);
}

/** Everything about one cache in a single value, for a store that keeps it that way, such as a file. */
export interface CacheDocument extends StoredCache {
  readonly receipts: ReadonlyArray<CacheReceipt>;
  readonly events: ReadonlyArray<CacheChanged>;
}

const RECEIPTS_ARE_KEPT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * What a document becomes with this commit, or `undefined` when the commit
 * can't go in. The caller has to make sure that nothing else changes the
 * document between reading it and keeping the result.
 */
export function commitToDocument(document: CacheDocument | undefined, commit: CacheCommit): CacheDocument | undefined {
  if ((document?.revision ?? null) !== commit.from) return undefined;
  const { receipt, event } = commit;
  const receipts = document?.receipts ?? [];
  if (receipt && receipts.some((one) => one.key === receipt.key)) return undefined;
  const oldest = Date.parse(commit.at) - RECEIPTS_ARE_KEPT_MS;
  return {
    ...applyCommit(document, commit),
    receipts: [...receipts.filter((one) => Date.parse(one.at) >= oldest), ...(receipt ? [receipt] : [])],
    events: [...(document?.events ?? []), ...(event ? [event] : [])],
  };
}

/** The document once this event has been handed on. */
export function settleInDocument(document: CacheDocument, eventId: string): CacheDocument {
  return { ...document, events: document.events.filter((event) => event.id !== eventId) };
}

/** A cache with this commit in it. A record keeps its place when it changes, and a new one goes last. */
export function applyCommit(current: StoredCache | undefined, commit: CacheCommit): StoredCache {
  const definition = commit.definition ?? current?.definition;
  if (!definition) throw new Error(`The first commit of the cache "${commit.cache}" has no definition.`);
  return {
    agent: commit.agent,
    cache: commit.cache,
    definition,
    revision: commit.revision,
    tables: commit.tables ?? changedTables(current?.tables ?? {}, definition, commit),
    created: current?.created ?? commit.at,
    updated: commit.at,
  };
}

function changedTables(tables: StoredCache["tables"], definition: CacheDefinition, { put, remove }: CacheCommit): StoredCache["tables"] {
  const changed: Record<string, ReadonlyArray<CacheRecord>> = { ...tables };
  for (const name of new Set([...put, ...remove].map((one) => one.table))) {
    const gone = new Set(remove.filter((one) => one.table === name).map((one) => one.id));
    const given = new Map(put.filter((one) => one.table === name).map((one) => [one.id, one.record]));
    const records: CacheRecord[] = [];
    for (const record of tables[name] ?? []) {
      const id = recordId(definition.tables[name], record);
      const replacement = given.get(id);
      given.delete(id);
      if (replacement) records.push(replacement);
      else if (!gone.has(id)) records.push(record);
    }
    changed[name] = [...records, ...given.values()];
  }
  return changed;
}

/** The parts of a stored cache that `list` gives. */
export function infoOf(stored: StoredCache): CacheInfo {
  return {
    agent: stored.agent,
    cache: stored.cache,
    definition: stored.definition,
    revision: stored.revision,
    records: Object.fromEntries(Object.keys(stored.definition.tables).map((name) => [name, stored.tables[name]?.length ?? 0])),
    created: stored.created,
    updated: stored.updated,
  };
}

/** Oldest first; the changes of one cache in the order they were made. */
export function oldestFirst(kept: ReadonlyArray<{ readonly agent: string; readonly event: CacheChanged }>): Array<{ readonly agent: string; readonly event: CacheChanged }> {
  return [...kept].sort((a, b) =>
    Date.parse(a.event.at) - Date.parse(b.event.at)
    || compareText(a.agent, b.agent)
    || compareText(a.event.cache, b.event.cache)
    || a.event.revision - b.event.revision);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
