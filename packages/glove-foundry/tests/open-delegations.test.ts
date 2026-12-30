import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { defineApplication } from "../src/application.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";
import { FoundryRuntime } from "../src/runtime.js";

const discover = (data: MemoryFoundryDataAdapter | FileFoundryDataAdapter) => FoundryRuntime.discover({
  rootDir: resolve("tests/fixtures"),
  agentsDir: resolve("tests/fixtures/durable-subagents"),
  application: defineApplication({ name: "workers", data }),
  config: { execution: { pollIntervalMs: 25, idlePollIntervalMs: 25 } },
});

async function answer(runtime: FoundryRuntime, agentId: string, conversationId: string, message: string): Promise<unknown> {
  const run = await runtime.waitForRun((await runtime.send(agentId, conversationId, message)).id, { timeoutMs: 30_000 });
  assert.equal(run?.status, "completed", String(run?.error));
  return (run.output as { value: unknown }).value;
}

test("a message doesn't go through the conversations of every other agent", async () => {
  let read = 0;
  class Counting extends MemoryFoundryDataAdapter {
    override listConversations(agentId: string) { read++; return super.listConversations(agentId); }
  }
  const runtime = await discover(new Counting());
  await runtime.start();
  try {
    for (let index = 0; index < 40; index++) await runtime.createConversation((await runtime.createAgent("assistant", { id: `idle-${index}` })).id);
    const chat = await runtime.createConversation((await runtime.createAgent("assistant", { id: "busy" })).id);
    await answer(runtime, "busy", chat.id, "hello");
    read = 0;
    for (let index = 0; index < 3; index++) await answer(runtime, "busy", chat.id, "hello");
    assert.ok(read < 40, `${read} reads for three messages, with 41 agents`);
  } finally { await runtime.stop(); }
});

test("an agent still knows the work it handed out after a restart, and forgets what is finished", async () => {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-open-"));
  const start = async () => {
    const runtime = await discover(new FileFoundryDataAdapter({ file: join(directory, "state.json") }));
    await runtime.start();
    return runtime;
  };
  let runtime = await start();
  try {
    await runtime.createAgent("assistant", { id: "parent" });
    const chat = await runtime.createConversation("parent");
    await answer(runtime, "parent", chat.id, "delegate");
    for (const until = Date.now() + 20_000; (await runtime.listDelegations({ agentId: "parent" })).some(({ status }) => status !== "completed");) {
      assert.ok(Date.now() < until, "the first task is done");
      await new Promise((done) => setTimeout(done, 25));
    }
    await answer(runtime, "parent", chat.id, "delegate held");
    assert.deepEqual(await answer(runtime, "parent", chat.id, "open work"), ["hold worker"]);
    await runtime.stop();
    runtime = await start();
    assert.deepEqual(await answer(runtime, "parent", chat.id, "open work"), ["hold worker"]);
  } finally {
    await runtime.stop();
    await rm(directory, { recursive: true, force: true });
  }
});
