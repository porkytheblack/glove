// What Foundry passes down to a factory, as a container gets its environment
// from whoever runs it. The factory says which variables it takes.

import type { FoundryAgentDefinition } from "../definition.js";
import type { Path, Problems } from "./problems.js";
import { environmentOfHost, type GivenVariables } from "./process-env.js";
import { fillVariables } from "./text.js";

export type VariableValue = string | number | boolean;

/** Variables by name. One that is undefined or empty counts as not set. */
export type FoundryEnvironment = Readonly<Record<string, VariableValue | undefined>>;

/** What one factory gets. */
export interface FoundryFactoryConfig {
  /**
   * Values for the names in the factory's `env`. It gets these and no others:
   * to pass on one that Foundry has, write `KEY: process.env.KEY`.
   */
  readonly env?: FoundryEnvironment;
}

/** By the folder of the factory in the agents directory, such as `support`. `.` is the one at the root of the project. */
export type FoundryFactoriesConfig = Readonly<Record<string, FoundryFactoryConfig>>;

/** A variable that a factory takes. */
export interface FactoryVariable {
  readonly name: string;
  readonly description?: string;
  /** Where its value is from. Nowhere, when it's optional and nobody has given it one. */
  readonly from?: "given" | "default";
}

/** What a factory is given, and what somebody has to do to give it more. */
export interface Giving {
  readonly env: FoundryEnvironment;
  readonly how: (name: string) => string;
}

/** What `foundry.config.ts` gives to the factory in this folder. */
export function givenInConfig(factories: FoundryFactoriesConfig, folder: string): Giving {
  return {
    env: factories[folder]?.env ?? {},
    how: (name) => {
      const has = isSet(environmentOfHost()[name]);
      return `${has ? "Foundry has one, and passes on nothing by itself. " : ""}Give it one with factories: { ${/^\w+$/.test(folder) ? folder : JSON.stringify(folder)}: { env: { ${name}: ${has ? `process.env.${name}` : '"…"'} } } } in foundry.config.ts`;
    },
  };
}

const environments = new WeakMap<FoundryAgentDefinition, GivenVariables>();

/** Note what the code of an agent has in its environment while it runs. */
export function withEnvironment(definition: FoundryAgentDefinition, env: GivenVariables): FoundryAgentDefinition {
  environments.set(definition, env);
  return definition;
}

export const environmentOf = (definition: FoundryAgentDefinition): GivenVariables | undefined => environments.get(definition);

const isEntries = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === "object" && value !== null && !Array.isArray(value);
const isValue = (value: unknown): value is VariableValue => ["string", "number", "boolean"].includes(typeof value);
const isSet = (value: unknown): value is VariableValue => isValue(value) && value !== "";

export class Variables {
  readonly list: FactoryVariable[] = [];
  /** As the factory's code finds them in `process.env`. */
  readonly env: Record<string, string> = {};
  /** Those that can't be used, which is a problem already, are undefined in here. Those that nobody has set are null. */
  private readonly values = new Map<string, VariableValue | null | undefined>();

  /** `declared` is the `env` of the file, before anybody has checked it. */
  constructor(declared: unknown, { env, how }: Giving, private readonly problems: Problems) {
    const variables = isEntries(declared) ? declared : {};
    for (const [name, written] of Object.entries(variables)) {
      this.values.set(name, undefined);
      const { default: fallback, optional, description } = isEntries(written) ? written : { default: written, optional: undefined, description: undefined };
      if (fallback !== undefined && fallback !== null && !isValue(fallback)) continue;
      const given = isSet(env[name]) ? env[name] : undefined;
      const isDefault = given === undefined && fallback !== undefined && fallback !== null;
      if (given === undefined && !isDefault && optional !== true) {
        problems.add(["env", name], Object.hasOwn(env, name)
          ? `This factory is given ${name}, but the value is empty. When it comes from process.env, set that variable where Foundry runs, such as in .env.local.`
          : `Nobody has given this factory ${name}. ${how(name)}, or a default here.`);
        continue;
      }
      const value = isDefault ? fallback as VariableValue : given === undefined ? null : readAs(given, fallback);
      if (value === undefined) {
        // The value itself stays out of messages. It may be a secret.
        problems.add(["env", name], `${name} has to be ${typeof fallback === "number" ? "a number" : "true or false"}, as its default is.`);
        continue;
      }
      this.values.set(name, value);
      this.list.push({ name, ...(typeof description === "string" ? { description } : {}), ...(value === null ? {} : { from: isDefault ? "default" as const : "given" as const }) });
      if (value !== null) this.env[name] = String(given ?? value);
    }
    for (const name of Object.keys(env)) if (!this.values.has(name)) problems.add(["env", name], `This factory is given ${name}, and doesn't take it. ${this.known()}`);
  }

  /** The file with its variables filled in, and the places that couldn't be. */
  fill(document: unknown): { readonly document: unknown; readonly open: ReadonlyArray<Path> } {
    const open: Path[] = [];
    const within = (value: unknown, path: Path): unknown => {
      if (typeof value === "string") {
        try {
          return this.fillText(value, () => open.push(path));
        } catch (error) {
          open.push(path);
          this.problems.add(path, (error as Error).message);
          return value;
        }
      }
      if (Array.isArray(value)) return value.map((one, index) => within(one, [...path, index]));
      if (!isEntries(value)) return value;
      return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, path.length === 0 && key === "env" ? one : within(one, [...path, key])]));
    };
    return { document: within(document, []), open };
  }

  /** A text that is one variable and nothing else becomes its value. Throws when there is none. */
  fillText(text: string, onOpen?: () => void): unknown {
    return fillVariables(text, (name, fallback) => {
      if (!this.values.has(name)) throw new Error(`There is no variable "${name}" in env. ${this.known()}`);
      const value = this.values.get(name);
      if (value === undefined) onOpen?.();
      if (value === null && fallback === undefined) throw new Error(`Nobody has set ${name}, which is optional. Give the text something to say without it: {{env.${name} ?? …}}.`);
      return value ?? fallback ?? "";
    });
  }

  private known(): string {
    const names = [...this.values.keys()].map((name) => `"${name}"`);
    return names.length ? `There ${names.length > 1 ? "are" : "is"} ${names.join(", ")}.` : "List it in the file's env first.";
  }
}

/** What was given, as what the default is. Undefined when it isn't that. */
function readAs(given: VariableValue, fallback: unknown): VariableValue | undefined {
  if (typeof fallback === "number") return Number.isFinite(Number(given)) && String(given).trim() !== "" ? Number(given) : undefined;
  if (typeof fallback === "boolean") return ({ true: true, false: false } as Readonly<Record<string, boolean>>)[String(given)];
  return String(given);
}
