// What an agent does by itself begins when it is made, and not with the first
// message that somebody sends it.

import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { defineApplication } from "../src/application.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";
import { FoundryRuntime } from "../src/runtime.js";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures");
const discover = (data = new MemoryFoundryDataAdapter()) => FoundryRuntime.discover({
  rootDir,
  agentsDir: resolve(rootDir, "begin-agents"),
  application: defineApplication({ name: "begins", data }),
  config: { execution: { pollIntervalMs: 25, idlePollIntervalMs: 25 } },
});
const schedules = async (runtime: FoundryRuntime) =>
  (await runtime.listActivations()).map(({ agentId, conversationId, message, status, nextOccurrenceAt }) => ({ agentId, conversationId, message, status, nextOccurrenceAt }));
const talk = async (runtime: FoundryRuntime, agentId: string, conversationId: string) => {
  await runtime.createConversation(agentId, { id: conversationId });
  assert.equal((await runtime.waitForRun((await runtime.send(agentId, conversationId, "hello")).id, { timeoutMs: 30_000 }))?.status, "completed");
};

test("schedules in plain values begin with the agent, and move to its first conversation with the time they have", async (t) => {
  const runtime = await discover();
  t.after(() => runtime.stop());
  await runtime.start();
  await runtime.createAgent("early", { id: "e" });
  const [atFirst, ...more] = await schedules(runtime);
  assert.deepEqual([atFirst?.agentId, atFirst?.message, atFirst?.status, more.length], ["e", "Go round.", "active", 0]);
  assert.deepEqual((await runtime.listConversations("e")).map(({ id, title }) => [id, title]), [[atFirst!.conversationId, "Agent events"]]);

  await talk(runtime, "e", "chat");
  assert.deepEqual(await schedules(runtime), [{ ...atFirst, conversationId: "chat" }]);
  await talk(runtime, "e", "another");
  assert.deepEqual(await schedules(runtime), [{ ...atFirst, conversationId: "chat" }], "it stays in the first one");
});

test("schedules that code works out for each run wait for one", async (t) => {
  const runtime = await discover();
  t.after(() => runtime.stop());
  await runtime.start();
  await runtime.createAgent("late", { id: "l" });
  assert.deepEqual([await schedules(runtime), await runtime.listConversations("l")], [[], []]);
  await talk(runtime, "l", "chat");
  assert.deepEqual((await schedules(runtime)).map(({ message, conversationId }) => [message, conversationId]), [["Go round for chat.", "chat"]]);
});

test("an agent that was made before the start begins with it", async (t) => {
  const runtime = await discover();
  t.after(() => runtime.stop());
  await runtime.createAgent("early", { id: "e" });
  assert.deepEqual(await schedules(runtime), []);
  await runtime.start();
  assert.deepEqual((await schedules(runtime)).map(({ agentId, status }) => [agentId, status]), [["e", "active"]]);
});
