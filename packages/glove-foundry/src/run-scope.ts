import { AsyncLocalStorage } from "node:async_hooks";

/**
 * What a run finds in its own process when it has one. Runs that share a
 * process find it here, each its own.
 */
export interface RunScope {
  /** What Foundry and Station put in the environment of its process. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Aborted when the run is to stop, as SIGTERM tells a process. */
  readonly signal: AbortSignal;
  /** When it started, in epoch ms. */
  readonly startedAt: number;
  /** The project, where its process would run. */
  readonly directory: string;
  /** The application, when the run shares the runtime's own thread and so needn't load it. */
  readonly application?: unknown;
  /** Its standard output and standard error. */
  write(level: "stdout" | "stderr", text: string): void;
  /** Something in the run threw where nobody could catch it. A process would end; only this run does. */
  crash(cause: unknown): void;
  /** `process.exit()` in the run ends the run alone. */
  exit(code: number): void;
}

const scopes = new AsyncLocalStorage<RunScope | undefined>();

/** The scope of the run this code belongs to, or undefined when the run has the process to itself. */
export function runScope(): RunScope | undefined {
  return scopes.getStore();
}

export function inRunScope<T>(scope: RunScope, work: () => T): T {
  return scopes.run(scope, work);
}

/** Work that is nobody's in particular, although a run set it off. */
export function outsideOfRuns<T>(work: () => T): T {
  return scopes.run(undefined, work);
}

/** Where the run this code belongs to finds what Foundry and Station tell it. */
export function runEnv(): Readonly<Record<string, string | undefined>> {
  return scopes.getStore()?.env ?? process.env;
}

/** Hear that the run is to stop. Returns what takes the listener off. */
export function onRunStop(listener: () => void): () => void {
  const signal = scopes.getStore()?.signal;
  if (!signal) {
    process.once("SIGTERM", listener);
    return () => { process.removeListener("SIGTERM", listener); };
  }
  if (signal.aborted) listener();
  else signal.addEventListener("abort", listener, { once: true });
  return () => { signal.removeEventListener("abort", listener); };
}
