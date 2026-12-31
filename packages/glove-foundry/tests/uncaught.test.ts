/**
 * An error that nobody catches ends whoever it belongs to: a run, or a
 * connection, which is opened again. One that belongs to nobody is told, and
 * the server, the daemon and the threads go on.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Effect, Schema } from "effect";
import { defineInboundRoute } from "../src/authoring.js";
import { defineAgentApplication } from "../src/capabilities.js";
import { createFoundryClient } from "../src/client.js";
import { ApplicationConnectionSupervisor } from "../src/connection-supervisor.js";
import { defineConnection, type ApplicationConnectionContext } from "../src/connection.js";
import { defineTransmission } from "../src/integration.js";
import { FoundryRuntime } from "../src/runtime.js";
import { sparingly, surviveUncaught, type UncaughtError } from "../src/uncaught.js";

const fixtures = fileURLToPath(new URL("fixtures", import.meta.url));

async function eventually<T>(read: () => T | Promise<T>, what: string, timeoutMs = 30_000): Promise<NonNullable<T>> {
  for (const until = Date.now() + timeoutMs; ;) {
    const value = await read();
    if (value) return value;
    assert.ok(Date.now() < until, `timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** The test runner fails a test for an uncaught error, so it doesn't listen meanwhile. */
async function unwatched<T>(work: () => Promise<T>): Promise<T> {
  const listeners = process.listeners("uncaughtException");
  process.removeAllListeners("uncaughtException");
  try { return await work(); } finally { for (const listener of listeners) process.on("uncaughtException", listener); }
}

function desired(id: string, open: (context: ApplicationConnectionContext) => void) {
  const transmission = defineTransmission({
    id: `${id}-messages`, name: "Messages", description: "Fixture",
    inbound: { config: Schema.Struct({}), event: Schema.Struct({ text: Schema.String }) },
  });
  const connection = defineConnection({
    id, description: "Fixture", transmissions: [transmission],
    connect: (context) => Effect.gen(function* () {
      open(context);
      yield* context.ready();
      yield* Effect.never;
    }),
  });
  return {
    id, connection, definitionId: "assistant", workspaceId: "workspace-1",
    application: defineAgentApplication({ id: `${id}-app`, description: "Fixture", inbound: [transmission], connections: [connection] }),
    routes: [defineInboundRoute({ id: `${id}-inbound`, transmission, visibility: "private", enabled: true, config: {} })],
  };
}

test("a connection that throws where nobody catches it is opened again, and no other connection notices", () => unwatched(async () => {
  const nobodys: unknown[] = [];
  const stop = surviveUncaught((cause) => nobodys.push(cause));
  const heard: string[] = [];
  const states: string[] = [];
  const supervisor = new ApplicationConnectionSupervisor({
    receive: async () => undefined,
    emit: ({ data }) => { const { id, status } = data as { id: string; status: string }; states.push(`${id} ${status}`); },
    uncaught: (cause, id) => heard.push(`${id}: ${(cause as Error).message}`),
  });
  const attempts: ApplicationConnectionContext[] = [];
  let calm = 0;
  try {
    await supervisor.reconcile([
      desired("calm", () => { calm++; }),
      desired("breaks", (context) => {
        attempts.push(context);
        if (attempts.length > 1) return;
        setTimeout(() => { throw new Error("in a timer"); }, 10);
        // What it leaves behind throws when the next one is long open.
        setTimeout(() => { throw new Error("left behind"); }, 600);
      }),
    ]);
    const state = (id: string) => supervisor.list().find((one) => one.id === id);
    await eventually(() => attempts.length === 2 && state("breaks")?.status === "connected", "the connection to be open again");
    assert.deepEqual([attempts[0]!.signal.aborted, attempts[1]!.signal.aborted], [true, false]);
    assert.deepEqual(states.filter((one) => one.startsWith("breaks")), ["connecting", "connected", "failed", "reconnecting", "connected"].map((status) => `breaks ${status}`));
    await eventually(() => heard.length === 2, "what the first one left behind");
    assert.deepEqual(heard, ["breaks: in a timer", "breaks: left behind"]);
    await new Promise((done) => setTimeout(done, 50));
    assert.deepEqual([attempts.length, state("breaks")?.status, calm, state("calm")?.status], [2, "connected", 1, "connected"]);
    assert.deepEqual(nobodys, []);

    setTimeout(() => { throw new Error("nobody's"); }, 0);
    await eventually(() => nobodys.length === 1, "an error outside of any connection");
    assert.equal(state("breaks")?.status, "connected");
  } finally {
    await supervisor.stopAll();
    stop();
  }
  assert.equal(process.listenerCount("uncaughtException"), 0, "it no longer listens");
}));

test("an error that keeps coming back is told once, and after a minute with how often it came", (t) => {
  t.mock.timers.enable({ apis: ["Date"] });
  const told: UncaughtError[] = [];
  const tell = sparingly((error) => told.push(error));
  for (let i = 0; i < 500; i++) tell(new Error("again"), "server");
  tell(new Error("another"), "connection", "mail");
  tell(new Error("again"), "daemon");
  assert.deepEqual(told.map(({ where, id, error, times }) => [where, id, error, times]), [["server", undefined, "again", 1], ["connection", "mail", "another", 1], ["daemon", undefined, "again", 1]]);
  assert.match(told[0]!.detail, /Error: again\n\s+at /);
  t.mock.timers.tick(60_000);
  tell(new Error("again"), "server");
  assert.deepEqual([told.length, told[3]!.times], [4, 500]);
  // Different ones are told until there are too many of them.
  for (let i = 0; i < 1_000; i++) tell(new Error(`number ${i}`), "server");
  assert.ok(told.length < 110, `${told.length} were told`);
  tell({ get message() { throw new Error("no"); }, toString() { throw new Error("no"); }, [Symbol.for("nodejs.util.inspect.custom")]() { throw new Error("no"); } }, "server");
});

for (const threads of [1, 0]) test(`on shared threads, what fails for everyone is no run's fault, and what a run left behind is told (${threads} threads)`, () => unwatched(async () => {
  const runtime = await FoundryRuntime.discover({
    rootDir: fixtures,
    agentsDir: resolve(fixtures, "shared-agents"),
    config: { execution: { mode: "single-process", pollIntervalMs: 20, idlePollIntervalMs: 20, threads }, server: { onUncaughtError: "continue" } },
  });
  await runtime.start();
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-uncaught-"));
  try {
    await runtime.createAgent("worker", { id: "worker" });
    const start = async (message: string) => (await runtime.send("worker", (await runtime.createConversation("worker")).id, message)).id;
    const end = async (id: string) => (await runtime.waitForRun(id, { timeoutMs: 30_000 }))?.status;
    const told = () => runtime.observability.list().filter(({ type }) => type === "runtime.uncaught-error").map(({ data }) => data as UncaughtError);

    // The first run loads the module, whose timer then throws.
    const first = await start(`wait ${join(directory, "go")}`);
    await eventually(() => runtime.observability.list().some(({ type, runId }) => type === "agent.began" && runId === first), "the first run to begin");
    assert.equal(await end(await start("break-shared timer")), "completed");
    await eventually(() => told().length === 1, "the shared error");
    await writeFile(join(directory, "go"), "");
    assert.equal(await end(first), "completed", "it only loaded the module");

    const leaves = await start("leave somebody");
    assert.equal(await end(leaves), "completed");
    await eventually(() => told().length === 2, "what the run left behind");
    assert.deepEqual(told().map(({ where, id, error }) => [where, id, error]), [
      [threads ? "thread" : "server", undefined, "shared timer"],
      ["run", leaves, "left by somebody"],
    ]);
    const { ok, uncaughtErrors } = await runtime.health() as { ok: boolean; uncaughtErrors: { count: number; lastAt: string } };
    assert.deepEqual([ok, uncaughtErrors.count, typeof uncaughtErrors.lastAt], [true, 2, "string"]);
  } finally {
    await runtime.stop();
    await rm(directory, { recursive: true, force: true });
  }
}));

test("what a factory was given stays out of what is told of its code", () => unwatched(async () => {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-uncaught-"));
  const runtime = await FoundryRuntime.discover({
    rootDir: fixtures,
    agentsDir: resolve(fixtures, "uncaught-factory"),
    config: { server: { onUncaughtError: "continue" }, factories: { leaky: { env: { API_KEY: "sk-for-leaky-only", WHEN: join(directory, "break") } } } },
  });
  try {
    await runtime.start();
    await writeFile(join(directory, "break"), "");
    const told = () => runtime.observability.list().filter(({ type }) => type === "runtime.uncaught-error").map(({ data }) => data as UncaughtError);
    await eventually(() => told().length === 2, "the error of the factory's client");
    assert.deepEqual(told().map(({ where, error }) => [where, error]).sort(), [["daemon", "refused [redacted]"], ["server", "refused [redacted]"]]);
  } finally {
    await runtime.stop();
    await rm(directory, { recursive: true, force: true });
  }
}));

interface Served { readonly directory: string; readonly url: string; readonly child: ChildProcess; readonly said: () => string; readonly exit: Promise<number | null> }

/** What `glove foundry start` does, in a process of its own. */
async function served(env: Record<string, string>, work: (server: Served) => Promise<void>, before?: (directory: string, port: number) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-uncaught-"));
  const probe = createServer().listen(0, "127.0.0.1");
  await new Promise((done) => probe.once("listening", done));
  const { port } = probe.address() as AddressInfo;
  await new Promise((done) => probe.close(done));
  await before?.(directory, port);
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), fileURLToPath(new URL("../src/cli.ts", import.meta.url)), "start", "--port", String(port)], {
    cwd: resolve(fixtures, "uncaught"), env: { ...process.env, FOUNDRY_TEST_DIR: directory, ...env }, stdio: ["ignore", "pipe", "pipe"],
  });
  let said = "";
  child.stdout.on("data", (text) => { said += text; });
  child.stderr.on("data", (text) => { said += text; });
  const exit = new Promise<number | null>((done) => child.once("exit", done));
  try {
    await work({ directory, url: `http://127.0.0.1:${port}`, child, said: () => said, exit });
  } catch (cause) {
    throw new Error(`${cause instanceof Error ? cause.message : cause}\nThe server said:\n${said.slice(-4_000)}`, { cause });
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
    await exit;
    await rm(directory, { recursive: true, force: true });
  }
}

/** An agent whose first run has opened its connection. */
async function connected({ url, said }: Served) {
  await eventually(() => said().includes("Runtime:  ready"), "the server to start");
  const client = createFoundryClient({ baseUrl: url });
  const agent = await client.agent("caller").create({});
  const ask = async () => (await (await client.send(agent.id, (await client.createConversation(agent.id)).id, "hello")).wait({ timeoutMs: 30_000 })).status;
  const connection = async () => (await (await fetch(`${url}/api/application-connections`)).json() as Array<{ status: string; attempts: number }>)[0];
  assert.equal(await ask(), "completed");
  await eventually(async () => (await connection())?.status === "connected", "the connection");
  return { ask, connection };
}

for (const [mode, threads] of [["process-per-run", ""], ["single-process", "0"]] as const) test(`the server outlives what its agents' code throws in it (${mode})`, () => served({ FOUNDRY_TEST_THREADS: threads }, async (server) => {
  const { url, directory, child, said, exit } = server;
  const { ask, connection } = await connected(server);

  await writeFile(join(directory, "break-connection"), "");
  await eventually(async () => { const now = await connection(); return now?.status === "connected" && now.attempts === 2; }, "the connection to be open again");
  assert.match(said(), /Uncaught error in connection .*opened again.*\n.*ECONNREFUSED/);

  await writeFile(join(directory, "break-module"), "");
  const wheres = threads === "" ? ["connection", "daemon", "server"] : ["connection", "server"];
  const told = async () => (await (await fetch(`${url}/api/events`)).json() as Array<{ type: string; data: { where: string } }>).filter(({ type }) => type === "runtime.uncaught-error").map(({ data }) => data.where).sort();
  await eventually(async () => (await told()).length >= wheres.length, "the errors of the module's timers");
  assert.deepEqual(await told(), wheres);
  assert.match(said(), /Uncaught error in the server\. Foundry goes on\.\nError: a timer at the top of agent\.ts\n\s+at /);
  const health = await fetch(`${url}/health`);
  assert.deepEqual([health.status, (await health.json() as { uncaughtErrors: { count: number } }).uncaughtErrors.count], [200, wheres.length]);

  await rm(join(directory, "break-module"));
  assert.equal(await ask(), "completed", "and runs go on");
  child.kill("SIGTERM");
  assert.equal(await exit, 0);
}));

test("with onUncaughtError \"exit\" the server ends as it would without Foundry", () => served({ FOUNDRY_TEST_ON_UNCAUGHT: "exit" }, async (server) => {
  await connected(server);
  await writeFile(join(server.directory, "break-connection"), "");
  assert.equal(await server.exit, 1);
  assert.match(server.said(), /ECONNREFUSED/);
}));

test("an error that nobody catches while Foundry starts ends it", () => served({}, async ({ exit, said }) => {
  assert.equal(await exit, 1);
  assert.match(said(), /broke while Foundry started/);
}, (directory) => writeFile(join(directory, "break-start"), "")));

test("a server whose port is taken ends, and doesn't go on where nothing reaches it", async () => {
  const other = createServer();
  try {
    await served({}, async ({ exit, said }) => {
      assert.equal(await Promise.race([exit, new Promise((done) => setTimeout(done, 20_000, "still there").unref())]), 1);
      assert.match(said(), /EADDRINUSE/);
    }, async (_directory, port) => { await new Promise<void>((done) => { other.listen(port, "127.0.0.1", done); }); });
  } finally {
    other.close();
  }
});

test("a mistake in onUncaughtError is told", async () => {
  await assert.rejects(FoundryRuntime.discover({ rootDir: fixtures, agentsDir: resolve(fixtures, "shared-agents"), config: { server: { onUncaughtError: "ignore" as never } } }), /server\.onUncaughtError must be "continue" or "exit", not "ignore"/);
});
