import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getRunContext } from "station-signal";
import { defineAgentFromModule, internalAgentName, type FoundryAgentConventionModule } from "./definition.js";
import { compileAgentModule, loadRuntimeApplication } from "./agent-runtime.js";
import { agentsDirOf, bindAgentLocalDefinitions, isFactoryFile, workerOf, type DiscoveredAgent } from "./discovery.js";
import { DURABLE_SEGMENT } from "./durable-subagents.js";
import { asHost, becomeFactory, FOUNDRY_FACTORIES_ENV } from "./factories/process-env.js";
import { REGISTRIES, type ExecutionAgent, type GivenToFactories } from "./execution-protocol.js";

/** Private Station signal module loader. Explicit identity avoids process-global discovery races. */
export async function loadExecutionAgent({ route, filePath, agentsDir = agentsDirOf(filePath, route), rootDir, registries = [], contained }: ExecutionAgent) {
  const { [resolve(agentsDir)]: given = {}, [REGISTRIES]: givenToRegistries = {} } = JSON.parse(process.env[FOUNDRY_FACTORIES_ENV] || "{}") as GivenToFactories;
  // A run has a process of its own. The one that queues runs reads all agents, and is nobody's but the host's.
  const isRun = getRunContext() !== undefined;
  if (isRun) delete process.env[FOUNDRY_FACTORIES_ENV];
  const [owner, ...workers] = route.split(DURABLE_SEGMENT) as [string, ...string[]];
  let agent: DiscoveredAgent = { route: owner, filePath, relativePath: "", executionName: internalAgentName(owner), definition: undefined! };
  if (isFactoryFile(filePath)) {
    const [{ loadFactoryIn }, { Registries }] = await Promise.all([import("./factories/load.js"), import("./factories/registries.js")]);
    const factory = await loadFactoryIn(filePath, {
      agentsDir: resolve(agentsDir),
      ...(rootDir ? { rootDir: resolve(rootDir) } : {}),
      registries: new Registries(registries.map((place) => place.env ? { ...place, env: givenToRegistries[place.name] ?? {} } : place)),
      giving: (folder) => ({ env: given[folder] ?? {}, how: () => "Give it one where Foundry starts" }),
      ...(contained ? { contained } : {}),
    });
    if (isRun) {
      // The application is the host's and no part of the factory. It has to open the same stores here as it does
      // there, so it reads the host's environment. What is wrong with it shows when the run asks for it.
      await loadRuntimeApplication().catch(() => undefined);
      becomeFactory(factory.env);
    }
    const definition = await factory.agent(owner.split("/").at(-1)!);
    agent = { ...agent, definition: defineAgentFromModule(owner, { default: definition }), env: factory.env };
  } else {
    const module = await asHost(() => import(pathToFileURL(filePath).href)) as FoundryAgentConventionModule;
    await bindAgentLocalDefinitions(dirname(filePath));
    if (!workers.length) return compileAgentModule(route, module);
    agent = { ...agent, definition: defineAgentFromModule(owner, module) };
  }
  for (const name of workers) agent = workerOf(agent, name);
  // A worker from another factory than its owner's has what that one was given as well.
  if (isRun && workers.length) Object.assign(process.env, agent.env);
  return compileAgentModule(route, { default: agent.definition });
}
