import { MemoryAdapter, type Run, type RunPatch, type RunStatus, type SignalQueueAdapter } from "station-signal";

/**
 * Where an application keeps its runs: a queue of Station's, such as
 * `SqliteAdapter` from `station-adapter-sqlite`. It is a function because
 * every process of Foundry loads the application, and only the one that works
 * the queue is to open it. One runtime has it to itself.
 */
export type FoundryRunQueue = () => SignalQueueAdapter | Promise<SignalQueueAdapter>;

/** What a queue that outlasts its process still held when this one opened it. */
export interface LeftRuns {
  /** Runs that hadn't begun, or may be tried again, oldest first. They wait until they are released or dropped. */
  readonly waiting: readonly Run[];
  /** Runs that were at work. They have failed. */
  readonly cutOff: readonly Run[];
}

/** What Foundry's journals still wait for. */
export interface OpenWork {
  /** Events that no run is known to have handled. */
  readonly events: readonly string[];
  /** Runs that were given an occurrence of a schedule, and aren't known to have finished with it. */
  readonly runs: readonly string[];
}

/** Ended runs that something may still have to follow from, oldest first. */
export interface OwedRuns {
  /** They finished with open work, so nobody was there to hear of it. */
  readonly unheard: readonly Run[];
  /** Background tasks whose agent asked to be told how they end. */
  readonly background: readonly Run[];
}

/** Far enough out that Station never finds a run due on its own: it waits until Foundry says when. */
export const PARKED_UNTIL = new Date("9999-12-31T00:00:00.000Z");
/** Why a run failed that was at work when its process went away. */
export const CUT_OFF = "Foundry stopped while this run was at work.";
/** How long a run is kept once it has ended. A queue in memory also lets go of the oldest when there are many. */
const KEPT_MS = 30 * 24 * 3_600_000;
/** How many ended runs a list holds at most, the newest, and how many are looked through at a time. */
const MOST_ENDED = 1_000;
const ENDED: RunStatus[] = ["completed", "failed", "cancelled"];
const RELEASED = { stationId: undefined, leaseToken: undefined, leaseExpiresAt: undefined, claimedAt: undefined };

/**
 * The application's queue, or one in memory, as this process works it.
 * Station gives each run a lease, so that another station can take it over
 * from one that is gone. Nobody else works this queue: when a lease ran out
 * here, this process was held up, as when the computer slept, and its runs go
 * on where they were.
 */
export async function openRunQueue(open: FoundryRunQueue = () => new MemoryAdapter()): Promise<SignalQueueAdapter> {
  const store = await open();
  /** How long runs were held up, by the lease of the attempt it happened to. */
  const heldUp = new Map<string, number>();
  const own = {
    // Station writes the result of a run once. Without it the run would be at work for ever, and its conversation wait for it.
    updateRun: (id: string, patch: RunPatch) => persistently(() => store.updateRun(id, patch)),
    updateClaimedRun: store.updateClaimedRun && ((id: string, leaseToken: string, patch: RunPatch) => persistently(() => store.updateClaimedRun!(id, leaseToken, patch))),
    requeueExpiredRuns: async () => 0,
    renewRunLease: store.renewRunLease && ((id: string, leaseToken: string, leaseExpiresAt: Date, now?: Date) => renew(store, heldUp, id, leaseToken, leaseExpiresAt, now)),
    // Station reads here which runs are past their time limit, which would count the time they were held up as time they worked.
    getRunsRunning: async () => (await store.getRunsRunning()).map((run) => ({ ...run, timeout: run.timeout + (heldUp.get(run.leaseToken ?? "") ?? 0) })),
    // Station would have each run's process open the store too, which has no use for it.
    toManifest: undefined,
  };
  return new Proxy(store, {
    get(_, name) {
      if (Object.hasOwn(own, name)) return Reflect.get(own, name);
      const value: unknown = Reflect.get(store, name, store);
      return typeof value === "function" ? value.bind(store) : value;
    },
  });
}

/** A store can be busy, or its connection just gone. */
async function persistently<T>(write: () => Promise<T>): Promise<T> {
  for (const waitMs of [50, 250, 1_000]) {
    try { return await write(); } catch { await new Promise((resolve) => setTimeout(resolve, waitMs)); }
  }
  return write();
}

/** Renews a lease also when it had run out, and notes how long the run was held up. */
async function renew(store: SignalQueueAdapter, heldUp: Map<string, number>, id: string, leaseToken: string, leaseExpiresAt: Date, now = new Date()): Promise<boolean> {
  const run = await store.getRun(id);
  const ranOutAt = run?.leaseExpiresAt;
  if (!run || !ranOutAt || ranOutAt > now) return store.renewRunLease!(id, leaseToken, leaseExpiresAt, now);
  if (run.status !== "running" || run.leaseToken !== leaseToken) return false;
  const leaseMs = leaseExpiresAt.getTime() - now.getTime();
  const lastRenewedAt = ranOutAt.getTime() - leaseMs;
  heldUp.set(leaseToken, (heldUp.get(leaseToken) ?? 0) + now.getTime() - lastRenewedAt);
  await store.updateRun(id, { leaseExpiresAt });
  return true;
}

/** Runs, newest first: all that wait or are at work, and unless only those are asked for, the last ones that ended. */
export async function listRuns(queue: SignalQueueAdapter, { signalName, live }: { readonly signalName?: string; readonly live?: boolean }): Promise<Run[]> {
  const going = await queue.listAllRuns({ signalName, statuses: ["pending", "running"] });
  if (live) return going;
  // One that ended between the two answers is in both: the later word on it counts.
  const ended = await queue.listAllRuns({ signalName, statuses: ENDED, limit: MOST_ENDED });
  const known = new Set(ended.map(({ id }) => id));
  return [...going.filter(({ id }) => !known.has(id)), ...ended].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** Goes through every ended run that is kept, however many there are, for those that something is still owed for. */
export async function owedRuns(queue: SignalQueueAdapter, { events, runs }: OpenWork): Promise<OwedRuns> {
  const openEvents = new Set(events);
  const openRuns = new Set(runs);
  const unheard: Run[] = [];
  const background: Run[] = [];
  for (let offset = 0; ; offset += MOST_ENDED) {
    const page = await queue.listAllRuns({ statuses: ENDED, limit: MOST_ENDED, offset });
    for (const run of page) {
      const { request } = JSON.parse(run.input) as { readonly request?: { readonly source?: { readonly reconvene?: boolean } } };
      if (request?.source?.reconvene) background.push(run);
      if (run.status !== "completed") continue;
      const output = JSON.parse(run.output ?? "null") as { readonly consumedEventIds?: readonly string[] } | null;
      if (openRuns.has(run.id) || output?.consumedEventIds?.some((id) => openEvents.has(id))) unheard.push(run);
    }
    if (page.length < MOST_ENDED) return { unheard: unheard.reverse(), background: background.reverse() };
  }
}

/** Removes the ended runs of one agent, with the messages and results they hold. */
export async function forgetRunsOf(queue: SignalQueueAdapter, { signalName, agentId }: { readonly signalName?: string; readonly agentId: string }): Promise<void> {
  for (const run of await queue.listAllRuns({ signalName, statuses: ENDED })) {
    const { request } = JSON.parse(run.input) as { readonly request?: { readonly agentId?: string } };
    if (request?.agentId === agentId) await queue.removeRun(run.id);
  }
}

/** Lets go of runs that ended long ago. */
export function forgetOldRuns(queue: SignalQueueAdapter, now = Date.now()): Promise<number> {
  return queue.purgeRuns(new Date(now - KEPT_MS), ENDED);
}

/**
 * Settles what the process before this one left in the queue, before Station
 * looks at it. A run that was at work has failed, for nobody knows how far it
 * got, unless its agent may try more than once. The others wait: whoever
 * keeps the conversations in order says which of them go on.
 */
export async function takeOver(queue: SignalQueueAdapter, now = new Date()): Promise<LeftRuns> {
  const cutOff: Run[] = [];
  for (const run of await queue.getRunsRunning()) {
    if (run.attempts < run.maxAttempts) {
      await queue.updateRun(run.id, { ...RELEASED, status: "pending", startedAt: undefined, lastRunAt: now, error: CUT_OFF });
    } else {
      await queue.updateRun(run.id, { ...RELEASED, status: "failed", completedAt: now, error: CUT_OFF });
      cutOff.push(run);
    }
  }
  const waiting = await queue.listAllRuns({ statuses: ["pending"] });
  for (const { id } of waiting) await queue.updateRun(id, { nextRunAt: PARKED_UNTIL });
  return { waiting: waiting.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime()), cutOff };
}
