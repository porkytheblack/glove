// Runs the support desk with a real model (ANTHROPIC_API_KEY, or
// GLOVE_PROVIDER and its key) behind Foundry's server and inspector. Acme's
// instance, Ana's child and the hand-over of Ana's tickets are made on first
// start; the tickets and refunds live in ./.data.
import { fileURLToPath } from "node:url";
import { FoundryRuntime, FoundryServer } from "glove-foundry";
import application from "../foundry.application.js";
import config from "../foundry.config.js";
import { ACME_TICKETS, readTickets, writeTickets } from "../lib/tickets.js";

if (readTickets().length === 0) writeTickets(ACME_TICKETS);
const runtime = await FoundryRuntime.discover({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
  agentsDir: fileURLToPath(new URL("../agents/", import.meta.url)),
  application,
  config,
});
await runtime.start();
const existing = new Set((await runtime.listAgentInstances()).map((agent) => agent.id));
if (!existing.has("acme")) {
  await runtime.createAgent("support", {
    id: "acme",
    name: "Acme support",
    installations: [{ kind: "application", id: "tickets" }],
  });
}
if (!existing.has("acme.customer-ana")) {
  const child = await runtime.spawnChild("acme", {
    id: "acme.customer-ana",
    name: "Acme support, for Ana",
    access: { tickets: { read: "mine", write: "none" } },
    instructions: "You are talking with Ana, a customer. Help with her own tickets only.",
  });
  // First claim wins, so handing the tickets over again changes nothing.
  await application.recordOwners!.claim(
    ACME_TICKETS.filter((ticket) => ticket.customer === "ana").map((ticket) => ({ app: "tickets", id: ticket.id, stamp: { instance: child.id } })),
    child.workspaceId,
  );
}
const server = new FoundryServer(runtime, config.server);
const { url } = await server.listen();
console.log(`Foundry is listening on ${url}. Ana's side is ${url}/api/agent-instances/acme.customer-ana; Acme's reports are at ${url}/api/agent-instances/acme/reports.`);

const stop = async () => { await server.close(); await runtime.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
