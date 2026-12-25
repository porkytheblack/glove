import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { MemoryStore, type Message } from "glove-core";
import type { FoundryCoreCommand } from "../src/core-tools.js";
import { newDelegationId } from "../src/delegation.js";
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

interface Bench {
  readonly runtime: FoundryRuntime;
  execute(command: FoundryCoreCommand): Promise<void>;
  /** Wait until exactly this many of the agent's runs exist and completed. */
  completed(agent: string, count: number): Promise<void>;
  transcript(conversationId: string): Promise<Message[]>;
}

/** One agent of the fixtures in a running runtime, with its conversations on disk. */
async function withAgent(agentsDir: string, work: (bench: Bench) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-request-note-"));
  process.env.FOUNDRY_TEST_APPROVAL_DIR = directory;
  const [agent] = await discoverAgents({ agentsDir: resolve(rootDir, agentsDir) });
  const runtime = new FoundryRuntime({
    rootDir,
    agents: [agent!],
    config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10, maxConcurrent: 2 } },
  });
  try {
    await runtime.start();
    await work({
      runtime,
      execute: (command) => (runtime as unknown as { executeCoreCommand(command: FoundryCoreCommand, parentRunId: string): Promise<void> }).executeCoreCommand(command, "parent"),
      async completed(route, count) {
        const deadline = Date.now() + 60_000;
        for (;;) {
          const runs = await runtime.listRuns(route);
          if (runs.length === count && runs.every((run) => run.status === "completed")) return;
          assert.ok(Date.now() < deadline && !runs.some((run) => run.status === "failed"), `the runs complete (${runs.map((run) => `${run.status} ${run.error ?? ""}`).join(", ")})`);
          await new Promise((resolveWait) => setTimeout(resolveWait, 25));
        }
      },
      transcript: async (conversationId) =>
        (JSON.parse(await readFile(join(directory, `${Buffer.from(conversationId).toString("hex")}.json`), "utf8")) as { messages: Message[] }).messages,
    });
  } finally {
    await runtime.stop().catch(() => undefined);
    delete process.env.FOUNDRY_TEST_APPROVAL_DIR;
    await rm(directory, { recursive: true, force: true });
  }
}

test("a schedule's, a spawn's and a background task's request says so in the stored conversation; a person's does not", { timeout: 120_000 }, async () => {
  await withAgent("approval-agents", async ({ runtime, execute, completed, transcript }) => {
    const instance = await runtime.createAgent("approver", { id: "approver-1" });
    const base = { definitionId: "approver", agentId: instance.id, workspaceId: instance.workspaceId } as const;
    const commands: Array<FoundryCoreCommand & { readonly conversationId?: string }> = [
      { ...base, id: "note_sleep", type: "sleep", conversationId: "slept", message: "Carry on.", wakeAt: new Date(Date.now() + 50).toISOString() },
      { ...base, id: "note_spawn", type: "spawn", conversationId: "spawned", message: "Look into it." },
      { ...base, id: "note_background", type: "background", conversationId: "background", message: "Sort the files.", reconvene: false },
    ];
    for (const command of commands) {
      await runtime.createConversation(instance.id, { id: command.conversationId! });
      await execute(command);
    }
    await completed("approver", commands.length);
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
  });
});

test("an event and another agent's task stay theirs when a definition's own run passes them on", { timeout: 120_000 }, async () => {
  await withAgent("noted-agents", async ({ runtime, execute, completed, transcript }) => {
    const instance = await runtime.createAgent("clerk", { id: "clerk-1" });
    await runtime.createConversation(instance.id, { id: "front" });
    await runtime.emitEvent({ agentId: instance.id, conversationId: "front" }, { id: "e1", source: "ci", kind: "build.failed", content: "The build failed." });
    await completed("clerk", 1);
    const delegationId = newDelegationId();
    await execute({
      id: "note_delegate", type: "delegate", definitionId: "clerk", agentId: instance.id, workspaceId: instance.workspaceId,
      conversationId: "front", delegationId, to: "clerk", task: "Check the deploys.",
    });
    // The worker's run on the task, then the one its result starts in the delegating conversation.
    await completed("clerk", 3);
    const run = await runtime.send(instance.id, "front", "What failed?");
    assert.equal((await runtime.waitForRun(run.id, { timeoutMs: 30_000 }))?.status, "completed");

    const sent = async (conversationId: string) => (await transcript(conversationId)).filter((message) => message.sender === "user");
    const [task] = await sent(delegationId);
    assert.match(task!.text, /Check the deploys\.[\s\S]*\(It is Monday\.\)$/);
    assert.deepEqual(noteOf(task), { startedBy: "delegation" });
    const [event, result, message] = await sent("front");
    assert.match(event!.text, /The build failed\./);
    assert.deepEqual([event, result, message].map(noteOf), [{ startedBy: "agent-message" }, { startedBy: "delegation" }, undefined]);
    assert.match(message!.text, /^What failed\?/);
  });
});
