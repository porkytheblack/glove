// The whole story, run for real with a scripted model: no API key, no
// network, and the same every time. Every claim is an assertion; with
// WALKTHROUGH_RECORD=<file> it also writes what happened for the walkthrough.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FoundryRuntime, type FoundryRun } from "glove-foundry";
import { Walkthrough } from "./walkthrough.js";

const temporary = await mkdtemp(join(tmpdir(), "mesh-household-"));
process.env.HOUSEHOLD_DATA_DIR = temporary;
process.env.HOUSEHOLD_MODEL = "scripted";
const { default: application } = await import("../foundry.application.js");
const { default: config } = await import("../foundry.config.js");
const { STARTING_LIST, readList, writeList } = await import("../lib/shopping.js");

writeList(STARTING_LIST);
const runtime = await FoundryRuntime.discover({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
  agentsDir: fileURLToPath(new URL("../agents/", import.meta.url)),
  application,
  config,
});
const walk = new Walkthrough();
let conversations = 0;

/** Send `text` to an instance and wait for the run to settle. */
async function ask(agentId: string, text: string): Promise<FoundryRun> {
  const conversationId = `${agentId}-${++conversations}`;
  await runtime.createConversation(agentId, { id: conversationId });
  const run = await runtime.send(agentId, conversationId, text);
  const settled = await runtime.waitForRun(run.id, { timeoutMs: 120_000 });
  assert.ok(settled && settled.status === "completed", `the run for "${text}" completed (was ${settled?.status}: ${settled?.error ?? ""})`);
  return settled;
}
const valueOf = (run: FoundryRun) => String((run.output as { value?: unknown }).value);
type Result = { tool: string; status: string; data?: unknown; message?: string };
const results = (run: FoundryRun) => JSON.parse(valueOf(run)) as Result[];

/**
 * `from` sends `command` to `to` over the mesh and waits for the answer. The
 * answer is what Jo's run returned: the results of the tool it called.
 */
async function overMesh(from: string, to: string, command: string) {
  const [sent] = results(await ask(from, `ask ${to}: ${command}`));
  assert.equal(sent!.tool, "glove_mesh_send_message");
  assert.equal(sent!.status, "success");
  const data = sent!.data as { thread_id: string; reply?: string };
  assert.ok(data.reply, `${to} answered ${from}`);
  return { thread: data.thread_id, reply: data.reply };
}

try {
  await runtime.start();
  // Who is who is instance data. The link reads it; nothing else does.
  await runtime.createAgent("household", { id: "jo", name: "Jo's agent", context: { person: "jo", household: "elm-street" } });
  await runtime.createAgent("household", { id: "kim", name: "Kim's agent", context: { person: "kim", household: "elm-street" } });
  await runtime.createAgent("household", { id: "jo.phone", name: "Jo's phone", context: { person: "jo" } });
  await runtime.createAgent("household", { id: "neighbour", name: "Pat next door", context: { person: "pat", household: "oak-lane" } });

  const [own] = results(await ask("jo", "list"));
  assert.deepEqual(own!.data, [...STARTING_LIST]);
  walk.check("Jo, talking to her own agent, reads the list with no link in between");
  walk.step({ who: "jo", said: "list", outcome: "done", note: "Jo's own conversation: no peer, no link, nothing limited.", data: own!.data });

  // Kim is Jo's partner: the link lets Kim's messages read the list.
  const kimTools = await overMesh("kim", "jo", "tools?");
  const kimOffered = (JSON.parse(kimTools.reply) as { offered: string[] }).offered;
  assert.ok(["list_items", "add_item", "remove_item"].every((tool) => kimOffered.includes(tool)));
  walk.check("Answering Kim, Jo is offered the list tools: same household, read all, write none");
  walk.step({ who: "kim → jo", said: "tools?", outcome: "info", note: "What Jo's run answering Kim's thread is offered. The write tools are there, with write: \"none\".", data: kimOffered });

  const kimList = await overMesh("kim", "jo", "list");
  const [listed] = JSON.parse(kimList.reply) as Result[];
  assert.equal(listed!.status, "success");
  assert.deepEqual(listed!.data, [...STARTING_LIST]);
  walk.check("Kim's message makes Jo read the list: allowed");
  walk.step({ who: "kim → jo", said: "list", outcome: "done", note: "Reading is inside the link's grant, so Jo's agent lists the items and replies to Kim.", data: listed!.data });

  const kimRemove = await overMesh("kim", "jo", "remove coffee");
  const [removed] = JSON.parse(kimRemove.reply) as Result[];
  assert.equal(removed!.status, "error");
  assert.match(String(removed!.message), /may read with "remove_item" but not change anything/);
  assert.deepEqual(readList(), [...STARTING_LIST]);
  walk.check("Kim's message cannot make Jo remove an item: refused before the tool runs, and the list is unchanged");
  walk.step({ who: "kim → jo", said: "remove coffee", outcome: "refused", note: "remove_item is a write and the link's write dial is \"none\". Glove refuses it before do() runs.", data: removed });

  // The neighbour is a stranger: talk only.
  const neighbourTools = await overMesh("neighbour", "jo", "tools?");
  const neighbourOffered = (JSON.parse(neighbourTools.reply) as { offered: string[] }).offered;
  assert.ok(!neighbourOffered.some((tool) => ["list_items", "add_item", "remove_item"].includes(tool)));
  assert.ok(neighbourOffered.includes("glove_mesh_send_message"), "Jo can still answer the neighbour");
  walk.check("Answering the neighbour, Jo is offered no list tools at all, only the means to reply");
  walk.step({ who: "neighbour → jo", said: "tools?", outcome: "info", note: "The link is { access: {} }: no entry means no tool. Only the mesh tools remain, so Jo can answer.", data: neighbourOffered });

  const neighbourList = await overMesh("neighbour", "jo", "list");
  const [hidden] = JSON.parse(neighbourList.reply) as Result[];
  assert.equal(hidden!.status, "error");
  assert.match(String(hidden!.message), /No tool called list_items exists/);
  walk.check("The neighbour's message cannot make Jo list anything: to that run the tool does not exist");
  walk.step({ who: "neighbour → jo", said: "list", outcome: "refused", note: "Hidden: the run answering the neighbour was never given list_items, so the call is refused as a tool that does not exist.", data: hidden });

  // Jo's phone is Jo: no limit.
  const phoneAdd = await overMesh("jo.phone", "jo", "add oat milk");
  const [added] = JSON.parse(phoneAdd.reply) as Result[];
  assert.equal(added!.status, "success");
  assert.deepEqual(readList(), [...STARTING_LIST, "oat milk"]);
  walk.check("Jo's phone, the same person, makes Jo add oat milk: done");
  walk.step({ who: "jo.phone → jo", said: "add oat milk", outcome: "done", note: "Same person on both ends: the link sets no limit.", data: added!.data });

  // The ledger: every call Jo made, and on whose message.
  const ledger = await runtime.listLedger();
  const jos = ledger.filter((row) => row.actor?.instanceId === "jo");
  const row = (tool: string, thread: string) => jos.find((entry) => entry.tool === tool && entry.actor?.thread === thread);

  const ownRow = jos.find((entry) => entry.tool === "list_items" && !entry.actor?.thread);
  assert.equal(ownRow?.actor?.authority?.kind, "person");
  assert.equal(ownRow?.actor?.access, undefined);
  walk.check("Jo's own call is in the ledger as acting for a person, with no access limit");

  const kimRead = row("list_items", kimList.thread);
  assert.deepEqual(kimRead?.actor?.authority, { kind: "instance", id: "kim", via: "mesh" });
  assert.deepEqual(kimRead?.actor?.access, { read: "all", write: "none" });
  const kimRefused = row("remove_item", kimRemove.thread);
  assert.equal(kimRefused?.status, "refused");
  assert.equal(kimRefused?.refusal, "access");
  walk.check("Kim's thread: the read and the refused removal are rows with authority instance kim via mesh, the thread id and the link's dials");

  const neighbourRow = row("list_items", neighbourList.thread);
  assert.equal(neighbourRow?.status, "refused");
  assert.equal(neighbourRow?.refusal, "unavailable");
  assert.equal(neighbourRow?.actor?.authority?.id, "neighbour");
  walk.check("The neighbour's thread: the attempt is a row refused as unavailable");

  const phoneRow = row("add_item", phoneAdd.thread);
  assert.equal(phoneRow?.status, "success");
  assert.equal(phoneRow?.actor?.authority?.id, "jo.phone");
  assert.equal(phoneRow?.actor?.access, undefined);
  walk.check("Jo's phone's thread: the add is a row with no access limit");

  walk.extra = {
    links: {
      "jo.phone → jo": "no limit (same person)",
      "kim → jo": { list_items: { read: "all" }, add_item: { read: "all", write: "none" }, remove_item: { read: "all", write: "none" } },
      "neighbour → jo": { access: {} },
    },
    list: readList(),
  };
  walk.save(ledger);
  console.log(`\n${walk.checks.length} checks passed.`);
} finally {
  await runtime.stop();
  await rm(temporary, { recursive: true, force: true });
}
