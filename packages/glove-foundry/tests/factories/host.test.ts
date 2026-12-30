// What the host offers to factories: a factory points to it by name, and it
// works with what the host has, which the factory never sees.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { checkFactories } from "../../src/check.js";
import { FactoryError, loadFactory } from "../../src/factories/index.js";
import { Host } from "../../src/factories/host.js";
import { install } from "../../src/index.js";
import { FoundryRuntime } from "../../src/runtime.js";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/factory-host");
const agentsDir = join(project, "agents");
const hostDir = join(project, "host");
let directory: string;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "glove-factory-host-"));
  Object.assign(process.env, { SEARCH_KEY: "of-the-host", FACTORY_HOST_TEST_DIRECTORY: directory });
});
after(async () => {
  delete process.env.SEARCH_KEY;
  await rm(directory, { recursive: true, force: true });
});

const problemsOf = async (file: string, options: Parameters<typeof loadFactory>[1]): Promise<string[]> => {
  const error = await loadFactory(join(agentsDir, file), { agentsDir, ...options }).then((factory) => factory.agents()).then(() => undefined, (cause: unknown) => cause);
  assert.ok(error instanceof FactoryError, String(error));
  return error.problems.map(({ path, message }) => `${path}: ${message}`);
};

test("a host says what it offers", async () => {
  assert.deepEqual(await new Host(hostDir).offers(), [
    { kind: "action", ref: "host:review", description: "Review a pull request" },
    { kind: "app", ref: "host:github", description: "Repositories and their pull requests" },
    { kind: "predicate", ref: "host:is-urgent", description: "Whether the title says that it is urgent, and the host's key is there to tell" },
    { kind: "tool", ref: "host:search-web", description: "Search the web with the host's key" },
    { kind: "transmission", ref: "host:pulls", description: "Pull requests as they are opened" },
  ]);
  assert.deepEqual(await new Host().offers(), []);
});

test("a factory only loads where what it points to is there", async () => {
  const factory = await loadFactory(join(agentsDir, "reviewer/factory.yaml"), { agentsDir, hostDir });
  assert.deepEqual([...(await factory.agents()).keys()], ["one"]);
  assert.deepEqual([...factory.fromHost()].sort(), ["host:github", "host:is-urgent", "host:pulls", "host:search-web"]);

  assert.deepEqual(await problemsOf("broken/factory.yaml", { hostDir }), [
    'agents.one.tools[0]: This host offers no tool "serach-web". It offers "host:search-web".',
    'agents.one.tools[1]: This host offers no tool "github". It offers "host:search-web".',
    'agents.one.installations[0]: This host offers no app "gitlab". It offers "host:github".',
  ]);
  assert.match((await problemsOf("broken/factory.yaml", {}))[0]!, /This host offers no tool "serach-web"\. It offers none\. One goes into tools\/serach-web\.tool\.ts of the project that Foundry runs\./);
});

test("check says what a factory takes from the host, and what else there is", async () => {
  const { ok, lines } = await checkFactories({ agentsDir: join(agentsDir, "reviewer"), hostDir, rootDir: project });
  assert.equal(ok, true, lines.join("\n"));
  assert.ok(lines.includes("  from the host: host:github, host:is-urgent, host:pulls, host:search-web"), lines.join("\n"));
  assert.deepEqual(lines.slice(-6), ["The host offers:", "  action: host:review", "  app: host:github", "  predicate: host:is-urgent", "  tool: host:search-web", "  transmission: host:pulls"]);
  const all = await checkFactories({ agentsDir, hostDir, rootDir: project });
  assert.equal(all.ok, false);
  assert.match(all.lines.join("\n"), /agents\/broken\/factory\.yaml can't be used/);
});

test("one that can't be used stops nobody else, and the host's code works with what the host has", async (t) => {
  const runtime = await FoundryRuntime.discover({
    rootDir: directory,
    agentsDir,
    application: (await import("../fixtures/factory-host/foundry.application.js")).default,
    applicationFilePath: join(project, "foundry.application.ts"),
    config: { hostDir, execution: { pollIntervalMs: 25, idlePollIntervalMs: 25 } },
  });
  t.after(() => runtime.stop());
  await runtime.start();

  const states = runtime.factories();
  assert.deepEqual(states.map(({ name, origin, status }) => [name, origin, status]).sort(), [["broken", "project", "refused"], ["reviewer", "project", "ready"]]);
  assert.equal(states.find(({ name }) => name === "broken")!.problems?.length, 3);
  assert.equal(runtime.observability.list().filter(({ type }) => type === "factory.refused").length, 1);
  await assert.rejects(runtime.createAgent("broken/one"), /Factory "broken" can't be used right now: This host offers no tool "serach-web"/);

  await runtime.putRoute({ id: "pages", direction: "inbound", transmissionId: "pages", visibility: "workspace", enabled: true, config: {} } as never);
  const [pager] = (await runtime.agents.find(({ route }) => route === "reviewer/one")!.definition.installations!).filter(({ id }) => id === "pager");
  const github = runtime.registry.capabilities.applications.find(({ id }) => id === "github")!;
  const agent = await runtime.createAgent("reviewer/one", { id: "reviewer", installations: [{ ...install(github, { repo: "acme/api" }), accountId: "acme-account" }, pager!] });
  const plain = await runtime.createAgent("plain", { id: "plain" });
  const call = async (agentId: string, name: string) => {
    const { id } = await runtime.send(agentId, (await runtime.createConversation(agentId)).id, `call ${name} ${name === "search_web" ? '{"query":"x"}' : "{}"}`);
    const run = await runtime.waitForRun(id, { timeoutMs: 60_000 });
    assert.equal(run?.status, "completed", JSON.stringify(run?.error ?? run));
    const { value } = run.output as { value: string | { messages: { text: string }[] } };
    return (JSON.parse(typeof value === "string" ? value : value.messages.at(-1)!.text) as { result: { data: unknown } }).result.data;
  };
  const [peeked, searched, pulls, ofPlain] = await Promise.all([call(agent.id, "peek"), call(agent.id, "search_web"), call(agent.id, "list_pulls"), call(plain.id, "search_web")]);
  assert.deepEqual(peeked, { whenLoaded: "none", SEARCH_KEY: "none", imported: "none", started: "none", all: false, TONE: "kind" });
  assert.deepEqual(searched, { query: "x", whenLoaded: "of-the-host", SEARCH_KEY: "of-the-host", TONE: "none" }, "the factory's variables aren't the host's either");
  assert.deepEqual(pulls, { config: { repo: "acme/api" }, session: "acme-account with of-the-host", key: "of-the-host" });
  assert.deepEqual(ofPlain, searched);

  // A connection of the factory's own and its transmission work where Foundry runs, and find what a run of it finds.
  const isPaged = async () => (await runtime.listRuns("reviewer/one")).find(({ input }) => JSON.stringify(input).includes("Heard with"));
  for (const end = Date.now() + 20_000; Date.now() < end && !await isPaged(); await new Promise((next) => setTimeout(next, 50)));
  assert.match(JSON.stringify((await isPaged())?.input), /Heard with kind and none, written with kind and none/);
});
