// What Foundry passes down to a factory: what the file does with it, and what
// the code of its agents finds in process.env.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { applicationInFiles } from "../../src/default-application.js";
import { checkFactories } from "../../src/check.js";
import { discoverAgents } from "../../src/discovery.js";
import { FactoryError, loadFactory, type FoundryEnvironment, type FoundryFactoriesConfig } from "../../src/factories/index.js";
import { FoundryRuntime } from "../../src/runtime.js";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/factory-env");
const agentsDir = join(project, "agents");
const factories: FoundryFactoriesConfig = { support: { env: { TONE: "warm", CITY: undefined } }, research: { env: { RESEARCH_KEY: "for-research-only" } } };

let directory: string;
let count = 0;

before(async () => { directory = await mkdtemp(join(tmpdir(), "glove-factory-env-")); });
after(() => rm(directory, { recursive: true, force: true }));

const agent = `
agents:
  one:
    description: One agent
    model: { provider: openrouter, model: "{{env.MODEL}}" }
    systemPrompt: You are one.
`;

async function read(yaml: string, env: FoundryEnvironment = {}, own?: FoundryEnvironment) {
  const agents = join(directory, String(++count));
  const file = join(agents, "team/factory.yaml");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, yaml);
  return loadFactory(file, { agentsDir: agents, env, ...(own ? { factories: { team: { env: own } } } : {}) });
}

async function problemsOf(...args: Parameters<typeof read>): Promise<string[]> {
  const error = await read(...args).then((factory) => factory.agents()).then(() => undefined, (cause: unknown) => cause);
  assert.ok(error instanceof FactoryError, String(error));
  return error.problems.map(({ line, path, message }) => `${line} ${path}: ${message}`);
}

test("what is for one factory comes before Foundry's environment, and that before the default", async () => {
  const yaml = `env: { MODEL: small }${agent}`;
  const model = async (...[env, own]: [FoundryEnvironment?, FoundryEnvironment?]) => (await read(yaml, env, own)).env.MODEL;
  assert.equal(await model(), "small");
  assert.equal(await model({ MODEL: "" }), "small", "an empty one counts as not set");
  assert.equal(await model({ MODEL: "large" }), "large");
  assert.equal(await model({ MODEL: "large" }, { MODEL: "huge" }), "huge");
  assert.equal(await model({ MODEL: "large" }, { MODEL: undefined }), "large");
});

test("a value is filled in wherever the file has a place for it, as what its default is", async () => {
  const factory = await read(`
env: { MODEL: small, TURNS: 4, ON: false, WHO: { optional: true }, UNUSED: { optional: true, description: Not needed } }
agents:
  one:
    description: Runs on {{env.MODEL}}, for {{env.WHO ?? anybody}}
    tags: ["{{env.MODEL}}", "\\\\{{env.MODEL}}"]
    model: { provider: openrouter, model: x }
    systemPrompt: "{{env.MODEL}} for {{context.company}}"
    maxTurns: "{{env.TURNS}}"
    serverMode: "{{env.ON}}"
`, { TURNS: "012", ON: "true", OTHER: "not taken" });
  const one = await factory.agent("one");
  assert.deepEqual([one.description, one.tags, one.maxTurns, one.serverMode], ["Runs on small, for anybody", ["small", "\\{{env.MODEL}}"], 12, true]);
  assert.equal(typeof one.systemPrompt, "function", "the rest of it depends on the agent");
  assert.deepEqual(factory.env, { MODEL: "small", TURNS: "012", ON: "true" });
  assert.deepEqual(factory.variables, [
    { name: "MODEL", from: "default" }, { name: "TURNS", from: "foundry" }, { name: "ON", from: "foundry" }, { name: "WHO" }, { name: "UNUSED", description: "Not needed" },
  ]);
});

test("what is missing shows once, with everything else that is wrong", async () => {
  assert.deepEqual(await problemsOf(`env:
  MODEL:
  TURNS: 4
  WHO: { optional: true }
agents:
  one:
    description: One agent
    model: { provider: "{{env.MODEL}}", model: "{{env.MODLE}}" }
    systemPrompt: You are {{env.WHO}}.
    maxTurns: "{{env.TURNS}}"
    toolz: []
`, { TURNS: "a-secret" }, { MODELS: "x" }), [
    "2 env.MODEL: Foundry has no MODEL to pass down. Set it where Foundry starts, such as in .env, or give it a default here.",
    '2 env.MODELS: Foundry passes MODELS to this factory, which doesn\'t take it. There are "MODEL", "TURNS", "WHO".',
    "3 env.TURNS: TURNS has to be a number, as its default is.",
    '8 agents.one.model.model: There is no variable "MODLE" in env. There are "MODEL", "TURNS", "WHO".',
    "9 agents.one.systemPrompt: Nobody has set WHO, which is optional. Give the text something to say without it: {{env.WHO ?? …}}.",
    '11 agents.one.toolz: There is no field "toolz" here.',
  ]);
});

test("the names in env, and how they are written", async () => {
  assert.match((await problemsOf(`env: { MODEL: x, MY-KEY: a }${agent}`)).join("\n"), /^1 env\.MY-KEY: Use letters, digits and underscores/);
  assert.match((await problemsOf(`env: { MODEL: x, STATION_ID: a }${agent}`)).join("\n"), /STATION_ID: Names that begin with .* are Foundry's own/);
  assert.match((await problemsOf(`env: { MODEL: { defualt: x } }${agent}`, { MODEL: "y" })).join("\n"), /env\.MODEL\.defualt: There is no field "defualt" here/);
  assert.match((await problemsOf(agent))[0]!, /There is no variable "MODEL" in env\. List it in the file's env first\.$/);
  assert.match((await problemsOf(`env: { MODEL: [x] }${agent}`)).join("\n"), /^1 env\.MODEL: This isn't one of the ways to write it\.$/);
  assert.match((await problemsOf(`env: { MODEL: x }${agent.replace('"{{env.MODEL}}"', "{{env.MODEL}}")}`))[0]!, /^5 agents\.one\.model\.model: Put quotes around/);
});

test("discovery passes to each factory what is its own", async () => {
  const agents = await discoverAgents({ agentsDir, env: { DESK_URL: "https://desk.test", TONE: "loud" }, factories });
  const envOf = (name: string) => agents.find(({ route }) => route === name)?.env;
  assert.deepEqual(envOf("support/desk"), { DESK_URL: "https://desk.test", TONE: "warm", TURNS: "4" });
  assert.deepEqual(envOf("research/reader"), { TONE: "loud", RESEARCH_KEY: "for-research-only" });
  assert.deepEqual(envOf("support/desk/workers/reader"), { DESK_URL: "https://desk.test", TURNS: "4", TONE: "loud", RESEARCH_KEY: "for-research-only" });
  assert.equal(envOf("plain"), undefined);
  await assert.rejects(discoverAgents({ agentsDir, factories: { suport: { env: {} } } }), /foundry\.config\.ts can't be used:\n {2}factories\.suport: There is no factory in this folder of the agents directory\. There are "research", "support"\./);
});

test("check names the variables, and never what is in them", async () => {
  process.env.DESK_URL = "https://desk.test";
  const { ok, lines } = await checkFactories(agentsDir, project, { ...factories, support: { env: { TONE: "warm-secret" } } });
  assert.equal(ok, true, lines.join("\n"));
  assert.ok(lines.includes("  env: DESK_URL, TONE, TURNS (its default), CITY (not set)"), lines.join("\n"));
  assert.ok(lines.includes("  env: TONE (its default), RESEARCH_KEY"));
  assert.doesNotMatch(lines.join("\n"), /warm-secret|for-research-only/);
});

test("the code of a run finds its own factory's environment in process.env, and nobody else's", async (t) => {
  Object.assign(process.env, { DESK_URL: "https://desk.test", FACTORY_ENV_TEST_DIRECTORY: directory });
  const runtime = await FoundryRuntime.discover({
    rootDir: directory,
    agentsDir,
    application: applicationInFiles(directory),
    applicationFilePath: join(project, "foundry.application.ts"),
    config: { execution: { pollIntervalMs: 25, idlePollIntervalMs: 25 }, factories },
  });
  t.after(() => runtime.stop());
  await runtime.start();
  const say = async (agentId: string, message: string) => {
    const { id } = await runtime.send(agentId, (await runtime.createConversation(agentId)).id, message);
    const run = await runtime.waitForRun(id, { timeoutMs: 60_000 });
    assert.equal(run?.status, "completed", JSON.stringify(run?.error ?? run));
    const { value } = run.output as { value: string | { messages: { text: string }[] } };
    return JSON.parse(typeof value === "string" ? value : value.messages.at(-1)!.text) as { system: string; result?: { data: unknown } };
  };
  const environment = async (agentId: string) => (await say(agentId, "call read_env {}")).result?.data;

  const desk = await runtime.createAgent("support/desk", { id: "desk", context: { company: "Acme" } });
  const plain = await runtime.createAgent("plain", { id: "plain" });
  const [prompt, ofDesk, ofReader, ofSecond, ofPlain] = await Promise.all([
    say(desk.id, "hello"),
    environment(desk.id),
    runtime.subagent(desk.id, "reader").then(({ id }) => environment(id)),
    runtime.subagent(desk.id, "second").then(({ id }) => environment(id)),
    environment(plain.id),
  ]);
  assert.match(prompt.system, /Be warm to Acme in any city\./);
  const own = { DESK_URL: "https://desk.test", TONE: "warm", TURNS: "4", toneWhenLoaded: "warm", toneOfApplication: "none" };
  assert.deepEqual(ofDesk, own);
  assert.deepEqual(ofSecond, own);
  assert.deepEqual(ofReader, { ...own, TONE: "dry", RESEARCH_KEY: "for-research-only" });
  assert.deepEqual(ofPlain, { DESK_URL: "https://desk.test", toneOfApplication: "none" });
  // The reader's tool says it out loud. Nothing else does.
  assert.doesNotMatch(JSON.stringify([runtime.manifest, runtime.observability.list().filter(({ agent }) => agent !== "support/desk/workers/reader")]), /for-research-only/);
});
