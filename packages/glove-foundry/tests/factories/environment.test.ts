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
import { MemoryObservabilityAdapter } from "../../src/observability.js";
import { waysToRun } from "../support/ways-to-run.js";
import { FoundryRuntime } from "../../src/runtime.js";

const project = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/factory-env");
const agentsDir = join(project, "agents");
const factories: FoundryFactoriesConfig = { support: { env: { DESK_URL: "https://desk.test", TONE: "warm", CITY: undefined } }, research: { env: { RESEARCH_KEY: "for-research-only" } } };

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

async function read(yaml: string, env: FoundryEnvironment = {}) {
  const agents = join(directory, String(++count));
  const file = join(agents, "team/factory.yaml");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, yaml);
  return loadFactory(file, { agentsDir: agents, factories: { team: { env } } });
}

async function problemsOf(...args: Parameters<typeof read>): Promise<string[]> {
  const error = await read(...args).then((factory) => factory.agents()).then(() => undefined, (cause: unknown) => cause);
  assert.ok(error instanceof FactoryError, String(error));
  return error.problems.map(({ line, path, message }) => `${line} ${path}: ${message}`);
}

test("a factory gets what it is given, or its default, and nothing that Foundry has", async () => {
  process.env.MODEL = "of-foundry";
  const model = async (env?: FoundryEnvironment) => (await read(`env: { MODEL: small }${agent}`, env)).env.MODEL;
  try {
    assert.equal(await model(), "small");
    assert.equal(await model({ MODEL: "" }), "small", "an empty one counts as not set");
    assert.equal(await model({ MODEL: undefined }), "small");
    assert.equal(await model({ MODEL: "large" }), "large");
    assert.deepEqual(await problemsOf(`env: { MODEL: }${agent}`), ["1 env.MODEL: Nobody has given this factory MODEL. Foundry has one, and passes on nothing by itself. Give it one with factories: { team: { env: { MODEL: process.env.MODEL } } } in foundry.config.ts, or a default here."]);
  } finally {
    delete process.env.MODEL;
  }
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
`, { TURNS: "012", ON: true });
  const one = await factory.agent("one");
  assert.deepEqual([one.description, one.tags, one.maxTurns, one.serverMode], ["Runs on small, for anybody", ["small", "\\{{env.MODEL}}"], 12, true]);
  assert.equal(typeof one.systemPrompt, "function", "the rest of it depends on the agent");
  assert.deepEqual(factory.env, { MODEL: "small", TURNS: "012", ON: "true" });
  assert.deepEqual(factory.variables, [
    { name: "MODEL", from: "default" }, { name: "TURNS", from: "given" }, { name: "ON", from: "given" }, { name: "WHO" }, { name: "UNUSED", description: "Not needed" },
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
`, { TURNS: "a-secret", MODELS: "x" }), [
    '2 env.MODEL: Nobody has given this factory MODEL. Give it one with factories: { team: { env: { MODEL: "…" } } } in foundry.config.ts, or a default here.',
    '2 env.MODELS: This factory is given MODELS, and doesn\'t take it. There are "MODEL", "TURNS", "WHO".',
    "3 env.TURNS: TURNS has to be a number, as its default is.",
    '8 agents.one.model.model: There is no variable "MODLE" in env. There are "MODEL", "TURNS", "WHO".',
    "9 agents.one.systemPrompt: Nobody has set WHO, which is optional. Give the text something to say without it: {{env.WHO ?? …}}.",
    '11 agents.one.toolz: There is no field "toolz" here. Did you mean "tools"?',
  ]);
});

test("the names in env, and how they are written", async () => {
  assert.match((await problemsOf(`env: { MODEL: x, MY-KEY: a }${agent}`)).join("\n"), /^1 env\.MY-KEY: Use letters, digits and underscores/);
  assert.match((await problemsOf(`env: { MODEL: x, STATION_ID: a }${agent}`)).join("\n"), /STATION_ID: Names that begin with .* are Foundry's own/);
  assert.match((await problemsOf(`env: { MODEL: { defualt: x } }${agent}`, { MODEL: "y" })).join("\n"), /env\.MODEL\.defualt: There is no field "defualt" here/);
  assert.match((await problemsOf(agent))[0]!, /There is no variable "MODEL" in env\. List it in the file's env first\.$/);
  assert.match((await problemsOf(`env: { MODEL: [x] }${agent}`)).join("\n"), /^1 env\.MODEL: Write its default, or nothing, or \{ default, description, optional \}\.$/);
  assert.match((await problemsOf(`env: [MODEL]${agent}`)).join("\n"), /^1 env: Write each variable by its name with its default after it, as in TONE: friendly\. This is not a list\.\n/);
  // Passed on from a process that hasn't got it.
  assert.match((await problemsOf(`env: { MODEL: }${agent}`, { MODEL: process.env.NOBODY_HAS_THIS })).join("\n"), /^1 env\.MODEL: This factory is given MODEL, but the value is empty\. When it comes from process\.env, set that variable where Foundry runs, such as in \.env\.local\.$/);
  assert.match((await problemsOf(`env: { MODEL: x }${agent.replace('"{{env.MODEL}}"', "{{env.MODEL}}")}`))[0]!, /^5 agents\.one\.model\.model: Put quotes around/);
});

test("discovery passes to each factory what is its own", async () => {
  const agents = await discoverAgents({ agentsDir, factories });
  const envOf = (name: string) => agents.find(({ route }) => route === name)?.env;
  assert.deepEqual(envOf("support/desk"), { DESK_URL: "https://desk.test", TONE: "warm", TURNS: "4" });
  assert.deepEqual(envOf("research/reader"), { TONE: "dry", RESEARCH_KEY: "for-research-only" });
  assert.deepEqual(envOf("support/desk/workers/reader"), { DESK_URL: "https://desk.test", TURNS: "4", TONE: "dry", RESEARCH_KEY: "for-research-only" }, "a worker has what its owner has, since code of its owner can come with it");
  assert.equal(envOf("plain"), undefined);
  await assert.rejects(discoverAgents({ agentsDir, factories: { suport: { env: {} } } }), /foundry\.config\.ts can't be used:\n {2}factories\.suport: There is no factory in this folder of the agents directory\. There are "research", "support"\./);
});

test("check names the variables, and never what is in them", async () => {
  const { ok, lines } = await checkFactories({ agentsDir, rootDir: project, factories: { ...factories, support: { env: { ...factories.support!.env, TONE: "warm-secret" } } } });
  assert.equal(ok, true, lines.join("\n"));
  assert.ok(lines.includes("  env: DESK_URL, TONE, TURNS (its default), CITY (not set)"), lines.join("\n"));
  assert.ok(lines.includes("  env: TONE (its default), RESEARCH_KEY"));
  assert.doesNotMatch(lines.join("\n"), /warm-secret|for-research-only/);
});

for (const [where, execution] of Object.entries(waysToRun)) test(`the code of a run finds its own factory's environment in process.env, and nobody else's, in ${where}`, async (t) => {
  Object.assign(process.env, { DESK_URL: "https://foundry.test", RESEARCH_KEY: "of-foundry", FACTORY_ENV_TEST_DIRECTORY: directory });
  t.after(() => { delete process.env.RESEARCH_KEY; });
  // What hears of the runs is Foundry, whoever's run it is.
  const heardWith = new Set<string | undefined>();
  const observability = new class extends MemoryObservabilityAdapter {
    override append(event: Parameters<MemoryObservabilityAdapter["append"]>[0]) {
      heardWith.add(process.env.TONE);
      return super.append(event);
    }
  }();
  const runtime = await FoundryRuntime.discover({
    observability,
    rootDir: directory,
    agentsDir,
    application: applicationInFiles(directory),
    applicationFilePath: join(project, "foundry.application.ts"),
    config: { execution, factories },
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
  const isAlone = execution.mode === "process-per-run";
  const environment = async (agentId: string) => {
    const { toneWhenLoaded, toneOfApplication, ...now } = (await say(agentId, "call read_env {}")).result?.data as Record<string, string>;
    // Its file is loaded once where runs share a thread: for the factories that use it, and the agent in code.
    return isAlone ? { ...now, toneWhenLoaded, toneOfApplication } : now;
  };

  const desk = await runtime.createAgent("support/desk", { context: { company: "Acme" } });
  const plain = await runtime.createAgent("plain");
  const [prompt, ofDesk, ofReader, ofSecond, ofPlain, ofHelper] = await Promise.all([
    say(desk.id, "hello"),
    environment(desk.id),
    runtime.subagent(desk.id, "reader").then(({ id }) => environment(id)),
    runtime.subagent(desk.id, "second").then(({ id }) => environment(id)),
    environment(plain.id),
    runtime.subagent(plain.id, "helper").then(({ id }) => environment(id)),
  ]);
  assert.match(prompt.system, /Be warm to Acme in any city\./);
  const loaded = (toneWhenLoaded?: string) => isAlone ? { toneWhenLoaded, toneOfApplication: "none" } : {};
  const own = { DESK_URL: "https://desk.test", TONE: "warm", TURNS: "4", ...loaded("warm") };
  assert.deepEqual(ofDesk, own);
  assert.deepEqual(ofSecond, own);
  assert.deepEqual(ofReader, { ...own, TONE: "dry", RESEARCH_KEY: "for-research-only" });
  assert.deepEqual(ofPlain, { DESK_URL: "https://foundry.test", RESEARCH_KEY: "of-foundry", ...loaded() });
  assert.deepEqual(ofHelper, { DESK_URL: "https://in-code.test", TONE: "kind", TURNS: "4", RESEARCH_KEY: "of-foundry", ...loaded() }, "a worker of an agent in code has what the agent has as well");
  assert.deepEqual([...heardWith], [undefined]);
  assert.deepEqual([process.env.DESK_URL, process.env.RESEARCH_KEY, process.env.TONE], ["https://foundry.test", "of-foundry", undefined]);
  // The reader's tool says it out loud. Nothing else does.
  assert.doesNotMatch(JSON.stringify([runtime.manifest, runtime.observability.list().filter(({ agent }) => agent !== "support/desk/workers/reader")]), /for-research-only/);
});
