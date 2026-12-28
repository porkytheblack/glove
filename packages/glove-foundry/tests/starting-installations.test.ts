import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { z } from "zod";
import { defineApp, install } from "../src/capabilities.js";
import { composeAgent } from "../src/composition.js";
import { defineAgent, type FoundryAgentDefinition } from "../src/definition.js";
import { composeDurableAgent } from "../src/durable-subagents.js";
import type { DiscoveredAgent } from "../src/discovery.js";
import { defineAgentInstance } from "../src/primitives.js";
import { FoundryRuntime } from "../src/runtime.js";

const helpdesk = defineApp({ id: "helpdesk", description: "Tickets", config: z.object({ queue: z.string() }) });
const mail = defineApp({ id: "mail", description: "Mail" });
const start = [install(helpdesk, { queue: "billing" })];

const reader = defineAgent({ description: "Reads", components: composeAgent(mail), installations: [install(mail)], run: async () => "ok" });
const desk = defineAgent({ id: "desk", description: "A desk", components: composeAgent(helpdesk, mail), installations: start, durableSubagents: { reader: { agent: reader } }, run: async () => "ok" });

async function runtimeOf(t: TestContext, ...definitions: FoundryAgentDefinition[]): Promise<FoundryRuntime> {
  const rootDir = await mkdtemp(join(tmpdir(), "glove-starting-"));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  const agents = definitions.map((definition): DiscoveredAgent => ({ route: definition.id, filePath: join(rootDir, "agent.ts"), relativePath: "agent.ts", definition, executionName: definition.id }));
  return new FoundryRuntime({ rootDir, agents });
}

test("an instance starts with the installations of its definition, unless it is given others", async (t) => {
  const runtime = await runtimeOf(t, desk);
  assert.deepEqual((await runtime.createAgent("desk")).installations, [{ kind: "application", id: "helpdesk", config: { queue: "billing" } }]);
  assert.deepEqual((await runtime.createAgent("desk", { installations: [install(mail)] })).installations, [{ kind: "application", id: "mail" }]);
  assert.deepEqual((await runtime.createAgent("desk", { installations: [] })).installations, []);
  assert.equal(defineAgentInstance(desk).installations[0]?.id, "helpdesk");
  assert.deepEqual(defineAgentInstance(desk, { installations: [] }).installations, []);
});

test("so does a durable subagent, with its own", async (t) => {
  const runtime = await runtimeOf(t, desk, composeDurableAgent(desk, "reader", { agent: reader }));
  const parent = await runtime.createAgent("desk");
  assert.deepEqual((await runtime.subagent(parent.id, "reader")).installations.map(({ id }) => id), ["mail"]);
});

test("a runtime doesn't start with an installation that isn't in the catalogue", async (t) => {
  const runtime = await runtimeOf(t, defineAgent({ id: "desk", description: "A desk", components: composeAgent(mail), installations: start, run: async () => "ok" }));
  await assert.rejects(runtime.start(), /Unknown Foundry application capability "helpdesk"/);
  await runtime.stop();
});
