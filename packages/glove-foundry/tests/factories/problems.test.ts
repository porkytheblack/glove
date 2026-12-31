import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { checkFactories } from "../../src/check.js";
import type { AgentAssemblyContext, FoundryAgentDefinition } from "../../src/definition.js";
import { discoverAgents } from "../../src/discovery.js";
import { FactoryError, loadFactory } from "../../src/factories/index.js";
import { assertPlaces, fill, fillText } from "../../src/factories/text.js";
import { createAgentInstance } from "../../src/primitives.js";

const parts = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/factories/agents/support");
let directory: string;
let count = 0;

before(async () => { directory = await mkdtemp(join(tmpdir(), "glove-factory-problems-")); });
after(() => rm(directory, { recursive: true, force: true }));

/** A factory in a project of its own. */
async function written(yaml: string, name = "team"): Promise<string> {
  const file = join(directory, String(++count), "agents", name, "factory.yaml");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, yaml);
  return file;
}

async function problemsOf(yaml: string): Promise<string[]> {
  const factory = loadFactory(await written(yaml));
  const error = await factory.then((loaded) => loaded.agents()).then(() => undefined, (cause: unknown) => cause);
  assert.ok(error instanceof FactoryError, String(error));
  return error.problems.map(({ line, path, message }) => `${line} ${path}: ${message}`);
}

const agent = (more: string) => `
models: { fast: { provider: openrouter, model: some-model } }
agents:
  one:
    description: One agent
    model: fast
    systemPrompt: You are one.
${more.split("\n").map((line) => `    ${line}`).join("\n")}
`;

test("everything that is wrong shows at once, with its line", async () => {
  const problems = await problemsOf(agent(`toolz: [a]
maxTurns: many
schedules:
  - { name: a, message: Hello }`));
  assert.equal(problems.length, 3, problems.join("\n"));
  assert.match(problems[0]!, /^8 agents\.one\.toolz: There is no field "toolz" here/);
  assert.match(problems[1]!, /^9 agents\.one\.maxTurns: Write a whole number above 0, or \{ from: \.\/file\.ts \} for one from code\.$/);
  assert.match(problems[2]!, /^11 agents\.one\.schedules\[0\]: Say when/);
});

test("a name that leads nowhere says what there is", async () => {
  const problems = await problemsOf(agent(`tools: [${parts}/tools/find-ticket.tool.ts, find-tickets, { from: ./nowhere.ts }]
installations: [{ app: ${parts}/apps/helpdesk.app.ts, config: { queue: nights } }]
delegates: [{ agent: two }]`).replace("model: fast\n", "model: slow\n"));
  assert.deepEqual(problems.map((problem) => problem.replaceAll(directory, "")), [
    '6 agents.one.model: There is no model "slow" in models. There is "fast".',
    '8 agents.one.tools[1]: There is no tool "find-tickets" in this folder. A definition is in a file named after it, such as find-tickets.tool.ts.',
    "8 agents.one.tools[2]: There is no file ./nowhere.ts.",
    `9 agents.one.installations[0]: This config doesn't fit "${parts}/apps/helpdesk.app.ts". queue: Invalid option: expected one of "billing"|"general"`,
  ]);
});

test("one agent's mistake doesn't hide another's", async () => {
  const problems = await problemsOf(agent("tools: [a]") + "  two: { description: Two, model: fast }\n  three: { description: Three, model: fast, systemPrompt: Hi, tools: [b], durableSubagents: { helper: { agent: one } } }\n");
  assert.deepEqual(problems.map((problem) => problem.split(":")[0]), ["8 agents.one.tools[0]", "9 agents.two", "10 agents.three.tools[0]"]);
});

test("YAML that can't be read, and a factory without agents", async () => {
  assert.match((await problemsOf("agents:\n  one: { description: [ }"))[0]!, /^2 /);
  assert.match((await problemsOf("agents: {}"))[0]!, /A factory has at least one agent/);
  for (const nothing of ["", "# To do\n"]) assert.deepEqual(await problemsOf(nothing), ["undefined : This file is empty. A factory has at least one agent, below agents."]);
});

test("what doesn't fit is said in words, with what was meant", async () => {
  assert.deepEqual(await problemsOf(agent(`installations: [host:github]
tools: look
serverMode: "yes"
caches: "yes"
schedulse: []
frobnicate: 1`).replace("description: One agent", "descripton: One agent")), [
    "5 agents.one.description: This is missing.",
    '5 agents.one.descripton: There is no field "descripton" here. Did you mean "description"?',
    "8 agents.one.installations[0]: Say what is installed by its kind, as { app: host:github }, { tool: … } or { mcp: … }.",
    "9 agents.one.tools: Write a list, also when there is one thing in it.",
    "10 agents.one.serverMode: This has to be true or false, and is a text.",
    "11 agents.one.caches: This has to be true or false, or fields with their values, and is a text.",
    '12 agents.one.schedulse: There is no field "schedulse" here. Did you mean "schedules"?',
    '13 agents.one.frobnicate: There is no field "frobnicate" here.',
  ]);
  // YAML reads both as something else.
  for (const prompt of ["{{context.company}} is nice", "{{context.company}}"]) {
    assert.deepEqual((await problemsOf(agent("").replace("You are one.", prompt))).map((one) => one.replace(/ (agents\S+)?: /, ": ")), ['7: Put quotes around a text that begins with a place, such as "{{context.company}} is nice".']);
  }
});

test("check warns of what a factory's code reads and the factory isn't given", async () => {
  const file = await written(`env: { GIVEN: x }${agent("tools: [{ from: ./look.ts }]")}`);
  const root = resolve(dirname(file), "../..");
  await mkdir(join(root, "lib"));
  await mkdir(join(root, "host/tools"), { recursive: true });
  await writeFile(join(dirname(file), "look.ts"), `import { where } from "../../lib/where.js";
import "../../host/tools/theirs.js";
// process.env.IN_A_COMMENT
export default { name: "look", description: "Looks", inputSchema: {}, do: async () => [where, process.env.GIVEN, process.env.HOME, process.env.LACKING] };`);
  await writeFile(join(root, "lib/where.ts"), `const { LACKING, PLACE: place = "there" } = process.env;
process.env.IS_SET = "1";
export const where = \`https://example.com/\${process.env["CITY"]}/\${place}/\${LACKING}\`;`);
  await writeFile(join(root, "host/tools/theirs.ts"), "export const key = process.env.OF_THE_HOST;");
  const { ok, lines } = await checkFactories({ agentsDir: join(root, "agents"), rootDir: root });
  assert.equal(ok, true, lines.join("\n"));
  assert.deepEqual(lines.filter((line) => line.includes("warning")), [
    "  warning: agents/team/look.ts, line 4, reads LACKING, and this factory isn't given it. Add LACKING to its env.",
    "  warning: lib/where.ts, line 1, reads PLACE, and this factory isn't given it. Add PLACE to its env.",
    "  warning: lib/where.ts, line 3, reads CITY, and this factory isn't given it. Add CITY to its env.",
  ]);
});

test("an agent needs a model and a prompt, and can't be made of itself", async () => {
  assert.match((await problemsOf("agents: { one: { description: One } }"))[0]!, /has no model/);
  assert.match((await problemsOf(agent("durableSubagents: { helper: { agent: one } }")))[0]!, /"one" would be made of itself/);
});

test("the agent that is called what its folder is has the folder's route", async () => {
  const file = await written(agent("delegates: [{ agent: team }]") + agent("").split("agents:\n")[1]!.replace("  one:", "  team:"));
  const agents = await discoverAgents({ agentsDir: resolve(dirname(file), "..") });
  assert.deepEqual(agents.map(({ route }) => route).sort(), ["team", "team/one"]);
  assert.deepEqual(agents.find(({ route }) => route === "team/one")!.definition.delegates, [{ agent: "team" }]);
});

test("check reads every factory of a project", async () => {
  const good = await written(agent("tags: [a]"));
  const root = resolve(dirname(good), "../..");
  assert.deepEqual(await checkFactories({ agentsDir: join(root, "agents"), rootDir: root }), { ok: true, lines: ["agents/team/factory.yaml", "  team/one  One agent"] });
  await mkdir(join(root, "agents/other"));
  await writeFile(join(root, "agents/other/factory.yaml"), agent("nope: 1"));
  const { ok, lines } = await checkFactories({ agentsDir: join(root, "agents"), rootDir: root });
  assert.equal(ok, false);
  assert.match(lines.join("\n"), /agents\/other\/factory\.yaml can't be used:\n  line 8, agents\.one\.nope/);
});

const context = {
  agentId: "a1",
  workspaceId: "acme",
  agentInstance: createAgentInstance("one", { id: "a1", name: "Ada", context: { company: "Acme", seats: 3, days: ["Mon"], person: { name: "Lin" } } }),
  conversation: { id: "c1", context: { topic: "refunds" } },
  installations: [{ kind: "application", id: "mail", accountId: "acc", config: { box: "in" } }],
} as unknown as AgentAssemblyContext;

test("places in texts are filled from the agent, its conversation and its installations", () => {
  assert.equal(fillText("{{agent.name}} at {{ context.company }} ({{workspaceId}}): {{conversation.context.topic}}, {{installations.mail.accountId}}, {{context.person.name}}", context), "Ada at Acme (acme): refunds, acc, Lin");
  assert.equal(fillText("{{context.city ?? your city}}, \\{{as it is}} and {{$event}}", context), "your city, {{as it is}} and {{$event}}");
  assert.deepEqual(fill({ limit: "{{context.seats}}", on: ["{{context.days}}"], text: "{{context.seats}} seats" }, context), { limit: 3, on: [["Mon"]], text: "3 seats" });
  assert.throws(() => fillText("{{context.city}}", context), /Agent "a1" has no context\.city/);
  assert.throws(() => assertPlaces({ a: ["{{contxt.city}}"] }), /leads nowhere/);
  assert.throws(() => fillText("{{context.constructor}}", context), /has no context\.constructor/);
});

test("an inherited field is on the agents that don't have their own", async () => {
  const file = await written(`
defaults: { model: { from: ${parts}/../../lib/model.ts }, maxTurns: 4, systemPrompt: Shared }
agents:
  one: { description: One }
  two: { description: Two, maxTurns: 9 }
`);
  const agents = await (await loadFactory(file)).agents();
  const { one, two } = Object.fromEntries(agents) as Record<string, FoundryAgentDefinition>;
  assert.deepEqual([one!.maxTurns, one!.systemPrompt, two!.maxTurns], [4, "Shared", 9]);
});
