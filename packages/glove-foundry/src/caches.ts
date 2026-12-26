/**
 * Caches in Foundry: tables an agent designs for itself and keeps.
 * `glove-caches` holds what a cache is and does. This is what an application
 * says about them.
 */
import {
  createCaches, MemoryCacheStore,
  type CacheDefineReply, type CacheDefinition, type CacheQueryInput, type CacheQueryReply, type Caches, type CachesOptions, type CacheStore, type CacheStep, type CacheSummary, type CacheWrite, type CacheWriteReply,
} from "glove-caches";
import type { FoundryApplicationOptions } from "./application.js";
import { joinChains, type FoundryCause } from "./chain.js";

/**
 * The caches of every agent, for the application: what `runtime.caches` is,
 * and what a client has as `client.caches`. Each belongs to one agent, whose
 * instance id comes first.
 */
export interface FoundryCaches {
  /** What the agent has, without the records. */
  list(agentId: string): Promise<ReadonlyArray<CacheSummary>>;
  definition(agentId: string, cache: string): Promise<CacheDefinition | undefined>;
  /** Give the agent a cache, or a cache it has a new design, as its own tool would. */
  define(agentId: string, definition: Readonly<Record<string, unknown>> & { readonly steps?: ReadonlyArray<CacheStep> }): Promise<CacheDefineReply>;
  query(agentId: string, query: CacheQueryInput): Promise<CacheQueryReply>;
  /** Change records. Terminals that show them follow, and so do playbooks. */
  write(agentId: string, write: CacheWrite): Promise<CacheWriteReply>;
  /** Delete a cache and every record in it, for good. An agent can't. False when there is none. */
  remove(agentId: string, cache: string): Promise<boolean>;
}

/** An agent that has caches needs an application that says where they are kept. */
export function assertHasCaches(application: Pick<FoundryApplicationOptions, "caches">, route: string): void {
  if (!application.caches) {
    throw new Error(`Foundry agent "${route}" has caches, and the application doesn't say where they are kept. Add caches: new FileCacheStore({ directory }) to defineApplication.`);
  }
}

/** Say at once what would only show when a second run finds nothing. */
export function assertApplicationCaches({ caches }: Pick<FoundryApplicationOptions, "caches">): void {
  if (caches instanceof MemoryCacheStore) {
    throw new Error("Caches need a store that every process reads and writes, such as FileCacheStore. Each run is a process of its own, so what one keeps in memory no other one sees.");
  }
}

/** @internal A run says which cache it changed. */
export const FOUNDRY_CACHE_CHANGED_EVENT = "foundry.cache.changed";

export interface FoundryCacheChange {
  readonly agentId: string;
  readonly cache: string;
  readonly revision: number;
}

/**
 * The caches of an agent, inside one of its runs. The run works on the stored
 * caches directly and says which ones it changed. What it writes carries on
 * what led to the run, an answer the agent records for somebody included, so
 * the change can't set off again what the run came from.
 */
export function openRunCaches({ store, agentId, runId, cause, checkDesign, emit }: {
  readonly store: CacheStore;
  readonly agentId: string;
  readonly runId: string;
  /** What has led to the run until now. */
  readonly cause: () => FoundryCause;
  readonly checkDesign?: CachesOptions["checkDesign"];
  readonly emit: (event: { readonly type: string; readonly data?: unknown }) => void;
}): Caches {
  const caches = createCaches({ store, agent: agentId, keepEvents: true, ...(checkDesign ? { checkDesign } : {}) });
  caches.watch(({ cache, revision }) => {
    emit({ type: FOUNDRY_CACHE_CHANGED_EVENT, data: { agentId, cache, revision } satisfies FoundryCacheChange });
  });
  return {
    ...caches,
    write(input, context) {
      const { chain, outside } = cause();
      return caches.write(input, {
        cause: { kind: "turn", ...context?.cause, run: runId, ...(outside ? { outside } : {}) },
        chain: joinChains(chain, context?.chain),
      });
    },
  };
}
