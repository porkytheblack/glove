// `glove foundry check`: reads the factories of a project without running anything.

import { relative } from "node:path";
import { discoverAgents, findFactoryFiles } from "./discovery.js";
import type { FactoryVariable, FoundryFactoriesConfig } from "./factories/environment.js";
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
  const from = (one: FactoryVariable) => one.from === "foundry" ? "" : one.from === "default" ? " (its default)" : " (not set)";
  return variables.length ? [`  env: ${variables.map((one) => one.name + from(one)).join(", ")}`] : [];
}

/** What to say about the factories, and whether all of them can be used. */
export async function checkFactories(agentsDir: string, rootDir: string, factories?: FoundryFactoriesConfig): Promise<{ readonly ok: boolean; readonly lines: ReadonlyArray<string> }> {
  const { loadFactory } = await import("./factories/load.js");
  const variables = new Map<string, ReadonlyArray<FactoryVariable>>();
  const files = await findFactoryFiles(agentsDir, factories);
  if (!files.length) return { ok: true, lines: [`No factory.yaml in ${relative(rootDir, agentsDir) || "."}.`] };
  const lines: string[] = [];
  for (const file of files) {
    try {
      const factory = await loadFactory(file, { agentsDir, factories });
      await factory.agents();
      variables.set(file, factory.variables);
    } catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      lines.push(new FactoryError(relative(rootDir, file), error.problems).message, "");
    }
  }
  if (lines.length) return { ok: false, lines: lines.slice(0, -1) };
  // Together with the agents in code, so that two with one id show as well.
  const agents = await discoverAgents({ agentsDir, factories });
  for (const file of files) {
    lines.push(relative(rootDir, file), ...taken(variables.get(file)!));
    for (const { route, definition, filePath } of agents) {
      if (filePath !== file || route.includes("/workers/")) continue;
      const [description, ...rest] = about(definition);
      lines.push(`  ${route}  ${description}`, ...rest.map((line) => `    ${line}`));
    }
  }
  return { ok: true, lines };
}
