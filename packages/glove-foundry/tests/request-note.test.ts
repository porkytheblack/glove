import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { MemoryStore, type Message } from "glove-core";
import type { FoundryCoreCommand } from "../src/core-tools.js";
import { discoverAgents } from "../src/discovery.js";
import { noteRequests } from "../src/request-note.js";
import { FoundryRuntime } from "../src/runtime.js";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "fixtures");

const noteOf = (message: Message | undefined) => message?.provider_options?.["glove-foundry"];

test("only the request keeps what started a run on its own", async () => {
  const kept = new MemoryStore("noted");
  const { store, request } = noteRequests(kept, "activation");
  await store.appendMessages([{ sender: "user", text: "said on a call" }]);
  await request(async () => {
    await store.appendMessages([{ sender: "user", text: "<events>…</events>", framework_context: "event" }]);
    await store.appendMessages([{ sender: "user", text: "Check the deploys.", provider_options: { gemini: { kept: true } } }]);
    await store.appendMessages([{ sender: "agent", text: "", tool_calls: [{ tool_name: "look", input_args: {}, uid: "c1" }] }]);
    // The person's message can join at a tool step, as their own words (see `eventFormatter`).
    await store.appendMessages([
      { sender: "user", text: "", tool_results: [{ tool_name: "look", call_uid: "c1", result: { status: "success", data: "fine" } }] },
      { sender: "user", text: "And the tests, please." },
    ]);
  });
  await store.appendMessages([{ sender: "user", text: "Thanks." }]);
  const messages = await kept.getMessages();
  assert.deepEqual(messages.map(noteOf), [undefined, undefined, { startedBy: "activation" }, undefined, undefined, undefined, undefined]);
  assert.deepEqual(messages[2]!.provider_options!.gemini, { kept: true }, "a model provider's state stays");
});

test("a schedule's, a spawn's and a background task's request says so in the stored conversation; a person's does not", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-request-note-"));
  process.env.FOUNDRY_TEST_APPROVAL_DIR = directory;
  const [agent] = await discoverAgents({ agentsDir: resolve(rootDir, "approval-agents") });
  const runtime = new FoundryRuntime({
    rootDir,
    agents: [agent!],
    config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10, maxConcurrent: 2 } },
  });
  const transcript = async (conversationId: string): Promise<Message[]> =>
    (JSON.parse(await readFile(join(directory, `${Buffer.from(conversationId).toString("hex")}.json`), "utf8")) as { messages: Message[] }).messages;
  try {
    await runtime.start();
    const instance = await runtime.createAgent("approver", { id: "approver-1" });
    const base = { definitionId: "approver", agentId: instance.id, workspaceId: instance.workspaceId } as const;
    const commands: Array<FoundryCoreCommand & { readonly conversationId?: string }> = [
      { ...base, id: "note_sleep", type: "sleep", conversationId: "slept", message: "Carry on.", wakeAt: new Date(Date.now() + 50).toISOString() },
      { ...base, id: "note_spawn", type: "spawn", conversationId: "spawned", message: "Look into it." },
      { ...base, id: "note_background", type: "background", conversationId: "background", message: "Sort the files.", reconvene: false },
    ];
    for (const command of commands) {
      await runtime.createConversation(instance.id, { id: command.conversationId! });
      await (runtime as unknown as { executeCoreCommand(command: FoundryCoreCommand, parentRunId: string): Promise<void> }).executeCoreCommand(command, "parent");
    }
    const deadline = Date.now() + 60_000;
    for (;;) {
      const runs = await runtime.listRuns("approver");
      if (runs.length === commands.length && runs.every((run) => run.status === "completed")) break;
      assert.ok(Date.now() < deadline && !runs.some((run) => run.status === "failed"), `the runs complete (${runs.map((run) => `${run.status} ${run.error ?? ""}`).join(", ")})`);
      await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    }
    assert.deepEqual(noteOf((await transcript("slept"))[0]), { startedBy: "activation" });
    assert.deepEqual(noteOf((await transcript("spawned"))[0]), { startedBy: "spawn" });
    assert.deepEqual(noteOf((await transcript("background"))[0]), { startedBy: "background" });

    // The person's own message in the same conversation carries no note, and the agent reads both alike.
    const run = await runtime.send(instance.id, "slept", "What did you find?");
    assert.equal((await runtime.waitForRun(run.id, { timeoutMs: 30_000 }))?.status, "completed");
    const messages = await transcript("slept");
    assert.deepEqual(messages.map((message) => [message.text, noteOf(message)]), [
      ["Carry on.", { startedBy: "activation" }],
      ["ok: Carry on.", undefined],
      ["What did you find?", undefined],
      ["ok: What did you find?", undefined],
    ]);
  } finally {
    await runtime.stop().catch(() => undefined);
    delete process.env.FOUNDRY_TEST_APPROVAL_DIR;
    await rm(directory, { recursive: true, force: true });
  }
});
