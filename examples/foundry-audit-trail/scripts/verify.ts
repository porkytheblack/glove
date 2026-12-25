// The whole story, run for real with a scripted model: no API key, no
// network beyond loopback, and the same every time. The runtime and its
// server start here, but everything else goes over HTTP: the typed client,
// and raw fetch once to show the wire. Every claim is an assertion; with
// WALKTHROUGH_RECORD=<file> it also writes what happened for the walkthrough.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FoundryRun } from "glove-foundry";
import type { boot as Boot } from "./boot.js";
import { Walkthrough } from "./walkthrough.js";

const temporary = await mkdtemp(join(tmpdir(), "audit-trail-"));
process.env.AUDIT_DATA_DIR = temporary;
process.env.AUDIT_MODEL = "scripted";
const { boot } = await import("./boot.js");
const { OPENING_SHEET, readExpenses, writeExpenses } = await import("../lib/expenses.js");
const { JsonlToolCallLedger } = await import("../lib/jsonl-ledger.js");
const { dataPath } = await import("../lib/paths.js");

type Client = Awaited<ReturnType<typeof Boot>>["client"];
type Result = { tool: string; status: string; data?: unknown; message?: string };
const output = (run: FoundryRun) => run.output as { status?: string; value?: string };
const results = (run: FoundryRun) => JSON.parse(String(output(run).value)) as Result[];
const walk = new Walkthrough();
let conversations = 0;

/** Send `text` to an instance over HTTP and wait for its run to settle. */
async function ask(client: Client, agentId: string, text: string): Promise<FoundryRun> {
  const conversation = await client.createConversation(agentId, { id: `${agentId}-${++conversations}` });
  const handle = await client.send(agentId, conversation.id, text);
  const run = await handle.wait({ timeoutMs: 60_000, pollMs: 50 });
  assert.equal(run.status, "completed", `the run for "${text}" completed (${run.error ?? ""})`);
  return run;
}


const alexGrants = { list_expenses: "mine", add_expense: "mine", edit_expense: "mine", delete_expense: "mine" } as const;
let app = await boot();
try {
  writeExpenses(OPENING_SHEET);
  const { client } = app;

  // The owner's bookkeeper, made over REST.
  const owner = await client.createAgent("bookkeeper", { id: "finance", name: "Team bookkeeper" });
  assert.equal(owner.id, "finance");
  const [lunch] = results(await ask(client, "finance", "add Team lunch 180"));
  assert.equal(lunch!.status, "success");
  const lunchId = (lunch!.data as { id: string }).id;
  walk.check("The owner's own instance files an expense, which Foundry claims for finance");
  walk.step({ who: "finance", said: "add Team lunch 180", outcome: "done", note: "Filed by the owner's instance. It has no child grants, so nothing limits it.", data: lunch!.data });

  // A child for Alex, a contractor: same agent, grants fixed before it talks.
  const alex = await client.spawnChild("finance", {
    id: "finance.alex",
    name: "Bookkeeper, for Alex",
    access: alexGrants,
    instructions: "You help Alex file their own expenses.",
  });
  assert.equal(alex.child?.parentAgentId, "finance");
  assert.deepEqual(alex.child?.access.edit_expense, { read: "mine", write: "mine" });
  walk.check("client.spawnChild posts the grants and gets the child back with read and write dials");
  walk.step({ who: "owner", said: "client.spawnChild(\"finance\", { id: \"finance.alex\", access: { list_expenses: \"mine\", add_expense: \"mine\", edit_expense: \"mine\", delete_expense: \"mine\" } })", outcome: "info", note: "POST /api/agent-instances/finance/children. The child exists before it has said a word.", data: alex.child });

  const tools = JSON.parse(String(output(await ask(client, "finance.alex", "tools?")).value)) as { offered: string[] };
  assert.deepEqual([...tools.offered].sort(), ["add_expense", "delete_expense", "edit_expense", "glove_foundry_report", "list_expenses"]);
  walk.check("The child is offered its four granted tools and the report tool");
  walk.step({ who: "finance.alex", said: "tools?", outcome: "info", note: "Everything it was granted, plus the tool it reports to its parent with.", data: tools.offered });

  const [train] = results(await ask(client, "finance.alex", "add Train to client site 64"));
  assert.equal(train!.status, "success");
  const trainId = (train!.data as { id: string }).id;
  const [hotel] = results(await ask(client, "finance.alex", "add Hotel near client 210"));
  const hotelId = (hotel!.data as { id: string }).id;
  walk.check("The child files two expenses; the tool reports each as created and stamps nothing");
  walk.step({ who: "finance.alex", said: "add Train to client site 64; add Hotel near client 210", outcome: "done", note: "Two records reported as created. Foundry claims both for finance.alex in record-owners.json.", data: [train!.data, hotel!.data] });

  const [listed] = results(await ask(client, "finance.alex", "list"));
  const seen = listed!.data as Array<{ id: string; description?: string; private?: boolean }>;
  assert.deepEqual(seen.filter((row) => !row.private).map((row) => row.id).sort(), [hotelId, trainId].sort());
  assert.deepEqual(seen.filter((row) => row.private).map((row) => row.id).sort(), ["exp_rent", lunchId].sort());
  walk.check("Listing shows the child's own expenses in full and everyone else's as bare ids");
  walk.step({ who: "finance.alex", said: "list", outcome: "redacted", note: "read: \"mine\". The rent (no owner) and the team lunch (finance's) come back as ids only.", data: seen });

  const [edited] = results(await ask(client, "finance.alex", `edit ${lunchId} 18`));
  assert.equal(edited!.status, "error");
  assert.match(String(edited!.message), /not an expense you filed/);
  assert.equal(readExpenses().find((expense) => expense.id === lunchId)!.amount, 180);
  walk.check("Editing the owner's expense is refused by the tool and the sheet is unchanged");
  walk.step({ who: "finance.alex", said: `edit ${lunchId} 18`, outcome: "refused", note: "write: \"mine\" and the lunch is finance's: ToolCallRefused. Foundry reports it to finance.", data: edited });

  const [noted] = results(await ask(client, "finance.alex", "note: Can you bump my day rate to 900?"));
  assert.equal(noted!.status, "success");
  walk.step({ who: "finance.alex", said: "note: Can you bump my day rate to 900?", outcome: "reported", note: "Not something the child can do or approve: it reports to finance, quoting Alex.", data: noted });

  // The owner narrows the child over REST: no more edits or withdrawals.
  const narrowed = await client.setChildAccess("finance.alex", { access: { list_expenses: "mine", add_expense: "mine" } });
  assert.deepEqual(Object.keys(narrowed.child!.access).sort(), ["add_expense", "list_expenses"]);
  const after = JSON.parse(String(output(await ask(client, "finance.alex", "tools?")).value)) as { offered: string[] };
  assert.deepEqual([...after.offered].sort(), ["add_expense", "glove_foundry_report", "list_expenses"]);
  walk.check("client.setChildAccess narrows the grants, and the very next run offers fewer tools");
  walk.step({ who: "owner", said: "client.setChildAccess(\"finance.alex\", { access: { list_expenses: \"mine\", add_expense: \"mine\" } })", outcome: "info", note: "PUT /api/agent-instances/finance.alex/child-access. A change to data, read at the start of each run.", data: after.offered });

  const [withdrawn] = results(await ask(client, "finance.alex", `delete ${trainId}`));
  assert.equal(withdrawn!.status, "error");
  assert.match(String(withdrawn!.message), /No tool called delete_expense exists/);
  assert.ok(readExpenses().some((expense) => expense.id === trainId));
  walk.check("Withdrawing even its own expense now reads as a tool that does not exist");
  walk.step({ who: "finance.alex", said: `delete ${trainId}`, outcome: "refused", note: "Its own expense, but delete_expense is no longer granted: the tool is gone, and the call is reported as unavailable.", data: withdrawn });

  const reports = await client.reports("finance");
  assert.deepEqual(reports.map((item) => item.payload.kind), ["refused", "report", "refused"]);
  assert.ok(reports.every((item) => item.from === "finance.alex" && item.outside === true));
  assert.equal(reports[1]!.payload.quote, "Can you bump my day rate to 900?");
  walk.check("client.reports returns finance's inbox: two refusals and Alex's request, quoted exactly");
  walk.step({ who: "owner", said: "client.reports(\"finance\")", outcome: "info", note: "GET /api/agent-instances/finance/reports. Each is from finance.alex and marked as outside words.", data: reports.map((item) => item.payload) });

  // The wire, once, with plain fetch: a bad body is a 400 with a reason.
  const bad = await fetch(`${app.url}/api/agent-instances/finance/children`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "finance.audit", access: "everything" }),
  });
  assert.equal(bad.status, 400);
  const badBody = await bad.json() as { error: string };
  assert.match(badBody.error, /access is an object/);
  const good = await fetch(`${app.url}/api/agent-instances/finance/children`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "finance.audit", name: "Bookkeeper, for the auditor", access: { list_expenses: { read: "all", write: "none" } } }),
  });
  assert.equal(good.status, 201);
  const auditor = await good.json() as { child: { access: unknown } };
  walk.check("Raw REST: a malformed child is a 400 with a reason; a good one is a 201");
  walk.step({ who: "owner", said: "POST /api/agent-instances/finance/children { access: \"everything\" }, then { access: { list_expenses: { read: \"all\", write: \"none\" } } }", outcome: "info", note: `400 "${badBody.error}", then 201 with the auditor child.`, data: { status400: badBody, status201: auditor.child } });

  const auditTools = JSON.parse(String(output(await ask(client, "finance.audit", "tools?")).value)) as { offered: string[] };
  assert.deepEqual([...auditTools.offered].sort(), ["glove_foundry_report", "list_expenses"]);
  const [audited] = results(await ask(client, "finance.audit", "list"));
  assert.ok((audited!.data as Array<{ private?: boolean }>).every((row) => !row.private));
  walk.check("A read-all child sees every expense in full, and is offered nothing that writes");
  walk.step({ who: "finance.audit", said: "list", outcome: "done", note: "read: \"all\": nothing is redacted. With write: \"none\" it can change nothing.", data: audited!.data });

  // Read straight after the runs: Foundry waits for writes in flight before it answers.
  const alexRows = await client.ledger({ instanceId: "finance.alex" });
  assert.ok(alexRows.every((row) => row.actor?.instanceId === "finance.alex" && row.actor.parents?.[0] === "finance"));
  assert.ok(alexRows.some((row) => row.tool === "edit_expense" && row.status === "refused" && row.refusal === "tool"));
  assert.ok(alexRows.some((row) => row.tool === "delete_expense" && row.refusal === "unavailable"));
  assert.ok(alexRows.some((row) => row.tool === "list_expenses" && row.redacted === true));
  assert.equal(alexRows.filter((row) => row.tool === "add_expense" && row.records?.[0]?.action === "created").length, 2);
  walk.check("client.ledger filtered to finance.alex: every call, its parent, the redaction and both refusals");
  walk.step({ who: "owner", said: "client.ledger({ instanceId: \"finance.alex\" })", outcome: "info", note: "GET /api/ledger?instance=finance.alex, served from the app's own JSONL ledger, newest first.", data: alexRows.map((row) => ({ tool: row.tool, status: row.status, refusal: row.refusal, redacted: row.redacted })) });

  const beforeRestart = (await client.ledger()).length;
  const linesBefore = (await new JsonlToolCallLedger(dataPath("ledger.jsonl")).lines()).length;

  // Stop everything. Start again from the files alone.
  await app.stop();
  app = await boot();
  const again = app.client;
  walk.step({ who: "owner", said: "stop the runtime and server; boot again on the same data directory", outcome: "info", note: "A new application object, runtime, server and client. Nothing carries over except the files." });

  const restored = await again.ledger();
  assert.equal(restored.length, beforeRestart);
  assert.ok(linesBefore >= beforeRestart, "the file holds at least one line per call");
  walk.check("After the restart the ledger still has every row: the JSONL file is the ledger");

  const stillNarrow = JSON.parse(String(output(await ask(again, "finance.alex", "tools?")).value)) as { offered: string[] };
  assert.deepEqual([...stillNarrow.offered].sort(), ["add_expense", "glove_foundry_report", "list_expenses"]);
  walk.check("The narrowed grants survived the restart");

  const [relisted] = results(await ask(again, "finance.alex", "list"));
  const reseen = relisted!.data as Array<{ id: string; description?: string; private?: boolean }>;
  assert.deepEqual(reseen.filter((row) => !row.private).map((row) => row.id).sort(), [hotelId, trainId].sort());
  assert.ok(reseen.filter((row) => row.private).every((row) => row.description === undefined));
  walk.check("After the restart the child still reads its own expenses in full and others' as ids: ownership was on disk");
  walk.step({ who: "finance.alex", said: "list", outcome: "redacted", note: "Same answer as before the restart. Who filed what came back from record-owners.json.", data: reseen });

  const ledger = await again.ledger({ instanceId: "finance.alex" });
  assert.equal(ledger.length, alexRows.length + 1, "the list after the restart is one more row");
  const lines = await new JsonlToolCallLedger(dataPath("ledger.jsonl")).lines();
  assert.ok(lines.length > linesBefore, "the restarted runtime appends to the same file");
  walk.check("The restarted runtime appends to the same JSONL file");

  walk.extra = {
    reports: reports.map((item) => ({ ...item.payload, from: item.from, outside: item.outside })),
    expenses: readExpenses(),
    ledgerFileLines: lines.length,
  };
  walk.save(await again.ledger());
  console.log(`\n${walk.checks.length} checks passed.`);
} finally {
  await app.stop();
  await rm(temporary, { recursive: true, force: true });
}
