import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Effect } from "effect";
import { FileFoundryDataAdapter } from "../src/file-data.js";
import { createAgentInstance, createConversation, MemoryFoundryDataAdapter } from "../src/primitives.js";

test("a write outwaits the lock of a process that crashed in the middle of one", async () => {
  const directory = await mkdtemp(join(tmpdir(), "foundry-lock-left-"));
  try {
    const file = join(directory, "state.json");
    await writeFile(`${file}.lock`, JSON.stringify({ pid: 0, acquiredAt: new Date().toISOString() }));
    const agent = createAgentInstance("support", { id: "ann" });
    await Effect.runPromise(new FileFoundryDataAdapter({ file, staleLockMs: 10_500 }).putAgent(agent));
    assert.equal((await Effect.runPromise(new FileFoundryDataAdapter({ file }).getAgent("ann")))?.id, "ann");
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("atomic workspace updates admit one competing writer and reject stale state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "foundry-workspace-cas-"));
  try {
    const file = join(directory, "state.json");
    const memory = new MemoryFoundryDataAdapter();
    const pairs = [[memory, memory], [new FileFoundryDataAdapter({ file }), new FileFoundryDataAdapter({ file })]] as const;
    for (const [first, second] of pairs) {
      const entry = { workspaceId: "workspace", key: "session", value: { status: "active" }, updatedAt: "2026-01-01T00:00:00.000Z" };
      assert.equal(await Effect.runPromise(first.compareAndSetWorkspaceEntry(entry, null)), true);
      const results = await Promise.all([
        Effect.runPromise(first.compareAndSetWorkspaceEntry({ ...entry, value: { status: "paused" }, updatedAt: "2026-01-01T00:00:00.001Z" }, entry.updatedAt)),
        Effect.runPromise(second.compareAndSetWorkspaceEntry({ ...entry, value: { status: "completed" }, updatedAt: "2026-01-01T00:00:00.002Z" }, entry.updatedAt)),
      ]);
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal(await Effect.runPromise(second.compareAndSetWorkspaceEntry(entry, entry.updatedAt)), false);
      const saved = (await Effect.runPromise(first.getWorkspaceEntry("workspace", "session")))!;
      await assert.rejects(Effect.runPromise(second.compareAndSetWorkspaceEntry(saved, saved.updatedAt)), /advance updatedAt/);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("FileFoundryDataAdapter survives reconstruction and serializes competing writers", async () => {
  const directory = await mkdtemp(join(tmpdir(), "foundry-file-data-"));
  const file = join(directory, "foundry.json");
  const seed = createAgentInstance("assistant", {
    id: "assistant-primary",
    workspaceId: "workspace-primary",
    context: { name: "Primary" },
  });
  const conversation = createConversation(seed, { id: "conversation-primary" });
  try {
    const first = new FileFoundryDataAdapter({
      file,
      identifier: "file-data-test",
      agents: [seed],
      conversations: [conversation],
      environment: [{
        key: "region",
        value: "test",
        scope: "workspace",
        workspaceId: seed.workspaceId,
      }],
    });

    assert.equal((await Effect.runPromise(first.getAgent(seed.id)))?.definitionId, "assistant");
    await Promise.all([
      Effect.runPromise(first.putWorkspaceEntry({
        workspaceId: seed.workspaceId,
        key: "alpha",
        value: { ready: true },
        updatedAt: new Date().toISOString(),
      })),
      Effect.runPromise(first.putWorkspaceEntry({
        workspaceId: seed.workspaceId,
        key: "beta",
        value: [1, 2, 3],
        updatedAt: new Date().toISOString(),
      })),
    ]);
    assert.equal(await Effect.runPromise(first.claimInboundDelivery("route:event")), true);
    await Effect.runPromise(first.completeInboundDelivery("route:event", ["run-1"]));
    await Effect.runPromise(first.putWorkingEnvironmentSnapshot({
      scope: "conversation",
      definitionId: "assistant",
      agentId: seed.id,
      conversationId: conversation.id,
      workspaceId: seed.workspaceId,
    }, {
      version: 1,
      dirs: ["/", "/out"],
      files: [{ path: "/out/result.txt", data: "cmVhZHk=", mtime: 1 }],
    }));

    const second = new FileFoundryDataAdapter({ file, agents: [seed] });
    assert.deepEqual(
      (await Effect.runPromise(second.listWorkspaceEntries(seed.workspaceId))).map((item) => item.key).sort(),
      ["alpha", "beta"],
    );
    assert.deepEqual(
      (await Effect.runPromise(second.getInboundDelivery("route:event")))?.runIds,
      ["run-1"],
    );
    assert.equal(
      (await Effect.runPromise(second.getWorkingEnvironmentSnapshot({
        scope: "conversation",
        definitionId: "assistant",
        agentId: seed.id,
        conversationId: conversation.id,
        workspaceId: seed.workspaceId,
      })))?.files[0]?.path,
      "/out/result.txt",
    );
    assert.equal((await Effect.runPromise(second.listEnvironment({ workspaceId: seed.workspaceId })))[0]?.value, "test");

    const third = new FileFoundryDataAdapter({ file });
    const [provisionedA, provisionedB] = await Promise.all([
      Effect.runPromise(second.provisionAgent({
        definitionId: "assistant",
        provisioningKey: "inbound:operator",
        workspaceId: seed.workspaceId,
      })),
      Effect.runPromise(third.provisionAgent({
        definitionId: "assistant",
        provisioningKey: "inbound:operator",
        workspaceId: seed.workspaceId,
      })),
    ]);
    assert.equal(provisionedA.id, provisionedB.id);
    assert.equal((await Effect.runPromise(third.listAgents("assistant"))).length, 2);

    const persisted = JSON.parse(await readFile(file, "utf8")) as { version: number };
    assert.equal(persisted.version, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("what is read is the caller's own, and what others write is seen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "foundry-file-data-kept-"));
  try {
    const file = join(directory, "state.json");
    const [mine, theirs] = [new FileFoundryDataAdapter({ file }), new FileFoundryDataAdapter({ file })];
    const entry = (value: number) => ({ workspaceId: "w", key: "k", value: { value }, updatedAt: new Date().toISOString() });
    await Effect.runPromise(mine.putWorkspaceEntry(entry(1)));
    const read = async (data: FileFoundryDataAdapter) => (await Effect.runPromise(data.getWorkspaceEntry("w", "k")))!.value as { value: number };
    const first = await read(mine);
    first.value = 99;
    assert.equal((await read(mine)).value, 1, "changing what was read changes nothing");
    for (let value = 2; value < 30; value++) {
      const [writer, reader] = value % 2 ? [mine, theirs] : [theirs, mine];
      await Effect.runPromise(writer.putWorkspaceEntry(entry(value % 10)));
      assert.equal((await read(reader)).value, value % 10);
      assert.equal((await read(writer)).value, value % 10);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("many writers at once lose nothing, and one that can't be written fails alone", async () => {
  const directory = await mkdtemp(join(tmpdir(), "foundry-file-data-batch-"));
  try {
    const file = join(directory, "state.json");
    const adapters = [new FileFoundryDataAdapter({ file }), new FileFoundryDataAdapter({ file })];
    const put = (index: number, value: unknown) => Effect.runPromise(adapters[index % 2]!.putWorkspaceEntry({ workspaceId: "w", key: `k${index}`, value, updatedAt: new Date().toISOString() }));
    const results = await Promise.allSettled(Array.from({ length: 200 }, (_, index) => put(index, index === 50 ? 1n : index)));
    assert.deepEqual(results.flatMap(({ status }, index) => status === "rejected" ? [index] : []), [50]);
    const saved = JSON.parse(await readFile(file, "utf8")) as { workspaceEntries: { key: string; value: number }[] };
    assert.equal(saved.workspaceEntries.length, 199);
    const claims = await Promise.all(Array.from({ length: 40 }, (_, index) => Effect.runPromise(adapters[index % 2]!.claimInboundDelivery("one"))));
    assert.equal(claims.filter(Boolean).length, 1, "one claim wins");
  } finally { await rm(directory, { recursive: true, force: true }); }
});
