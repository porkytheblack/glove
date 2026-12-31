import { composeDurableAgent, durableRoute, DURABLE_SEGMENT } from "./durable-subagents.js";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve, sep } from "node:path";
import {
  defineAgentFromModule,
  internalAgentName,
  type FoundryAgentConventionModule,
  type FoundryAgentDefinition,
} from "./definition.js";
import { FOUNDRY_LAYER_BRAND } from "./surfaces.js";
import {
  FOUNDRY_AGENT_APPLICATION_BRAND,
  FOUNDRY_MCP_BRAND,
  FOUNDRY_MEMORY_BRAND,
  FOUNDRY_SHARED_TOOL_BRAND,
} from "./capabilities.js";
import { FOUNDRY_CONNECTION_BRAND } from "./connection.js";
import {
  FOUNDRY_TRANSMISSION_BRAND,
  FOUNDRY_TRANSMISSION_EVENT_BRAND,
  FOUNDRY_TRANSMISSION_PREDICATE_BRAND,
  type AnyFoundryTransmission,
} from "./integration.js";
import { FOUNDRY_SUBSCRIBER_BRAND } from "./surfaces.js";
import { FOUNDRY_PLAYBOOK_ACTION_BRAND } from "./playbook.js";
import { FOUNDRY_PLAYBOOK_SUBSCRIPTION_BRAND } from "./subscription.js";
import {
  bindFileIdentity,
  type FoundryFileDefinitionKind,
} from "./identity.js";
import { addTransmissions, composedToolDefinition } from "./composition.js";
import { importFile } from "./es-modules.js";
import { environmentOf, type FactoryVariable, type FoundryFactoriesConfig } from "./factories/environment.js";
import type { FactorySurroundings } from "./factories/load.js";
import type { FoundryRegistriesConfig } from "./factories/registries.js";
import { FactoryError } from "./factories/problems.js";

const AGENT_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".js", ".mjs"]);

const LOCAL_DEFINITION_FILES: ReadonlyArray<{
  readonly suffix: string;
  readonly kind: FoundryFileDefinitionKind;
  readonly brand: symbol;
}> = [
  { suffix: ".action", kind: "action", brand: FOUNDRY_PLAYBOOK_ACTION_BRAND },
  { suffix: ".app", kind: "application", brand: FOUNDRY_AGENT_APPLICATION_BRAND },
  { suffix: ".connection", kind: "connection", brand: FOUNDRY_CONNECTION_BRAND },
  { suffix: ".event", kind: "event", brand: FOUNDRY_TRANSMISSION_EVENT_BRAND },
  { suffix: ".layer", kind: "layer", brand: FOUNDRY_LAYER_BRAND },
  { suffix: ".mcp", kind: "mcp", brand: FOUNDRY_MCP_BRAND },
  { suffix: ".memory", kind: "memory", brand: FOUNDRY_MEMORY_BRAND },
  { suffix: ".predicate", kind: "predicate", brand: FOUNDRY_TRANSMISSION_PREDICATE_BRAND },
  { suffix: ".subscriber", kind: "subscriber", brand: FOUNDRY_SUBSCRIBER_BRAND },
  { suffix: ".subscription", kind: "subscription", brand: FOUNDRY_PLAYBOOK_SUBSCRIPTION_BRAND },
  { suffix: ".tool", kind: "tool", brand: FOUNDRY_SHARED_TOOL_BRAND },
  { suffix: ".transmission", kind: "transmission", brand: FOUNDRY_TRANSMISSION_BRAND },
];

export interface DiscoveredAgent {
  route: string;
  filePath: string;
  relativePath: string;
  /** The agents directory that it was found for. */
  agentsDir?: string;
  definition: FoundryAgentDefinition;
  executionName: string;
  /** What its factory puts into the environment of its runs. An agent in code has the host's. */
  env?: Readonly<Record<string, string>>;
  /** For an agent of a factory that isn't the project's. */
  contained?: boolean;
}

/** A factory, and the agents that it makes. */
export interface DiscoveredFactory {
  /** Where it is in the agents directory, such as `support`. The one at the project's root is in `.`. */
  readonly folder: string;
  readonly filePath: string;
  readonly description?: string;
  readonly variables: ReadonlyArray<FactoryVariable>;
  /** What it uses of registries, such as `host:github`. */
  readonly uses: ReadonlyArray<string>;
  /** The files of its own code that it points to. */
  readonly code: ReadonlyArray<string>;
  readonly agents: ReadonlyArray<DiscoveredAgent>;
}

/** A factory that can't be used, and why. */
export interface RefusedFactory {
  readonly folder: string;
  readonly filePath: string;
  readonly error: Error;
}

export interface DiscoveredProject {
  /** Those in code. */
  readonly agents: ReadonlyArray<DiscoveredAgent>;
  readonly factories: ReadonlyArray<DiscoveredFactory>;
  readonly refused: ReadonlyArray<RefusedFactory>;
}

export interface FoundryManifestAgent {
  id: string;
  description: string;
  mode: "agent";
  file: string;
  tags: readonly string[];
  invocationContract: "foundry/request-v1";
  resultContract: "foundry/result-v1";
  assembly: "foundry" | "custom";
  handler: "glove" | "custom";
  layers: readonly string[];
  subscribers: readonly string[];
  tools: readonly string[];
  hooks: readonly string[];
  skills: readonly string[];
  subagents: readonly string[];
  durableSubagents?: ReadonlyArray<{ readonly name: string; readonly definitionId: string; readonly description?: string }>;
  memory: readonly string[];
  inboxLoader: boolean;
  calls: readonly string[];
  schedules: readonly string[];
  playbooks: readonly string[];
  mesh: boolean;
  workingEnvironment: boolean;
  repl: "javascript" | "python" | "lisp" | "dynamic" | null;
  lazy: readonly string[];
}

export interface FoundryManifest {
  version: 1;
  generatedAt: string;
  agents: FoundryManifestAgent[];
}

function hasAgentExtension(file: string): boolean {
  if (file.endsWith(".d.ts")) return false;
  return AGENT_EXTENSIONS.has(extname(file));
}

function normalizePath(path: string): string {
  return path.split(sep).join("/");
}

/** The folders that sort definitions by their kind. They are no part of an id. */
export const CONVENTION_FOLDERS: ReadonlyArray<string> = ["actions", "apps", "connections", "events", "layers", "mcp", "memory", "playbooks", "predicates", "subscribers", "subscriptions", "tools", "transmissions"];

/** A definition that a convention file exports, by the id its filename gives it. */
export interface LocalDefinition {
  readonly kind: FoundryFileDefinitionKind;
  readonly id: string;
  readonly filePath: string;
  readonly value: object;
}

const FACTORY_FILE = /^factory\.ya?ml$/;
export const isFactoryFile = (path: string): boolean => FACTORY_FILE.test(basename(path));

function localDefinitionRoute(agentDirectory: string, filePath: string, suffix: string): string {
  const relativePath = normalizePath(relative(agentDirectory, filePath));
  const extension = extname(relativePath);
  const withoutSuffix = relativePath.slice(0, -extension.length - suffix.length);
  const segments = withoutSuffix.split("/");
  if (CONVENTION_FOLDERS.includes(segments[0] ?? "")) {
    segments.shift();
  }
  return segments.join("/");
}

/**
 * The files below a folder, by their paths from it. What is installed there,
 * and what is hidden, isn't anybody's own. With `into`, only these folders at
 * the top count, and none that is a package by itself.
 */
async function filesBelow(folder: string, into?: ReadonlyArray<string>): Promise<string[]> {
  const found: string[] = [];
  const walk = async (at: string): Promise<void> => {
    for (const entry of await readdir(join(folder, at), { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (!entry.isDirectory()) found.push(path);
      else if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      else if (!into || ((at || into.includes(entry.name)) && !existsSync(join(folder, path, "package.json")))) await walk(path);
    }
  };
  await walk("");
  return found;
}

/**
 * @internal Bind colocated convention definitions in an execution process.
 * A project or a package has more in it, such as tests and what is built, so
 * there only those count that are at its top or in its `tools`, `apps` and so on.
 */
export async function bindAgentLocalDefinitions(
  agentDirectory: string,
  isPackage = false,
): Promise<ReadonlyArray<LocalDefinition>> {
  let entries: string[];
  try {
    entries = await filesBelow(agentDirectory, isPackage ? CONVENTION_FOLDERS : undefined);
  } catch {
    return [];
  }
  // A folder with agents of its own names its definitions itself.
  const others = entries
    .filter((entry) => dirname(entry) !== "." && (isFactoryFile(entry) || routeFromAgentFile(agentDirectory, resolve(agentDirectory, entry)) === normalizePath(dirname(entry))))
    .map((entry) => `${dirname(entry)}${sep}`);
  const found: LocalDefinition[] = [];
  for (const entry of entries.sort()) {
    if (entry.endsWith(".d.ts") || others.some((folder) => entry.startsWith(folder))) continue;
    const extension = extname(entry);
    if (!AGENT_EXTENSIONS.has(extension)) continue;
    const matched = LOCAL_DEFINITION_FILES.find(({ suffix }) =>
      entry.slice(0, -extension.length).endsWith(suffix),
    );
    if (!matched) continue;
    const filePath = resolve(agentDirectory, entry);
    const imported = await importFile<Record<string, unknown>>(filePath);
    const value = matched.kind === "tool"
      ? (
          (imported.default && typeof imported.default === "object" &&
              (imported.default as Record<PropertyKey, unknown>)[matched.brand] === true)
            ? imported.default
            : composedToolDefinition(imported.default ?? imported)
        )
      : imported.default;
    if (
      !value ||
      typeof value !== "object" ||
      (value as Record<PropertyKey, unknown>)[matched.brand] !== true
    ) {
      throw new Error(
        `${normalizePath(relative(agentDirectory, filePath))} must ${matched.kind === "tool" ? "export a Glove tool body or default-export" : "default-export"} its Foundry ${matched.kind} definition so the file can own its identity.`,
      );
    }
    const route = localDefinitionRoute(agentDirectory, filePath, matched.suffix);
    bindFileIdentity(value, route, matched.kind);
    found.push({ kind: matched.kind, id: route, filePath, value });
  }
  return found;
}

/** Where a factory is in the agents directory, such as `support`. */
export const folderOfFactory = (agentsDir: string, filePath: string): string => normalizePath(relative(agentsDir, dirname(filePath))) || ".";

/** The directory that a factory's folder and the routes in it are relative to: the agents directory, or the project's for the one at its root. */
export const homeOf = ({ agentsDir, rootDir }: { readonly agentsDir: string; readonly rootDir?: string }, filePath: string): string => dirname(filePath) === rootDir ? rootDir : agentsDir;

/**
 * The route of an agent in a factory: the factory's folder, then its name.
 * The agent that is called what the folder is has the folder's own.
 */
export function routeInFactory(agentsDir: string, filePath: string, name: string): string {
  const folder = folderOfFactory(agentsDir, filePath);
  if (folder === ".") return name;
  return folder.split("/").at(-1) === name ? folder : `${folder}/${name}`;
}

/** The agents directory in which an agent file has this route. */
export function agentsDirOf(filePath: string, route: string): string {
  const own = route.split(DURABLE_SEGMENT)[0]!;
  let directory = dirname(filePath);
  while (routeFromAgentFile(directory, filePath) !== own) {
    const next = dirname(directory);
    if (next === directory) throw new Error(`Cannot locate agent root for "${own}".`);
    directory = next;
  }
  return directory;
}

export function routeFromAgentFile(
  agentsDir: string,
  filePath: string,
): string | null {
  const rel = normalizePath(relative(agentsDir, filePath));
  if (rel.startsWith("../") || rel === "..") return null;
  const extension = extname(rel);
  if (!AGENT_EXTENSIONS.has(extension)) return null;
  const withoutExtension = rel.slice(0, -extension.length);
  if (withoutExtension === "agent") return "default";
  if (withoutExtension.endsWith("/agent")) {
    return withoutExtension.slice(0, -"/agent".length);
  }
  if (withoutExtension.endsWith(".agent")) {
    return withoutExtension.slice(0, -".agent".length);
  }
  return null;
}

async function filesIn(agentsDir: string, mayBeMissing = false): Promise<string[]> {
  const absolute = resolve(agentsDir);
  if (mayBeMissing && !existsSync(absolute)) return [];
  try {
    return (await filesBelow(absolute)).map((entry) => resolve(absolute, entry)).sort();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot read Foundry agents directory ${absolute}: ${message}`);
  }
}

export async function findAgentFiles(agentsDir: string, mayBeMissing = false): Promise<string[]> {
  return (await filesIn(agentsDir, mayBeMissing)).filter((file) => hasAgentExtension(file) && routeFromAgentFile(resolve(agentsDir), file) !== null);
}

/** The project's own factory.yaml, unless the agents directory is the project's folder and has it anyway. */
function rootFactoryFile({ agentsDir, rootDir }: DiscoverOptions): string | undefined {
  if (rootDir === undefined || resolve(rootDir) === resolve(agentsDir)) return undefined;
  return ["factory.yaml", "factory.yml"].map((name) => resolve(rootDir, name)).find((path) => existsSync(path));
}

/** The `factory.yaml` files of a project, each with agents of its own. Throws when `factories` has something for one that isn't there. */
async function findFactoryFiles({ agentsDir, factories = {}, mayBeMissing }: DiscoverOptions, atRoot: string | undefined): Promise<string[]> {
  const files = [...(atRoot ? [atRoot] : []), ...(await filesIn(agentsDir, mayBeMissing)).filter(isFactoryFile)];
  const folders = files.map((file) => file === atRoot ? "." : folderOfFactory(resolve(agentsDir), file));
  const atTop = files.filter((_, index) => folders[index] === ".");
  if (atTop.length > 1) throw new Error(`${atTop.join(" and ")} can't be told apart. Give the one in the agents directory a folder of its own.`);
  const lost = Object.keys(factories).filter((folder) => !folders.includes(folder));
  const known = folders.length ? `There ${folders.length > 1 ? "are" : "is"} ${folders.map((one) => `"${one}"`).join(", ")}.` : "There is none in this project.";
  if (lost.length) throw new FactoryError("foundry.config.ts", lost.map((folder) => ({ path: `factories.${folder}`, message: `There is no factory in this folder of the agents directory. ${known}` })));
  return files;
}

export interface DiscoverOptions {
  readonly agentsDir: string;
  /** The project's folder. A factory.yaml of its own counts as well, and registries are found from here. The working directory when left out, without its factory.yaml. */
  readonly rootDir?: string;
  readonly strictFileRoutes?: boolean;
  readonly cacheBust?: boolean;
  /** What each factory is given, by its folder. */
  readonly factories?: FoundryFactoriesConfig;
  /** What factories can point to besides their own definitions, by name. */
  readonly registries?: FoundryRegistriesConfig;
  /** For a project whose agents all come from factories that are added while it runs. */
  readonly mayBeMissing?: boolean;
}

/** Every agent of a project. Throws when a factory can't be used. */
export async function discoverAgents(options: DiscoverOptions): Promise<DiscoveredAgent[]> {
  const { agents, factories, refused } = await discoverProject(options);
  if (refused[0]) throw refused[0].error;
  return [...agents, ...factories.flatMap((factory) => factory.agents)];
}

/** Every agent of a project, in code and by factory. A factory that can't be used takes nothing else down with it. */
export async function discoverProject(given: DiscoverOptions): Promise<DiscoveredProject> {
  const atRoot = rootFactoryFile(given);
  const options = { ...given, mayBeMissing: given.mayBeMissing || atRoot !== undefined };
  const agentsDir = resolve(options.agentsDir);
  const agents: DiscoveredAgent[] = [];
  for (const filePath of await findAgentFiles(agentsDir, options.mayBeMissing)) {
    const route = routeFromAgentFile(agentsDir, filePath);
    if (!route) continue;
    const imported = await importFile<FoundryAgentConventionModule>(filePath, options.cacheBust ? { t: String(Date.now()) } : {});
    if (
      imported.id &&
      (options.strictFileRoutes ?? true) &&
      imported.id !== route
    ) {
      throw new Error(
        `Foundry route mismatch in ${filePath}: file resolves to "${route}" but the agent declares "${imported.id}".`,
      );
    }
    const definition = defineAgentFromModule(route, imported);
    await bindAgentLocalDefinitions(
      dirname(filePath),
    );
    agents.push(entryOf(agentsDir, route, filePath, definition));
  }
  const inCode = withWorkers(agents);
  const routes = new Map<string, string>();
  assertFree(routes, inCode);
  let transmissions = transmissionsWith(new Map(), inCode);

  const factories: DiscoveredFactory[] = [];
  const refused: RefusedFactory[] = [];
  const files = await findFactoryFiles(options, atRoot);
  if (files.length) {
    // Loaded on demand: a project without factories needs no YAML.
    const { surroundingsOf } = await import("./factories/load.js");
    const surroundings = surroundingsOf({ ...options, agentsDir });
    for (const filePath of files) {
      try {
        const factory = await discoverFactory(filePath, surroundings);
        const all = transmissionsWith(transmissions, factory.agents);
        assertFree(routes, factory.agents);
        transmissions = all;
        factories.push(factory);
      } catch (cause) {
        refused.push({ folder: folderOfFactory(homeOf(surroundings, filePath), filePath), filePath, error: cause instanceof Error ? cause : new Error(String(cause)) });
      }
    }
  }
  return { agents: inCode, factories, refused };
}

/** One factory, with everything that its agents are made of. */
export async function discoverFactory(filePath: string, surroundings: FactorySurroundings): Promise<DiscoveredFactory> {
  const { loadFactoryIn } = await import("./factories/load.js");
  const { agentsDir, contained } = surroundings;
  const home = homeOf(surroundings, filePath);
  const factory = await loadFactoryIn(filePath, surroundings);
  const agents: DiscoveredAgent[] = [];
  for (const [name, definition] of await factory.agents()) {
    const route = routeInFactory(home, filePath, name);
    agents.push({ ...entryOf(home, route, filePath, defineAgentFromModule(route, { default: definition }), environmentOf(definition)), agentsDir, ...(contained ? { contained } : {}) });
  }
  return {
    folder: folderOfFactory(home, filePath),
    filePath,
    ...(factory.description ? { description: factory.description } : {}),
    variables: factory.variables,
    uses: factory.uses(),
    code: factory.code(),
    agents: withWorkers(agents),
  };
}

function entryOf(agentsDir: string, route: string, filePath: string, definition: FoundryAgentDefinition, env?: Readonly<Record<string, string>>): DiscoveredAgent {
  return {
    route,
    filePath,
    relativePath: normalizePath(relative(agentsDir, filePath)),
    agentsDir,
    definition,
    executionName: internalAgentName(route),
    ...(env ? { env } : {}),
  };
}

function transmissionsWith(others: ReadonlyMap<string, AnyFoundryTransmission>, agents: ReadonlyArray<DiscoveredAgent>): Map<string, AnyFoundryTransmission> {
  const all = new Map(others);
  for (const { definition } of agents) if (definition.components) addTransmissions(all, definition.components);
  return all;
}

/** Throws when one of these agents has the route of another one. */
function assertFree(routes: Map<string, string>, agents: ReadonlyArray<DiscoveredAgent>): void {
  const added = new Map<string, string>();
  for (const { route, filePath } of agents) {
    const prior = routes.get(route) ?? added.get(route);
    if (prior) {
      throw new Error(route.includes(DURABLE_SEGMENT)
        ? `Durable subagent route "${route}" conflicts with an existing agent.`
        : `Duplicate Foundry agent id "${route}" in ${prior} and ${filePath}.`);
    }
    added.set(route, filePath);
  }
  for (const [route, filePath] of added) routes.set(route, filePath);
}

/** The agent and the workers that it owns, and those that they own. */
export function withWorkers(agents: ReadonlyArray<DiscoveredAgent>): DiscoveredAgent[] {
  const found = [...agents];
  const expand = (entry: DiscoveredAgent, ancestors: ReadonlySet<FoundryAgentDefinition>): void => {
    for (const [name, selection] of Object.entries(entry.definition.durableSubagents ?? {})) {
      if (ancestors.has(selection.agent)) throw new Error(`Cyclic durable subagents at "${entry.route}/${name}".`);
      const child = workerOf(entry, name);
      found.push(child);
      expand(child, new Set([...ancestors, selection.agent]));
    }
  };
  for (const entry of agents) {
    if (entry.route.includes(DURABLE_SEGMENT)) throw new Error(`The route segment "workers" is reserved for durable subagents.`);
    expand(entry, new Set([entry.definition]));
  }
  return found;
}

/** The worker of this agent that has this name. */
export function workerOf(entry: DiscoveredAgent, name: string): DiscoveredAgent {
  const selection = entry.definition.durableSubagents?.[name];
  const route = durableRoute(entry.route, name);
  if (!selection) throw new Error(`Durable subagent definition "${route}" was not found.`);
  // Code of its owner can come with it, and its own factory may be another one.
  const own = environmentOf(selection.agent);
  const env = own && own !== entry.env ? { ...entry.env, ...own } : entry.env;
  return { ...entry, route, definition: composeDurableAgent(entry.definition, name, selection), executionName: internalAgentName(route), ...(env ? { env } : {}) };
}

export function createManifest(
  agents: readonly DiscoveredAgent[],
): FoundryManifest {
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    agents: agents.map(({ route, definition, relativePath }) => ({
      id: route,
      description: definition.description,
      mode: "agent" as const,
      file: relativePath,
      tags: definition.tags ?? [],
      invocationContract: "foundry/request-v1" as const,
      resultContract: "foundry/result-v1" as const,
      assembly: "foundry" as const,
      handler: definition.run || definition.handler || definition.spawn ? "custom" as const : "glove" as const,
      layers: (typeof definition.layers === "function" ? [] : definition.layers ?? []).map((selection) =>
        FOUNDRY_LAYER_BRAND in selection ? selection.id : selection.layer.id,
      ),
      subscribers: (typeof definition.subscribers === "function" ? [] : definition.subscribers ?? []).flatMap((subscriber) =>
        "id" in subscriber
            ? [String(subscriber.id)]
            : [],
      ),
      tools: (typeof definition.tools === "function" ? [] : definition.tools ?? []).map((tool) => tool.name),
      hooks: (typeof definition.hooks === "function" ? [] : definition.hooks ?? []).map((hook) => hook.name),
      skills: (typeof definition.skills === "function" ? [] : definition.skills ?? []).map((skill) => skill.name),
      subagents: (typeof definition.subagents === "function" ? [] : definition.subagents ?? []).map(
        (subagent) => subagent.name,
      ),
      durableSubagents: Object.entries(definition.durableSubagents ?? {}).map(([name, child]) => ({ name, definitionId: durableRoute(route, name), ...(child.description ? { description: child.description } : {}) })),
      memory: (typeof definition.memory === "function" ? [] : definition.memory ?? []).map(
        (selection) => {
          const profile = "profile" in selection ? selection.profile : selection;
          return profile.id;
        },
      ),
      inboxLoader: definition.inboxes !== undefined,
      calls: (typeof definition.calls === "function" ? [] : definition.calls ?? []).map(
        (call) => call.name,
      ),
      schedules: (typeof definition.schedules === "function" ? [] : definition.schedules ?? []).map(
        (schedule) => schedule.name,
      ),
      playbooks: (typeof definition.playbooks === "function" ? [] : definition.playbooks ?? []).map(
        (playbook) => playbook.name,
      ),
      mesh: definition.mesh !== undefined,
      workingEnvironment: definition.workingEnvironment !== undefined,
      repl: definition.repl === undefined
        ? null
        : typeof definition.repl === "function"
          ? "dynamic" as const
          : definition.repl.language,
      lazy: [
        "model", "systemPrompt", "displayManager", "compactionLimit",
        "compactionInstructions", "maxTurns", "tools", "hooks", "skills",
        "subagents", "memory", "goals", "facts", "forms", "contextProviders", "inboxes", "subscribers", "layers", "calls", "schedules", "playbooks", "mesh",
        "workingEnvironment", "repl",
      ].filter((field) => typeof definition[field as keyof typeof definition] === "function"),
    })),
  };
}
