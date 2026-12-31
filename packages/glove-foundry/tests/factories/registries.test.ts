// Registries: a factory points to what is in one by name, and it works with
// what the registry has, which the factory never sees. `host` is the project's
// own, and others are packages.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { checkFactories } from "../../src/check.js";
import { FactoryError, loadFactory } from "../../src/factories/index.js";
import { placesOf, Registries, type FoundryRegistriesConfig } from "../../src/factories/registries.js";
import { bindFileIdentity } from "../../src/identity.js";
import { install } from "../../src/index.js";
import { FoundryRuntime } from "../../src/runtime.js";
import { waysToRun } from "../support/ways-to-run.js";
import { discoverProject } from "../../src/discovery.js";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/factory-host");
const agentsDir = join(project, "agents");
const registries = { host: join(project, "host") };
let directory: string;

/** A project with a factory at its root, a registry of its own, and one that is installed. */
const composed = resolve(project, "../registry-project");
const both = { host: "./registry", acme: { from: "@acme/registry", env: { ACME_KEY: "of-acme" } } };
const listings = (rootDir: string, config: FoundryRegistriesConfig) => new Registries(placesOf(rootDir, config)).listings();

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "glove-factory-host-"));
  process.env.SEARCH_KEY = "of-the-host";
  await mkdir(join(composed, "node_modules/@acme"), { recursive: true });
  await symlink(join(composed, "acme"), join(composed, "node_modules/@acme/registry"), "junction");
});
after(async () => {
  for (const name of ["SEARCH_KEY", "FACTORY_HOST_TEST_DIRECTORY"]) delete process.env[name];
  await rm(directory, { recursive: true, force: true });
  await rm(join(composed, "node_modules"), { recursive: true, force: true });
});

let reads = 0;
/** The application, with a store of its own. */
async function applicationIn(folder: string) {
  process.env.FACTORY_HOST_TEST_DIRECTORY = folder;
  return (await import(`../fixtures/factory-host/foundry.application.js?read=${++reads}`) as typeof import("../fixtures/factory-host/foundry.application.js")).default;
}

const problemsOf = async (file: string, options: Parameters<typeof loadFactory>[1]): Promise<string[]> => {
  const error = await loadFactory(join(agentsDir, file), { agentsDir, ...options }).then((factory) => factory.agents()).then(() => undefined, (cause: unknown) => cause);
  assert.ok(error instanceof FactoryError, String(error));
  return error.problems.map(({ path, message }) => `${path}: ${message}`);
};

test("a registry says what it offers", async () => {
  assert.deepEqual(await listings(project, {}), [{ name: "host", from: "./host", offers: [
    { kind: "action", ref: "host:review", description: "Review a pull request" },
    { kind: "app", ref: "host:github", description: "Repositories and their pull requests" },
    { kind: "predicate", ref: "host:is-urgent", description: "Whether the title says that it is urgent, and the host's key is there to tell" },
    { kind: "tool", ref: "host:search-web", description: "Search the web with the host's key" },
    { kind: "transmission", ref: "host:pulls", description: "Pull requests as they are opened" },
  ] }]);
  assert.deepEqual(await listings(directory, {}), [{ name: "host", from: "./host", offers: [] }]);
  assert.deepEqual((await listings(composed, both)).map(({ name, offers }) => [name, offers.map(({ ref }) => ref)]), [
    ["host", ["host:look-up"]],
    ["acme", ["acme:tracker", "acme:translate", "acme:issues"]],
  ]);
});

test("a registry that isn't there says why, and only what points to it can't be used", async () => {
  const problems = (await listings(composed, { gone: "./gone", none: "@acme/none", registry: "registry", away: { from: "./actions" } })).map(({ name, problem }) => `${name}: ${problem ?? ""}`);
  assert.deepEqual(problems, [
    "host: ",
    'gone: The registry "gone" (./gone) can\'t be used. There is no folder ./gone.',
    'none: The registry "none" (@acme/none) can\'t be used. The package @acme/none isn\'t installed.',
    'registry: The registry "registry" (registry) can\'t be used. The package registry isn\'t installed. For the folder, write "./registry".',
    "away: ",
  ]);
  assert.throws(() => placesOf(composed, { "Acme": "./registry" }), /"Acme" can't be the name of a registry/);

  const { factories, refused, agents } = await discoverProject({ agentsDir: join(composed, "agents"), rootDir: composed, registries: { host: "./registry" } });
  assert.deepEqual([factories, agents.map(({ route }) => route), refused.map(({ folder }) => folder)], [[], ["support"], ["."]]);
  assert.match(refused[0]!.error.message, /tools\[2\].*There is no registry "acme"\. There is "host"\. Others go into registries in foundry\.config\.ts\./);

  // A package can bring a glove-foundry of its own. Those that are older than this one keep identities to themselves.
  const other = await import("../../src/identity.js?other" as string) as typeof import("../../src/identity.js");
  const theirs = other.fileIdentified({}, "application");
  bindFileIdentity(theirs, "github", "application");
  assert.equal(theirs.id, "github");
  const foreign = Object.defineProperty({}, "id", { get: () => { throw new Error("not bound"); } });
  assert.throws(() => bindFileIdentity(foreign, "github", "application"), /"github" was made with another glove-foundry .* peerDependencies/);
});

test("a factory at the root of a project makes agents of the project's definitions", async () => {
  const options = { agentsDir: join(composed, "agents"), rootDir: composed, registries: both };
  const { factories, refused } = await discoverProject(options);
  assert.deepEqual(refused.map(({ error }) => error.message), []);
  assert.deepEqual(factories.map(({ folder, uses, agents }) => [folder, uses, agents.map(({ route, relativePath }) => [route, relativePath])]), [
    [".", ["acme:issues", "acme:tracker", "acme:translate", "host:look-up"], [["lead", "factory.yaml"]]],
  ]);
  // There can be a factory and no agents directory.
  assert.equal((await discoverProject({ ...options, agentsDir: join(composed, "nothing") })).factories.length, 1);
  assert.match((await discoverProject({ ...options, factories: { ".": { env: { TOEN: "x" } } } })).refused[0]!.error.message, /TOEN/);

  const { ok, lines } = await checkFactories(options);
  assert.equal(ok, true, lines.join("\n"));
  assert.deepEqual(lines, [
    "factory.yaml",
    "  env: TONE (its default)",
    "  from registries: acme:issues, acme:tracker, acme:translate, host:look-up",
    "  lead  Uses tools of its own, of the project and of a package",
    "    tools: greet, look_up, translate",
    "    starts with: tracker",
    "    playbooks: while their apps are installed",
    // It looks for them to show that it doesn't find them.
    "  warning: tools/greet.tool.ts, line 3, reads SEARCH_KEY, and this factory isn't given it. Add SEARCH_KEY to its env.",
    "  warning: tools/greet.tool.ts, line 3, reads ACME_KEY, and this factory isn't given it. Add ACME_KEY to its env.",
    "host (./registry) offers:",
    "  tool: host:look-up",
    "acme (@acme/registry) offers:",
    "  app: acme:tracker",
    "  tool: acme:translate",
    "  transmission: acme:issues",
  ]);
});

test("two registries can have things with one name, which one agent can't tell apart", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "glove-same-names-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "package.json"), '{ "type": "module" }');
  const config = { acme: { from: join(composed, "acme/definitions") }, other: { from: join(root, "other") } };
  await cp(join(composed, "acme/definitions"), join(root, "other"), { recursive: true });
  for (const file of ["apps/tracker.app.ts", "transmissions/issues.transmission.ts"]) {
    const path = join(root, "other", file);
    await writeFile(path, (await readFile(path, "utf8")).replace(/"[./]+\/src\/index\.js"/, JSON.stringify(resolve(project, "../../../src/index.ts"))));
  }
  await symlink(resolve(project, "../../../node_modules"), join(root, "node_modules"), "junction");
  const agent = (name: string, more: string) => `  ${name}:\n    description: One\n    model: { provider: anthropic, model: x }\n    systemPrompt: Hi.\n${more}`;
  const refusedWith = async (agents: string) => {
    await writeFile(join(root, "factory.yaml"), `agents:\n${agents}`);
    const { refused, factories } = await discoverProject({ agentsDir: join(root, "agents"), rootDir: root, registries: config });
    assert.equal(refused.length + factories.length, 1);
    return refused[0]?.error.message ?? "";
  };
  const one = await refusedWith(agent("one", "    tools: [acme:translate, other:translate]\n    installations: [{ app: acme:tracker, config: { project: a } }, { app: other:tracker, config: { project: a } }]\n"));
  assert.match(one, /tools\[1\]: "other:translate" and "acme:translate" are both "translate" to the model, which can't tell them apart\./);
  assert.match(one, /installations\[1\]: "other:tracker" is another app "tracker" than the one that this agent has already\./);
  assert.equal(await refusedWith(agent("one", "    tools: [acme:translate]\n") + agent("two", "    tools: [other:translate]\n")), "");
  const app = (registry: string) => `    installations: [{ app: ${registry}:tracker, config: { project: a } }]\n`;
  assert.match(await refusedWith(agent("one", app("acme")) + agent("two", app("other"))), /There is more than one transmission "issues", in different apps\./);
});

test("a factory only loads where what it points to is there", async () => {
  const factory = await loadFactory(join(agentsDir, "reviewer/factory.yaml"), { agentsDir, registries });
  assert.deepEqual([...(await factory.agents()).keys()], ["one"]);
  assert.deepEqual([...factory.uses()], ["host:github", "host:is-urgent", "host:pulls", "host:search-web"]);

  assert.deepEqual(await problemsOf("broken/factory.yaml", { registries }), [
    'agents.one.tools[0]: The registry "host" has no tool "serach-web". It has "host:search-web".',
    'agents.one.tools[1]: The registry "host" has no tool "github". It has "host:search-web".',
    'agents.one.installations[0]: The registry "host" has no app "gitlab". It has "host:github".',
  ]);
  assert.match((await problemsOf("broken/factory.yaml", { rootDir: directory }))[0]!, /The registry "host" has no tool "serach-web"\. It has none\. One goes into host\/tools\/serach-web\.tool\.ts\./);
});

test("check says what a factory takes from registries, and what else there is", async () => {
  const { ok, lines } = await checkFactories({ agentsDir: join(agentsDir, "reviewer"), rootDir: project });
  assert.equal(ok, true, lines.join("\n"));
  assert.ok(lines.includes("  from registries: host:github, host:is-urgent, host:pulls, host:search-web"), lines.join("\n"));
  assert.deepEqual(lines.slice(-6), ["host (./host) offers:", "  action: host:review", "  app: host:github", "  predicate: host:is-urgent", "  tool: host:search-web", "  transmission: host:pulls"]);
  const all = await checkFactories({ agentsDir, rootDir: project });
  assert.equal(all.ok, false);
  assert.match(all.lines.join("\n"), /agents\/broken\/factory\.yaml can't be used/);
});

for (const [where, execution] of Object.entries(waysToRun)) test(`one that can't be used stops nobody else, and the host's code works with what the host has, in ${where}`, async (t) => {
  const application = await applicationIn(join(directory, "used", where));
  const runtime = await FoundryRuntime.discover({
    rootDir: directory,
    agentsDir,
    application,
    applicationFilePath: join(project, "foundry.application.ts"),
    config: { registries, execution },
  });
  t.after(() => runtime.stop());
  await runtime.start();

  const states = runtime.factories();
  assert.deepEqual(states.map(({ name, origin, status }) => [name, origin, status]).sort(), [["broken", "project", "refused"], ["reviewer", "project", "ready"]]);
  assert.equal(states.find(({ name }) => name === "broken")!.problems?.length, 3);
  assert.equal(runtime.observability.list().filter(({ type }) => type === "factory.refused").length, 1);
  await assert.rejects(runtime.createAgent("broken/one"), /Factory "broken" can't be used right now: The registry "host" has no tool "serach-web"/);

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

for (const [where, execution] of Object.entries(waysToRun)) test(`the code of a package works with what the package was given, next to the project's and the factory's, in ${where}`, async (t) => {
  const application = await applicationIn(join(directory, "composed", where));
  const runtime = await FoundryRuntime.discover({
    rootDir: composed,
    agentsDir: join(composed, "agents"),
    application,
    applicationFilePath: join(composed, "foundry.application.ts"),
    config: { registries: both, execution },
  });
  t.after(() => runtime.stop());
  await runtime.start();
  assert.deepEqual(runtime.factories().map(({ name, status, agents }) => [name, status, agents]), [[".", "ready", ["lead"]]]);
  assert.deepEqual((await runtime.registries()).map(({ name, offers }) => [name, offers.length]), [["host", 1], ["acme", 3]]);

  const tracker = runtime.registry.capabilities.applications.find(({ id }) => id === "tracker")!;
  const agent = await runtime.createAgent("lead", { id: "lead", installations: [{ ...install(tracker, { project: "shop" }), accountId: "acme-account" }] });
  const call = async (name: string) => {
    const { id } = await runtime.send(agent.id, (await runtime.createConversation(agent.id)).id, `call ${name} {}`);
    const run = await runtime.waitForRun(id, { timeoutMs: 60_000 });
    assert.equal(run?.status, "completed", JSON.stringify(run?.error ?? run));
    const { value } = run.output as { value: string | { messages: { text: string }[] } };
    return (JSON.parse(typeof value === "string" ? value : value.messages.at(-1)!.text) as { result: { data: unknown } }).result.data;
  };
  const [greet, lookUp, translate, issues] = await Promise.all(["greet", "look_up", "translate", "list_issues"].map(call));
  const [host, acme, factory] = [["of-the-host", "none", "none"], ["none", "of-acme", "none"], ["none", "none", "kind"]];
  assert.deepEqual(greet, { from: "the root", whenLoaded: factory, now: factory });
  assert.deepEqual(lookUp, { from: "the project's registry", whenLoaded: host, now: host });
  assert.deepEqual(translate, { from: "the package", whenLoaded: acme, now: acme });
  assert.deepEqual(issues, { config: { project: "shop" }, session: "acme-account with of-the-host", now: ["of-acme", "none"] });

  // Its transmission works where Foundry runs, and finds the same.
  await runtime.putRoute({ id: "issues", direction: "inbound", transmissionId: "issues", visibility: "workspace", enabled: true, config: {} } as never);
  await runtime.dispatchInbound({ routeId: "issues", eventId: "1", threadKey: "a", raw: { title: "It breaks" } });
  const heard = async () => (await runtime.listRuns("lead")).map(({ input }) => JSON.stringify(input)).find((input) => input.includes("It breaks"));
  for (const end = Date.now() + 20_000; Date.now() < end && !await heard(); await new Promise((next) => setTimeout(next, 50)));
  assert.match((await heard()) ?? "", /It breaks, heard with of-acme and none/);
});
