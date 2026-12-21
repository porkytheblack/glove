// Runs the shared drive with a real model (ANTHROPIC_API_KEY, or
// GLOVE_PROVIDER and its key) behind Foundry's server and inspector. The
// team's instance and its contractor are made on first start; the drive
// lives in ./.data.
import { fileURLToPath } from "node:url";
import { FoundryRuntime, FoundryServer } from "glove-foundry";
import application from "../foundry.application.js";
import config from "../foundry.config.js";
import { TEAM_DRIVE, readDrive, writeDrive } from "../lib/drive.js";
import { CONTRACTOR_ACCESS, CONTRACTOR_INSTRUCTIONS, CONTRACTOR_MEMORY } from "../lib/grants.js";

if (readDrive().length === 0) writeDrive(TEAM_DRIVE);
const runtime = await FoundryRuntime.discover({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
  agentsDir: fileURLToPath(new URL("../agents/", import.meta.url)),
  application,
  config,
});
await runtime.start();
const existing = new Set((await runtime.listAgentInstances()).map((agent) => agent.id));
if (!existing.has("team")) {
  await runtime.createAgent("team", { id: "team", name: "The team's drive" });
}
if (!existing.has("team.contractor")) {
  await runtime.spawnChild("team", {
    id: "team.contractor",
    name: "The team's drive, for the contractor",
    access: CONTRACTOR_ACCESS,
    memory: CONTRACTOR_MEMORY,
    instructions: CONTRACTOR_INSTRUCTIONS,
  });
}
const server = new FoundryServer(runtime, config.server);
const { url } = await server.listen();
console.log(`Foundry is listening on ${url}. The contractor is ${url}/api/agent-instances/team.contractor; the team's reports are at ${url}/api/agent-instances/team/reports.`);

const stop = async () => { await server.close(); await runtime.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
