// Factories that are added, replaced and removed while Foundry runs, over its
// API, by somebody who has only the texts of one.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { createFoundryClient } from "../../src/client.js";
import { FactoryError, type FactoryProblem } from "../../src/factories/index.js";
import type { FoundryExecutionConfig } from "../../src/config.js";
import type { FoundryCoreCommand } from "../../src/core-tools.js";
import type { FoundryRun } from "../../src/index.js";
import { FoundryRuntime } from "../../src/runtime.js";
import { FoundryServer } from "../../src/server.js";
import { mirrorServer } from "../fixtures/factory-host/mirror-server.js";
import { waysToRun } from "../support/ways-to-run.js";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/factory-host");
let directory: string;
let model: Awaited<ReturnType<typeof mirrorServer>>;
let starts = 0;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "glove-factory-added-"));
  model = await mirrorServer();
  Object.assign(process.env, { SEARCH_KEY: "of-the-host", MIMO_API_KEY: "key-of-the-host", MIMO_BASE_URL: model.url });
});
after(async () => {
  model.close();
  for (const name of ["SEARCH_KEY", "MIMO_API_KEY", "MIMO_BASE_URL", "FACTORY_HOST_TEST_CODE", "FACTORY_HOST_TEST_QUEUE"]) delete process.env[name];
  await rm(directory, { recursive: true, force: true });
});

const watcher = ({ says = "Watch {{env.REPO}}.", tools = "[host:search-web]", every = "3s", extra = "" } = {}) => `
description: Watches a repository
env: { REPO: , TONE: kind }

agents:
  one:
    description: Watches {{env.REPO}}
    model: { provider: mimo, model: mirror, stream: false }
    systemPrompt: ${says}
    skills: [{ name: manners, instructions: { from: ./manners.md } }]
    tools: ${tools}
    installations: [{ app: host:github }]
    schedules: [{ name: often, every: ${every}, message: "Anything new in {{env.REPO}}?" }]
    playbooks:
      - name: urgent
        transmission: host:pulls
        match: { predicate: { definition: host:is-urgent } }
        directives: [{ action: host:review, instruction: Look at it now. }]
        applications: [host:github]
${extra}`;
const files = (...args: Parameters<typeof watcher>) => ({ "factory.yaml": watcher(...args), "manners.md": "Be {{env.TONE}}." });

/** Foundry with nothing in the project, and a folder for factories. */
async function start(folder: string, { code = false, queue = false, host = join(project, "host"), execution = waysToRun["a process for each run"]! }: { code?: boolean; queue?: boolean; host?: string; execution?: FoundryExecutionConfig } = {}) {
  const root = join(directory, folder);
  Object.assign(process.env, { FACTORY_HOST_TEST_DIRECTORY: root, FACTORY_HOST_TEST_ADDED: join(root, "added"), FACTORY_HOST_TEST_CODE: code ? "1" : "", FACTORY_HOST_TEST_QUEUE: queue ? join(root, "runs.sqlite") : "" });
  // Each start reads it again, as a new process does.
  const { default: application } = await import(`../fixtures/factory-host/foundry.application.js?start=${++starts}`) as typeof import("../fixtures/factory-host/foundry.application.js");
  const runtime = await FoundryRuntime.discover({
    rootDir: root,
    agentsDir: join(root, "agents"),
    application,
    applicationFilePath: join(project, "foundry.application.ts"),
    config: { registries: { host }, execution },
  });
  const server = new FoundryServer(runtime, { port: 0 });
  await runtime.start();
  const { url } = await server.listen();
  const stop = async () => { await server.close(); await runtime.stop(); };
  return { runtime, url, stop, client: createFoundryClient({ baseUrl: url }) };
}
type Started = Awaited<ReturnType<typeof start>>;

const refused = (problem: RegExp) => (error: unknown): boolean => {
  assert.ok(error instanceof FactoryError, String(error));
  assert.match(error.problems.map(({ line, path, message }: FactoryProblem) => `${line ?? ""} ${path}: ${message}`).join("\n"), problem);
  return true;
};
const answerOf = (run: FoundryRun | null): { readonly system: string; readonly last: string; readonly key: string } => {
  assert.equal(run?.status, "completed", JSON.stringify(run?.error ?? run));
  const { value } = run!.output as { value: string | { messages: { text: string }[] } };
  return JSON.parse(typeof value === "string" ? value : value.messages.at(-1)!.text) as ReturnType<typeof answerOf>;
};
const say = async ({ runtime }: Started, agentId: string, message: string) =>
  answerOf(await runtime.waitForRun((await runtime.send(agentId, (await runtime.createConversation(agentId)).id, message)).id, { timeoutMs: 30_000 }));
async function until<T>(what: string, find: () => Promise<T | undefined>): Promise<T> {
  for (const end = Date.now() + 30_000; Date.now() < end; await new Promise((next) => setTimeout(next, 50))) {
    const found = await find();
    if (found) return found;
  }
  throw new Error(`Waited too long for ${what}.`);
}
const scheduled = async ({ runtime }: Started, agentId: string) => (await runtime.listRuns("watcher/one")).filter((run) => run.agentId === agentId && run.status === "completed" && JSON.stringify(run.input).includes("Anything new in"));

test("a factory is added, replaced and removed while Foundry runs, and is there again after a restart", async (t) => {
  let started = await start("texts");
  t.after(() => started.stop());
  const { client } = started;
  const found = await client.factories();
  assert.deepEqual([found.factories, found.adds], [[], "texts"]);
  assert.ok(found.registries.find(({ name }) => name === "host")!.offers.some(({ ref }) => ref === "host:github"));

  // What is wrong comes back with its lines, and leaves nothing behind.
  await assert.rejects(client.addFactory({ name: "watcher", files: files(), env: { TOEN: "x" } }), refused(
    /^3 env\.REPO: Nobody has given this factory REPO\. Give it one where you add it, with --env REPO=… or env: \{ REPO: "…" \}, or a default here\.\n3 env\.TOEN: .*doesn't take it/,
  ));
  await assert.rejects(client.addFactory({ name: "watcher", files: files({ tools: "[host:nothing]" }), env: { REPO: "x" } }), refused(/^11 agents\.one\.tools\[0\]: The registry "host" has no tool "nothing"\. It has "host:search-web"\.$/));
  assert.deepEqual((await client.factories()).factories, []);
  assert.deepEqual((await readdir(join(directory, "texts/added/watcher"))), []);

  const added = await client.addFactory({ name: "watcher", files: files(), env: { REPO: "acme/api" } });
  assert.deepEqual(added, {
    name: "watcher", origin: "added", status: "ready", description: "Watches a repository", agents: ["watcher/one"],
    variables: [{ name: "REPO", from: "given" }, { name: "TONE", from: "default" }],
    uses: ["host:github", "host:is-urgent", "host:pulls", "host:review", "host:search-web"],
  });

  // Nobody has written to it, and it works: by its schedule, and by what comes in.
  const agent = await client.agent("watcher/one").create({ id: "w1" });
  const byItself = answerOf((await until("the first scheduled run", async () => (await scheduled(started, agent.id))[0]))!);
  assert.match(byItself.last, /Anything new in acme\/api\?/);
  assert.match(byItself.key, /key-of-the-host/, "the host has the key of the model");
  await started.runtime.putRoute({ id: "pulls", direction: "inbound", transmissionId: "pulls", enabled: true, config: {} } as never);
  const [none, urgent] = [
    await started.runtime.dispatchInbound({ routeId: "pulls", eventId: "1", threadKey: "a", raw: { title: "A small thing" } }),
    await started.runtime.dispatchInbound({ routeId: "pulls", eventId: "2", threadKey: "b", raw: { title: "An urgent thing" } }),
  ];
  assert.equal(none.length, 0);
  assert.match(answerOf(await started.runtime.waitForRun(urgent[0]!.id, { timeoutMs: 30_000 })).last, /An urgent thing, as of-the-host says/);

  // One that can't be used doesn't take the place of the one that works.
  await assert.rejects(client.addFactory({ name: "watcher", files: files({ extra: "    toolz: []" }) }), refused(/There is no field "toolz" here/));
  const alone = { ...files(), "factory.yaml": watcher().replace("    installations: [{ app: host:github }]\n", "").split("    playbooks:")[0]! };
  await assert.rejects(client.addFactory({ name: "watcher", files: alone }), refused(/Agent instance "w1" doesn't go with its definition "watcher\/one"\..*github/));
  assert.match((await say(started, agent.id, "hello")).system, /^Watch acme\/api\./);
  // To check one changes nothing, whatever comes of it.
  const next = { name: "watcher", files: files({ says: "Look after {{env.REPO}}, {{env.TONE}} as ever.", every: "1h" }) };
  assert.deepEqual((await client.checkFactory(next)).agents, ["watcher/one"]);
  await assert.rejects(client.checkFactory({ ...next, files: alone }), refused(/Agent instance "w1" doesn't go with/));
  assert.equal((await readdir(join(directory, "texts/added/watcher"))).length, 2);
  assert.match((await say(started, agent.id, "hello")).system, /^Watch acme\/api\./);
  // The next one keeps what this one was given, but for what comes with it.
  await client.addFactory({ ...next, env: { TONE: "dry" } });
  assert.match((await say(started, agent.id, "hello")).system, /^Look after acme\/api, dry as ever\./);
  await client.addFactory({ ...next, env: { TONE: "" } });
  assert.match((await say(started, agent.id, "hello")).system, /^Look after acme\/api, kind as ever\./);
  const schedules = async () => (await started.runtime.listActivations()).map(({ timing, status }) => [(timing as { intervalMs?: number }).intervalMs, status]);
  assert.deepEqual(await schedules(), [[3_600_000, "active"]]);
  // A schedule that a version doesn't have any more ends, and one that has it again begins it again.
  const quiet = files({ every: "1h" });
  await client.addFactory({ name: "watcher", files: { ...quiet, "factory.yaml": quiet["factory.yaml"].replace(/\n {4}schedules:.*/, "") } });
  assert.deepEqual(await schedules(), [[3_600_000, "cancelled"]]);
  await client.addFactory({ name: "watcher", files: quiet });
  assert.deepEqual(await schedules(), [[3_600_000, "active"]]);

  // Removed, its agents rest and say why.
  await client.removeFactory("watcher");
  assert.deepEqual((await client.factories()).factories, []);
  await assert.rejects(say(started, agent.id, "hello"), /Factory "watcher" was removed\./);
  await assert.rejects(client.removeFactory("watcher"), /was not found/);
  assert.deepEqual(await readdir(join(directory, "texts/added/watcher")), ["current.json"]);
  await started.stop();
  started = await start("texts");
  await assert.rejects(say(started, agent.id, "hello"), /Factory "watcher" was removed\./);

  // Added again, the same agents go on, also after a restart.
  await assert.rejects(started.client.addFactory({ name: "watcher", files: files() }), refused(/Nobody has given this factory REPO/));
  await started.client.addFactory({ name: "watcher", files: files(), env: { REPO: "acme/web" } });
  await until("a scheduled run", async () => (await scheduled(started, agent.id)).length > 0 || undefined);
  assert.equal((await stat(join(directory, "texts/added/watcher/current.json"))).mode & 0o777, 0o600);
  await started.stop();
  started = await start("texts");
  assert.deepEqual((await started.client.factories()).factories.map(({ name, status }) => [name, status]), [["watcher", "ready"]]);
  assert.match((await say(started, agent.id, "hello")).system, /^Watch acme\/web\./);
  assert.doesNotMatch(JSON.stringify([started.runtime.manifest, started.runtime.observability.list()]), /key-of-the-host"/);
});

test("work that waited for a factory's agents goes on once the factory can be used again", async (t) => {
  await mkdir(join(directory, "waits/empty"), { recursive: true });
  let started = await start("waits", { queue: true });
  t.after(() => started.stop());
  const plain = (tools: string) => ({
    name: "watcher", env: { REPO: "acme/api" },
    files: { ...files(), "factory.yaml": watcher({ tools }).replace("    installations: [{ app: host:github }]\n", "").split("    schedules:")[0]! },
  });
  await started.client.addFactory(plain("[host:search-web]"));
  await started.client.addFactory({ name: "other", files: { "factory.yaml": "agents: { one: { description: d, model: { provider: mimo, model: mirror, stream: false }, systemPrompt: Hi. } }" } });
  const { runtime } = started;
  // Nothing in these conversations begins before Foundry stops.
  const wait = (conversationId: string) => (runtime as unknown as { gate: { hold(id: string): void } }).gate.hold(conversationId);
  const send = async (route: string) => {
    const agent = await started.client.agent(route).create();
    const { id } = await runtime.createConversation(agent.id);
    wait(id);
    return { agent, runs: [await runtime.send(agent.id, id, "first"), await runtime.send(agent.id, id, "second")].map((run) => run.id) };
  };
  const [ours, other] = [await send("watcher/one"), await send("other/one")];
  const asleep = await runtime.createConversation(ours.agent.id);
  wait(asleep.id);
  await (runtime as unknown as { executeCoreCommand(command: FoundryCoreCommand, parentRunId: string): Promise<void> }).executeCoreCommand(
    { id: "wake", type: "sleep", wakeAt: new Date().toISOString(), message: "Wake up.", definitionId: "watcher/one", agentId: ours.agent.id, conversationId: asleep.id, workspaceId: ours.agent.workspaceId }, "parent");
  const woken = async () => (await started.runtime.listScheduleOccurrences({ activationId: "wake" }))[0]?.status;
  await until("the sleep to end", async () => await woken() === "accepted" || undefined);
  await started.stop();

  // The registry is empty now, so one of the factories can't be used.
  started = await start("waits", { queue: true, host: join(directory, "waits/empty") });
  assert.deepEqual((await started.client.factories()).factories.map(({ name, status }) => [name, status]).sort(), [["other", "ready"], ["watcher", "refused"]]);
  for (const id of other.runs) assert.match(answerOf(await started.runtime.waitForRun(id, { timeoutMs: 30_000 })).last, /first|second/);
  await assert.rejects(say(started, ours.agent.id, "hello"), /Factory "watcher" can't be used right now/);
  const waiting = (await started.runtime.listRuns("watcher/one")).filter(({ status }) => status === "pending");
  assert.deepEqual(waiting.map(({ id, agent }) => [id, agent]).reverse(), ours.runs.map((id) => [id, "watcher/one"]));
  assert.equal(await started.runtime.cancel(ours.runs[1]!), true);

  // A version that the registry has everything for.
  await started.client.addFactory(plain("[]"));
  assert.match(answerOf(await started.runtime.waitForRun(ours.runs[0]!, { timeoutMs: 30_000 })).last, /first/);
  assert.equal((await started.runtime.getRun(ours.runs[1]!))?.status, "cancelled");
  await until("the sleep to be handled", async () => await woken() === "completed" || undefined);
  assert.equal((await started.runtime.listRuns("watcher/one")).filter((run) => run.status === "completed" && JSON.stringify(run.input).includes("Wake up.")).length, 1);
});

test("who may add one, and what it may bring", async (t) => {
  const started = await start("rules");
  t.after(started.stop);
  const { client, url } = started;
  const add = (name: string, more: Record<string, string>) => client.addFactory({ name, files: { ...files(), ...more }, env: { REPO: "x" } });
  await assert.rejects(add("a", { "tools/peek.tool.ts": "export default {}" }), refused(/tools\/peek\.tool\.ts is code.*factories: \{ code: true \}/));
  await assert.rejects(add("a", { "../b/x.md": "x" }), refused(/"\.\.\/b\/x\.md" can't be the path of a file/));
  await assert.rejects(add("a", { "more/factory.yaml": "x" }), refused(/would be another factory/));
  await assert.rejects(add("..", {}), /can't be the name of a factory|was not found/);
  await assert.rejects(client.addFactory({ name: "a", files: { "x.md": "x" } }), refused(/It takes one factory\.yaml/));
  await assert.rejects(client.addFactory({ name: "a", files: { "factory.yaml": watcher().replace("./manners.md", "../../../../secret.md") }, env: { REPO: "x" } }), refused(/is outside of this factory's folder/));
  assert.deepEqual((await client.factories()).factories, []);

  // By another name that leads here, as a page of another site could have it.
  const { request } = await import("node:http");
  const status = await new Promise<number>((done, fail) => {
    const asked = request(`${url}/api/factories/a`, { method: "PUT", headers: { host: "somebody.example", "content-type": "application/json" } }, (response) => { response.resume(); done(response.statusCode!); });
    asked.on("error", fail);
    asked.end(JSON.stringify({ files: files(), env: { REPO: "x" } }));
  });
  assert.equal(status, 421);
  assert.equal((await fetch(`${url}/api/factories/a`, { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" })).status, 400);
});

const ways = { ...waysToRun, "a process for each run of its agents, next to threads": { ...waysToRun["threads that runs share"], ownProcess: ["watcher/one"] } };
for (const [where, execution] of Object.entries(ways)) test(`one that brings code runs it with what it was given, and a run keeps the version it began with, in ${where}`, async (t) => {
  const started = await start(`code-${execution.mode}-${execution.threads}-${execution.ownProcess?.length ?? 0}`, { code: true, execution });
  t.after(started.stop);
  const { client, runtime } = started;
  assert.equal((await client.factories()).adds, "code");
  const zod = `import { createRequire } from "node:module";\nconst { z } = createRequire(${JSON.stringify(fileURLToPath(import.meta.url))})("zod");`;
  const peek = (await readFile(join(project, "agents/reviewer/tools/peek.tool.ts"), "utf8")).replace('import { z } from "zod";', zod);
  const go = join(directory, `go-${Date.now()}`);
  // It takes its time, and says at the end what it found when it was loaded and what it finds now.
  const wait = (version: string) => `${zod}
import { existsSync } from "node:fs";
const whenLoaded = process.env.TONE;
export default { name: "wait", description: "Wait", inputSchema: z.object({}), async do() {
  console.log("waiting");
  while (!existsSync(${JSON.stringify(go)})) await new Promise((next) => setTimeout(next, 20));
  return { status: "success", data: ["${version}", whenLoaded, process.env.TONE, process.env.SEARCH_KEY ?? "none"].join(" ") };
} };`;
  const add = (version: string, TONE: string) => client.addFactory({
    name: "watcher", env: { REPO: "acme/api", TONE },
    files: { ...files({ tools: "[host:search-web, peek, wait]", every: "1h" }), "tools/peek.tool.ts": peek, "tools/wait.tool.ts": wait(version) },
  });
  await add("first", "dry");
  const agent = await client.agent("watcher/one").create({ id: "w1" });
  const { last } = await say(started, agent.id, "call peek {}");
  assert.match(last, /"whenLoaded":"none"/);
  assert.match(last, /"TONE":"dry"/);
  assert.doesNotMatch(last, /of-the-host/);

  const early = await runtime.send(agent.id, (await runtime.createConversation(agent.id)).id, "call wait {}");
  await until("the first version to be at work", async () => runtime.observability.list().some(({ runId, data }) => runId === early.id && JSON.stringify(data).includes("waiting")) || undefined);
  await add("second", "warm");
  await writeFile(go, "");
  assert.match(answerOf(await runtime.waitForRun(early.id, { timeoutMs: 30_000 })).last, /first dry dry none/);
  assert.match((await say(started, agent.id, "call wait {}")).last, /second warm warm none/);
  assert.match((await say(started, agent.id, "call search_web {\"query\":\"x\"}")).last, /of-the-host/);
  assert.equal(process.env.SEARCH_KEY, "of-the-host");
});

test("the command line adds a folder and removes it again", async (t) => {
  const started = await start("cli");
  t.after(started.stop);
  const folder = join(directory, "watcher");
  await mkdir(folder);
  for (const [path, text] of Object.entries({ ...files(), ".env": "SECRET=stays-here" })) await writeFile(join(folder, path), text);
  // In a project of its own, which says where Foundry runs.
  const here = join(directory, "elsewhere");
  await mkdir(here);
  const { hostname, port } = new URL(started.url);
  for (const [path, text] of Object.entries({
    "package.json": JSON.stringify({ type: "module" }),
    "foundry.config.ts": `export default { server: { host: "${hostname}", port: ${port} as number } };`,
    ".env.local": "TONE=a=b",
  })) await writeFile(join(here, path), text);
  const cli = async (...args: string[]) => {
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), resolve(project, "../../../src/cli.ts"), ...args], { cwd: here, env: { ...process.env, REPO: "acme/api" } });
    let said = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk: Buffer) => { said += String(chunk); });
    const [code] = await once(child, "close") as [number];
    return { code, said };
  };
  const [lacking, unset] = await Promise.all([cli("add", folder), cli("add", folder, "--env", "NOT_SET")]);
  assert.equal(lacking.code, 1);
  assert.match(lacking.said, /watcher\/factory\.yaml can't be used:\n {2}line 3, env\.REPO: Nobody has given this factory REPO/);
  assert.match(unset.said, /NOT_SET isn't set here, nor in \.env or \.env\.local of this folder\. Write --env NOT_SET=… to give it a value\./);
  const about = "  agents: watcher/one\n  env: REPO, TONE\n  from registries: host:github, host:is-urgent, host:pulls, host:review, host:search-web\n";
  assert.equal((await cli("add", "--check", folder, "--env", "REPO", "--env", "TONE")).said, `watcher can be added. Nothing has changed yet.\n${about}`);
  assert.match((await cli("list")).said, /^There are no factories\.\nhost \(.*\) offers:\n/);
  const added = await cli("add", folder, "--env", "REPO", "--env", "TONE");
  assert.equal(added.code, 0, added.said);
  assert.equal(added.said, `watcher is added, and runs.\n${about}`);
  assert.deepEqual(JSON.parse(await readFile(join(directory, "cli/added/watcher/current.json"), "utf8")).env, { REPO: "acme/api", TONE: "a=b" });
  assert.doesNotMatch(added.said, /acme\/api|stays-here/);
  assert.equal((await cli("add", folder)).said, `watcher is replaced, and runs with its new files.\n${about}`);
  assert.ok((await cli("list")).said.startsWith(`watcher (added)\n${about}host (`));
  assert.match((await cli("remove", "watcher")).said, /^watcher is removed\./);
  assert.equal((await cli("remove", "watcher")).said, '\n  Foundry factory "watcher" was not found.\n\n');
  // Port 9 is for throwing things away, and nobody listens there.
  const nobody = await cli("list", "--url", "http://127.0.0.1:9");
  assert.equal(nobody.code, 1);
  assert.match(nobody.said, /^\nNo Foundry answers at http:\/\/127\.0\.0\.1:9\. Start it with npx glove-foundry dev, or say where it runs with --url\. \(.*\)\n\n$/);
});
