import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SqliteAdapter } from "station-adapter-sqlite";
import { MemoryAdapter, isSerializableAdapter, type Run, type SignalQueueAdapter } from "station-signal";
import { LiveQueue } from "../src/live-queue.js";
import { CUT_OFF, PARKED_UNTIL, forgetOldRuns, forgetRunsOf, listRuns, openRunQueue, owedRuns, takeOver } from "../src/run-queue.js";

const LEASE_MS = 15_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (ms: number) => new Date(Date.UTC(2026, 0, 1) + ms);
const run = (id: string, about: Partial<Run> = {}): Run => ({
  id, signalName: "assistant", kind: "trigger", input: "{}", status: "pending", attempts: 0, maxAttempts: 1, timeout: HOUR, createdAt: at(0), ...about,
});
const working = (id: string, about: Partial<Run> = {}): Run =>
  run(id, { status: "running", attempts: 1, startedAt: at(0), leaseToken: "token", leaseExpiresAt: at(LEASE_MS), ...about });

/** The same for a queue of Station's in memory, Foundry's own, and one on disk. */
function onEach(name: string, work: (queue: SignalQueueAdapter) => Promise<void>): void {
  const stores = { memory: () => new MemoryAdapter(), own: () => new LiveQueue(), sqlite: (directory: string) => new SqliteAdapter({ dbPath: join(directory, "runs.sqlite") }) };
  for (const [kind, open] of Object.entries(stores)) {
    test(`${name} (${kind})`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "glove-foundry-queue-"));
      const queue = await openRunQueue(() => open(directory));
      try {
        await work(queue);
      } finally {
        await queue.close?.();
        await rm(directory, { recursive: true, force: true });
      }
    });
  }
}

onEach("a run whose computer slept past its lease goes on, and its time limit doesn't count the hours asleep", async (queue) => {
  await queue.addRun(working("run"));
  const renew = (ms: number) => queue.renewRunLease!("run", "token", at(ms + LEASE_MS), at(ms));
  assert.equal(await renew(1_000), true);

  // The runner's first tick after eight hours: what ran out is looked for first, then leases are renewed.
  const awake = 1_000 + 8 * HOUR;
  assert.equal(await queue.requeueExpiredRuns!(at(awake)), 0);
  assert.equal(await renew(awake), true);

  const now = (await queue.getRun("run"))!;
  assert.equal(now.status, "running");
  assert.equal((await queue.getRunsRunning())[0]!.timeout, 9 * HOUR);
  assert.equal(now.timeout, HOUR, "another attempt has the time it is allowed, and no more");
  assert.deepEqual(now.startedAt, at(0));
  assert.deepEqual(now.leaseExpiresAt, at(awake + LEASE_MS));
});

onEach("a run that is renewed in time keeps its limit, and one that isn't this runner's isn't renewed", async (queue) => {
  await queue.addRun(working("run"));
  const renew = (ms: number, token = "token") => queue.renewRunLease!("run", token, at(ms + LEASE_MS), at(ms));
  for (const ms of [100, 5_000, 19_000]) assert.equal(await renew(ms), true);
  assert.equal((await queue.getRun("run"))!.timeout, HOUR);
  assert.equal(await renew(20_000, "another"), false);
  await queue.updateRun("run", { status: "completed" });
  assert.equal(await renew(21_000), false);
});

onEach("a process that goes on with another's queue fails what was at work and keeps the rest waiting", async (queue) => {
  await queue.addRun(run("second", { createdAt: at(2_000) }));
  await queue.addRun(run("first", { createdAt: at(1_000), nextRunAt: PARKED_UNTIL }));
  await queue.addRun(working("at-work"));
  await queue.addRun(working("tries-again", { maxAttempts: 2 }));
  await queue.addRun(run("ended", { status: "completed", completedAt: at(500) }));

  const left = await takeOver(queue, at(HOUR));
  assert.deepEqual(left.waiting.map(({ id }) => id), ["tries-again", "first", "second"]);
  assert.deepEqual(left.cutOff.map(({ id }) => id), ["at-work"]);
  assert.deepEqual(await queue.getRunsDue(), [], "none begins until it is released");

  const cut = (await queue.getRun("at-work"))!;
  assert.deepEqual([cut.status, cut.error, cut.completedAt], ["failed", CUT_OFF, at(HOUR)]);
  const again = (await queue.getRun("tries-again"))!;
  assert.deepEqual([again.status, again.attempts, again.leaseToken ?? null, again.startedAt ?? null], ["pending", 1, null, null]);
  assert.equal((await queue.getRun("ended"))!.status, "completed");
});

onEach("a list has every run that isn't over and the newest that are, and those from long ago are let go of", async (queue) => {
  await queue.addRun(run("waiting"));
  await queue.addRun(working("at-work", { signalName: "other", createdAt: at(DAY) }));
  await queue.addRun(run("old", { status: "failed", createdAt: at(2 * DAY), completedAt: at(2 * DAY) }));
  await queue.addRun(run("new", { status: "completed", createdAt: at(40 * DAY), completedAt: at(40 * DAY) }));
  const ids = async (which: Parameters<typeof listRuns>[1] = {}) => (await listRuns(queue, which)).map(({ id }) => id);
  assert.deepEqual(await ids(), ["new", "old", "at-work", "waiting"]);
  assert.deepEqual(await ids({ live: true }), ["at-work", "waiting"]);
  assert.deepEqual(await ids({ signalName: "other" }), ["at-work"]);

  assert.equal(await forgetOldRuns(queue, at(41 * DAY).getTime()), 1);
  assert.deepEqual(await ids(), ["new", "at-work", "waiting"]);
});

test("the result of a run is written although the store fails for a moment", async () => {
  const store = new SqliteAdapter({ dbPath: ":memory:" });
  const { updateRun } = store;
  let busy = 2;
  store.updateRun = async (id, patch) => {
    if (busy-- > 0) throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY" });
    return updateRun.call(store, id, patch);
  };
  const queue = await openRunQueue(() => store);
  await queue.addRun(run("done", { status: "running" }));
  await queue.updateRun("done", { status: "completed", completedAt: at(1) });
  assert.equal((await queue.getRun("done"))?.status, "completed");
  busy = Infinity;
  await assert.rejects(queue.updateRun("done", { error: "no" }), /locked/, "it doesn't try for ever");
  await queue.close?.();
});

test("the processes of runs aren't told of the queue", async () => {
  const store = new SqliteAdapter({ dbPath: ":memory:" });
  assert.equal(isSerializableAdapter(store), true);
  const queue = await openRunQueue(() => store);
  assert.equal(isSerializableAdapter(queue), false);
  await queue.close?.();
});

onEach("an agent's ended runs can be removed, and nobody else's", async (queue) => {
  const of = (agentId: string) => ({ input: JSON.stringify({ request: { agentId, message: "a secret plan" } }) });
  await queue.addRun(run("ann-1", { ...of("ann"), status: "completed", completedAt: at(1) }));
  await queue.addRun(run("ann-2", { ...of("ann"), status: "failed", completedAt: at(2) }));
  await queue.addRun(run("ann-3", of("ann")));
  await queue.addRun(run("bob-1", { ...of("bob"), status: "completed", completedAt: at(3) }));
  await queue.addRun(run("old", { status: "completed", completedAt: at(4) }));
  await forgetRunsOf(queue, { signalName: "assistant", agentId: "ann" });
  assert.deepEqual((await listRuns(queue, {})).map(({ id }) => id).sort(), ["ann-3", "bob-1", "old"]);
});

onEach("what is still owed for is found among all the runs that are kept, however many ended since", async (queue) => {
  const asked = (source: object) => ({ input: JSON.stringify({ request: { source } }) });
  const handled = (...consumedEventIds: string[]) => ({ output: JSON.stringify({ status: "completed", consumedEventIds }) });
  await queue.addRun(run("task", { ...asked({ kind: "background", reconvene: true }), status: "failed", completedAt: at(1) }));
  await queue.addRun(run("news", { ...handled("closed", "open"), status: "completed", completedAt: at(1), createdAt: at(1) }));
  await queue.addRun(run("woken", { status: "completed", completedAt: at(1), createdAt: at(2) }));
  await queue.addRun(run("known", { ...asked({ kind: "background" }), ...handled("closed"), status: "completed", completedAt: at(1), createdAt: at(3) }));
  await queue.addRun(run("cut off", { status: "failed", completedAt: at(1), createdAt: at(4) }));
  for (let index = 0; index < 1_100; index++) await queue.addRun(run(`later-${index}`, { status: "completed", completedAt: at(10), createdAt: at(10 + index) }));
  const { unheard, background } = await owedRuns(queue, { events: ["open"], runs: ["woken", "cut off"] });
  assert.deepEqual([unheard, background].map((runs) => runs.map(({ id }) => id)), [["news", "woken"], ["task"]]);
});
