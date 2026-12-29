import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { getRunContext } from "station-signal";
import type { FoundryAgentConventionModule } from "./definition.js";
import { compileAgentModule, loadRuntimeApplication } from "./agent-runtime.js";
import { agentsDirOf, bindAgentLocalDefinitions, discoverAgents, isFactoryFile } from "./discovery.js";
import { DURABLE_SEGMENT } from "./durable-subagents.js";
import { factoriesIn, FOUNDRY_FACTORIES_ENV } from "./factories/environment.js";

/** Private Station signal module loader. Explicit identity avoids process-global discovery races. */
export async function loadExecutionAgent(route: string, file: string, agentsDir = agentsDirOf(file, route)) {
  const options = { agentsDir, env: { ...process.env }, factories: factoriesIn(process.env) };
  // A run has a process of its own. The one that queues runs reads all agents, and has the environment of none.
  const isRun = getRunContext() !== undefined;
  if (isRun) delete process.env[FOUNDRY_FACTORIES_ENV];
  const factory = isFactoryFile(file) ? await (await import("./factories/load.js")).loadFactory(file, options) : undefined;
  if (isRun) await takeOn(factory?.env);
  if (route.includes(DURABLE_SEGMENT)) {
    const found = (await discoverAgents(options)).find((agent) => agent.route === route);
    if (!found) throw new Error(`Durable subagent definition "${route}" was not found.`);
    if (isRun) await takeOn(found.env);
    return compileAgentModule(route, { default: found.definition });
  }
  if (factory) return compileAgentModule(route, { default: await factory.agent(route.split("/").at(-1)!) });
  const module = await import(pathToFileURL(file).href) as FoundryAgentConventionModule;
  await bindAgentLocalDefinitions(dirname(file));
  return compileAgentModule(route, module);
}

/** Give this process the environment of a factory, before its code is loaded. */
async function takeOn(env: Readonly<Record<string, string>> = {}): Promise<void> {
  if (!Object.keys(env).length) return;
  // The application is Foundry's and no part of the factory. It has to open the same stores here as it
  // does there, so it reads Foundry's environment. What is wrong with it shows when the run asks for it.
  await loadRuntimeApplication().catch(() => undefined);
  Object.assign(process.env, env);
}
