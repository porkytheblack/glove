import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { SqliteAdapter } from "station-adapter-sqlite";
import { MemoryAdapter } from "station-signal";
import { defineApplication } from "../src/application.js";
import type { FoundryExecutionConfig } from "../src/config.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { FoundryRuntime } from "../src/runtime.js";

const rootDir = resolve("tests/fixtures");
interface Where { readonly pid: number; readonly threadId: number; readonly before: number; readonly runId: string; readonly listed: boolean; readonly cwd: string }

async function shared(execution: FoundryExecutionConfig, work: (at: { runtime: FoundryRuntime; directory: string; start: (message: string, agent?: string) => Promise<string>; end: (id: string) => ReturnType<FoundryRuntime["waitForRun"]>; begun: (id: string) => Promise<void> }) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-shared-"));
  const runtime = await FoundryRuntime.discover({
    rootDir,
    agentsDir: resolve(rootDir, "shared-agents"),
    config: { execution: { mode: "single-process", pollIntervalMs: 20, idlePollIntervalMs: 20, ...execution } },
  });
  await runtime.start();
  try {
    await runtime.createAgent("worker", { id: "worker" });
    await runtime.createAgent("loner", { id: "loner" });
    await work({
      runtime,
      directory,
      start: async (message, agent = "worker") => (await runtime.send(agent, (await runtime.createConversation(agent)).id, message)).id,
      end: (id) => runtime.waitForRun(id, { timeoutMs: 30_000 }),
      begun: async (id) => {
        for (const until = Date.now() + 20_000; !runtime.observability.list().some(({ type, runId }) => type === "agent.began" && runId === id);) {
          assert.ok(Date.now() < until, "the run began");
          await new Promise((done) => setTimeout(done, 10));
        }
      },
    });
  } finally {
    await runtime.stop();
    await rm(directory, { recursive: true, force: true });
  }
}
const where = (run: Awaited<ReturnType<FoundryRuntime["waitForRun"]>>) => (run?.output as { value: Where }).value;

for (const threads of [2, 0]) test(`runs share this process, and each keeps what is its own (${threads} threads)`, async () => {
  await shared({ threads }, async ({ runtime, start, end }) => {
    const ids = await Promise.all(["print one", "print two", "print three"].map((message) => start(message)));
    const runs = await Promise.all(ids.map(end));
    for (const [index, run] of runs.entries()) {
      assert.equal(run?.status, "completed");
      assert.deepEqual([where(run).pid, where(run).runId, where(run).listed], [process.pid, ids[index], true]);
      assert.equal(where(run).threadId === 0, threads === 0);
      const said = runtime.observability.list().filter(({ category, runId }) => category === "log" && runId === ids[index]).map(({ data }) => (data as { message: string }).message);
      const name = ["one", "two", "three"][index];
      assert.deepEqual(said.filter((line) => / by /.test(line)).sort(), [`complained by ${name}`, `printed by ${name}`]);
    }
    if (threads) assert.equal(where(runs[0]!).cwd, rootDir, "it finds itself in the project's folder");
    assert.deepEqual(runs.map((run) => where(run).before).sort(), [1, 2, 3], "the module was loaded once");
  });
});

for (const threads of [1, 0]) test(`a run can change its environment, and what tells runs apart stays its own (${threads} threads)`, async () => {
  process.env.TEST_SHARED = "from outside";
  try {
    await shared({ threads }, async ({ start, end }) => {
      const change = await end(await start("env one"));
      assert.deepEqual((change?.output as { value: unknown }).value, { seen: ["changed by one", "mine", true], left: false }, String(change?.error));
      const next = await start("look");
      assert.equal(where(await end(next)).runId, next);
      process.env.TEST_SHARED = "changed outside";
      assert.equal(process.env.TEST_SHARED, "changed outside");
      assert.equal(process.env.STATION_SIGNAL_RUN_ID, undefined);
    });
  } finally { delete process.env.TEST_SHARED; }
});

for (const threads of [1, 0]) test(`what goes wrong in a run stays in that run (${threads} threads)`, async () => {
  await shared({ threads }, async ({ runtime, directory, start, end }) => {
    const bystander = await start(`wait ${join(directory, "go")}`);
    const thrown = await end(await start("throw-later"));
    assert.equal(thrown?.status, "failed");
    assert.match(String(thrown.error), /nobody catches this/);
    const exited = await end(await start("exit"));
    assert.equal(exited?.status, "failed");
    assert.match(String(exited.error), /process\.exit\(3\)/);
    await writeFile(join(directory, "go"), "");
    assert.equal((await end(bystander))?.status, "completed", "it never noticed");
    assert.deepEqual(runtime.observability.list().filter(({ type }) => type === "runtime.uncaught-error"), [], "the run answered for it");
  });
});

test("runs spread over the threads when there are many", async () => {
  await shared({ threads: 3 }, async ({ runtime, directory, start, end }) => {
    const go = join(directory, "go");
    const ids: string[] = [];
    const used = () => new Set(runtime.observability.list().flatMap(({ type, data }) => type === "agent.began" ? [(data as { threadId: number }).threadId] : []));
    // The first thread takes what comes until the others have started, which
    // is seconds on a busy machine. There is room for 100 runs at once.
    while (used().size < 3 && ids.length < 95) {
      ids.push(await start(`wait ${go}`));
      if (ids.length > 32) await new Promise((done) => setTimeout(done, ids.length > 48 ? 500 : 100));
    }
    await writeFile(go, "");
    for (const run of await Promise.all(ids.map(end))) assert.equal(run?.status, "completed");
    assert.equal(used().size, 3);
  });
});

test("a run that ended badly makes room for the next one at once", async () => {
  await shared({ threads: 1, maxConcurrent: 1, maxAttempts: 1 }, async ({ start, end }) => {
    const from = Date.now();
    assert.equal((await end(await start("throw-later")))?.status, "failed");
    assert.equal((await end(await start("hello")))?.status, "completed");
    assert.ok(Date.now() - from < 5_000, `it took ${Date.now() - from} ms`);
  });
});

test("a run that ignores a cancel gives up its place, and its thread takes no more", async () => {
  await shared({ threads: 1, maxConcurrent: 1 }, async ({ runtime, start, end, begun }) => {
    const stubborn = await start("ignore-stop");
    await begun(stubborn);
    assert.equal(await runtime.cancel(stubborn), true);
    assert.equal((await end(stubborn))?.status, "cancelled");
    assert.equal((await end(await start("hello")))?.status, "completed", "there is room again");
  });
});

test("a run that never lets go of its thread is ended with it, and the runtime goes on", async () => {
  await shared({ threads: 1 }, async ({ runtime, directory, start, end, begun }) => {
    const beside = await start(`wait ${join(directory, "never")}`);
    await begun(beside);
    const spinning = await start("spin");
    await begun(spinning);
    const asked = Date.now();
    await runtime.cancel(spinning);
    assert.ok(Date.now() - asked < 1_000, "the runtime answers meanwhile");
    const lost = await end(beside);
    assert.equal(lost?.status, "failed", "it was on that thread");
    assert.match(String(lost.error), /^Nothing was wrong with this run\. The thread that it shared was ended/);
    assert.equal((await end(await start("hello")))?.status, "completed", "on a new thread");
  });
});

test("an agent can have a process for each run all the same", async () => {
  await shared({ threads: 1, ownProcess: ["loner"] }, async ({ start, end }) => {
    const [alone, together] = await Promise.all([start("hello", "loner"), start("hello")].map(async (id) => where(await end(await id))));
    assert.notEqual(alone!.pid, process.pid);
    assert.equal(together!.pid, process.pid);
  });
});

test("a mistake in the execution settings is told", async () => {
  const discover = (execution: object) => FoundryRuntime.discover({ rootDir, agentsDir: resolve(rootDir, "shared-agents"), config: { execution } });
  await assert.rejects(discover({ mode: "threads" }), /execution\.mode must be "process-per-run" or "single-process"/);
  await assert.rejects(discover({ mode: "single-process", threads: 1.5 }), /execution\.threads must be a whole number/);
  await assert.rejects(discover({ mode: "single-process", ownProcess: ["nobody"] }), /names "nobody", and there is no such agent/);
});

for (const threads of [1, 0]) test(`runs that waited in the application's queue go on after a restart, in order (${threads} threads)`, async () => {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-shared-queue-"));
  let opened = 0;
  let closed = 0;
  class Queue extends SqliteAdapter {
    override async close() { closed++; await super.close(); }
  }
  const start = async () => {
    const runtime = await FoundryRuntime.discover({
      rootDir,
      agentsDir: resolve(rootDir, "shared-agents"),
      application: defineApplication({
        name: "Shared queue",
        data: new FileFoundryDataAdapter({ file: join(directory, "foundry.json") }),
        runQueue: () => { opened++; return new Queue({ dbPath: join(directory, "runs.sqlite") }); },
      }),
      config: { execution: { mode: "single-process", threads, maxConcurrent: 1, pollIntervalMs: 20, idlePollIntervalMs: 20 } },
    });
    await runtime.start();
    return runtime;
  };
  try {
    const go = join(directory, "go");
    let runtime = await start();
    await runtime.createAgent("worker", { id: "worker" });
    const { id: chat } = await runtime.createConversation("worker");
    const atWork = (await runtime.send("worker", chat, `wait ${go}`)).id;
    while ((await runtime.getRun(atWork))?.status !== "running") await new Promise((done) => setTimeout(done, 10));
    const waiting: string[] = [];
    for (const name of ["one", "two"]) waiting.push((await runtime.send("worker", chat, `print ${name}`)).id);
    const stopping = runtime.stop();
    await writeFile(go, "");
    await stopping;
    assert.deepEqual([opened, closed], [1, 1], "the queue is let go of with the runtime");

    runtime = await start();
    try {
      assert.equal((await runtime.getRun(atWork))?.status, "completed", "it had time to finish");
      const [one, two] = await Promise.all(waiting.map((id) => runtime.waitForRun(id, { timeoutMs: 30_000 })));
      assert.deepEqual([one?.status, two?.status], ["completed", "completed"]);
      assert.ok(Date.parse(two!.startedAt!) >= Date.parse(one!.completedAt!), "one at a time, in the order they came");
      assert.equal((await runtime.listRuns()).length, 3, "none ran twice");
    } finally {
      await runtime.stop();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("a queue that can't be opened is named in single-process mode too, and nothing else of why", async () => {
  const runtime = await FoundryRuntime.discover({
    rootDir,
    agentsDir: resolve(rootDir, "shared-agents"),
    application: defineApplication({ name: "No queue", runQueue: () => { throw Object.assign(new Error("no way in with password hunter2"), { code: "EACCES" }); } }),
    config: { execution: { mode: "single-process", threads: 0 } },
  });
  await assert.rejects(runtime.start(), (error: Error) => /runQueue can't be opened \(EACCES\)/.test(error.message) && !/hunter2/.test(error.message));
  await runtime.stop();
});

for (const threads of [1, 0]) test(`a runtime that is stopped while it starts leaves nothing running (${threads} threads)`, async () => {
  let asked!: () => void;
  const opening = new Promise<void>((done) => { asked = done; });
  let open!: () => void;
  const opened = new Promise<void>((done) => { open = done; });
  let closed = 0;
  class Closable extends MemoryAdapter { async close(): Promise<void> { closed++; } }
  const runtime = await FoundryRuntime.discover({
    rootDir,
    agentsDir: resolve(rootDir, "shared-agents"),
    application: defineApplication({ name: "Slow queue", runQueue: async () => { asked(); await opened; return new Closable(); } }),
    config: { execution: { mode: "single-process", threads } },
  });
  const started = assert.rejects(runtime.start(), /stopped while it started/);
  await opening;
  let over = false;
  const stopped = runtime.stop().then(() => { over = true; });
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(over, false, "it isn't over while the queue is still being opened");
  open();
  await Promise.all([started, stopped]);
  assert.equal(closed, 1, "what was opened is closed again");
});
