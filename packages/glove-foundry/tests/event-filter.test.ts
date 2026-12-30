import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Effect } from "effect";
import type { FoundryEventFilter, FoundryEventRecord } from "../src/event-delivery.js";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { MemoryFoundryDataAdapter } from "../src/primitives.js";

const record = (id: string, agentId: string, conversationId: string, status: FoundryEventRecord["status"]): FoundryEventRecord => ({
  id, target: { agentId, conversationId }, definitionId: "worker", workspaceId: "acme",
  event: { id, type: "test", source: "test", payload: {} } as unknown as FoundryEventRecord["event"],
  policy: {} as FoundryEventRecord["policy"], delivery: {} as FoundryEventRecord["delivery"],
  status, createdAt: new Date().toISOString(),
});

test("the adapters find the same events for a filter", async () => {
  const directory = await mkdtemp(join(tmpdir(), "glove-foundry-filter-"));
  try {
    for (const data of [new MemoryFoundryDataAdapter(), new FileFoundryDataAdapter({ file: join(directory, "data.json") })]) {
      for (const event of [record("one", "ann", "chat", "pending"), record("two", "ann", "other", "acknowledged"), record("three", "bob", "chat", "pending")]) {
        await Effect.runPromise(data.claimEvent(event));
      }
      const found = async (filter?: FoundryEventFilter) => (await Effect.runPromise(data.listEvents(filter))).map(({ id }) => id).sort();
      const name = data.constructor.name;
      assert.deepEqual(await found(), ["one", "three", "two"], name);
      assert.deepEqual(await found({ agentId: "ann", status: "pending" }), ["one"], name);
      assert.deepEqual(await found({ conversationId: "chat" }), ["one", "three"], name);
      assert.deepEqual(await found({ ids: [] }), [], name);
      assert.deepEqual(await found({ ids: ["one", "one", "nothing"] }), ["one"], `${name}: named twice, found once`);
      for (const nobody of [{ agentId: "" }, { conversationId: "" }]) assert.deepEqual(await found(nobody), [], `${name}: an empty id is nobody's`);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});
