// Registries: tools, apps, transmissions and the like that belong to no agent.
// A factory makes its agents of them by name, as `host:github`, and never has
// their code. `host` is the project's own. Others are installed as packages.

import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { bindAgentLocalDefinitions, type LocalDefinition } from "../discovery.js";
import type { FoundryAgentApplication } from "../capabilities.js";
import type { FoundryFileDefinitionKind } from "../identity.js";
import type { AnyFoundryTransmission } from "../integration.js";
import type { FoundryEnvironment } from "./environment.js";
import { asLent, belongs, HOST, lenderWith, type Owner } from "./process-env.js";

/**
 * Where a registry is: a folder, such as `./registry`, or a package that is
 * installed, such as `@acme/registry`.
 *
 * The code of a folder finds Foundry's environment. The code of a package
 * finds what `env` gives it and nothing else, and so does that of a folder
 * with an `env`.
 */
export type FoundryRegistry = string | {
  readonly from: string;
  /** To pass on a variable that Foundry has, write `KEY: process.env.KEY`. */
  readonly env?: FoundryEnvironment;
};

/** By the names that factories point to them with: `acme` in `acme:github`. `host` is the folder `./host` when it's left out. */
export type FoundryRegistriesConfig = Readonly<Record<string, FoundryRegistry>>;

/** A registry of the project, looked up. What the process of a run needs to know of it. */
export interface RegistryPlace {
  readonly name: string;
  /** As `foundry.config.ts` says it. */
  readonly from: string;
  /** What holds its definitions. A registry without one offers nothing. */
  readonly folder?: string;
  /** Why it can't be used. */
  readonly problem?: string;
  /** What its code finds in `process.env`. Foundry's own when left out. */
  readonly env?: FoundryEnvironment;
}

/** A definition of a registry, as somebody who writes a factory needs to know it. */
export interface RegistryOffer {
  readonly kind: string;
  /** As a factory points to it, such as `host:github`. */
  readonly ref: string;
  readonly description?: string;
}

/** A registry, with everything that it has. */
export interface FoundryRegistryListing {
  readonly name: string;
  readonly from: string;
  readonly offers: ReadonlyArray<RegistryOffer>;
  /** Why it can't be used. */
  readonly problem?: string;
}

const NAME = /^[a-z][a-z0-9-]+$/;
const REF = /^([a-z][a-z0-9-]+):(?!\/\/)(.+)$/;
const PACKAGE = /^(?:@[\w.-]+\/)?[\w-][\w.-]*$/;

/** What a factory may take from a registry, and what each is called. */
const OFFERED: Readonly<Partial<Record<FoundryFileDefinitionKind, readonly [name: string, file: string]>>> = {
  application: ["app", "apps/NAME.app.ts"],
  tool: ["tool", "tools/NAME.tool.ts"],
  mcp: ["MCP server", "mcp/NAME.mcp.ts"],
  transmission: ["transmission", "transmissions/NAME.transmission.ts"],
  event: ["event", "events/NAME.event.ts"],
  predicate: ["predicate", "predicates/NAME.predicate.ts"],
  action: ["action", "actions/NAME.action.ts"],
};

/** Whether a registry is a folder and no package. */
export const isPath = (from: string): boolean => from.startsWith(".") || isAbsolute(from);
const messageOf = (cause: unknown): string => cause instanceof Error ? cause.message : String(cause);
const listed = new Intl.ListFormat("en", { type: "conjunction" });

/** Look up the registries of a project. One that isn't there is a problem of whoever uses it. */
export function placesOf(rootDir: string, registries: FoundryRegistriesConfig = {}): ReadonlyArray<RegistryPlace> {
  const own = resolve(rootDir, "host");
  const places: RegistryPlace[] = Object.hasOwn(registries, "host") ? [] : [{ name: "host", from: "./host", ...(existsSync(own) ? { folder: own } : {}) }];
  for (const [name, written] of Object.entries(registries)) {
    if (!NAME.test(name)) throw new Error(`"${name}" can't be the name of a registry in foundry.config.ts. Use small letters, digits and -, two at least, as in acme.`);
    const { from, env } = typeof written === "string" ? { from: written, env: undefined } : written;
    const place = { name, from, ...(env || !isPath(from) ? { env: env ?? {} } : {}) };
    try {
      places.push({ ...place, folder: isPath(from) ? folderAt(rootDir, from) : folderOfPackage(rootDir, from) });
    } catch (cause) {
      places.push({ ...place, problem: messageOf(cause) });
    }
  }
  return places;
}

function folderAt(rootDir: string, from: string): string {
  const folder = resolve(rootDir, from);
  if (!existsSync(folder)) throw new Error(`There is no folder ${from}.`);
  return folder;
}

/** A package says in its package.json where its definitions are, `"foundry": { "registry": "./dist" }`. Otherwise they are at its top. */
function folderOfPackage(rootDir: string, name: string): string {
  if (!PACKAGE.test(name)) throw new Error(`"${name}" is no package. For a folder, begin with ./, as in ./registry.`);
  for (let directory = resolve(rootDir); ; directory = dirname(directory)) {
    const found = join(directory, "node_modules", name);
    if (existsSync(join(found, "package.json"))) {
      const top = realpathSync(found);
      const { foundry } = JSON.parse(readFileSync(join(top, "package.json"), "utf8")) as { foundry?: { registry?: unknown } };
      if (foundry?.registry === undefined) return top;
      const folder = resolve(top, String(foundry.registry));
      if (`${folder}${sep}`.startsWith(`${top}${sep}`) && existsSync(folder)) return folder;
      throw new Error(`Its package.json says that its definitions are in ${String(foundry.registry)}, which isn't there.`);
    }
    if (dirname(directory) === directory) break;
  }
  throw new Error(`The package ${name} isn't installed.${existsSync(resolve(rootDir, name)) ? ` For the folder, write "./${name}".` : ""}`);
}

export class Registry {
  readonly name: string;
  readonly from: string;
  private readonly owner: Owner;
  private found: Promise<ReadonlyArray<LocalDefinition>> | undefined;

  constructor(private readonly place: RegistryPlace) {
    this.name = place.name;
    this.from = place.from;
    this.owner = place.env ? lenderWith(place.env) : HOST;
  }

  /** Everything that it offers. */
  definitions(): Promise<ReadonlyArray<LocalDefinition>> {
    return this.found ??= this.load();
  }

  private async load(): Promise<ReadonlyArray<LocalDefinition>> {
    const { folder, problem } = this.place;
    if (problem) throw new Error(this.unusable(problem));
    if (!folder) return [];
    try {
      const found = (await asLent(this.owner, () => bindAgentLocalDefinitions(folder, existsSync(join(folder, "package.json"))))).filter(({ kind }) => OFFERED[kind]);
      for (const { value } of found) belongs(value, this.owner);
      return found;
    } catch (cause) {
      throw new Error(this.unusable(messageOf(cause)), { cause });
    }
  }

  private unusable(why: string): string {
    return `The registry "${this.name}" (${this.from}) can't be used. ${why}`;
  }

  async listing(): Promise<FoundryRegistryListing> {
    const { name, from } = this;
    try {
      const offers = (await this.definitions()).map(({ kind, id, value }) => {
        const { description } = value as { readonly description?: unknown };
        return { kind: OFFERED[kind]![0], ref: this.refTo(id), ...(typeof description === "string" ? { description } : {}) };
      });
      return { name, from, offers };
    } catch (cause) {
      return { name, from, offers: [], problem: messageOf(cause) };
    }
  }

  /** The definition with this name. Throws what somebody who writes the factory needs to hear when it isn't there. */
  async find(name: string, kinds: ReadonlyArray<FoundryFileDefinitionKind>): Promise<LocalDefinition> {
    const ref = this.refTo(name);
    const wanted = kinds.filter((kind) => OFFERED[kind]);
    if (!wanted.length) throw new Error(`A registry offers tools, apps, MCP servers and transmissions. "${ref}" can't be used here.`);
    const among = (await this.definitions()).filter(({ kind }) => wanted.includes(kind));
    const matching = among.filter(({ id }) => id === name);
    if (matching.length > 1) throw new Error(`"${ref}" is ${matching.map(({ kind }) => called(kind)).join(" and ")}, so it can't be told which one is meant.`);
    if (matching[0]) return matching[0];
    const [what, file] = OFFERED[wanted[0]!]!;
    const others = among.length
      ? `It has ${listed.format(among.map(({ id }) => `"${this.refTo(id)}"`))}.`
      : `It has none.${isPath(this.from) ? ` One goes into ${relative(".", join(this.from, file.replace("NAME", name)))}.` : ""}`;
    throw new Error(`The registry "${this.name}" has no ${wanted.length > 1 ? "definition" : what} "${name}". ${others}`);
  }

  private refTo(id: string): string {
    return `${this.name}:${id}`;
  }
}

export class Registries {
  private readonly all: ReadonlyMap<string, Registry>;

  constructor(places: ReadonlyArray<RegistryPlace>) {
    this.all = new Map(places.map((place) => [place.name, new Registry(place)]));
  }

  /** Whether this is how a registry's definitions are written, whatever registries there are. */
  static isRef(ref: string): boolean {
    return REF.test(ref);
  }

  has(ref: string): boolean {
    return this.all.has(REF.exec(ref)?.[1] ?? "");
  }

  /** What a reference such as `acme:github` leads to. */
  async find(ref: string, kinds: ReadonlyArray<FoundryFileDefinitionKind>): Promise<LocalDefinition> {
    const [, name = "", id = ""] = REF.exec(ref) ?? [];
    const registry = this.all.get(name);
    if (registry) return registry.find(id, kinds);
    const names = [...this.all.keys()].map((one) => `"${one}"`);
    throw new Error(`There is no registry "${name}". There ${names.length > 1 ? "are" : "is"} ${listed.format(names)}. Others go into registries in foundry.config.ts.`);
  }

  /**
   * Load those that a factory's text names, before any code of the factory:
   * what both use is loaded as the registry's then. One that can't be used is
   * a problem of what points to it, which says so.
   */
  async loadThoseIn(text: string): Promise<void> {
    for (const registry of this.all.values()) if (text.includes(`${registry.name}:`)) await registry.definitions().catch(() => undefined);
  }

  /** A transmission of one of them, by itself or with one of its apps. */
  async transmission(id: string): Promise<AnyFoundryTransmission | undefined> {
    for (const registry of this.all.values()) {
      const found = (await registry.definitions().catch(() => []))
        .flatMap(({ kind, value }) => kind === "transmission" ? [value as AnyFoundryTransmission] : kind === "application" ? (value as FoundryAgentApplication).transmissions ?? [] : [])
        .find((one) => one.id === id);
      if (found) return found;
    }
    return undefined;
  }

  listings(): Promise<ReadonlyArray<FoundryRegistryListing>> {
    return Promise.all([...this.all.values()].map((registry) => registry.listing()));
  }
}

const called = (kind: FoundryFileDefinitionKind): string => `${/^[aeiouM]/.test(OFFERED[kind]![0]) ? "an" : "a"} ${OFFERED[kind]![0]}`;
