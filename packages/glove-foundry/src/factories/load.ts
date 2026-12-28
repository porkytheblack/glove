// Reads a factory: a YAML file that defines agents as `defineAgent` does in code.

import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { LineCounter, parseDocument } from "yaml";
import type { FoundryAgentDefinition } from "../definition.js";
import { routeInFactory } from "../discovery.js";
import { assembleAgent } from "./assemble.js";
import { Parts } from "./parts.js";
import { FactoryError, issuesOf, Problems } from "./problems.js";
import { factory as schema } from "./schema.js";

/** A factory file, read. Its agents are assembled when they are asked for. */
export interface Factory {
  readonly filePath: string;
  readonly description?: string;
  readonly names: ReadonlyArray<string>;
  /** One agent as a definition, like the default export of an `agent.ts`. */
  readonly agent: (name: string) => Promise<FoundryAgentDefinition>;
  /** All of them by name. Throws a `FactoryError` with everything that is wrong. */
  readonly agents: () => Promise<ReadonlyMap<string, FoundryAgentDefinition>>;
}

export interface LoadFactoryOptions {
  /** The directory that routes are relative to, to which `delegates` lead. The factory's own when left out. */
  readonly agentsDir?: string;
}

export function loadFactory(filePath: string, { agentsDir = dirname(filePath) }: LoadFactoryOptions = {}): Promise<Factory> {
  return load(resolve(filePath), resolve(agentsDir), []);
}

/** `within` are the agents that are being assembled right now, which this one can't be made of. */
async function load(filePath: string, agentsDir: string, within: ReadonlyArray<string>): Promise<Factory> {
  const lines = new LineCounter();
  const parsed = parseDocument(await readFile(filePath, "utf8"), { lineCounter: lines, merge: true });
  if (parsed.errors.length) throw new FactoryError(filePath, parsed.errors.map(({ message, linePos }) => ({ path: "", ...(linePos ? { line: linePos[0].line } : {}), message: message.split("\n")[0]!.replace(/ at line \d+, column \d+:?$/, "") })));
  const problems = new Problems(filePath, parsed, lines);
  const checked = schema.safeParse(parsed.toJS());
  if (!checked.success) {
    for (const { path, message } of issuesOf(checked.error.issues)) problems.add(path, message);
    problems.throwAny();
  }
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
      parts: new Parts(filePath, async (path, other) => (await load(path, agentsDir, inside)).agent(other)),
      sibling: (other) => agentWithin(other, inside),
      routeOf: (route) => names.includes(route) ? routeInFactory(agentsDir, filePath, route) : route,
    });
    made.set(name, agent);
    return agent;
  };
  return {
    filePath,
    ...(document.description ? { description: document.description } : {}),
    names,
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
