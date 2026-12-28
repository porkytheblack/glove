import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import type { FoundryAgentConventionModule } from "./definition.js";
import { compileAgentModule } from "./agent-runtime.js";
import { agentsDirOf, bindAgentLocalDefinitions, discoverAgents, isFactoryFile } from "./discovery.js";
import { DURABLE_SEGMENT } from "./durable-subagents.js";

/** Private Station signal module loader. Explicit identity avoids process-global discovery races. */
export async function loadExecutionAgent(route: string, file: string, agentsDir = agentsDirOf(file, route)) {
  if (route.includes(DURABLE_SEGMENT)) {
    const found = (await discoverAgents({ agentsDir })).find((agent) => agent.route === route);
    if (!found) throw new Error(`Durable subagent definition "${route}" was not found.`);
    return compileAgentModule(route, { default: found.definition });
  }
  if (isFactoryFile(file)) {
    const { loadFactory } = await import("./factories/load.js");
    const definition = await (await loadFactory(file, { agentsDir })).agent(route.split("/").at(-1)!);
    return compileAgentModule(route, { default: definition });
  }
  const module = await import(pathToFileURL(file).href) as FoundryAgentConventionModule;
  await bindAgentLocalDefinitions(dirname(file));
  return compileAgentModule(route, module);
}
