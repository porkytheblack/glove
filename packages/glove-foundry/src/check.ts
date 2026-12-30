// `glove foundry check`: reads the factories of a project without running anything.

import { relative } from "node:path";
import { discoverProject } from "./discovery.js";
import type { FactoryVariable, FoundryFactoriesConfig } from "./factories/environment.js";
import { Host, type HostOffer } from "./factories/host.js";
import { FactoryError } from "./factories/problems.js";
import type { FoundryAgentDefinition } from "./definition.js";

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

/** The variables that a factory takes, without what is in them. */
function taken(variables: ReadonlyArray<FactoryVariable>): string[] {
  const from = (one: FactoryVariable) => one.from === "given" ? "" : one.from === "default" ? " (its default)" : " (not set)";
  return variables.length ? [`  env: ${variables.map((one) => one.name + from(one)).join(", ")}`] : [];
}

/** What the host offers, by its kinds: `tools host:a, host:b`. */
function offered(offers: ReadonlyArray<HostOffer>): string[] {
  const kinds = [...new Set(offers.map(({ kind }) => kind))];
  return offers.length ? ["The host offers:", ...kinds.map((kind) => `  ${kind}: ${offers.filter((one) => one.kind === kind).map(({ ref }) => ref).join(", ")}`)] : [];
}

/** What to say about the factories, and whether all of them can be used. */
export async function checkFactories({ agentsDir, rootDir, ...given }: { readonly agentsDir: string; readonly rootDir: string; readonly factories?: FoundryFactoriesConfig; readonly hostDir?: string }): Promise<{ readonly ok: boolean; readonly lines: ReadonlyArray<string> }> {
  const offers = offered(await new Host(given.hostDir).offers());
  // Together with the agents in code, so that two with one id show as well.
  const { factories, refused } = await discoverProject({ agentsDir, ...given });
  if (refused.length) {
    return {
      ok: false,
      lines: refused.flatMap(({ filePath, error }, index) => [
        ...(index ? [""] : []),
        new FactoryError(relative(rootDir, filePath), error instanceof FactoryError ? error.problems : [{ path: "", message: error.message }]).message,
      ]),
    };
  }
  if (!factories.length) return { ok: true, lines: [`No factory.yaml in ${relative(rootDir, agentsDir) || "."}.`, ...offers] };
  const lines = factories.flatMap(({ filePath, variables, fromHost, agents }) => [
    relative(rootDir, filePath),
    ...taken(variables),
    ...(fromHost.length ? [`  from the host: ${fromHost.join(", ")}`] : []),
    ...agents.filter(({ route }) => !route.includes("/workers/")).flatMap(({ route, definition }) => {
      const [description, ...rest] = about(definition);
      return [`  ${route}  ${description}`, ...rest.map((line) => `    ${line}`)];
    }),
  ]);
  return { ok: true, lines: [...lines, ...offers] };
}
