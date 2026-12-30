import type { Run } from "station-signal";
import { isOver } from "./live-queue.js";

/** How long a wait goes on trust before it looks for itself, in case nobody was told. */
const LOOK_AGAIN_MS = 1_000;

/** Tells whoever waits for a run that it is over, so that they needn't keep asking. */
export class RunWaits {
  private readonly waiting = new Map<string, Set<() => void>>();

  over(runId: string): void {
    for (const wake of this.waiting.get(runId) ?? []) wake();
  }

  /** The run once it is over, or as it is when the time is up. Null when there is none. */
  async wait(runId: string, get: () => Promise<Run | null>, { timeoutMs = 60_000 }: { readonly timeoutMs?: number } = {}): Promise<Run | null> {
    const deadline = Date.now() + timeoutMs;
    let wake = (): void => {};
    const woken = (): void => wake();
    const waiters = this.waiting.get(runId) ?? new Set();
    this.waiting.set(runId, waiters.add(woken));
    try {
      for (;;) {
        // Listening starts before looking, so nothing falls between the two.
        const told = new Promise<void>((resolve) => { wake = resolve; });
        const run = await get();
        const left = deadline - Date.now();
        if (!run || isOver(run.status) || left <= 0) return run;
        let timer: ReturnType<typeof setTimeout> | undefined;
        await Promise.race([told, new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.min(left, LOOK_AGAIN_MS)); })]);
        clearTimeout(timer);
      }
    } finally {
      waiters.delete(woken);
      if (waiters.size === 0) this.waiting.delete(runId);
    }
  }
}
