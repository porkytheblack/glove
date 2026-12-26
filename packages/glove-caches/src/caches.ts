// The caches of one agent. A write or a change of design reads the cache,
// works everything out on what it read, and commits. A commit that comes too
// late, because another process was faster, is worked out again from the start.

import type { MemoryBackend } from "glove-sql";
import { readDefinition, sameDefinition } from "./definition.js";
import { changeDesign } from "./design.js";
import { isObject, listed, nameProblem, own, Problems } from "./names.js";
import { checkQuery, fitArgs, namesOf, openRecords, runQuery, takeArgs } from "./query.js";
import { applyCommit, type CacheCommit, type CacheStore, type StoredCache } from "./store.js";
import { stoppedQueries, tryQueries } from "./trial.js";
import type {
  CacheChanged, CacheContext, CacheDefineReply, CacheDefinition, CacheEvent, CacheProblem, CacheQueryReply, CacheSummary, CacheWriteReply, CacheWritten,
} from "./types.js";
import { show } from "./values.js";
import { checkCacheWrite, readWrite, workOut } from "./write.js";

/** The caches of one agent. */
export interface Caches {
  readonly agent: string;
  /** Every cache with its definition, how many records it holds, and when it changed. No records. */
  list(): Promise<ReadonlyArray<CacheSummary>>;
  definition(cache: string): Promise<CacheDefinition | undefined>;
  /**
   * Keep a new cache or a new design. Takes a definition, with `steps` beside
   * it when records have to move. `context` isn't used: a new design is no
   * event that a playbook could answer, so there is no chain to carry on.
   */
  define(input: unknown, context?: CacheContext): Promise<CacheDefineReply>;
  /** Change records: `{ cache, key?, write: [...] }`. All of it happens or none of it. */
  write(input: unknown, context?: CacheContext): Promise<CacheWriteReply>;
  /**
   * What could never work about a write whose values come later, such as the
   * one behind a button. With `definition` it is checked against that design,
   * and otherwise against the one the cache has. See {@link checkCacheWrite}.
   */
  check(input: { readonly cache: string; readonly write: unknown; readonly definition?: CacheDefinition }): Promise<ReadonlyArray<CacheProblem>>;
  /** Run a saved query by its name in `query`, or a `SELECT` in `sql`. `limit` cuts the rows and says so. */
  query(input: CacheQueryInput): Promise<CacheQueryReply>;
  /**
   * Hear of every change to these caches that this process makes through the
   * same store object, after it is stored. `write` and `define` answer once
   * the listeners are done, and a listener that fails doesn't undo anything.
   * Returns a function that stops it.
   */
  watch(listener: (event: CacheEvent) => void | Promise<void>): () => void;
}

export interface CacheQueryInput {
  readonly cache: string;
  readonly query?: string;
  readonly sql?: string;
  readonly args?: Readonly<Record<string, unknown>>;
  readonly limit?: number;
}

export interface CachesOptions {
  readonly store: CacheStore;
  /** Whose caches these are. An agent never sees those of another. */
  readonly agent: string;
  /**
   * Asked before a new design is kept: say what would stop working, such as an
   * open terminal that shows a query the new design doesn't have. Anything it
   * says refuses the change.
   */
  readonly checkDesign?: (next: CacheDefinition, previous: CacheDefinition) => Promise<ReadonlyArray<string>>;
  /**
   * Keep each change in the store until `store.settle` says it was handed on.
   * For a host that reacts to changes from another process. Leave it out when
   * nothing settles them, or they pile up.
   */
  readonly keepEvents?: boolean;
  readonly now?: () => Date;
}

/** How often a change is worked out again after another process was faster. */
const MOST_ATTEMPTS = 20;

/** How many caches stay ready to be read, for each store. */
const MOST_READY = 8;

/** A cache as it was read, with what its queries run on. */
interface Ready {
  readonly stored: StoredCache;
  records?: { readonly now: () => Date; readonly engine: Promise<MemoryBackend> };
}

/** What everything that uses one store object shares, so that all of it hears of a change. */
interface Shared {
  readonly ready: Map<string, Ready>;
  readonly listeners: Map<string, Set<(event: CacheEvent) => void | Promise<void>>>;
  /** The last change to each cache that is under way in this process. */
  readonly queues: Map<string, Promise<unknown>>;
}

const shared = new WeakMap<CacheStore, Shared>();

const systemClock = (): Date => new Date();

export function createCaches(options: CachesOptions): Caches {
  const { store, agent, checkDesign, keepEvents, now = systemClock } = options;
  if (!store) throw new Error("createCaches needs a store, such as new FileCacheStore({ directory }) from glove-caches/file.");
  if (typeof agent !== "string" || !agent) throw new Error("createCaches needs the id of the agent whose caches these are.");
  let hub = shared.get(store);
  if (!hub) shared.set(store, hub = { ready: new Map(), listeners: new Map(), queues: new Map() });
  const { ready, listeners, queues } = hub;
  const keyOf = (cache: string) => JSON.stringify([agent, cache]);

  /** The cache as it is now. One that hasn't changed since it was last read isn't loaded again, if the store can tell. */
  async function read(cache: string): Promise<Ready | undefined> {
    const key = keyOf(cache);
    const known = ready.get(key);
    const same = (current: Pick<StoredCache, "revision" | "created" | "updated">) =>
      known && known.stored.revision === current.revision && known.stored.created === current.created && known.stored.updated === current.updated;
    if (known && store.info) {
      const info = await store.info(agent, cache);
      if (info && same(info)) return keepReady(key, known);
    }
    const stored = await store.load(agent, cache);
    if (!stored) {
      ready.delete(key);
      return undefined;
    }
    return keepReady(key, known && same(stored) ? known : { stored });
  }

  /** The newest goes last, so the one that wasn't used for longest is the one that goes. */
  function keepReady(key: string, one: Ready): Ready {
    ready.delete(key);
    ready.set(key, one);
    for (const oldest of ready.keys()) {
      if (ready.size <= MOST_READY) break;
      ready.delete(oldest);
    }
    return one;
  }

  /** What the queries of a cache run on, built once for each revision. */
  function records(one: Ready): Promise<MemoryBackend> {
    if (one.records?.now !== now) one.records = { now, engine: openRecords(one.stored.definition, one.stored.tables, now) };
    return one.records.engine;
  }

  /** One change at a time to one cache, in this process. Between processes, `commit` decides. */
  async function inTurn<T>(cache: string, change: () => Promise<T>): Promise<T> {
    const key = keyOf(cache);
    const turn = (queues.get(key) ?? Promise.resolve()).then(change);
    const settled = turn.catch(() => {});
    queues.set(key, settled);
    try {
      return await turn;
    } finally {
      if (queues.get(key) === settled) queues.delete(key);
    }
  }

  /**
   * Work a change out and commit it, again from what is there now if another
   * process got in between. `workedOut` gives a commit, or an answer when
   * there is nothing to commit.
   */
  async function change<R>(cache: string, workedOut: (current: Ready | undefined) => Promise<{ commit: CacheCommit; event?: CacheEvent; reply: R } | { reply: R }>): Promise<R | undefined> {
    let heard: Promise<unknown> = Promise.resolve();
    const reply = await inTurn(cache, async () => {
      for (let attempt = 0; attempt < MOST_ATTEMPTS; attempt++) {
        if (attempt) await pause(attempt);
        const current = await read(cache);
        const result = await workedOut(current);
        if (!("commit" in result)) return result.reply;
        if (!await store.commit(result.commit)) continue;
        keepReady(keyOf(cache), { stored: applyCommit(current?.stored, result.commit) });
        // Called before the next change begins, so everyone hears of changes in
        // their order. Waited for afterwards, so a listener can write too.
        if (result.event) heard = tell(result.event);
        return result.reply;
      }
      return undefined;
    });
    await heard;
    return reply;
  }

  function tell(event: CacheEvent): Promise<unknown> {
    return Promise.all([...listeners.get(agent) ?? []].map(async (listener) => {
      try {
        await listener(event);
      } catch (error) {
        // The change is stored, so the write went through whatever became of this.
        console.warn(`[glove-caches] a listener failed on ${event.kind} ${event.id}:`, error);
      }
    }));
  }

  /** When a commit happened. A clock that runs behind another one never puts a change before the one it follows. */
  function at(current: StoredCache | undefined): string {
    const time = now().toISOString().replace(".000Z", "Z");
    return current && Date.parse(current.updated) > Date.parse(time) ? current.updated : time;
  }

  async function missing(cache: string): Promise<CacheProblem> {
    const names = (await store.list(agent)).map((info) => info.cache).sort();
    return { at: "cache", problem: `There is no cache "${cache}". ${names.length ? `There is ${listed(names)}.` : "There are none yet."}` };
  }

  async function definitionOf(cache: string): Promise<CacheDefinition | undefined> {
    if (nameProblem(String(cache), "cache")) return undefined;
    return store.info ? (await store.info(agent, cache))?.definition : (await read(cache))?.stored.definition;
  }

  return {
    agent,

    async list() {
      const infos = await store.list(agent);
      return infos
        .map(({ cache, definition, revision, records: counts, created, updated }) => ({ cache, definition, revision, records: counts, created, updated }))
        .sort((a, b) => a.cache < b.cache ? -1 : 1);
    },

    definition: definitionOf,

    async define(input) {
      const { definition, steps, problems: wrong } = readDefinition(input);
      if (!definition) return { ok: false, problems: wrong };
      const { cache, version } = definition;
      // What is wrong with the queries is often what a change of design did to them, so that comes first.
      const refuse = (problems: ReadonlyArray<CacheProblem>) => ({ reply: { ok: false as const, problems: [...problems, ...wrong] } });
      const reply = await change<CacheDefineReply>(cache, async (current) => {
        const stored = current?.stored;
        const previous = stored?.definition;
        if (previous && version === previous.version) {
          if (!wrong.length && sameDefinition(definition, previous)) return { reply: { ok: true, definition: previous, revision: stored.revision, created: false } };
          return refuse([{ at: "version", problem: `Version ${version} of "${cache}" is kept already, and says something else. Look at it first, and send your change as version ${version + 1}.` }]);
        }
        if (previous && version !== previous.version + 1) {
          return refuse([{ at: "version", problem: `"${cache}" is at version ${previous.version}, so the next one is ${previous.version + 1}. This is ${version}.` }]);
        }
        if (!previous && steps.length) return refuse([{ at: "steps", problem: `There is no cache "${cache}" yet, so there is nothing for steps to change. Leave them out.` }]);

        const moved = stored ? changeDesign(stored, definition, steps) : { tables: Object.fromEntries(Object.keys(definition.tables).map((name) => [name, []])) };
        if (moved.problems || wrong.length) return refuse(moved.problems ?? []);
        const broken = await tryQueries(definition, now);
        if (stored) broken.push(...await stoppedQueries(stored.definition, stored.tables, definition, moved.tables, now));
        if (broken.length) return refuse(broken);
        const stopped = previous && checkDesign ? await checkDesign(definition, previous) : [];
        if (stopped.length) return refuse(stopped.map((problem) => ({ at: "definition", problem })));

        const revision = (stored?.revision ?? 0) + 1;
        const time = at(stored);
        return {
          commit: { agent, cache, from: stored?.revision ?? null, revision, at: time, put: [], remove: [], definition, tables: moved.tables },
          event: { kind: "cache.designed", id: `${cache}:${revision}`, cache, revision, version, at: time },
          reply: { ok: true, definition, revision, created: !stored },
        };
      });
      return reply ?? { ok: false, problems: [busy(cache)] };
    },

    async write(input, context) {
      const asked = readWrite(input);
      if (asked.problems) return { ok: false, reason: "invalid", problems: asked.problems };
      const { cache, key, write } = asked.write;
      const reply = await change<CacheWriteReply>(cache, async (current) => {
        if (!current) return { reply: { ok: false, reason: "invalid", problems: [await missing(cache)] } };
        const receipt = key === undefined ? null : await store.receipt(agent, cache, key);
        if (receipt) return { reply: { ...receipt.reply, repeated: true, writtenAt: receipt.at } };
        const { stored } = current;
        const worked = workOut(stored, write);
        if (worked.problems) return { reply: { ok: false, ...worked } };

        const { put, remove, changes } = worked;
        const revision = stored.revision + (changes.length ? 1 : 0);
        const done: CacheWritten = { ok: true, revision, changes };
        // Nothing to keep. With a key there is: the write went through, and
        // must do nothing when it comes again after the records have changed.
        if (!changes.length && key === undefined) return { reply: done };
        const time = at(stored);
        const event: CacheChanged | undefined = changes.length ? {
          kind: "cache.changed", id: `${cache}:${revision}`, cache, revision, changes,
          cause: context?.cause ?? { kind: "host" }, chain: context?.chain ?? [], at: time,
        } : undefined;
        return {
          commit: {
            agent, cache, from: stored.revision, revision, at: time, put, remove,
            ...(key === undefined ? {} : { receipt: { key, at: time, reply: done } }),
            ...(event && keepEvents ? { event } : {}),
          },
          ...(event ? { event } : {}),
          reply: done,
        };
      });
      return reply ?? { ok: false, reason: "invalid", problems: [busy(cache)] };
    },

    async check({ cache, write, definition }) {
      const design = definition ?? await definitionOf(cache);
      return design ? checkCacheWrite(design, write) : [await missing(cache)];
    },

    async query(input) {
      const problems = new Problems();
      const refuse = () => ({ ok: false as const, problems: problems.found });
      if (!isObject(input)) {
        problems.add("cache", `Give an object with cache, and query or sql. This is ${show(input)}.`);
        return refuse();
      }
      problems.unknown(input, ["cache", "query", "sql", "args", "limit"], "", "A query");
      const { cache, args } = input;
      const [query, sql, limit] = [input.query ?? undefined, input.sql ?? undefined, input.limit ?? undefined];
      const unnamed = typeof cache !== "string" ? `Name the cache. This is ${show(cache)}.` : nameProblem(cache, "cache");
      if (unnamed) problems.add("cache", unnamed);
      if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 0)) problems.add("limit", `Give a whole number from 0 up. This is ${show(limit)}.`);
      if (unnamed) return refuse();
      const current = await read(cache);
      if (!current) {
        problems.found.push(await missing(cache));
        return refuse();
      }
      const { definition, revision } = current.stored;
      const saved = typeof query === "string" ? own(definition.queries, query) : undefined;
      const names = Object.keys(definition.queries);
      if ((query === undefined) === (sql === undefined)) problems.add("query", `Give the name of a saved query in query, or a SELECT in sql, and not both. "${cache}" has ${names.length ? `the queries ${listed(names)}` : "no saved queries"}.`);
      else if (query !== undefined && !saved) problems.add("query", `"${cache}" has no saved query ${show(query)}. ${names.length ? `It has ${listed(names)}.` : "It has none."}`);
      else if (sql !== undefined && typeof sql !== "string") problems.add("sql", `Write the query as one SELECT. This is ${show(sql)}.`);
      if (problems.found.length) return refuse();

      const checked = checkQuery(saved?.sql ?? sql!, namesOf(definition));
      if (checked.problem !== undefined) {
        problems.add("sql", checked.problem);
        return refuse();
      }
      const values = saved ? fitArgs(saved.args, args, problems) : takeArgs(checked.args, args, problems);
      if (problems.found.length) return refuse();
      const result = await runQuery(await records(current), checked, values, limit);
      if (result.problem !== undefined) {
        problems.add(saved ? "query" : "sql", result.problem);
        return refuse();
      }
      const { columns, rows, total } = result;
      return { ok: true, columns, rows, revision, ...(total > rows.length ? { truncated: true, total } : {}) };
    },

    watch(listener) {
      const all = listeners.get(agent) ?? new Set();
      listeners.set(agent, all);
      // Wrapped, so a function that is given twice is called twice, and each is stopped on its own.
      const heard = (event: CacheEvent) => listener(event);
      all.add(heard);
      return () => {
        all.delete(heard);
        if (!all.size && listeners.get(agent) === all) listeners.delete(agent);
      };
    },
  };
}

function busy(cache: string): CacheProblem {
  return { at: "cache", problem: `The cache "${cache}" is busy: other writes kept getting in first, ${MOST_ATTEMPTS} times over. Nothing was written. Send it again.` };
}

/** Wait a little, longer each time and by chance, so two processes don't keep meeting. */
function pause(attempt: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.random() * Math.min(5 * attempt, 100)));
}
