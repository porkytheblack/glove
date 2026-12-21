// Runs the household with a real model (ANTHROPIC_API_KEY, or GLOVE_PROVIDER
// and its key) behind Foundry's server and inspector. The four instances are
// made on first start; the shopping list lives in ./.data.
import { fileURLToPath } from "node:url";
import { FoundryRuntime, FoundryServer } from "glove-foundry";
import application from "../foundry.application.js";
import config from "../foundry.config.js";
import { STARTING_LIST, readList, writeList } from "../lib/shopping.js";

if (readList().length === 0) writeList(STARTING_LIST);
const runtime = await FoundryRuntime.discover({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
  agentsDir: fileURLToPath(new URL("../agents/", import.meta.url)),
  application,
  config,
});
await runtime.start();
const household = [
  { id: "jo", name: "Jo's agent", context: { person: "jo", household: "elm-street" } },
  { id: "kim", name: "Kim's agent", context: { person: "kim", household: "elm-street" } },
  { id: "jo.phone", name: "Jo's phone", context: { person: "jo" } },
  { id: "neighbour", name: "Pat next door", context: { person: "pat", household: "oak-lane" } },
];
const existing = new Set((await runtime.listAgentInstances()).map((agent) => agent.id));
for (const agent of household) {
  if (!existing.has(agent.id)) await runtime.createAgent("household", agent);
}
const server = new FoundryServer(runtime, config.server);
const { url } = await server.listen();
console.log(`Foundry is listening on ${url}. Instances: ${household.map((agent) => agent.id).join(", ")}. The ledger is at ${url}/api/ledger.`);

const stop = async () => { await server.close(); await runtime.stop(); process.exit(0); };
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
