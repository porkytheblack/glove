/**
 * What `stop()` leaves behind. Everything a finished run has to record is
 * written by the time it returns, a run that finishes while the runtime stops
 * counts as finished, and a store that never answers can't keep the process
 * from stopping.
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Effect } from "effect";
import { defineApplication } from "../src/application.js";
import type { FoundryCoreCommand } from "../src/core-tools.js";
import type { FoundryEventRecord } from "../src/event-delivery.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";
import { FoundryRuntime, type FoundryRun } from "../src/runtime.js";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures");

async function eventually<T>(read: () => Promise<T | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}

const later = (ms: number) => new Promise((resolveWait) => setTimeout(resolveWait, ms));

/** Keeps acknowledged events only once `held` settles, like a store that answers late, or never. */
class LateStore extends MemoryFoundryDataAdapter {
  held: Promise<void> = Promise.resolve();
  acknowledging = false;

  override putEvent(record: FoundryEventRecord) {
    if (record.status !== "acknowledged") return super.putEvent(record);
    this.acknowledging = true;
    return Effect.promise(() => this.held).pipe(Effect.zipRight(super.putEvent(record)));
  }
}

async function start(data: MemoryFoundryDataAdapter): Promise<FoundryRuntime> {
  const runtime = await FoundryRuntime.discover({
    rootDir,
    agentsDir: resolve(rootDir, "gate-agents"),
    application: defineApplication({ name: "Stop test", data }),
    config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10, maxConcurrent: 4 } },
  });
  await runtime.start();
  return runtime;
}

/** What an agent's own tools ask of the runtime. */
function command(runtime: FoundryRuntime, value: FoundryCoreCommand): Promise<void> {
  return (runtime as unknown as { executeCoreCommand(command: FoundryCoreCommand, parentRunId: string): Promise<void> }).executeCoreCommand(value, "parent");
}

/** A runtime whose only run has finished, and now waits for the store to take its acknowledgement. */
async function acknowledging(data: LateStore): Promise<FoundryRuntime> {
  const runtime = await start(data);
  const agent = await runtime.createAgent("threader");
  const conversation = await runtime.createConversation(agent.id);
  await runtime.emitEvent({ agentId: agent.id, conversationId: conversation.id }, { id: "note", source: "test", content: "note" }, { whenIdle: "wake" });
  await eventually(async () => data.acknowledging, "the run to finish");
  return runtime;
}

const seen = (runtime: FoundryRuntime, type: string) => runtime.observability.list({ limit: 5_000 }).find((event) => event.type === type);

test("stop returns once the last write of a finished run is done", { timeout: 60_000 }, async () => {
  const data = new LateStore();
  let answer!: () => void;
  data.held = new Promise<void>((resolveHeld) => { answer = resolveHeld; });
  const runtime = await acknowledging(data);
  let stopped = false;
  const stopping = runtime.stop().then(() => { stopped = true; });
  await eventually(async () => seen(runtime, "runtime.stop.loops"), "the daemon to stop");
  await later(1_500);
  assert.equal(stopped, false, "a write is still in flight");
  answer();
  await stopping;
  const [record] = await Effect.runPromise(data.listEvents());
  assert.equal(record?.status, "acknowledged");
  assert.equal(seen(runtime, "runtime.stop.write-timeout"), undefined);
});

test("a store that never answers does not keep stop from returning", { timeout: 60_000 }, async () => {
  const data = new LateStore();
  data.held = new Promise<void>(() => {});
  const runtime = await acknowledging(data);
  assert.equal((runtime as unknown as { stopWriteTimeoutMs: number }).stopWriteTimeoutMs, 5_000);
  Object.assign(runtime, { stopWriteTimeoutMs: 200 });
  await runtime.stop();
  const timeout = seen(runtime, "runtime.stop.write-timeout")?.data as { timeoutMs: number; pending: number } | undefined;
  assert.equal(timeout?.timeoutMs, 200);
  assert.ok(timeout.pending >= 1, "it says that something was left unwritten");
  assert.ok(seen(runtime, "runtime.stopped"));
});

test("a run that finishes while the runtime stops is not started again", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-stop-"));
  const log = join(directory, "runs.log");
  process.env.FOUNDRY_TEST_DELEGATION_LOG = log;
  const answering = async () => (await readFile(log, "utf8").catch(() => ""))
    .split("\n").filter((line) => line && (JSON.parse(line) as { event: string }).event === "threader-lingering").length;
  const data = new MemoryFoundryDataAdapter();
  let runtime = await start(data);
  try {
    const agent = await runtime.createAgent("threader");
    // "linger" takes a moment for its answer: the runtime stops in the middle of it.
    const forEvent = await runtime.createConversation(agent.id);
    await runtime.emitEvent({ agentId: agent.id, conversationId: forEvent.id }, { id: "note", source: "test", content: "linger" }, { whenIdle: "wake" });
    const forSchedule = await runtime.createConversation(agent.id);
    await command(runtime, {
      id: "activation_stop", type: "schedule", definitionId: "threader", agentId: agent.id, conversationId: forSchedule.id,
      workspaceId: agent.workspaceId, message: "linger", timing: { kind: "at", at: new Date(Date.now() + 50).toISOString() },
    });
    await eventually(async () => await answering() === 2, "both runs to be at their answer");
    await runtime.stop();

    assert.deepEqual((await Effect.runPromise(data.listEvents())).map((record) => record.status), ["acknowledged"]);
    assert.deepEqual((await Effect.runPromise(data.listScheduleOccurrences())).map((occurrence) => occurrence.status), ["completed"]);

    runtime = await start(data);
    await later(1_000);
    assert.equal((await runtime.listRuns("threader")).length, 0, "nothing is delivered a second time");
    assert.equal(await answering(), 2);
  } finally {
    await runtime.stop();
    delete process.env.FOUNDRY_TEST_DELEGATION_LOG;
    await rm(directory, { recursive: true, force: true });
  }
});

test("a stop in the middle of a background run is quiet, and its result is in the shared inbox", { timeout: 60_000 }, async () => {
  const runtime = await start(new MemoryFoundryDataAdapter());
  const agent = await runtime.createAgent("threader");
  const conversation = await runtime.createConversation(agent.id);
  await command(runtime, {
    id: "background_stop", type: "background", definitionId: "threader", agentId: agent.id, conversationId: conversation.id,
    workspaceId: agent.workspaceId, message: "linger", reconvene: true,
  });
  await eventually(async () => seen(runtime, "run.started"), "the background run to start");
  assert.deepEqual(await runtime.listSharedInbox(agent.workspaceId), [], "nothing is said of a task before it ends");
  await runtime.stop();
  await later(300);
  assert.equal(seen(runtime, "core.command.failed"), undefined);
  const [item, ...others] = await runtime.listSharedInbox(agent.workspaceId);
  assert.equal(others.length, 0);
  assert.deepEqual([item?.topic, item?.status, item?.conversationId], ["background.reconvene", "resolved", conversation.id]);
  const { commandId, run } = item!.payload as { commandId: string; run: FoundryRun };
  assert.deepEqual([commandId, run.status, (run.output as { value: unknown }).value], ["background_stop", "completed", "lingered"]);
});
