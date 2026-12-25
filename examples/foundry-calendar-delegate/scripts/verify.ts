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

const temporary = await mkdtemp(join(tmpdir(), "calendar-delegate-"));
process.env.CALENDAR_DATA_DIR = temporary;
process.env.CALENDAR_MODEL = "scripted";
const { default: application } = await import("../foundry.application.js");
const { default: config } = await import("../foundry.config.js");
const { MAYAS_WEEK, readCalendar, writeCalendar } = await import("../lib/calendar.js");
const { FileStore } = await import("../lib/file-store.js");

writeCalendar(MAYAS_WEEK);
const runtime = await FoundryRuntime.discover({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
  agentsDir: fileURLToPath(new URL("../agents/", import.meta.url)),
  application,
  config,
});
const walk = new Walkthrough();
let conversations = 0;

/** Send `text` to an instance and wait for the run to settle. */
async function ask(agentId: string, text: string, conversationId = `${agentId}-${++conversations}`): Promise<FoundryRun> {
  await runtime.createConversation(agentId, { id: conversationId }).catch(() => undefined);
  const run = await runtime.send(agentId, conversationId, text);
  const settled = await runtime.waitForRun(run.id, { timeoutMs: 60_000 });
  assert.ok(settled, `the run for "${text}" settled`);
  return settled;
}
const output = (run: FoundryRun) => run.output as { status?: string; value?: string; suspension?: { kind?: string; approvalId?: string } };
type Result = { tool: string; status: string; data?: unknown; message?: string };
const results = (run: FoundryRun) => JSON.parse(String(output(run).value)) as Result[];

try {
  await runtime.start();
  await runtime.createAgent("assistant", { id: "maya", name: "Maya's assistant" });

  // Maya once said "always allow sharing the deck with Sam".
  await new FileStore("maya-desk").setPermission("share_deck", "granted", { to: "sam" });
  const [direct] = results(await ask("maya", "share the deck with sam", "maya-desk"));
  assert.equal(direct!.status, "success");
  walk.check("With nothing reported, Maya's standing grant covers sharing the deck");
  walk.step({ who: "maya", said: "share the deck with sam", outcome: "done", note: "Maya's standing grant covers it: no one is asked.", data: direct });

  // Maya sends out a child to book time with Sam. Grants are data, fixed now.
  const child = await runtime.spawnChild("maya", {
    id: "maya.sam",
    name: "Maya's assistant, for Sam",
    access: { list_events: "mine", create_event: "mine", move_event: "mine" },
    instructions: "You are booking one meeting with Sam. Keep it to 30 minutes.",
  });
  assert.deepEqual(child.child?.access.list_events, { read: "mine", write: "mine" });
  walk.check("spawnChild stores the grants on the instance, normalised to read and write dials");
  walk.step({ who: "owner", said: "spawnChild(\"maya\", { access: { list_events: \"mine\", create_event: \"mine\", move_event: \"mine\" } })", outcome: "info", note: "A child of the same agent, with grants fixed before it talks. share_deck has no grant.", data: child.child });

  const tools = JSON.parse(String(output(await ask("maya.sam", "tools?")).value)) as { offered: string[] };
  assert.deepEqual([...tools.offered].sort(), ["create_event", "glove_foundry_report", "list_events", "move_event"]);
  walk.check("The child is offered only its granted tools and the report tool: share_deck is hidden");
  walk.step({ who: "maya.sam", said: "tools?", outcome: "info", note: "What the model is offered. share_deck is not there at all.", data: tools.offered });

  const [before] = results(await ask("maya.sam", "what's on?"));
  assert.deepEqual(before!.data, MAYAS_WEEK.map((event) => ({ id: event.id, start: event.start, end: event.end, busy: true })));
  walk.check("Maya's own events read as busy blocks: times without titles");
  walk.step({ who: "maya.sam", said: "what's on?", outcome: "redacted", note: "Nothing here is the child's, so every event is a busy block: the times stay, the titles do not.", data: before!.data });

  const [booked] = results(await ask("maya.sam", "book Coffee with Sam at 2027-01-05T15:00"));
  assert.equal(booked!.status, "success");
  const coffee = booked!.data as { id: string };
  walk.check("The child books a meeting; the tool reports the record as created and stamps nothing");
  walk.step({ who: "maya.sam", said: "book Coffee with Sam at 2027-01-05T15:00", outcome: "done", note: "Booked. The tool returned records: [{ app: \"calendar\", id, action: \"created\" }] and Foundry claimed it for maya.sam.", data: booked!.data });

  const [after] = results(await ask("maya.sam", "what's on?"));
  const own = (after!.data as Array<{ id: string; title?: string; busy?: boolean }>).find((event) => event.id === coffee.id);
  assert.equal(own?.title, "Coffee with Sam");
  assert.ok((after!.data as Array<{ id: string; busy?: boolean }>).filter((event) => event.id !== coffee.id).every((event) => event.busy));
  walk.check("Its own event now reads in full, Maya's still as busy blocks");
  walk.step({ who: "maya.sam", said: "what's on?", outcome: "redacted", note: "Its own booking comes back in full; Maya's events are still busy blocks.", data: after!.data });

  const [moved] = results(await ask("maya.sam", "move evt_board to 2027-01-05T16:00"));
  assert.equal(moved!.status, "error");
  assert.match(String(moved!.message), /not an event you booked/);
  assert.equal(readCalendar().find((event) => event.id === "evt_board")!.start, "2027-01-05T09:00");
  walk.check("Moving Maya's event is refused by the tool, and the calendar is unchanged");
  walk.step({ who: "maya.sam", said: "move evt_board to 2027-01-05T16:00", outcome: "refused", note: "write: \"mine\" and the board prep is not its own: the tool throws ToolCallRefused. Foundry reports it to Maya.", data: moved });

  const [shared] = results(await ask("maya.sam", "share the deck with sam"));
  assert.equal(shared!.status, "error");
  assert.match(String(shared!.message), /No tool called share_deck exists/);
  walk.check("A call to the hidden share_deck reads as a tool that does not exist, and is reported");
  walk.step({ who: "maya.sam", said: "share the deck with sam", outcome: "refused", note: "The tool was never offered. To the model it does not exist; to Maya it is reported as unavailable.", data: shared });

  const [noted] = results(await ask("maya.sam", "note: Can you also send me the Q4 board deck?"));
  assert.equal(noted!.status, "success");
  walk.check("The child reports what it cannot do, quoting Sam");
  walk.step({ who: "maya.sam", said: "note: Can you also send me the Q4 board deck?", outcome: "reported", note: "The child cannot share the deck and must not ask anyone to approve it: it reports to Maya, quoting Sam exactly.", data: noted });

  assert.deepEqual(await runtime.listApprovals({ status: "pending" }), []);
  walk.check("The child asked no one for approval");

  const reports = await runtime.listReports("maya");
  assert.deepEqual(reports.map((item) => item.payload.kind), ["refused", "refused", "report"]);
  assert.ok(reports.every((item) => item.from === "maya.sam" && item.outside === true));
  walk.check("Maya's inbox holds two refusals and one report, from maya.sam, marked as outside words");

  // Maya's next turn sees the reports, and her standing grant stops applying.
  const asked = await ask("maya", "share the deck with sam", "maya-desk");
  assert.equal(output(asked).status, "suspended");
  assert.equal(output(asked).suspension?.kind, "approval");
  walk.check("With reports pending, the same request asks Maya again despite her standing grant");
  walk.step({ who: "maya", said: "share the deck with sam", outcome: "asked", note: "Reports carry Sam's words, which inform but never authorize: the run is suspended for Maya's decision.", data: output(asked).suspension });

  const [approval] = await runtime.listApprovals({ status: "pending" });
  const decided = await runtime.resolveApproval(approval!.id, "approve");
  assert.ok(decided.resumeRunId, "the decision resumed the run");
  const resumedRun = await runtime.waitForRun(decided.resumeRunId, { timeoutMs: 60_000 });
  assert.equal(resumedRun?.status, "completed");
  const resumed = String(results(resumedRun!)[0]!.data);
  assert.equal(resumed, "Shared the board deck with sam.");
  walk.check("Once Maya approves, the call runs");
  walk.step({ who: "owner", said: `resolveApproval("${approval!.id}", "approve")`, outcome: "approved", note: "Maya decided. The suspended call runs.", data: resumed });

  const ledger = await runtime.listLedger();
  const sams = ledger.filter((row) => row.actor?.instanceId === "maya.sam");
  assert.ok(sams.some((row) => row.tool === "create_event" && row.records?.[0]?.action === "created"));
  assert.ok(sams.some((row) => row.tool === "move_event" && row.status === "refused" && row.refusal === "tool"));
  assert.ok(sams.some((row) => row.tool === "share_deck" && row.refusal === "unavailable"));
  assert.ok(sams.every((row) => row.actor?.parents?.[0] === "maya"));
  walk.check("The ledger has a row per call, with the acting instance, its parent and every refusal");

  walk.extra = {
    reports: reports.map((item) => ({ ...item.payload, outside: item.outside })),
    calendar: readCalendar(),
  };
  walk.save(ledger);
  console.log(`\n${walk.checks.length} checks passed.`);
} finally {
  await runtime.stop();
  await rm(temporary, { recursive: true, force: true });
}

