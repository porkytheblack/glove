/**
 * How long a run may still wait in its own process.
 *
 * Station spawns a process for every run and kills it `STATION_SIGNAL_TIMEOUT`
 * ms after the run started. A run that waits for a person or another agent
 * (an approval, a worker's question, a blocking mesh send) waits only until
 * shortly before then, so it suspends and resumes on the answer instead of
 * being killed in the middle of the wait.
 */

/** Time left at the end of a wait for the run to suspend: the turn's end, store writes, the process exit. */
const SUSPEND_MARGIN_MS = 30_000;

/**
 * @internal When this run's waits must end, in epoch ms: its process start plus
 * Station's timeout, less a margin. Undefined when the run has no time limit,
 * as when it runs outside Station.
 */
export function runWaitDeadline(
  env: Readonly<Record<string, string | undefined>> = process.env,
  startedAt: number = performance.timeOrigin,
): number | undefined {
  const timeout = Number(env.STATION_SIGNAL_TIMEOUT);
  if (!Number.isFinite(timeout) || timeout <= 0) return undefined;
  return startedAt + timeout - Math.min(SUSPEND_MARGIN_MS, timeout / 10);
}

/** @internal `waitMs`, cut short so the wait ends by `deadline`; 0 when the time is already up. */
export function waitWithin(waitMs: number, deadline: number | undefined, now: number = Date.now()): number {
  if (deadline === undefined) return waitMs;
  return Math.max(0, Math.min(waitMs, deadline - now));
}
