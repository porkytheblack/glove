/**
 * The application of the crashing controller. It has a file of its own since
 * the process that works a queue on disk opens it from there.
 */
import { SqliteAdapter } from "station-adapter-sqlite";
import { Effect } from "effect";
import { defineApplication } from "../../../src/application.js";
import { FileFoundryDataAdapter } from "../../../src/file-data.js";
import type { FoundryActivationRecord } from "../../../src/primitives.js";
import type { FoundryScheduleOccurrence } from "../../../src/schedule-occurrences.js";

const crashAt = process.env.FOUNDRY_SCHEDULE_CRASH_AT ?? "";
const jsonb = process.env.FOUNDRY_SCHEDULE_JSONB === "1";

/** Reorder object keys the way PostgreSQL jsonb stores them. */
function jsonbOrder<T>(value: T): T {
  if (!jsonb) return value;
  const order = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(order);
    if (item && typeof item === "object") {
      const record = item as Record<string, unknown>;
      const keys = Object.keys(record).sort((left, right) =>
        left.length - right.length || Buffer.compare(Buffer.from(left), Buffer.from(right)));
      return Object.fromEntries(keys.map((key) => [key, order(record[key])]));
    }
    return item;
  };
  return order(value) as T;
}

function crash(checkpoint: string): never {
  process.stdout.write(`${JSON.stringify({ crashed: checkpoint })}\n`);
  process.kill(-process.pid, "SIGKILL");
  // SIGKILL to the group includes this process; never continue past it.
  for (;;) { /* unreachable */ }
}

class CrashingAdapter extends FileFoundryDataAdapter {
  private claimed = false;
  override getActivation(id: string) { return Effect.map(super.getActivation(id), jsonbOrder); }
  override listActivations(workspaceId?: string) { return Effect.map(super.listActivations(workspaceId), jsonbOrder); }
  override getScheduleOccurrence(id: string) { return Effect.map(super.getScheduleOccurrence(id), jsonbOrder); }
  override listScheduleOccurrences(filter?: Parameters<FileFoundryDataAdapter["listScheduleOccurrences"]>[0]) {
    return Effect.map(super.listScheduleOccurrences(filter), jsonbOrder);
  }
  override claimScheduleOccurrence(occurrence: FoundryScheduleOccurrence) {
    return Effect.flatMap(Effect.sync(() => { if (crashAt === "before-claim") crash(crashAt); }), () =>
      Effect.tap(super.claimScheduleOccurrence(occurrence), (fresh) => Effect.sync(() => {
        if (!fresh) return;
        this.claimed = true;
        if (crashAt === "after-claim") crash(crashAt);
      })));
  }
  override putActivation(activation: FoundryActivationRecord) {
    return Effect.tap(super.putActivation(activation), () => Effect.sync(() => {
      // The first activation write after a fresh claim moves the cursor past it.
      if (this.claimed && crashAt === "after-advance") crash(crashAt);
    }));
  }
  override putScheduleOccurrence(occurrence: FoundryScheduleOccurrence) {
    const before = (crashAt === "before-receipt" && occurrence.status === "accepted")
      || (crashAt === "before-ack" && occurrence.status === "completed");
    const after = (crashAt === "after-receipt" && occurrence.status === "accepted")
      || (crashAt === "after-ack" && occurrence.status === "completed");
    return Effect.flatMap(Effect.sync(() => { if (before) crash(crashAt); }), () =>
      Effect.tap(super.putScheduleOccurrence(occurrence), () => Effect.sync(() => { if (after) crash(crashAt); })));
  }
}

const queue = process.env.FOUNDRY_SCHEDULE_QUEUE;

export default defineApplication({
  name: "Schedule recovery",
  data: new CrashingAdapter({ file: process.env.FOUNDRY_SCHEDULE_DATA! }),
  ...(queue ? { runQueue: () => new SqliteAdapter({ dbPath: queue }) } : {}),
});
