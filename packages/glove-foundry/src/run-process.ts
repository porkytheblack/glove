/**
 * How a run ends when an error in it is caught by nobody, or it calls
 * `process.exit()`. One that shares its thread is told by its host (see
 * run-host.ts). One with a process to itself goes with that process, so it
 * has to say why before it does.
 */
import { syncBuiltinESMExports } from "node:module";
import { getRunContext } from "station-signal";
import { FOUNDRY_EVENT_PREFIX } from "./definition.js";
import { detailOf, isStopping, messageOf } from "./uncaught.js";

/** What a run says of an error in it that nobody caught. */
export const FOUNDRY_RUN_UNCAUGHT_EVENT = "foundry.run.uncaught";
export interface RunUncaught {
  readonly error: string;
  /** With the stack. */
  readonly detail: string;
}

export const uncaughtInRun = (cause: unknown): string => `Uncaught error: ${messageOf(cause)}`;
export const exitOfRun = (code: unknown): string => `The run called process.exit(${code}).`;

/** The line of a run's output that is an event of it. */
export function eventLine(type: string, data: unknown): string {
  return `${FOUNDRY_EVENT_PREFIX}${JSON.stringify({ type, data, timestamp: new Date().toISOString() })}\n`;
}

export function uncaughtLine(cause: unknown): string {
  return eventLine(FOUNDRY_RUN_UNCAUGHT_EVENT, { error: messageOf(cause), detail: detailOf(cause) } satisfies RunUncaught);
}

/** How long code that is told to stop has for it. */
const STOP_GRACE_MS = 5_000;

let fail: ((error: string) => void) | undefined;
let stopping: AbortSignal | undefined;

/**
 * From now on this process says why it ends, if it is one run's. Everything
 * here is written by the time it returns, as the process is gone right after.
 * It changes nothing about whether it ends, which is up to whoever else
 * listens for uncaught errors.
 */
export function answerForRun(): void {
  const run = getRunContext();
  const { send, exit } = process;
  if (!run || !send) return;
  fail = (error) => {
    // A run has one result.
    fail = undefined;
    send.call(process, { type: "run:failed", runId: run.runId, signalName: run.signalName, timestamp: new Date().toISOString(), data: { error } }, () => {});
  };
  let last: { readonly cause: unknown } | undefined;
  const crashed = (cause: unknown): void => {
    if (!fail) return;
    if (!stopping || !isStopping(cause, stopping)) process.stdout.write(uncaughtLine(cause));
    fail(uncaughtInRun(cause));
  };
  process.on("uncaughtExceptionMonitor", (cause) => {
    last = { cause };
    if (process.listenerCount("uncaughtException") === 0 && !process.hasUncaughtExceptionCaptureCallback()) crashed(cause);
  });
  process.exit = ((code?: number | string | null) => {
    const how = code ?? process.exitCode ?? 0;
    // A listener for uncaught errors, such as an error tracker's, often ends the process itself.
    if (last && Number(how) !== 0) crashed(last.cause);
    fail?.(exitOfRun(how));
    return exit.call(process, code);
  }) as typeof process.exit;
  syncBuiltinESMExports();
  // Whoever started it is gone, and with it everyone who would hear how the
  // run ends. The next Foundry takes it for one that was cut off.
  process.once("disconnect", () => {
    if (!stopping) return exit.call(process, 1);
    if (!stopping.aborted) process.emit("SIGTERM", "SIGTERM");
    setTimeout(() => exit.call(process, 1), STOP_GRACE_MS).unref();
  });
  // Listening for it is no reason to stay.
  process.channel?.unref();
}

/** What the run throws because this told it to stop is no error. */
export function runStopsOn(signal: AbortSignal): void {
  stopping = signal;
}

/** The run has its result. What its process does until it is gone changes nothing. */
export function runIsOver(): void {
  fail = undefined;
}
