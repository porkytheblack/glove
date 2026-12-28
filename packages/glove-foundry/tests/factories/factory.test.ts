import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { Schema } from "effect";
import { applicationInFiles } from "../../src/default-application.js";
import { discoverAgents } from "../../src/discovery.js";
import { Route } from "../../src/domain.js";
import { loadFactory } from "../../src/factories/index.js";
import { FoundryRuntime } from "../../src/runtime.js";

const here = dirname(fileURLToPath(import.meta.url));
const project = resolve(here, "../fixtures/factories");
const agentsDir = join(project, "agents");

test("the agents of a factory are found beside those in code", async () => {
  const agents = await discoverAgents({ agentsDir });
  assert.deepEqual(agents.map(({ route }) => route).sort(), ["plain", "support/bug-writer", "support/desk", "support/desk/workers/librarian", "support/newcomer"]);
  const { definition } = agents.find(({ route }) => route === "support/desk")!;
  assert.equal(definition.id, "support/desk");
  assert.deepEqual(definition.installations, [{ kind: "application", id: "helpdesk", config: { queue: "billing" } }]);
  assert.deepEqual(definition.components?.capabilities.applications.map(({ id }) => id).sort(), ["gmail", "helpdesk"]);
  assert.ok(Array.isArray(definition.tools), "what is the same for every agent is a value");
  assert.deepEqual(definition.delegates, [{ agent: "support/bug-writer", description: "Files bugs" }, { agent: "plain" }]);
});

test("a factory is loaded on its own", async () => {
  const factory = await loadFactory(join(agentsDir, "support/factory.yaml"));
  assert.deepEqual(factory.names, ["desk", "bug-writer", "newcomer"]);
  assert.equal((await factory.agent("bug-writer")).description, "Files one clear issue for each bug");
  await assert.rejects(factory.agent("nobody"), /There is no agent "nobody" in factory.yaml/);
});

let directory: string;
let runtime: FoundryRuntime;

before(async () => {
  directory = await mkdtemp(join(tmpdir(), "glove-factories-"));
  runtime = await FoundryRuntime.discover({
    rootDir: directory,
    agentsDir,
    application: applicationInFiles(directory),
    applicationFilePath: resolve(here, "../../src/default-application.ts"),
    config: { execution: { pollIntervalMs: 25, idlePollIntervalMs: 25 } },
  });
  await runtime.start();
});

after(async () => {
  await runtime?.stop();
  await rm(directory, { recursive: true, force: true });
});

interface Said { readonly system: string; readonly tools: string[]; readonly event?: string; readonly result?: { readonly status: string; readonly message?: string; readonly data: unknown } }

async function ask(agentId: string, conversationId: string, message: string): Promise<Said> {
  return said((await runtime.send(agentId, conversationId, message)).id);
}

async function said(id: string): Promise<Said> {
  const run = await runtime.waitForRun(id, { timeoutMs: 60_000 });
  assert.equal(run?.status, "completed", JSON.stringify(run?.error ?? run));
  const output = run.output as { value?: unknown };
  return JSON.parse(typeof output.value === "string" ? output.value : (output.value as { messages: { text: string }[] }).messages.at(-1)!.text) as Said;
}

const agentNow = async (id: string) => (await runtime.listAgentInstances()).find((agent) => agent.id === id)!;

async function eventually(check: () => Promise<boolean>, what: string): Promise<void> {
  for (const end = Date.now() + 15_000; !(await check());) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

test("a new agent starts with its installations, and runs with its own data in its texts", async () => {
  const agent = await runtime.createAgent("support/desk", { id: "acme-desk", context: { company: "Acme", timezone: "Africa/Nairobi" } });
  assert.deepEqual(agent.installations.map(({ id }) => id), ["helpdesk"]);
  const { id: chat } = await runtime.createConversation(agent.id);
  const said = await ask(agent.id, chat, "hello");
  assert.match(said.system, /You are the desk, support for Acme\.\nTickets come from the billing queue\./);
  for (const tool of ["find_ticket", "add_note", "read_queue"]) assert.ok(said.tools.includes(tool), tool);
  const { result } = await ask(agent.id, chat, 'call find_ticket {"id":"7"}');
  assert.deepEqual(result?.data, { id: "7", state: "open" });

  assert.deepEqual((await ask(agent.id, chat, "call who_am_i {}")).result?.data, "acme-desk", "its layer");
  for (const tool of ["glove_context_get", "glove_mesh_send_message"]) assert.ok(said.tools.includes(tool), tool);
  assert.ok(runtime.observability.list().some(({ type }) => type === "agent.factory.audit"), "its subscriber");

  const librarian = await runtime.subagent(agent.id, "librarian");
  const inside = await ask(librarian.id, (await runtime.createConversation(librarian.id)).id, "hello");
  assert.match(inside.system, /Check that nobody has reported it yet/);
  assert.ok(inside.tools.includes("read_queue"), "the app it uses of its parent");

  await eventually(async () => (await agentNow(agent.id)).playbooks.length > 0, "its playbooks");
  const { playbooks } = (await agentNow(agent.id));
  assert.deepEqual(playbooks.map(({ playbookName }) => playbookName), ["new-tickets"], "gmail isn't installed, so its playbook isn't there");
  assert.match(JSON.stringify(playbooks), /Draft an answer for Acme\./);
  const morning = (await runtime.listActivations()).find(({ agentId }) => agentId === agent.id);
  assert.match(JSON.stringify(morning), /Africa\/Nairobi/);
});

test("an event wakes the agent, with what its playbook says", async () => {
  await runtime.putRoute(Schema.decodeUnknownSync(Route)({ id: "tickets-in", direction: "inbound", transmissionId: "tickets", visibility: "workspace", enabled: true, config: {} }));
  const [run, ...others] = await runtime.dispatchInbound({ routeId: "tickets-in", eventId: "1", threadKey: "T-3", raw: { id: "T-3", text: "Where is it?" } });
  assert.deepEqual(others, []);
  const { event } = await said(run!.id);
  assert.match(event!, /T-3/);
  assert.match(event!, /Draft an answer for Acme\./);
});

test("an agent created with installations has those, also when there are none", async () => {
  const agent = await runtime.createAgent("support/desk", { id: "bare-desk", context: { company: "Bare" }, installations: [] });
  const { id: chat } = await runtime.createConversation(agent.id);
  const said = await ask(agent.id, chat, "hello");
  assert.ok(!said.tools.includes("read_queue"));
  assert.match(said.system, /from the general queue/);
});

test("a run says which data is missing", async () => {
  const agent = await runtime.createAgent("support/desk", { id: "nameless" });
  const { id: chat } = await runtime.createConversation(agent.id);
  const run = await runtime.waitForRun((await runtime.send(agent.id, chat, "hello")).id, { timeoutMs: 60_000 });
  assert.equal(run?.status, "failed");
  assert.match(JSON.stringify(run), /has no context\.company/);
});

test("stages: an agent goes on once its goals are settled, and has what the next one gives it", async () => {
  const agent = await runtime.createAgent("support/newcomer", { id: "ada", context: { person: "Ada" } });
  const { id: chat } = await runtime.createConversation(agent.id);
  const first = await ask(agent.id, chat, "hello");
  assert.match(first.system, /You help Ada\.\n\nFind out what they need\./);
  assert.ok(first.tools.includes("next_stage") && !first.tools.includes("add_note"));

  const early = await ask(agent.id, chat, 'call next_stage {"why":"I guess so"}');
  assert.equal(early.result?.status, "error");
  assert.match(early.result?.message ?? "", /still open: Know what they need/);
  assert.equal((await agentNow(agent.id)).context.stage, undefined);

  const settled = await ask(agent.id, chat, `call glove_goal_update ${JSON.stringify({ goalKey: "needs", completed: ["need"], reason: "They said so", ifVersion: 1 })}`);
  assert.equal(settled.result?.status, "success", JSON.stringify(settled.result));
  const moved = await ask(agent.id, chat, 'call next_stage {"why":"They said what they need"}');
  assert.equal(moved.result?.status, "success");
  assert.equal((await agentNow(agent.id)).context.stage, "everyday");
  await eventually(async () => (await runtime.listActivations()).some(({ agentId }) => agentId === agent.id), "the schedule of the new stage, before anybody writes again");

  const next = await ask(agent.id, chat, "hello again");
  assert.match(next.system, /You help Ada\.\n\nHelp them with it every day\./);
  assert.ok(next.tools.includes("add_note") && next.tools.includes("find_ticket"));
  assert.ok(!next.tools.includes("next_stage") && !next.tools.some((name) => name.startsWith("glove_goal")));
});
