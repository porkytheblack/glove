import { MemoryAdapter, type Run, type RunPatch, type RunStatus } from "station-signal";
import { FOUNDRY_EXECUTION_MARKER } from "./definition.js";

export function isOver(status: RunStatus): boolean {
  return status === "completed" || status === "failed" || status === "cancelled";
}

/**
 * What a run was asked, without the rest of the envelope it started from. The
 * agent, its conversation, activations and delegations in there are copies of
 * what is stored elsewhere, and only the run itself reads them.
 */
export function requestOnly(input: string, pick: (request: Record<string, unknown>) => unknown = (request) => request): string {
  try {
    const envelope = JSON.parse(input) as Record<string, unknown> | null;
    if (envelope?.[FOUNDRY_EXECUTION_MARKER] !== true || !envelope.request) return input;
    return JSON.stringify({ [FOUNDRY_EXECUTION_MARKER]: true, request: pick(envelope.request as Record<string, unknown>) });
  } catch {
    return input;
  }
}

/**
 * Station's memory queue for a process that lives long. The runner looks for
 * work many times a second, and Station's own queue goes through every run it
 * remembers each time, up to 10,000. This one only goes through those that
 * aren't over.
 */
export class LiveQueue extends MemoryAdapter {
  /** Pending and running runs, the oldest first. */
  private live = new Map<string, Run>();

  override async addRun(run: Run): Promise<void> {
    await super.addRun(run);
    const kept = await super.getRun(run.id);
    if (kept && !isOver(kept.status)) this.live.set(run.id, kept);
  }

  override async getRunsDue(limit?: number): Promise<Run[]> {
    const now = new Date();
    const due: Run[] = [];
    for (const run of this.live.values()) {
      if (limit !== undefined && limit >= 0 && due.length >= limit) break;
      if (run.status === "pending" && (!run.nextRunAt || run.nextRunAt <= now)) due.push(run);
    }
    return due;
  }

  override async getRunsRunning(): Promise<Run[]> {
    return [...this.live.values()].filter((run) => run.status === "running");
  }

  override async updateRun(id: string, patch: RunPatch): Promise<void> {
    await super.updateRun(id, patch);
    const run = await super.getRun(id);
    if (!run || isOver(run.status)) this.live.delete(id);
    // Somebody tries a run again that was over. It is as old as it was.
    else if (!this.live.has(id)) this.live = new Map([...this.live, [id, run] as const].sort(([, a], [, b]) => a.createdAt.getTime() - b.createdAt.getTime()));
  }

  override async cancelRun(id: string, completedAt: Date): Promise<boolean> {
    const cancelled = await super.cancelRun(id, completedAt);
    if (cancelled) this.live.delete(id);
    return cancelled;
  }

  override async removeRun(id: string): Promise<void> {
    this.live.delete(id);
    await super.removeRun(id);
  }
}
