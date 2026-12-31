// `glove foundry check`: reads the factories of a project without running anything.

import { relative } from "node:path";
import type { FoundryClient } from "./client.js";
import { discoverProject } from "./discovery.js";
import type { FactoryVariable, FoundryFactoriesConfig } from "./factories/environment.js";
import { FactoryError } from "./factories/problems.js";
import { unlistedVariables } from "./factories/unlisted.js";
import { placesOf, Registries, type FoundryRegistriesConfig, type FoundryRegistryListing } from "./factories/registries.js";
import type { FoundryAgentDefinition, FoundryRouteMap } from "./definition.js";

const names = (label: string, values: unknown): string[] => {
  if (typeof values === "function") return [`${label}: depends on the agent`];
  return Array.isArray(values) && values.length ? [`${label}: ${values.map((one: { name?: string; id?: string }) => one.name ?? one.id).join(", ")}`] : [];
};

function about({ description, tools, installations, schedules, playbooks, durableSubagents }: FoundryAgentDefinition): string[] {
  return [
    description,
    ...names("tools", tools),
    ...names("starts with", installations),
    ...names("schedules", schedules),
    ...(playbooks ? ["playbooks: while their apps are installed"] : []),
    ...names("durable subagents", Object.keys(durableSubagents ?? {}).map((name) => ({ name }))),
  ];
}

const titleOf = (name: string): string => name === "." ? "factory.yaml" : name;

/** The variables that a factory takes, without what is in them. */
function taken(variables: ReadonlyArray<FactoryVariable>): string[] {
  const from = (one: FactoryVariable) => one.from === "given" ? "" : one.from === "default" ? " (its default)" : " (not set)";
  return variables.length ? [`  env: ${variables.map((one) => one.name + from(one)).join(", ")}`] : [];
}

/** What a registry offers, by its kinds: `tool: acme:a, acme:b`. One that can't be used says why. */
function offered({ name, from, offers, problem }: FoundryRegistryListing): string[] {
  if (problem) return [problem];
  const kinds = [...new Set(offers.map(({ kind }) => kind))];
  if (!kinds.length) return from === "./host" ? [] : [`${name} (${from}) offers nothing.`];
  return [`${name} (${from}) offers:`, ...kinds.map((kind) => `  ${kind}: ${offers.filter((one) => one.kind === kind).map(({ ref }) => ref).join(", ")}`)];
}

/** What to say about the factories of a Foundry that is running, and about its registries. */
export function describeFactories({ factories, registries, adds }: Awaited<ReturnType<FoundryClient<FoundryRouteMap>["factories"]>>): ReadonlyArray<string> {
  return [
    ...factories.flatMap(({ name, origin, agents, variables, uses, problems }) => problems
      ? [new FactoryError(titleOf(name), problems).message]
      : [
          `${titleOf(name)}${origin === "added" ? " (added)" : ""}`,
          `  agents: ${agents.join(", ")}`,
          ...taken(variables),
          ...(uses.length ? [`  from registries: ${uses.join(", ")}`] : []),
        ]),
    ...(factories.length ? [] : ["There are no factories."]),
    ...registries.flatMap(offered),
    ...(adds ? [] : ["None can be added while it runs: its defineApplication has no factories: { folder }."]),
  ];
}

/** What to say about the factories, and whether all of them can be used. */
export async function checkFactories({ agentsDir, rootDir, ...given }: { readonly agentsDir: string; readonly rootDir: string; readonly factories?: FoundryFactoriesConfig; readonly registries?: FoundryRegistriesConfig }): Promise<{ readonly ok: boolean; readonly lines: ReadonlyArray<string> }> {
  const places = placesOf(rootDir, given.registries);
  const listings = await new Registries(places).listings();
  const ok = listings.every(({ problem }) => !problem);
  const offers = listings.flatMap(offered);
  // Together with the agents in code, so that two with one id show as well.
  const { factories, refused } = await discoverProject({ agentsDir, rootDir, ...given });
  if (refused.length) {
    return {
      ok: false,
      lines: refused.flatMap(({ filePath, error }, index) => [
        ...(index ? [""] : []),
        new FactoryError(relative(rootDir, filePath), error instanceof FactoryError ? error.problems : [{ path: "", message: error.message }]).message,
      ]),
    };
  }
  if (!factories.length) return { ok, lines: [`No factory.yaml in ${relative(rootDir, agentsDir) || "."}, nor at the top of the project.`, ...offers] };
  const lines = factories.flatMap(({ filePath, variables, uses, code, agents }) => [
    relative(rootDir, filePath),
    ...taken(variables),
    ...(uses.length ? [`  from registries: ${uses.join(", ")}`] : []),
    ...agents.filter(({ route }) => !route.includes("/workers/")).flatMap(({ route, definition }) => {
      const [description, ...rest] = about(definition);
      return [`  ${route}  ${description}`, ...rest.map((line) => `    ${line}`)];
    }),
    ...unlistedVariables({ code, given: variables.map(({ name }) => name), registries: places.flatMap(({ folder }) => folder ?? []) })
      .map((one) => `  warning: ${relative(rootDir, one.filePath)}, line ${one.line}, reads ${one.name}, and this factory isn't given it. Add ${one.name} to its env.`),
  ]);
  return { ok, lines: [...lines, ...offers] };
}
