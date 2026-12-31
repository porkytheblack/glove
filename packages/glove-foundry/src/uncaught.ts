/**
 * Errors that nobody catches: thrown in a timer, in a promise that nobody
 * awaits, by a connection whose "error" event nobody listens for. Node ends
 * the process for one of them. A run's own fail that run (see run-host.ts).
 * Here is what becomes of the others in the processes that outlive a run.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { inspect } from "node:util";
import { outsideOfRuns } from "./run-scope.js";

/** An uncaught error as it is told, in this process or from another one. */
export interface UncaughtError {
  /** Whose code it came from: the server's own process, the daemon, a thread that runs share, or what a run or a connection left behind. */
  readonly where: "server" | "daemon" | "thread" | "run" | "connection";
  /** The run or the connection. */
  readonly id?: string;
  /** The agent whose run it was, by the name its runs are queued under. */
  readonly agent?: string;
  readonly error: string;
  /** With the stack. */
  readonly detail: string;
  /** How often it happened since it was last told. */
  readonly times: number;
}

type Hear = (cause: unknown) => void;

const owners = new AsyncLocalStorage<Hear | undefined>();
const keepers = new Set<Hear>();

/** `failed` hears the uncaught errors of this work, while the process survives them (see `surviveUncaught`). */
export function answeringFor<T>(failed: Hear, work: () => T): T {
  return outsideOfRuns(() => owners.run(failed, work));
}

/** Work that belongs to no run and no connection, although one of them set it off. */
export function onItsOwn<T>(work: () => T): T {
  return outsideOfRuns(() => owners.run(undefined, work));
}

/**
 * Let this process go on after an uncaught error. `hear` gets those that
 * nobody answers for. Returns what ends it.
 *
 * It listens as anybody can, so the application's own listeners hear of the
 * errors too, and what they do about one still happens. Node's other way, a
 * capture callback, would keep libraries that use `domain` from loading.
 */
export function surviveUncaught(hear: Hear): () => void {
  if (keepers.size === 0) process.on("uncaughtException", uncaught);
  keepers.add(hear);
  return () => {
    keepers.delete(hear);
    if (keepers.size === 0) process.off("uncaughtException", uncaught);
  };
}

function uncaught(cause: unknown): void {
  const owner = owners.getStore();
  onItsOwn(() => { for (const hear of owner ? [owner] : keepers) hear(cause); });
}

const AGAIN_MS = 60_000;
const DIFFERENT = 100;
/** The most that is kept and told of one error. */
const ERROR_LENGTH = 2_000;
const DETAIL_LENGTH = 20_000;

/**
 * Tells of something once, and when it comes again within a minute, once more
 * when the minute is over, with how often. What comes back every few
 * milliseconds must not bury everything else.
 */
export function seldom<T>(tell: (what: T, times: number) => void): (key: string, what: () => T) => void {
  const told = new Map<string, { at: number; since: number; readonly what: T; timer?: ReturnType<typeof setTimeout> }>();
  return (given, what) => {
    const now = Date.now();
    if (told.size >= DIFFERENT) for (const [key, { at, since }] of told) if (!since && now - at >= AGAIN_MS) told.delete(key);
    const key = told.has(given) || told.size < DIFFERENT ? given : "any other";
    const last = told.get(key);
    if (last && now - last.at < AGAIN_MS) {
      last.since++;
      last.timer ??= setTimeout(() => {
        const { since } = last;
        Object.assign(last, { at: Date.now(), since: 0, timer: undefined });
        tell(last.what, since);
      }, AGAIN_MS - (now - last.at)).unref();
      return;
    }
    clearTimeout(last?.timer);
    const next = { at: now, since: 0, what: what() };
    told.set(key, next);
    tell(next.what, 1 + (last?.since ?? 0));
  };
}

/** Tells of uncaught errors, of the same one seldom. */
export function sparingly(tell: (error: UncaughtError) => void): (cause: unknown, where: UncaughtError["where"], id?: string, agent?: string) => void {
  const again = seldom<Omit<UncaughtError, "times">>((error, times) => tell({ ...error, times }));
  return (cause, where, id, agent) => {
    const error = messageOf(cause).slice(0, ERROR_LENGTH);
    // Every run has an id of its own, and what its agent leaves behind is the same each time.
    again(`${where} ${(where === "run" ? agent : id) ?? ""} ${error}`, () => (
      { where, ...(id ? { id } : {}), ...(agent ? { agent } : {}), error, detail: detailOf(cause).slice(0, DETAIL_LENGTH) }));
  };
}

/** Whether code only says that it stopped, as it was told to. */
export function isStopping(cause: unknown, signal: AbortSignal): boolean {
  try { return signal.aborted && (cause === signal.reason || (cause instanceof Error && cause.name === "AbortError")); } catch { return false; }
}

// What is thrown can be anything, such as an object that can't be made a
// string. What is done about it must not throw in turn.
export function messageOf(cause: unknown): string {
  try { return String(cause instanceof Error ? cause.message : cause); } catch { return "An error that can't be printed"; }
}

export function detailOf(cause: unknown): string {
  try { return inspect(cause); } catch { return messageOf(cause); }
}
