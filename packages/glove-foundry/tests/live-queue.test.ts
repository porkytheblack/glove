import assert from "node:assert/strict";
import { test } from "node:test";
import type { Run } from "station-signal";
import { FOUNDRY_EXECUTION_MARKER } from "../src/definition.js";
import { requestOnly, LiveQueue } from "../src/live-queue.js";
import { RunWaits } from "../src/run-waits.js";

const envelope = (message: string) => JSON.stringify({ [FOUNDRY_EXECUTION_MARKER]: true, request: { agentId: "ann", conversationId: "chat", message }, agent: { id: "ann" }, events: [1, 2, 3] });
const pending = (id: string, more: Partial<Run> = {}): Run => ({ id, signalName: "foundry_ann", kind: "trigger", input: envelope(id), status: "pending", attempts: 0, maxAttempts: 1, timeout: 1_000, createdAt: new Date(), ...more });

test("the queue hands out what is due, the oldest first, and knows what is going on", async () => {
  const queue = new LiveQueue();
  for (const id of ["a", "b", "c"]) await queue.addRun(pending(id));
  await queue.addRun(pending("later", { nextRunAt: new Date(Date.now() + 60_000) }));
  assert.deepEqual((await queue.getRunsDue()).map(({ id }) => id), ["a", "b", "c"]);
  assert.deepEqual((await queue.getRunsDue(2)).map(({ id }) => id), ["a", "b"]);

  await queue.updateRun("a", { status: "running" });
  assert.deepEqual((await queue.getRunsDue()).map(({ id }) => id), ["b", "c"]);
  assert.deepEqual((await queue.getRunsRunning()).map(({ id }) => id), ["a"]);
  await queue.updateRun("later", { nextRunAt: undefined });
  assert.deepEqual((await queue.getRunsDue()).map(({ id }) => id), ["b", "c", "later"]);

  // A run that failed and is to be tried again is due again.
  await queue.updateRun("a", { status: "pending", attempts: 1 });
  assert.ok((await queue.getRunsDue()).some(({ id }) => id === "a"));
});

test("a run that is over is kept with all it started from", async () => {
  const queue = new LiveQueue();
  for (const id of ["done", "gone"]) await queue.addRun(pending(id));
  await queue.updateRun("done", { status: "running" });
  await queue.updateRun("done", { status: "completed", output: '"yes"' });
  assert.equal(await queue.cancelRun("gone", new Date()), true);
  assert.deepEqual([await queue.getRunsDue(), await queue.getRunsRunning()], [[], []]);
  const done = await queue.getRun("done");
  assert.equal(done?.output, '"yes"');
  assert.equal(done?.input, envelope("done"), "Station runs it again from what it finds here");
  assert.equal((await queue.listAllRuns()).length, 2);
});

test("a run that is over is due again when somebody tries it again, in its old place", async () => {
  const queue = new LiveQueue();
  for (const [index, id] of ["old", "young"].entries()) await queue.addRun(pending(id, { createdAt: new Date(1_000 + index) }));
  await queue.updateRun("old", { status: "running" });
  await queue.updateRun("old", { status: "failed", completedAt: new Date() });
  assert.deepEqual((await queue.getRunsDue()).map(({ id }) => id), ["young"]);

  // As POST /runs/:id/retry of Station does it.
  await queue.updateRun("old", { status: "pending", attempts: 0, completedAt: undefined });
  assert.deepEqual((await queue.getRunsDue()).map(({ id }) => id), ["old", "young"]);
  await queue.removeRun("old");
  assert.deepEqual((await queue.getRunsDue()).map(({ id }) => id), ["young"]);
});

test("what a run is spoken of with is what it was asked", () => {
  assert.deepEqual(JSON.parse(requestOnly(envelope("hi"))), { [FOUNDRY_EXECUTION_MARKER]: true, request: { agentId: "ann", conversationId: "chat", message: "hi" } });
});

test("input that isn't an envelope stays as it is", () => {
  for (const input of ["", "not json", "null", '{"message":"hi"}']) assert.equal(requestOnly(input), input);
});

test("whoever waits for a run hears at once that it is over", async () => {
  const waits = new RunWaits();
  let run: Run | null = pending("a");
  const from = Date.now();
  const waiting = waits.wait("a", async () => run);
  setTimeout(() => { run = pending("a", { status: "completed" }); waits.over("a"); }, 30);
  assert.equal((await waiting)?.status, "completed");
  assert.ok(Date.now() - from < 500, "it didn't wait to look again");

  // Nobody told it, and it still finds out.
  run = pending("b");
  setTimeout(() => { run = pending("b", { status: "failed" }); }, 30);
  assert.equal((await waits.wait("b", async () => run))?.status, "failed");
  run = pending("c");
  assert.equal((await waits.wait("c", async () => run, { timeoutMs: 50 }))?.status, "pending", "as it is when the time is up");
  run = null;
  assert.equal(await waits.wait("d", async () => run), null);
});
