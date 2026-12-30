import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { MemoryAdapter } from "station-signal";
import { defineApplication } from "../src/application.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import type { Conversation } from "../src/primitives.js";
import { CUT_OFF } from "../src/run-queue.js";
import { FoundryRuntime, type FoundryRun } from "../src/runtime.js";
import { startQueueRuntime } from "./fixtures/run-queue/runtime.js";

const here = dirname(fileURLToPath(import.meta.url));
let directory: string;

before(async () => {
  directory = process.env.FOUNDRY_TEST_QUEUE_DIR = await mkdtemp(join(tmpdir(), "glove-foundry-run-queue-"));
  process.env.FOUNDRY_TEST_DELEGATION_LOG = join(directory, "calls.log");
});
after(async () => {
  delete process.env.FOUNDRY_TEST_QUEUE_DIR;
  delete process.env.FOUNDRY_TEST_DELEGATION_LOG;
  await rm(directory, { recursive: true, force: true });
});

interface Told { readonly commandId: string; readonly run: FoundryRun }
/** What the shared inbox says of background tasks: which, how each ended, and with what. */
const reports = async (runtime: FoundryRuntime, workspace: string): Promise<string[]> => (await runtime.listSharedInbox(workspace))
  .map(({ topic, payload }) => { const { commandId, run } = payload as Told; return `${topic} ${commandId} ${run.status}: ${run.error ?? answer(run)}`; }).sort();

const answer = (run: FoundryRun | null): string => String((run?.output as { value?: unknown } | undefined)?.value);

interface Left { readonly atWork: string; readonly waiting: readonly string[]; readonly gone: string; readonly news: string; readonly workspace: string }

/** Runs a controller in a process group of its own until it says what it left, and has it kill itself. `then` comes before the rest of the group is killed. */
async function crash<T>(file: string, args: readonly string[], env: Record<string, string>, then: (left: T) => Promise<void> = async () => {}): Promise<T> {
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), resolve(here, "fixtures/run-queue", file), ...args],
    { detached: true, stdio: ["ignore", "pipe", "inherit", "ipc"], env: { ...process.env, ...env } });
  const exited = once(child, "exit");
  try {
    for await (const line of createInterface({ input: child.stdout! })) {
      if (!line.startsWith("{")) continue;
      child.send("die");
      await exited;
      assert.equal(child.signalCode, "SIGKILL");
      const left = JSON.parse(line) as T;
      await then(left);
      return left;
    }
    throw new Error("The controller ended before it said what it left.");
  } finally {
    try { process.kill(-child.pid!, "SIGKILL"); } catch { /* It is gone. */ }
  }
}

async function eventually(holds: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (!(await holds())) {
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 50));
  }
}

const isAlive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

test("runs that waited in a queue on disk go on after a crash, in order, and nothing is done twice", { timeout: 120_000 }, async () => {
  const left = await crash<Left>("controller.ts", [], {});
  // One conversation is deleted before the next Foundry starts, and the crash came before the first task's report was written.
  const dataFile = join(directory, "foundry.json");
  const data = await readFile(dataFile, "utf8");
  const without: { inbox: unknown[] } = JSON.parse(data, (_key, value: unknown) => Array.isArray(value) ? value.filter((item) => (item as { id?: string } | null)?.id !== "gone") : value);
  assert.notEqual(JSON.stringify(without), JSON.stringify(JSON.parse(data)));
  assert.equal(without.inbox.length, 1);
  await writeFile(dataFile, JSON.stringify({ ...without, inbox: [] }));
  const runtime = await startQueueRuntime();
  try {
    const cut = await runtime.getRun(left.atWork);
    assert.deepEqual([cut?.status, cut?.error], ["failed", CUT_OFF]);

    const [second, third, job, task] = await Promise.all(left.waiting.map((id) => runtime.waitForRun(id, { timeoutMs: 60_000 })));
    assert.deepEqual([second, third, job, task].map(answer), ["done: second", "done: third", "done: job", "done: task"]);
    assert.ok(Date.parse(third!.startedAt!) >= Date.parse(second!.completedAt!), "a conversation still has one run at a time, in the order they came");

    assert.equal((await runtime.waitForRun(left.gone, { timeoutMs: 10_000 }))?.status, "cancelled", "its conversation is gone");

    // The event is in the journal, which starts a run for it again. The one that waited makes way.
    assert.equal((await runtime.getRun(left.news))?.status, "cancelled");
    const news = async () => (await runtime.listRuns("threader")).filter((run) => run.conversationId === "news" && run.id !== left.news);
    await eventually(async () => (await news()).some((run) => run.status === "completed"), "the event to be delivered again");
    assert.equal((await news()).length, 1);
    assert.match(answer((await news())[0]!), /It rains\./);

    const calls = (await readFile(join(directory, "calls.log"), "utf8")).trim().split("\n").map((line) => JSON.parse(line) as { runId: string; steps: number });
    for (const id of left.waiting) assert.equal(calls.filter((call) => call.runId === id && call.steps === 0).length, 1, "each began once");
    const told = runtime.observability.list().filter((event) => event.category === "run").map(({ type, runId }) => `${type} ${runId}`);
    assert.equal(told.filter((line) => line === `run.failed ${left.atWork}`).length, 1);
    assert.equal(told.filter((line) => line === `run.cancelled ${left.news}`).length, 1);
  } finally {
    await runtime.stop();
  }

  // Who asked to hear of a task hears of it once, whichever Foundry it ended in.
  const all = [
    `background.reconvene background_hold failed: ${CUT_OFF}`,
    "background.reconvene background_quick completed: done: quick",
    "background.reconvene background_task completed: done: task",
  ];
  const next = await startQueueRuntime();
  try {
    assert.deepEqual(await reports(next, left.workspace), all);
    const [first] = await next.listSharedInbox(left.workspace);
    await next.updateSharedInbox(first!.workspaceId, first!.id, "dismissed");
  } finally {
    await next.stop();
  }
  const last = await startQueueRuntime();
  try {
    assert.deepEqual(await reports(last, left.workspace), all);
    assert.equal((await last.listSharedInbox(left.workspace)).filter(({ status }) => status === "dismissed").length, 1, "one that was dismissed stays so");
  } finally {
    await last.stop();
  }
});

test("a Foundry that is stopped keeps its waiting runs for the next, and how the others ended", { timeout: 120_000 }, async () => {
  let runtime = await startQueueRuntime();
  const lingers = await runtime.send("ann", "chat", "linger");
  const waits = await runtime.send("ann", "chat", "after the stop");
  while ((await runtime.getRun(lingers.id))?.status !== "running") await new Promise((resolveWait) => setTimeout(resolveWait, 10));
  await runtime.stop();

  runtime = await startQueueRuntime();
  try {
    assert.equal(answer(await runtime.getRun(lingers.id)), "lingered", "it had time to finish");
    assert.equal(answer(await runtime.waitForRun(waits.id, { timeoutMs: 60_000 })), "done: after the stop");
  } finally {
    await runtime.stop();
  }
});

/** What a test has of a folder of its own, where a Foundry died alone and its daemon finished what was at work. */
interface Unheard { readonly env: Record<string, string>; readonly count: (event: string) => Promise<number> }

/** Runs `then` where Foundry died before its journal was told which run has an event, and while its file was locked for that. */
async function diedAlone(name: string, file: string, args: readonly string[], extra: Record<string, string>, then: (left: Unheard) => Promise<void>): Promise<void> {
  const folder = join(directory, name);
  await mkdir(folder);
  const log = join(folder, "log");
  const env = { FOUNDRY_TEST_QUEUE_DIR: folder, FOUNDRY_TEST_DELEGATION_LOG: log, FOUNDRY_TEST_MESH_LOG: log };
  await crash<{ daemon: number }>(file, args, { ...env, ...extra }, ({ daemon }) => eventually(() => !isAlive(daemon), "the daemon to end"));
  const dataFile = join(folder, "foundry.json");
  const data = JSON.parse(await readFile(dataFile, "utf8")) as { events: { runId?: string }[] };
  await writeFile(dataFile, JSON.stringify({ ...data, events: data.events.map(({ runId: _, ...event }) => event) }));
  await rm(`${dataFile}.lock`, { force: true });

  const before = { ...process.env };
  Object.assign(process.env, env);
  try {
    await then({ env, count: async (event) => (await readFile(log, "utf8").catch(() => "")).split("\n").filter((line) => line.includes(`"event":"${event}"`)).length });
  } finally {
    for (const key of Object.keys(env)) if (before[key] === undefined) delete process.env[key]; else process.env[key] = before[key];
  }
}

const allEnded = (runtime: FoundryRuntime) => eventually(async () => (await runtime.listRuns()).every(({ status }) => status !== "pending" && status !== "running"), "every run to end");

/** The result of the coder's work reaches the assistant once, from a run that ended before this Foundry started. */
async function resultArrives(agents: string, { count }: Unheard): Promise<void> {
  const runtime = await startQueueRuntime(agents);
  try {
    await eventually(async () => await count("assistant-relayed") > 0, "the result to reach who asked for it");
    await allEnded(runtime);
    assert.deepEqual([await count("coder-task"), await count("assistant-relayed")], [1, 1]);
  } finally {
    await runtime.stop();
  }
}

const AT_WORK = { FOUNDRY_TEST_CODER_MS: "1000" };
const SLEPT = { ...AT_WORK, FOUNDRY_TEST_CODER_SLEEPS: "yes" };

for (const [how, agents, message, env] of [
  ["delegated", "delegation-agents", "build", AT_WORK],
  ["delegated to an agent that slept first", "delegation-agents", "build", SLEPT],
  ["sent over the mesh", "mesh-agents", "build:cody", AT_WORK],
] as const) {
  test(`work ${how} that ended while Foundry was gone is answered, and not done again`, { timeout: 120_000 }, () =>
    diedAlone(how, "handing-off.ts", [agents, message], env, async (left) => {
      assert.deepEqual([await left.count("coder-task"), await left.count("assistant-relayed")], [1, 0], "the work was done, and nobody was told");
      await resultArrives(agents, left);
    }));
}

test("a result that couldn't be written down after a restart is still owed after the next", { timeout: 120_000 }, () =>
  diedAlone("full disk", "handing-off.ts", ["delegation-agents", "build"], SLEPT, async (left) => {
    /** Refuses to write that the work is done. */
    class FullDisk extends FileFoundryDataAdapter {
      override putConversation(conversation: Conversation) {
        const { delegation } = conversation.context as { delegation?: { status?: string } };
        return delegation?.status === "completed" ? Effect.fail(new Error("No space is left.")) : super.putConversation(conversation);
      }
    }
    const runtime = await startQueueRuntime("delegation-agents", new FullDisk({ file: join(left.env.FOUNDRY_TEST_QUEUE_DIR!, "foundry.json") }));
    const failed = () => runtime.observability.list().some(({ type, data }) => type === "delegation.delivery.failed" && JSON.stringify(data).includes("No space is left."));
    await eventually(failed, "the write to fail").finally(() => runtime.stop());
    await resultArrives("delegation-agents", left);
  }));

test("a message that waited isn't given an event that another run handled while Foundry was gone", { timeout: 120_000 }, () =>
  diedAlone("event", "message-behind-event.ts", [], {}, async () => {
    const runtime = await startQueueRuntime();
    try {
      await allEnded(runtime);
      assert.deepEqual((await runtime.listRuns()).map(answer).sort(), ["done: after the rain", "lingered"]);
    } finally {
      await runtime.stop();
    }
  }));

test("a queue that can't be opened is named when Foundry starts", { timeout: 60_000 }, async () => {
  process.env.FOUNDRY_TEST_QUEUE_FILE = "."; // A folder, which is no database.
  try {
    await assert.rejects(startQueueRuntime(), /runQueue can't be opened \(SQLITE_CANTOPEN/);
  } finally {
    delete process.env.FOUNDRY_TEST_QUEUE_FILE;
  }
});

test("a queue is given as a function, in the application's own file", () => {
  assert.throws(() => defineApplication({ name: "Queue", runQueue: new MemoryAdapter() as never }), /runQueue is a function/);
  const application = defineApplication({ name: "Queue", runQueue: () => new MemoryAdapter() });
  const config = (mode: "process-per-run" | "single-process") => ({ execution: { mode } });
  assert.throws(() => new FoundryRuntime({ rootDir: here, agents: [], application, config: config("process-per-run") }), /requires applicationFilePath/);
  // In one process the queue is opened by the runtime, which has the application already.
  assert.ok(new FoundryRuntime({ rootDir: here, agents: [], application, config: config("single-process") }));
});
