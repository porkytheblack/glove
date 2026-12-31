// Reads a factory: a YAML file that defines agents as `defineAgent` does in code.

import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from "yaml";
import type { FoundryAgentDefinition } from "../definition.js";
import { folderOfFactory, homeOf, routeInFactory } from "../discovery.js";
import { assembleAgent } from "./assemble.js";
import { givenInConfig, Variables, withEnvironment, type FactoryVariable, type FoundryEnvironment, type FoundryFactoriesConfig, type Giving } from "./environment.js";
import { Parts } from "./parts.js";
import { FactoryError, inWords, issuesOf, Problems, type Path } from "./problems.js";
import { placesOf, Registries, type FoundryRegistriesConfig } from "./registries.js";
import { factory as schema } from "./schema.js";

const QUOTES = 'Put quotes around a text that begins with a place, such as "{{context.company}} is nice".';

/** A factory file, read. Its agents are assembled when they are asked for. */
export interface Factory {
  readonly filePath: string;
  readonly description?: string;
  readonly names: ReadonlyArray<string>;
  /** The variables that it takes, without their values. */
  readonly variables: ReadonlyArray<FactoryVariable>;
  /** The values of those that are set, as its code finds them in `process.env` during a run. */
  readonly env: Readonly<Record<string, string>>;
  /** What the agents that were assembled use of registries, such as `host:github`. */
  readonly uses: () => ReadonlyArray<string>;
  /** The files of its own code that the agents that were assembled point to. */
  readonly code: () => ReadonlyArray<string>;
  /** One agent as a definition, like the default export of an `agent.ts`. */
  readonly agent: (name: string) => Promise<FoundryAgentDefinition>;
  /** All of them by name. Throws a `FactoryError` with everything that is wrong. */
  readonly agents: () => Promise<ReadonlyMap<string, FoundryAgentDefinition>>;
}

export interface LoadFactoryOptions {
  /** The directory that routes are relative to, to which `delegates` lead. The factory's own when left out. */
  readonly agentsDir?: string;
  /** What this factory is given for the names in its `env`. */
  readonly env?: FoundryEnvironment;
  /** `factories` of `foundry.config.ts`: what each factory is given, by its folder in `agentsDir`. `env` above comes in place of this one's. */
  readonly factories?: FoundryFactoriesConfig;
  /** `registries` of `foundry.config.ts`. */
  readonly registries?: FoundryRegistriesConfig;
  /** The project's folder, from which registries are found. The working directory when left out. */
  readonly rootDir?: string;
}

/** @internal What it takes to load factories, for everybody who loads several. */
export interface FactorySurroundings {
  readonly agentsDir: string;
  /** The project's folder, which can have a factory as well. */
  readonly rootDir?: string;
  readonly registries: Registries;
  /** What the factory in a folder of `agentsDir` is given. */
  readonly giving: (folder: string) => Giving;
  /** For one that isn't the project's: no path leads out of `agentsDir`. */
  readonly contained?: boolean;
}

/** @internal */
export function surroundingsOf({ agentsDir, factories = {}, registries, rootDir = process.cwd() }: Pick<LoadFactoryOptions, "factories" | "registries" | "rootDir"> & { readonly agentsDir: string }): FactorySurroundings {
  return { agentsDir: resolve(agentsDir), rootDir: resolve(rootDir), registries: new Registries(placesOf(rootDir, registries)), giving: (folder) => givenInConfig(factories, folder) };
}

export function loadFactory(filePath: string, { agentsDir = dirname(filePath), env, ...options }: LoadFactoryOptions = {}): Promise<Factory> {
  const surroundings = surroundingsOf({ agentsDir, ...options });
  const own = folderOfFactory(homeOf(surroundings, resolve(filePath)), resolve(filePath));
  return loadFactoryIn(filePath, env ? { ...surroundings, giving: (folder) => folder === own ? { ...surroundings.giving(folder), env } : surroundings.giving(folder) } : surroundings);
}

/** @internal */
export const loadFactoryIn = (filePath: string, surroundings: FactorySurroundings): Promise<Factory> => load(resolve(filePath), surroundings, []);

/** `within` are the agents that are being assembled right now, which this one can't be made of. */
async function load(filePath: string, surroundings: FactorySurroundings, within: ReadonlyArray<string>): Promise<Factory> {
  const { agentsDir, rootDir, registries, giving, contained } = surroundings;
  const home = homeOf(surroundings, filePath);
  const lines = new LineCounter();
  const source = await readFile(filePath, "utf8");
  const parsed = parseDocument(source, { lineCounter: lines, merge: true });
  if (parsed.errors.length) {
    const written = source.split("\n");
    throw new FactoryError(filePath, parsed.errors.map(({ message, linePos }) => {
      const line = linePos?.[0].line;
      return { path: "", ...(line ? { line } : {}), message: line && /(?:^|[:-])\s*\{\{/.test(written[line - 1]!) ? QUOTES : message.split("\n")[0]!.replace(/ at line \d+, column \d+:?$/, "") };
    }));
  }
  if (parsed.contents === null) throw new FactoryError(filePath, [{ path: "", message: "This file is empty. A factory has at least one agent, below agents." }]);
  const problems = new Problems(filePath, parsed, lines);
  for (const path of unquotedPlaces(parsed.contents)) problems.add(path, QUOTES);
  problems.throwAny();
  await registries.loadThoseIn(source);
  const written = parsed.toJS() as { env?: unknown } | null;
  const variables = new Variables(written?.env, giving(folderOfFactory(home, filePath)), problems);
  const filled = variables.fill(written);
  const checked = schema.safeParse(filled.document, { error: inWords });
  if (!checked.success) {
    // Where a variable is missing, that is what is wrong.
    const isOpen = (path: Path) => filled.open.some((one) => one.every((step, index) => path[index] === step));
    for (const { path, message } of issuesOf(checked.error.issues)) if (!isOpen(path)) problems.add(path, message);
  }
  problems.throwAny();
  const document = checked.data!;
  const names = Object.keys(document.agents);
  const made = new Map<string, Promise<FoundryAgentDefinition>>();
  const taken = new Set<string>();
  const code = new Set<string>();

  const agentWithin = (name: string, among: ReadonlyArray<string>): Promise<FoundryAgentDefinition> => {
    const id = `${filePath}#${name}`;
    if (!names.includes(name)) return Promise.reject(new Error(`There is no agent "${name}" in ${basename(filePath)}. There ${names.length > 1 ? "are" : "is"} ${names.map((one) => `"${one}"`).join(", ")}.`));
    if (among.includes(id)) return Promise.reject(new Error(`"${name}" would be made of itself.`));
    const inside = [...among, id];
    const agent = made.get(name) ?? assembleAgent(name, {
      document,
      problems,
      variables,
      parts: new Parts(filePath, {
        registries,
        given: variables.env,
        isAtRoot: dirname(filePath) === rootDir,
        ...(contained ? { within: agentsDir } : {}),
        taken,
        code,
        factoryAt: async (path, other) => {
          const elsewhere = await load(path, surroundings, inside);
          const agent = await elsewhere.agent(other);
          for (const ref of elsewhere.uses()) taken.add(ref);
          return agent;
        },
      }),
      sibling: (other) => agentWithin(other, inside),
      routeOf: (route) => names.includes(route) ? routeInFactory(home, filePath, route) : route,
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
    uses: () => [...taken].sort(),
    code: () => [...code],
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
