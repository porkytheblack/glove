// Runs the bookkeeper with a real model (ANTHROPIC_API_KEY, or
// GLOVE_PROVIDER and its key) behind Foundry's HTTP API on port 4154. The
// owner and Alex's child are made on first start; everything lives in ./.data
// and survives restarts. Drive it with the client or curl (see README).
import { OPENING_SHEET, readExpenses, writeExpenses } from "../lib/expenses.js";
import { boot } from "./boot.js";

if (readExpenses().length === 0) writeExpenses(OPENING_SHEET);
const app = await boot();
const existing = new Set((await app.client.agentInstances()).map((agent) => agent.id));
if (!existing.has("finance")) await app.client.createAgent("bookkeeper", { id: "finance", name: "Team bookkeeper" });
if (!existing.has("finance.alex")) {
  await app.client.spawnChild("finance", {
    id: "finance.alex",
    name: "Bookkeeper, for Alex",
    access: { list_expenses: "mine", add_expense: "mine", edit_expense: "mine", delete_expense: "mine" },
    instructions: "You help Alex file their own expenses.",
  });
}
console.log(`Foundry is listening on ${app.url}.`);
console.log(`  Alex's reports to the owner: ${app.url}/api/agent-instances/finance/reports`);
console.log(`  The ledger (from .data/ledger.jsonl): ${app.url}/api/ledger?instance=finance.alex`);

const stop = async () => { await app.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
