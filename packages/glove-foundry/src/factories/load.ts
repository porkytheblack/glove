// Reads a factory: a YAML file that defines agents as `defineAgent` does in code.

import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { FoundryAgentDefinition } from "../definition.js";
import { folderOfFactory, routeInFactory } from "../discovery.js";
import { assembleAgent } from "./assemble.js";
import { Variables, withEnvironment, type FactoryVariable, type FoundryEnvironment, type FoundryFactoriesConfig } from "./environment.js";
import { Parts } from "./parts.js";
import { FactoryError, issuesOf, Problems, type Path } from "./problems.js";
import { factory as schema } from "./schema.js";

/** A factory file, read. Its agents are assembled when they are asked for. */
export interface Factory {
  readonly filePath: string;
  readonly description?: string;
  readonly names: ReadonlyArray<string>;
  /** The variables that it takes, without their values. */
  readonly variables: ReadonlyArray<FactoryVariable>;
  /** The values of those that are set, as its code finds them in `process.env` during a run. */
  readonly env: Readonly<Record<string, string>>;
  /** One agent as a definition, like the default export of an `agent.ts`. */
  readonly agent: (name: string) => Promise<FoundryAgentDefinition>;
  /** All of them by name. Throws a `FactoryError` with everything that is wrong. */
  readonly agents: () => Promise<ReadonlyMap<string, FoundryAgentDefinition>>;
}

export interface LoadFactoryOptions {
  /** The directory that routes are relative to, to which `delegates` lead. The factory's own when left out. */
  readonly agentsDir?: string;
  /** What Foundry has in its environment, from which a factory gets the variables that it takes. `process.env` when left out. */
  readonly env?: FoundryEnvironment;
  /** `factories` of `foundry.config.ts`: what is for one factory alone, by its folder in `agentsDir`. */
  readonly factories?: FoundryFactoriesConfig;
}

export function loadFactory(filePath: string, { agentsDir = dirname(filePath), env = process.env, factories = {} }: LoadFactoryOptions = {}): Promise<Factory> {
  return load(resolve(filePath), { agentsDir: resolve(agentsDir), env, factories }, []);
}

/** `within` are the agents that are being assembled right now, which this one can't be made of. */
async function load(filePath: string, options: Required<LoadFactoryOptions>, within: ReadonlyArray<string>): Promise<Factory> {
  const { agentsDir, env, factories } = options;
  const lines = new LineCounter();
  const parsed = parseDocument(await readFile(filePath, "utf8"), { lineCounter: lines, merge: true });
  if (parsed.errors.length) throw new FactoryError(filePath, parsed.errors.map(({ message, linePos }) => ({ path: "", ...(linePos ? { line: linePos[0].line } : {}), message: message.split("\n")[0]!.replace(/ at line \d+, column \d+:?$/, "") })));
  const problems = new Problems(filePath, parsed, lines);
  for (const path of unquotedPlaces(parsed.contents)) problems.add(path, 'Put quotes around a text that begins with a place, such as "{{context.company}}".');
  problems.throwAny();
  const written = parsed.toJS() as { env?: unknown } | null;
  const variables = new Variables(written?.env, env, factories[folderOfFactory(agentsDir, filePath)]?.env, problems);
  const filled = variables.fill(written);
  const checked = schema.safeParse(filled.document);
  if (!checked.success) {
    // Where a variable is missing, that is what is wrong.
    const isOpen = (path: Path) => filled.open.some((one) => one.every((step, index) => path[index] === step));
    for (const { path, message } of issuesOf(checked.error.issues)) if (!isOpen(path)) problems.add(path, message);
  }
  problems.throwAny();
  const document = checked.data!;
  const names = Object.keys(document.agents);
  const made = new Map<string, Promise<FoundryAgentDefinition>>();

  const agentWithin = (name: string, among: ReadonlyArray<string>): Promise<FoundryAgentDefinition> => {
    const id = `${filePath}#${name}`;
    if (!names.includes(name)) return Promise.reject(new Error(`There is no agent "${name}" in ${basename(filePath)}. There ${names.length > 1 ? "are" : "is"} ${names.map((one) => `"${one}"`).join(", ")}.`));
    if (among.includes(id)) return Promise.reject(new Error(`"${name}" would be made of itself.`));
    const inside = [...among, id];
    const agent = made.get(name) ?? assembleAgent(name, {
      document,
      problems,
      variables,
      parts: new Parts(filePath, async (path, other) => (await load(path, options, inside)).agent(other)),
      sibling: (other) => agentWithin(other, inside),
      routeOf: (route) => names.includes(route) ? routeInFactory(agentsDir, filePath, route) : route,
    }).then((definition) => withEnvironment(definition, variables.env));
    made.set(name, agent);
    return agent;
  };
  return {
    filePath,
    ...(document.description ? { description: document.description } : {}),
    names,
    variables: variables.list,
    env: variables.env,
    agent: (name) => agentWithin(name, within),
    agents: async () => {
      const agents = new Map<string, FoundryAgentDefinition>();
      for (const name of names) {
        const agent = await problems.attempt(["agents", name], () => agentWithin(name, within));
        if (agent) agents.set(name, agent);
      }
      problems.throwAny();
      return agents;
    },
  };
}

/** Without quotes, YAML reads `{{context.company}}` as a map in a map. */
function* unquotedPlaces(node: unknown, path: Path = []): Generator<Path> {
  if (isSeq(node)) for (const [index, item] of node.items.entries()) yield* unquotedPlaces(item, [...path, index]);
  else if (isMap(node)) for (const { key, value } of node.items) {
    if (isMap(key)) yield path;
    else yield* unquotedPlaces(value, [...path, String(isScalar(key) ? key.value : key)]);
  }
}
