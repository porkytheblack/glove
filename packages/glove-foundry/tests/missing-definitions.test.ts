// What was made for an agent definition that was renamed or deleted since. It
// stops nobody, says why it rests, and goes on when the definition is back.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defineApplication } from "../src/application.js";
import { install } from "../src/capabilities.js";
import type { FoundryCoreCommand } from "../src/core-tools.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { composedPlaybookRevision, materializeComposedPlaybook } from "../src/playbook.js";
import { FoundryRuntime } from "../src/runtime.js";
import { definePlaybookSubscription } from "../src/subscription.js";
import { desk, playbook as composed, route } from "./fixtures/desk-agent.js";

test("an agent, its schedule and a subscription of a definition that is gone rest, and go on when it is back", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "glove-missing-"));
  const started: FoundryRuntime[] = [];
  t.after(async () => {
    // A run can still write there until then.
    for (const runtime of started) await runtime.stop();
    await rm(directory, { recursive: true, force: true });
  });
  await writeFile(join(directory, "package.json"), JSON.stringify({ type: "module" }));
  const playbook = materializeComposedPlaybook(composed, "answer", composedPlaybookRevision(composed));
  /** Foundry with one agent, which is called this. */
  const start = async (name: string) => {
    const agentsDir = join(directory, name, "agents");
    await mkdir(join(agentsDir, name), { recursive: true });
    await writeFile(join(agentsDir, name, "agent.ts"), `export { default } from ${JSON.stringify(new URL(`./fixtures/desk-agent.ts?as=${name}`, import.meta.url).href)};`);
    const runtime = await FoundryRuntime.discover({
      rootDir: directory,
      agentsDir,
      application: defineApplication({ name: "Missing", data: new FileFoundryDataAdapter({ file: join(directory, "data.json") }) }),
      config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10 } },
    });
    started.push(runtime);
    await runtime.putRoute(route);
    await runtime.start();
    return runtime;
  };
  const arrives = (runtime: FoundryRuntime, eventId: string) => runtime.dispatchInbound({ routeId: route.id, eventId, threadKey: eventId, raw: { text: "Help" } });

  let runtime = await start("assistant");
  const agent = await runtime.createAgent("assistant", { id: "maya", installations: [install(desk)] });
  const conversation = await runtime.createConversation(agent.id);
  await runtime.putPlaybookSubscription(definePlaybookSubscription({ id: "everybody", playbook, targets: [{ agent: runtime.agents[0]!.definition, provisioning: { mode: "per-event" }, installations: [install(desk)] }] }));
  const wakes = { id: "wakes", type: "sleep", wakeAt: new Date(Date.now() + 1_500).toISOString(), message: "Wake up.", definitionId: "assistant", agentId: agent.id, conversationId: conversation.id, workspaceId: agent.workspaceId };
  await (runtime as unknown as { executeCoreCommand(command: FoundryCoreCommand, parentRunId: string): Promise<void> }).executeCoreCommand(wakes as FoundryCoreCommand, "parent");
  assert.deepEqual(await runtime.missingDefinitions(), []);
  await runtime.stop();

  runtime = await start("helper");
  assert.deepEqual(await runtime.missingDefinitions(), [{ definitionId: "assistant", agentIds: ["maya"], subscriptionIds: ["everybody"] }]);
  assert.deepEqual(runtime.observability.list().flatMap(({ type, data }) => type === "definition.missing" ? [data] : []), [{ definitionId: "assistant", agents: 1, subscriptions: 1 }]);
  await assert.rejects(runtime.send(agent.id, conversation.id, "Hello"), /Nothing in this project makes "assistant" any more\./);
  assert.deepEqual(await arrives(runtime, "1"), [], "nobody is there to hear of it");
  assert.equal((await runtime.conversationTranscript(agent.id, conversation.id)).conversation.id, conversation.id);
  assert.deepEqual((await runtime.listRuns("assistant")).filter(({ status }) => status === "running"), []);
  // Those that are there work as ever.
  const helper = await runtime.createAgent("helper");
  assert.equal((await runtime.waitForRun((await runtime.send(helper.id, (await runtime.createConversation(helper.id)).id, "Hello")).id, { timeoutMs: 30_000 }))?.status, "completed");
  await new Promise((next) => setTimeout(next, 1_600));
  assert.deepEqual((await runtime.listScheduleOccurrences({ activationId: "wakes" })).filter(({ status }) => status === "completed"), []);
  await runtime.stop();

  runtime = await start("assistant");
  assert.deepEqual(await runtime.missingDefinitions(), [{ definitionId: "helper", agentIds: [helper.id], subscriptionIds: [] }]);
  assert.equal((await runtime.waitForRun((await runtime.send(agent.id, conversation.id, "Hello again")).id, { timeoutMs: 30_000 }))?.status, "completed");
  assert.equal((await arrives(runtime, "2")).length, 1);
  for (const end = Date.now() + 20_000; !(await runtime.listRuns("assistant")).some(({ status, input }) => status === "completed" && JSON.stringify(input).includes("Wake up."));) {
    assert.ok(Date.now() < end, "what was to wake it goes on");
    await new Promise((next) => setTimeout(next, 50));
  }
});
