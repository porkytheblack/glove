import assert from "node:assert/strict";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { Effect } from "effect";
import { defineApplication } from "../src/application.js";
import type { FoundryEventFilter, FoundryEventRecord } from "../src/event-delivery.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";
import { FoundryRuntime } from "../src/runtime.js";

/** Once a run was given an event, who asks for it hears a moment later what was true when they asked. */
class LateAnswers extends MemoryFoundryDataAdapter {
  private readonly given = new Set<string>();

  override putEvent(record: FoundryEventRecord) {
    if (record.runId) this.given.add(record.id);
    return super.putEvent(record);
  }

  override listEvents(filter?: FoundryEventFilter) {
    const answer = super.listEvents(filter);
    return filter?.ids?.some((id) => this.given.has(id)) ? Effect.flatMap(answer, (records) => Effect.promise(() => delay(50, records))) : answer;
  }
}

test("an event that a run is through with stays so when its unread mail is taken back at the same time", async () => {
  const data = new LateAnswers();
  const runtime = await FoundryRuntime.discover({
    rootDir: resolve("tests/fixtures"),
    agentsDir: resolve("tests/fixtures/durable-subagents"),
    application: defineApplication({ name: "events", data }),
    config: { execution: { mode: "single-process", threads: 1, pollIntervalMs: 20, idlePollIntervalMs: 20 } },
  });
  await runtime.start();
  try {
    const parent = await runtime.createAgent("assistant", { id: "parent" });
    const worker = await runtime.subagent(parent.id, "research");
    const conversations = await Promise.all(Array.from({ length: 12 }, async (_, index) => {
      const { id } = await runtime.createConversation(worker.id, { id: `chat-${index}` });
      await runtime.emitEvent({ agentId: worker.id, conversationId: id }, { id: `event-${index}`, source: "test", content: "a finding" }, { whenIdle: "defer" });
      const run = await runtime.waitForRun((await runtime.send(worker.id, id, "drain")).id, { timeoutMs: 20_000 });
      assert.match(String((run?.output as { value: unknown }).value), /events:1:.*a finding/s);
      return id;
    }));
    await delay(500);
    const records = await Effect.runPromise(data.listEvents());
    assert.deepEqual(records.map(({ status }) => status), conversations.map(() => "acknowledged"));
    assert.equal((await runtime.listRuns(worker.definitionId)).length, conversations.length, "nobody is given it again");
  } finally { await runtime.stop(); }
});
