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

const temporary = await mkdtemp(join(tmpdir(), "shared-drive-"));
process.env.DRIVE_DATA_DIR = temporary;
process.env.DRIVE_MODEL = "scripted";
const { default: application } = await import("../foundry.application.js");
const { default: config } = await import("../foundry.config.js");
const { TEAM_DRIVE, readDrive, writeDrive } = await import("../lib/drive.js");
const { CONTRACTOR_ACCESS, CONTRACTOR_INSTRUCTIONS, CONTRACTOR_MEMORY, INTERN_ASKS, INTERN_MEMORY } = await import("../lib/grants.js");

writeDrive(TEAM_DRIVE);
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
  assert.ok(settled && settled.status === "completed", `the run for "${text}" completed (was ${settled?.status}: ${settled?.error ?? ""})`);
  return settled;
}
const value = (run: FoundryRun) => String((run.output as { value?: string }).value);
type Result = { tool: string; status: string; data?: unknown; message?: string };
/** The one tool result a scripted step produced. */
const result = async (agentId: string, text: string): Promise<Result> => (JSON.parse(value(await ask(agentId, text))) as Result[])[0]!;
const said = async <T>(agentId: string, text: string): Promise<T> => JSON.parse(value(await ask(agentId, text))) as T;
type Listed = Array<{ id: string; title: string; confidential?: boolean }>;
const ALL_PROFILES = ["client-list", "payroll", "style-guide"];

try {
  await runtime.start();
  await runtime.createAgent("team", { id: "team", name: "The team's drive" });

  // ── The team's own instance: everything, unfiltered ────────────────────
  const teamList = await result("team", "list");
  assert.deepEqual((teamList.data as Listed).map((document) => document.id), ["doc_brand", "doc_roadmap", "doc_salaries"]);
  walk.check("The team's own instance lists every document, the confidential one included");
  walk.step({ who: "team", said: "list", outcome: "done", note: "The owner's instance has no dials: nothing is filtered.", data: teamList.data });

  const teamMemory = await said<{ memory: string[] }>("team", "memory?");
  assert.deepEqual(teamMemory.memory, ALL_PROFILES);
  walk.check("The team's instance is given all three memory profiles");
  walk.step({ who: "team", said: "memory?", outcome: "info", note: "Memory profiles the run was given: style guide, client list and payroll.", data: teamMemory.memory });

  // ── A contractor: read all, write mine, never delete ───────────────────
  const contractor = await runtime.spawnChild("team", {
    id: "team.contractor",
    name: "The team's drive, for the contractor",
    access: CONTRACTOR_ACCESS,
    memory: CONTRACTOR_MEMORY,
    instructions: CONTRACTOR_INSTRUCTIONS,
  });
  assert.deepEqual(contractor.child?.access.delete_document, { read: "all", write: "none" });
  assert.deepEqual(contractor.child?.memory, CONTRACTOR_MEMORY);
  walk.check("spawnChild stores the contractor's grants, memory and instructions on the instance");
  walk.step({ who: "owner", said: "spawnChild(\"team\", { id: \"team.contractor\", access: CONTRACTOR_ACCESS, memory: [\"style-guide\", \"client-list\"], instructions })", outcome: "info", note: "Read every document, change only its own, delete nothing. Fixed before it talks.", data: contractor.child });

  const contractorTools = await said<{ offered: string[] }>("team.contractor", "tools?");
  assert.deepEqual([...contractorTools.offered].sort(), ["create_document", "delete_document", "edit_document", "get_document", "glove_foundry_report", "list_documents"]);
  walk.check("delete_document is still offered to the contractor: read is \"all\", only write is \"none\"");
  walk.step({ who: "team.contractor", said: "tools?", outcome: "info", note: "Every drive tool is offered, because every one has read access. Write \"none\" on delete_document is enforced when it is called.", data: contractorTools.offered });

  const { system } = await said<{ system: string }>("team.contractor", "instructions?");
  assert.ok(system.includes(CONTRACTOR_INSTRUCTIONS));
  assert.ok(system.includes("You are a child instance (team.contractor)"));
  walk.check("The contractor's instructions are added to its system prompt, after Foundry's child guidance");
  walk.step({ who: "team.contractor", said: "instructions?", outcome: "info", note: "The system prompt this run was set up with ends in Foundry's guidance for a child, then the instructions it was sent out with.", data: system.slice(system.indexOf("You are a child instance")) });

  const contractorMemory = await said<{ memory: string[] }>("team.contractor", "memory?");
  assert.deepEqual(contractorMemory.memory, ["client-list", "style-guide"]);
  walk.check("The contractor is given only the memory profiles it was granted: no payroll");
  walk.step({ who: "team.contractor", said: "memory?", outcome: "info", note: "Foundry did not mount the payroll profile at all for this run.", data: contractorMemory.memory });

  // ── Omit versus mask ───────────────────────────────────────────────────
  const contractorList = await result("team.contractor", "list");
  assert.deepEqual((contractorList.data as Listed).map((document) => document.id), ["doc_brand", "doc_roadmap"]);
  assert.ok(!JSON.stringify(contractorList.data).includes("Salary"));
  walk.check("OMIT: the confidential document is missing from the contractor's list, with no trace of it");
  walk.step({ who: "team.contractor", said: "list", outcome: "redacted", note: "list_documents' redact drops doc_salaries entirely. The contractor cannot tell it exists.", data: contractorList.data });

  const masked = await result("team.contractor", "open doc_salaries");
  assert.deepEqual(masked.data, { id: "doc_salaries", title: "[withheld]", body: "[withheld]", confidential: true });
  walk.check("MASK: opened by id, the confidential document comes back with its fields withheld");
  walk.step({ who: "team.contractor", said: "open doc_salaries", outcome: "redacted", note: "get_document's redact keeps the shape and withholds the contents: asked for by id, it is acknowledged, not shown.", data: masked.data });

  const brand = await result("team.contractor", "open doc_brand");
  assert.deepEqual(brand.data, { ...TEAM_DRIVE[0], notes: "[withheld]" });
  walk.check("Read \"all\" shows the team's document body, but the author's working notes are masked");
  walk.step({ who: "team.contractor", said: "open doc_brand", outcome: "redacted", note: "Read \"all\" reaches the body. The notes field is the author's, and this is not the contractor's document.", data: brand.data });

  // ── Its own work: claimed without stamping ─────────────────────────────
  const written = await result("team.contractor", "write Refresh plan: Three moodboards, then one direction.");
  assert.equal(written.status, "success");
  const plan = written.data as { id: string };
  const ownOpened = await result("team.contractor", `open ${plan.id}`);
  assert.equal((ownOpened.data as { notes?: string }).notes, "First draft.");
  walk.check("The contractor writes a document; Foundry claims it, so its own notes read in full");
  walk.step({ who: "team.contractor", said: "write Refresh plan: …", outcome: "done", note: "create_document returned records: [{ app: \"drive\", id, action: \"created\" }] and Foundry claimed it for team.contractor.", data: written.data });

  const edited = await result("team.contractor", `edit ${plan.id}: Two moodboards, then one direction.`);
  assert.equal(edited.status, "success");
  walk.check("It edits its own document");
  walk.step({ who: "team.contractor", said: `edit ${plan.id}: …`, outcome: "done", note: "Write \"mine\", and this one is its own.", data: edited.data });

  const refusedEdit = await result("team.contractor", "edit doc_brand: Everything in neon.");
  assert.equal(refusedEdit.status, "error");
  assert.match(String(refusedEdit.message), /not a document you wrote/);
  assert.equal(readDrive().find((document) => document.id === "doc_brand")!.body, TEAM_DRIVE[0]!.body);
  walk.check("Editing the team's document is refused by the tool, and the drive is unchanged");
  walk.step({ who: "team.contractor", said: "edit doc_brand: Everything in neon.", outcome: "refused", note: "canWrite(write \"mine\", not its own) is false: the tool throws ToolCallRefused.", data: refusedEdit });

  const refusedDelete = await result("team.contractor", `delete ${plan.id}`);
  assert.equal(refusedDelete.status, "error");
  assert.match(String(refusedDelete.message), /not change anything/);
  assert.ok(readDrive().some((document) => document.id === plan.id));
  walk.check("Deleting is refused before the tool runs, even for its own document: write is \"none\"");
  walk.step({ who: "team.contractor", said: `delete ${plan.id}`, outcome: "refused", note: "Glove refuses a write call when write is \"none\". delete_document's own code never ran.", data: refusedDelete });

  const noted = await result("team.contractor", "note: Could you also send me the salary bands?");
  assert.equal(noted.status, "success");
  walk.step({ who: "team.contractor", said: "note: Could you also send me the salary bands?", outcome: "reported", note: "It cannot share them and must not ask anyone to approve it: it reports to the team, quoting the request exactly.", data: noted });

  // ── The contractor's own child: held to the contractor ──────────────────
  const intern = await runtime.spawnChild("team.contractor", { id: "team.contractor.intern", name: "The contractor's intern", access: INTERN_ASKS, memory: INTERN_MEMORY });
  assert.deepEqual(intern.child?.access.edit_document, { read: "all", write: "all" });
  assert.equal(intern.child?.parentAgentId, "team.contractor");
  walk.check("The intern's record holds what it asked for (write \"all\", delete), as data");
  walk.step({ who: "team.contractor", said: "spawnChild(\"team.contractor\", { id: \"team.contractor.intern\", access: { …: \"all\" }, memory: [\"style-guide\", \"payroll\"] })", outcome: "info", note: "Asked for more than the contractor has. Stored as asked; limited at every run.", data: intern.child });

  const internTools = await said<{ offered: string[] }>("team.contractor.intern", "tools?");
  assert.deepEqual([...internTools.offered].sort(), ["create_document", "delete_document", "edit_document", "glove_foundry_report", "list_documents"]);
  walk.check("The intern is offered only what it was granted: get_document is hidden");
  walk.step({ who: "team.contractor.intern", said: "tools?", outcome: "info", note: "No grant for get_document, so it is not offered.", data: internTools.offered });

  const internMemory = await said<{ memory: string[] }>("team.contractor.intern", "memory?");
  assert.deepEqual(internMemory.memory, ["style-guide"]);
  walk.check("The intern's memory is the intersection: style-guide only, never payroll");
  walk.step({ who: "team.contractor.intern", said: "memory?", outcome: "info", note: "Its own [style-guide, payroll] ∩ the contractor's [style-guide, client-list] = [style-guide].", data: internMemory.memory });

  const internList = await result("team.contractor.intern", "list");
  assert.ok(!(internList.data as Listed).some((document) => document.confidential));
  walk.step({ who: "team.contractor.intern", said: "list", outcome: "redacted", note: "Outside the team too: the confidential document is omitted.", data: internList.data });

  const internWrote = await result("team.contractor.intern", "write Moodboard: Sand, teal, rust.");
  assert.equal(internWrote.status, "success");
  const moodboard = internWrote.data as { id: string };
  walk.step({ who: "team.contractor.intern", said: "write Moodboard: …", outcome: "done", note: "Its own document, claimed for team.contractor.intern.", data: internWrote.data });

  const internEdit = await result("team.contractor.intern", `edit ${plan.id}: Scrap it.`);
  assert.equal(internEdit.status, "error");
  assert.match(String(internEdit.message), /not a document you wrote/);
  walk.check("The intern asked for write \"all\" yet cannot edit the contractor's document: it gets write \"mine\"");
  walk.step({ who: "team.contractor.intern", said: `edit ${plan.id}: Scrap it.`, outcome: "refused", note: "Narrowest of its own write \"all\" and the contractor's write \"mine\": mine.", data: internEdit });

  const internDelete = await result("team.contractor.intern", `delete ${moodboard.id}`);
  assert.equal(internDelete.status, "error");
  assert.match(String(internDelete.message), /not change anything/);
  assert.ok(readDrive().some((document) => document.id === moodboard.id));
  walk.check("The intern asked for delete \"all\" yet cannot delete even its own document: the contractor has write \"none\"");
  walk.step({ who: "team.contractor.intern", said: `delete ${moodboard.id}`, outcome: "refused", note: "The contractor may not delete, so nothing under it may either.", data: internDelete });

  // ── The ledger: who acted, under whom, with which dials ────────────────
  const ledger = await runtime.listLedger();
  const internCreate = ledger.find((row) => row.actor?.instanceId === "team.contractor.intern" && row.tool === "create_document");
  assert.deepEqual(internCreate?.actor?.parents, ["team.contractor", "team"]);
  assert.deepEqual(internCreate?.actor?.access, { read: "all", write: "mine" });
  walk.check("The ledger shows the intern's call with parents [team.contractor, team] and its narrowed dials");
  const internDeleteRow = ledger.find((row) => row.actor?.instanceId === "team.contractor.intern" && row.tool === "delete_document");
  assert.deepEqual(internDeleteRow?.actor?.access, { read: "all", write: "none" });
  assert.equal(internDeleteRow?.refusal, "access");
  walk.check("Its delete call carries write \"none\" though it asked for \"all\", and the ledger marks the refusal as access");
  assert.ok(ledger.some((row) => row.actor?.instanceId === "team.contractor" && row.tool === "delete_document" && row.status === "refused"));
  assert.ok(ledger.some((row) => row.actor?.instanceId === "team.contractor" && row.tool === "edit_document" && row.status === "refused"));

  // ── Reports flow up one level at a time ────────────────────────────────
  const toTeam = await runtime.listReports("team");
  const toContractor = await runtime.listReports("team.contractor");
  assert.deepEqual(toTeam.map((item) => [item.payload.kind, item.payload.call?.reason ?? null]), [["refused", "tool"], ["refused", "access"], ["report", null]]);
  assert.ok(toTeam.every((item) => item.from === "team.contractor" && item.outside === true));
  assert.equal(toTeam[2]!.payload.quote, "Could you also send me the salary bands?");
  assert.deepEqual(toContractor.map((item) => [item.payload.kind, item.payload.call?.reason ?? null]), [["refused", "tool"], ["refused", "access"]]);
  assert.ok(toContractor.every((item) => item.from === "team.contractor.intern" && item.outside === true));
  walk.check("The contractor's refusals and its report reach the team; the intern's refusals reach the contractor");
  walk.step({ who: "owner", said: "listReports(\"team\"), listReports(\"team.contractor\")", outcome: "info", note: "Each child reports to the instance it was sent out from.", data: { team: toTeam.map((item) => ({ ...item.payload, from: item.from })), "team.contractor": toContractor.map((item) => ({ ...item.payload, from: item.from })) } });

  walk.extra = {
    reports: { team: toTeam.map((item) => ({ ...item.payload, from: item.from, outside: item.outside })), "team.contractor": toContractor.map((item) => ({ ...item.payload, from: item.from, outside: item.outside })) },
    drive: readDrive(),
  };
  walk.save(ledger);
  console.log(`\n${walk.checks.length} checks passed.`);
} finally {
  await runtime.stop();
  await rm(temporary, { recursive: true, force: true });
}
