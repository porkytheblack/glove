import assert from "node:assert/strict";
import { appendFile, mkdtemp, readdir, readFile, rm, stat, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import type { StoreAdapter } from "glove-core";
import { deleteFileConversations, fileConversations } from "../src/file-conversations.js";

const root = await mkdtemp(join(tmpdir(), "foundry-conversations-"));
after(() => rm(root, { recursive: true, force: true }));

/** Opens a conversation as the next run would, which has nothing but the files. */
const opened = async (conversationId: string, directory = root): Promise<Required<StoreAdapter>> =>
  await fileConversations({ directory })({ conversationId, agentId: "ada", definitionId: "helper", workspaceId: "home" }) as Required<StoreAdapter>;
const said = async (store: StoreAdapter) => (await store.getMessages()).map(({ text }) => text);
const fileOf = async (start: string) => join(root, (await readdir(root)).find((name) => name.startsWith(start) && name.endsWith(".jsonl"))!);

test("the next run has everything the last one left", async () => {
  const before = await opened("ada.chat");
  await before.appendMessages([{ sender: "user", text: "Which bus?" }]);
  await before.addTokens({ tokens_in: 9000, tokens_out: 90 });
  await before.incrementTurn();
  await before.resetCounters();
  await before.addTokens({ tokens_in: 100, tokens_out: 20, cache_read_input_tokens: 60 });
  await before.setContextTokens(120);
  await before.incrementTurn();
  await before.addTasks([{ id: "look", content: "Look it up", activeForm: "Looking it up", status: "pending" }]);
  await before.updateTask("look", { status: "completed" });
  const asked = { id: "ask", tag: "bus", request: "Which one?", response: null, status: "pending", blocking: false, created_at: "2026-12-27T09:00:00Z", resolved_at: null } as const;
  await before.addInboxItem({ ...asked });
  await before.updateInboxItem("ask", { status: "resolved", response: "The 9:14." });
  await before.appendMessages([{ sender: "agent", text: "The 9:14.\nIt is \"late\"." }]);
  await before.setPermission("book", "granted", { bus: "9:14" });

  const next = await opened("ada.chat");
  assert.equal(next.identifier, "ada.chat");
  assert.deepEqual(await next.getMessages(), await before.getMessages());
  assert.deepEqual([await next.getTurnCount(), await next.getTokenCount(), await next.getContextTokens()], [1, 120, 120]);
  assert.deepEqual(await next.getTokenConsumption(), await before.getTokenConsumption());
  assert.equal((await next.getTasks())[0]!.status, "completed");
  assert.equal((await next.getResolvedInboxItems())[0]!.response, "The 9:14.");
  // What was allowed was allowed there and then.
  assert.equal(await next.getPermission("book", { bus: "9:14" }), "unset");
  assert.equal((await stat(await fileOf("ada-chat"))).mode & 0o777, 0o600);
});

test("what a crash cuts off is the last line and nothing else", async () => {
  const before = await opened("cut");
  await before.appendMessages([{ sender: "user", text: "One" }]);
  await before.appendMessages([{ sender: "agent", text: "Zwei — zwei" }]);
  const file = await fileOf("cut");
  // In the middle of a character, even.
  await truncate(file, Buffer.from(await readFile(file, "utf8")).indexOf("—") + 1);

  const next = await opened("cut");
  assert.deepEqual(await said(next), ["One"]);
  await next.appendMessages([{ sender: "agent", text: "Two" }]);
  await next.appendMessages([{ sender: "user", text: "Three" }]);
  assert.deepEqual(await said(await opened("cut")), ["One", "Two", "Three"]);
});

test("changes made at the same time keep their order", async () => {
  const store = await opened("busy");
  const texts = Array.from({ length: 20 }, (_, number) => `Message ${number}`);
  await Promise.all(texts.map((text) => store.appendMessages([{ sender: "user", text }])));
  assert.deepEqual(await said(store), texts);
  assert.deepEqual(await said(await opened("busy")), texts);
});

test("a subagent that comes back keeps its own transcript", async () => {
  const before = await opened("parent");
  const kept = await before.createSubAgentStore("research", true);
  assert.equal(await before.createSubAgentStore("research", true), kept);
  await kept.appendMessages([{ sender: "user", text: "Find it" }]);
  await (await before.createSubAgentStore("research")).appendMessages([{ sender: "user", text: "Never again" }]);
  const next = await (await opened("parent")).createSubAgentStore("research", true);
  assert.deepEqual([next.identifier, await said(next)], ["parent__research", ["Find it"]]);
  assert.deepEqual(await said(await opened("parent")), []);
});

test("nothing counts that couldn't be written", async () => {
  const store = await opened("full");
  await store.appendMessages([{ sender: "user", text: "One" }]);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  await assert.rejects(store.appendMessages([{ sender: "agent", text: "Two", tool_calls: [{ tool_name: "look", input_args: cyclic }] }]));
  await store.appendMessages([{ sender: "agent", text: "Three" }]);
  assert.deepEqual([await said(store), await said(await opened("full"))], [["One", "Three"], ["One", "Three"]]);
});

test("ids that look alike are different conversations, and a newer file is refused", async () => {
  await (await opened("Ada/1")).appendMessages([{ sender: "user", text: "Hers" }]);
  await (await opened("ada-1")).appendMessages([{ sender: "user", text: "Theirs" }]);
  assert.deepEqual([await said(await opened("Ada/1")), await said(await opened("ada-1"))], [["Hers"], ["Theirs"]]);
  await (await opened("newer")).incrementTurn();
  await appendFile(await fileOf("newer"), "{\"kind\":\"branch\"}\n");
  await assert.rejects(opened("newer"), /was written by a newer version of Glove Foundry/);
});

test("a conversation can be deleted, with its subagents and nobody else's", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "foundry-conversations-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await (await opened("gone", directory)).appendMessages([{ sender: "user", text: "Forget it." }]);
  await (await (await opened("gone", directory)).createSubAgentStore("looker", true)).appendMessages([{ sender: "agent", text: "I looked." }]);
  await (await opened("gone.too", directory)).appendMessages([{ sender: "user", text: "Keep it." }]);
  const conversationIds = ["gone", "never"];
  await deleteFileConversations({ directory, conversationIds });
  await deleteFileConversations({ directory, conversationIds });
  assert.deepEqual([await said(await opened("gone", directory)), await said(await opened("gone.too", directory))], [[], ["Keep it."]]);
  assert.equal((await readdir(directory)).length, 1);
});
