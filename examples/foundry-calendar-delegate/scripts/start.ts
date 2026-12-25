// Runs the calendar delegate with a real model (ANTHROPIC_API_KEY, or
// GLOVE_PROVIDER and its key) behind Foundry's server and inspector. Maya and
// her child for Sam are made on first start; the calendar lives in ./data.
import { fileURLToPath } from "node:url";
import { FoundryRuntime, FoundryServer } from "glove-foundry";
import application from "../foundry.application.js";
import config from "../foundry.config.js";
import { MAYAS_WEEK, readCalendar, writeCalendar } from "../lib/calendar.js";

if (readCalendar().length === 0) writeCalendar(MAYAS_WEEK);
const runtime = await FoundryRuntime.discover({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
  agentsDir: fileURLToPath(new URL("../agents/", import.meta.url)),
  application,
  config,
});
await runtime.start();
const existing = new Set((await runtime.listAgentInstances()).map((agent) => agent.id));
if (!existing.has("maya")) {
  await runtime.createAgent("assistant", { id: "maya", name: "Maya's assistant" });
}
if (!existing.has("maya.sam")) {
  await runtime.spawnChild("maya", {
    id: "maya.sam",
    name: "Maya's assistant, for Sam",
    access: { list_events: "mine", create_event: "mine", move_event: "mine" },
    instructions: "You are booking one meeting with Sam. Keep it to 30 minutes.",
  });
}
const server = new FoundryServer(runtime, config.server);
const { url } = await server.listen();
console.log(`Foundry is listening on ${url}. Talk to Sam's side at ${url}/api/agent-instances/maya.sam; Maya's reports are at ${url}/api/agent-instances/maya/reports.`);

const stop = async () => { await server.close(); await runtime.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
