import assert from "node:assert/strict";
import { test } from "node:test";
import { access, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Effect } from "effect";
import { FoundryRuntime } from "../src/runtime.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";
import { defineApplication } from "../src/application.js";

async function eventually<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
}

const output = (run: { output?: unknown } | null | undefined) => String((run?.output as { value?: unknown } | undefined)?.value);

test("a definition's eventFormatter decides how events read, whether they wake a turn or join one at a tool step", { timeout: 120_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "foundry-event-formatter-"));
  const marker = join(directory, "pause-started");
  process.env.FOUNDRY_TEST_FORMATTER_MARKER = marker;
  const data = new MemoryFoundryDataAdapter();
  const runtime = await FoundryRuntime.discover({
    rootDir: resolve("tests/fixtures"),
    agentsDir: resolve("tests/fixtures/event-formatter"),
    application: defineApplication({ name: "formatter", data }),
    config: { execution: { pollIntervalMs: 25, idlePollIntervalMs: 25, maxConcurrent: 4 } },
  });
  try {
    await runtime.start();
    const agent = await runtime.createAgent("listener", { id: "listener" });

    // Idle: the person's message wakes a turn and reads as theirs; anyone else's is wrapped.
    const quiet = await runtime.createConversation(agent.id);
    const woke = await runtime.emitEvent({ agentId: agent.id, conversationId: quiet.id }, { id: "p1", source: "app:person", content: "hello from the person" }, { whenIdle: "wake" });
    const wokeRunId = await eventually(async () => woke.runId ?? (await runtime.listRuns("listener")).find((run) => run.conversationId === quiet.id)?.id, "the woken run");
    const first = await runtime.waitForRun(wokeRunId, { timeoutMs: 30_000 });
    assert.equal(first?.status, "completed");
    assert.equal(output(first), "person:hello from the person");

    const other = await runtime.createConversation(agent.id);
    await runtime.emitEvent({ agentId: agent.id, conversationId: other.id }, { id: "o1", source: "webhook:test", content: "a delivery" }, { whenIdle: "wake" });
    const otherRunId = await eventually(async () => (await runtime.listRuns("listener")).find((run) => run.conversationId === other.id)?.id, "the other run");
    const second = await runtime.waitForRun(otherRunId, { timeoutMs: 30_000 });
    assert.match(output(second), /^event:<events note="Delivered by external systems/);

    // Busy: the message joins the running turn after its tool step, as the person's words, in the same run.
    const busy = await runtime.createConversation(agent.id);
    const working = await runtime.send(agent.id, busy.id, "work");
    await eventually(async () => access(marker).then(() => true, () => undefined), "the tool to start");
    await runtime.emitEvent({ agentId: agent.id, conversationId: busy.id }, { id: "p2", source: "app:person", content: "also check the tests" }, { whenIdle: "wake" });
    const done = await runtime.waitForRun(working.id, { timeoutMs: 30_000 });
    assert.equal(done?.status, "completed");
    assert.equal(output(done), "person:work|person:also check the tests");
    assert.equal((await runtime.listRuns("listener")).filter((run) => run.conversationId === busy.id).length, 1, "it joined; no second run");
    const record = await eventually(async () => (await Effect.runPromise(data.listEvents!())).find((item) => item.event.id === "p2" && item.status === "acknowledged"), "p2's receipt");
    assert.equal(record.runId, working.id);
  } finally {
    await runtime.stop();
    delete process.env.FOUNDRY_TEST_FORMATTER_MARKER;
    await rm(directory, { recursive: true, force: true });
  }
});
