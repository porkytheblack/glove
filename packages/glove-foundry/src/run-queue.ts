import { MemoryAdapter, type Run, type RunStatus, type SignalQueueAdapter } from "station-signal";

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

/** Far enough out that Station never finds a run due on its own: it waits until Foundry says when. */
export const PARKED_UNTIL = new Date("9999-12-31T00:00:00.000Z");
/** Why a run failed that was at work when its process went away. */
export const CUT_OFF = "Foundry stopped while this run was at work.";
/** How long a run is kept once it has ended. A queue in memory also lets go of the oldest when there are many. */
const KEPT_MS = 30 * 24 * 3_600_000;
/** How many ended runs a list holds at most, the newest. */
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
  const own = {
    requeueExpiredRuns: async () => 0,
    renewRunLease: store.renewRunLease && ((id: string, leaseToken: string, leaseExpiresAt: Date, now?: Date) => renew(store, id, leaseToken, leaseExpiresAt, now)),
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

/** Renews a lease also when it had run out, and gives the run back the time it was held up, which its time limit would count as time it worked. */
async function renew(store: SignalQueueAdapter, id: string, leaseToken: string, leaseExpiresAt: Date, now = new Date()): Promise<boolean> {
  const run = await store.getRun(id);
  const ranOutAt = run?.leaseExpiresAt;
  if (!run || !ranOutAt || ranOutAt > now) return store.renewRunLease!(id, leaseToken, leaseExpiresAt, now);
  if (run.status !== "running" || run.leaseToken !== leaseToken) return false;
  const leaseMs = leaseExpiresAt.getTime() - now.getTime();
  const lastRenewedAt = ranOutAt.getTime() - leaseMs;
  await store.updateRun(id, { leaseExpiresAt, timeout: run.timeout + now.getTime() - lastRenewedAt });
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
