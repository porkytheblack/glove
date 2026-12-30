// What the host offers to factories: definitions of its own, by the names of
// their files. A factory points to one as `host:github` and never has its code.

import { basename } from "node:path";
import { bindAgentLocalDefinitions, type LocalDefinition } from "../discovery.js";
import type { FoundryAgentApplication } from "../capabilities.js";
import type { FoundryFileDefinitionKind } from "../identity.js";
import type { AnyFoundryTransmission } from "../integration.js";
import { asHost, belongs } from "./process-env.js";

const PREFIX = "host:";
export const isOfHost = (ref: string): boolean => ref.startsWith(PREFIX);

/** What a factory may take from its host, and what each is called. */
const OFFERED: Readonly<Partial<Record<FoundryFileDefinitionKind, readonly [name: string, file: string]>>> = {
  application: ["app", "apps/NAME.app.ts"],
  tool: ["tool", "tools/NAME.tool.ts"],
  mcp: ["MCP server", "mcp/NAME.mcp.ts"],
  transmission: ["transmission", "transmissions/NAME.transmission.ts"],
  event: ["event", "events/NAME.event.ts"],
  predicate: ["predicate", "predicates/NAME.predicate.ts"],
  action: ["action", "actions/NAME.action.ts"],
};

/** A definition that the host offers, as somebody who writes a factory needs to know it. */
export interface HostOffer {
  readonly kind: string;
  /** As a factory points to it, such as `host:github`. */
  readonly ref: string;
  readonly description?: string;
}

const listed = new Intl.ListFormat("en", { type: "conjunction" });

export class Host {
  private found: Promise<ReadonlyArray<LocalDefinition>> | undefined;

  /** `directory` holds what is offered, sorted as it is in an agent's folder. */
  constructor(readonly directory?: string) {}

  /** Everything it offers. */
  definitions(): Promise<ReadonlyArray<LocalDefinition>> {
    return this.found ??= this.load();
  }

  private async load(): Promise<ReadonlyArray<LocalDefinition>> {
    if (!this.directory) return [];
    const found = (await asHost(() => bindAgentLocalDefinitions(this.directory!))).filter(({ kind }) => OFFERED[kind]);
    for (const { value } of found) belongs(value, "host");
    return found;
  }

  async offers(): Promise<ReadonlyArray<HostOffer>> {
    return (await this.definitions()).map(({ kind, id, value }) => {
      const { description } = value as { readonly description?: unknown };
      return { kind: OFFERED[kind]![0], ref: PREFIX + id, ...(typeof description === "string" ? { description } : {}) };
    });
  }

  /** A transmission that it offers, by itself or with one of its apps. */
  async transmission(id: string): Promise<AnyFoundryTransmission | undefined> {
    return (await this.definitions())
      .flatMap(({ kind, value }) => kind === "transmission" ? [value as AnyFoundryTransmission] : kind === "application" ? (value as FoundryAgentApplication).transmissions ?? [] : [])
      .find((one) => one.id === id);
  }

  /** What `ref` leads to. Throws what somebody who writes the factory needs to hear when it isn't there. */
  async find(ref: string, kinds: ReadonlyArray<FoundryFileDefinitionKind>): Promise<LocalDefinition> {
    const name = ref.slice(PREFIX.length);
    const wanted = kinds.filter((kind) => OFFERED[kind]);
    if (!wanted.length) throw new Error(`A host offers tools, apps, MCP servers and transmissions. "${ref}" can't be used here.`);
    const among = (await this.definitions()).filter(({ kind }) => wanted.includes(kind));
    const matching = among.filter(({ id }) => id === name);
    if (matching.length > 1) throw new Error(`"${ref}" is ${matching.map(({ kind }) => called(kind)).join(" and ")} here, so it can't be told which one is meant.`);
    if (matching[0]) return matching[0];
    const [what, file] = OFFERED[wanted[0]!]!;
    const others = among.length
      ? `It offers ${listed.format(among.map(({ id }) => `"${PREFIX}${id}"`))}.`
      : `It offers none. One goes into ${this.directory ? `${basename(this.directory)}/` : ""}${file.replace("NAME", name)} of the project that Foundry runs.`;
    throw new Error(`This host offers no ${wanted.length > 1 ? "definition" : what} "${name}". ${others}`);
  }
}

const called = (kind: FoundryFileDefinitionKind): string => `${/^[aeiouM]/.test(OFFERED[kind]![0]) ? "an" : "a"} ${OFFERED[kind]![0]}`;
