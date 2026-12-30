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

/**
 * Tells of an error once, and of the same one again after a minute at the
 * soonest, with how often it came meanwhile. One that comes back every few
 * milliseconds must not bury everything else.
 */
export function sparingly(tell: (error: UncaughtError) => void): (cause: unknown, where: UncaughtError["where"], id?: string) => void {
  const told = new Map<string, { at: number; since: number }>();
  return (cause, where, id) => {
    const error = messageOf(cause);
    const now = Date.now();
    if (told.size >= DIFFERENT) for (const [key, { at }] of told) if (now - at >= AGAIN_MS) told.delete(key);
    const same = `${where} ${error}`;
    const key = told.has(same) || told.size < DIFFERENT ? same : "any other";
    const last = told.get(key);
    if (last && now - last.at < AGAIN_MS) { last.since++; return; }
    told.set(key, { at: now, since: 0 });
    tell({ where, ...(id ? { id } : {}), error, detail: detailOf(cause), times: 1 + (last?.since ?? 0) });
  };
}

/** Whether code only says that it stopped, as it was told to. */
export function isStopping(cause: unknown, signal: AbortSignal): boolean {
  return signal.aborted && (cause === signal.reason || (cause instanceof Error && cause.name === "AbortError"));
}

// What is thrown can be anything, and telling of it must not throw in turn.
function messageOf(cause: unknown): string {
  try { return cause instanceof Error ? cause.message : String(cause); } catch { return "An error that can't be printed"; }
}

function detailOf(cause: unknown): string {
  try { return inspect(cause); } catch { return messageOf(cause); }
}
