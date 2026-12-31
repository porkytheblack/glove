import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { getRunContext } from "station-signal";
import { defineAgentFromModule, internalAgentName, type FoundryAgentConventionModule } from "./definition.js";
import { compileAgentModule, loadRuntimeApplication } from "./agent-runtime.js";
import { agentsDirOf, bindAgentLocalDefinitions, isFactoryFile, workerOf, type DiscoveredAgent } from "./discovery.js";
import { DURABLE_SEGMENT } from "./durable-subagents.js";
import type { Factory } from "./factories/load.js";
import { asFactory, asHost, asHostWith, becomeFactory, FOUNDRY_FACTORIES_ENV } from "./factories/process-env.js";
import { answerForRun } from "./run-process.js";
import { REGISTRIES, type ExecutionAgent, type GivenToFactories } from "./execution-protocol.js";

/**
 * The factories of a process that has the agents of many: the one that queues
 * runs, and any that runs share. Each factory is read once there. The process
 * of a single run finds what its factory was given in its environment.
 */
export class FactoriesHere {
  private readonly read = new Map<string, Promise<Factory>>();

  constructor(public given: GivenToFactories = {}) {}

  give(more: GivenToFactories): void { this.given = { ...this.given, ...more }; }

  factory(filePath: string, read: () => Promise<Factory>): Promise<Factory> {
    const known = this.read.get(filePath);
    if (known) return known;
    const reading = read();
    this.read.set(filePath, reading);
    // Whoever needs it next tries again.
    reading.catch(() => { this.read.delete(filePath); });
    return reading;
  }
}

/** By the directory with the files that runs begin with. */
export const factoriesHere = new Map<string, FactoriesHere>();

/**
 * Private Station signal module loader. Explicit identity avoids process-global discovery races.
 * `where` is the directory of the file that asks, or the factories of the runs that share a thread.
 */
export async function loadExecutionAgent({ route, filePath, agentsDir = agentsDirOf(filePath, route), rootDir, registries = [], contained }: ExecutionAgent, where?: string | FactoriesHere) {
  const here = typeof where === "string" ? factoriesHere.get(where) : where;
  const { [resolve(agentsDir)]: given = {}, [REGISTRIES]: givenToRegistries = {} } = here?.given ?? JSON.parse(process.env[FOUNDRY_FACTORIES_ENV] || "{}") as GivenToFactories;
  // Whether this process is there for one run alone, so that all of it can be a factory's. Any other is the host's.
  const isAlone = !here && getRunContext() !== undefined;
  if (isAlone) {
    delete process.env[FOUNDRY_FACTORIES_ENV];
    answerForRun();
  }
  const [owner, ...workers] = route.split(DURABLE_SEGMENT) as [string, ...string[]];
  const isFactory = isFactoryFile(filePath);
  let agent: DiscoveredAgent = { route: owner, filePath, relativePath: "", executionName: internalAgentName(owner), definition: undefined! };
  if (isFactory) {
    const read = async (): Promise<Factory> => {
      const [{ loadFactoryIn }, { Registries }] = await Promise.all([import("./factories/load.js"), import("./factories/registries.js")]);
      return loadFactoryIn(filePath, {
        agentsDir: resolve(agentsDir),
        ...(rootDir ? { rootDir: resolve(rootDir) } : {}),
        registries: new Registries(registries.map((place) => place.env ? { ...place, env: givenToRegistries[place.name] ?? {} } : place)),
        giving: (folder) => ({ env: given[folder] ?? {}, how: () => "Give it one where Foundry starts" }),
        ...(contained ? { contained } : {}),
      });
    };
    const factory = await (here ? here.factory(resolve(filePath), read) : read());
    if (isAlone) {
      // The application is the host's and no part of the factory. It has to open the same stores here as it does
      // there, so it reads the host's environment. What is wrong with it shows when the run asks for it.
      await loadRuntimeApplication().catch(() => undefined);
      becomeFactory(factory.env);
    }
    const definition = await asFactory(factory.env, () => factory.agent(owner.split("/").at(-1)!));
    agent = { ...agent, definition: defineAgentFromModule(owner, { default: definition }), env: factory.env };
  } else {
    const module = await asHost(async () => {
      const found = await import(pathToFileURL(filePath).href) as FoundryAgentConventionModule;
      await bindAgentLocalDefinitions(dirname(filePath));
      return found;
    });
    agent = { ...agent, definition: defineAgentFromModule(owner, module) };
  }
  for (const name of workers) agent = workerOf(agent, name);
  const { definition, env } = agent;
  // A worker from another factory than its owner's has what that one was given as well.
  if (isAlone && isFactory && workers.length) Object.assign(process.env, env);
  return compileAgentModule(route, { default: definition }, (act) => !env ? asHost(act) : !isFactory ? asHostWith(env, act) : isAlone ? act() : asFactory(env, act));
}
