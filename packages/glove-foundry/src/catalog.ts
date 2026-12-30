// Everything that the agents of a runtime are made of, by its name. A runtime
// has one of these at a time: when agents come or go, it gets another one, and
// one that can't be made changes nothing.

import { Effect } from "effect";
import type { FoundryApplication } from "./application.js";
import { cacheTransmission } from "./cache-transmission.js";
import { assertHasCaches } from "./caches.js";
import type { FoundryCapabilityRegistry } from "./capabilities.js";
import { EMPTY_AGENT_COMPOSITION, type FoundryAgentComposition } from "./composition.js";
import { createManifest, type DiscoveredAgent, type FoundryManifest } from "./discovery.js";
import type { AnyFoundryTransmission } from "./integration.js";
import { compileApplicationManifest, type FoundryApplicationManifest } from "./manifest.js";
import type { DiscoveredFoundryRegistry } from "./registry.js";
import type { FoundryNativeRegistry } from "./surfaces.js";
import { assertHasTerminals } from "./terminals.js";
import { assertHasVault, vaultOptions, vaultToolsOf } from "./vaults.js";

export interface Catalog {
  readonly agents: ReadonlyArray<DiscoveredAgent>;
  readonly byRoute: ReadonlyMap<string, DiscoveredAgent>;
  readonly compositions: ReadonlyMap<string, FoundryAgentComposition>;
  readonly transmissions: ReadonlyMap<string, AnyFoundryTransmission>;
  readonly registry: DiscoveredFoundryRegistry;
  readonly manifest: FoundryManifest;
  readonly applicationManifest: FoundryApplicationManifest;
  /** Every tool that the vault's executor has to know. */
  readonly vaultTools: ReturnType<typeof vaultToolsOf>;
}

type Lists<T> = { -readonly [K in keyof T]: Array<T[K] extends ReadonlyArray<infer Item> ? Item : never> };

/** Throws when an agent asks for something that the application doesn't have, or when two of them can't be told apart. */
export function catalogOf(agents: ReadonlyArray<DiscoveredAgent>, application: FoundryApplication): Catalog {
  const byRoute = new Map<string, DiscoveredAgent>();
  const compositions = new Map<string, FoundryAgentComposition>();
  const transmissions = new Map<string, AnyFoundryTransmission>();
  const capabilities: Lists<FoundryCapabilityRegistry> = { tools: [], applications: [], mcp: [], memory: [] };
  const native: Lists<FoundryNativeRegistry> = { layers: [], subscribers: [] };
  const vaultTools: Parameters<typeof vaultToolsOf>[0] extends Iterable<infer List> ? List[] : never = [application.vault?.tools];
  for (const discovered of agents) {
    const { route, definition } = discovered;
    const { terminals, caches, vault } = definition;
    const other = byRoute.get(route);
    if (other) throw new Error(`Duplicate Foundry agent id "${route}" in ${other.relativePath} and ${discovered.relativePath}.`);
    byRoute.set(route, discovered);
    // A resolver answers for each run, so there the run says it.
    if (terminals && typeof terminals !== "function") assertHasTerminals(application, route);
    if (caches === true) assertHasCaches(application, route);
    if (vault && typeof vault !== "function") {
      assertHasVault(application, route);
      vaultTools.push(vaultOptions(vault)?.tools);
    }
    const composition = definition.components ?? EMPTY_AGENT_COMPOSITION;
    compositions.set(route, composition);
    capabilities.tools.push(...composition.capabilities.tools);
    capabilities.applications.push(...composition.capabilities.applications);
    capabilities.mcp.push(...composition.capabilities.mcp);
    capabilities.memory.push(...composition.capabilities.memory);
    native.layers.push(...composition.native.layers);
    native.subscribers.push(...composition.native.subscribers);
    for (const { transmissions: own } of composition.capabilities.applications) {
      for (const transmission of own ?? []) {
        const existing = transmissions.get(transmission.id);
        if (existing && existing !== transmission) {
          throw new Error(
            `Transmission "${transmission.id}" is defined by more than one agent-local application. Share one application definition instead.`,
          );
        }
        transmissions.set(transmission.id, transmission);
      }
    }
  }
  if (transmissions.has(cacheTransmission.id)) {
    throw new Error(`Transmission "${cacheTransmission.id}" is Foundry's own: changes in an agent's caches come by it. Give yours another name.`);
  }
  if (application.caches) transmissions.set(cacheTransmission.id, cacheTransmission);
  return {
    agents: Object.freeze([...agents]),
    byRoute,
    compositions,
    transmissions,
    registry: Object.freeze({
      capabilities: Object.freeze({
        tools: Object.freeze(capabilities.tools),
        applications: Object.freeze(capabilities.applications),
        mcp: Object.freeze(capabilities.mcp),
        memory: Object.freeze(capabilities.memory),
      }),
      native: Object.freeze({
        layers: Object.freeze(native.layers),
        subscribers: Object.freeze(native.subscribers),
      }),
      files: Object.freeze([]),
      nativeFiles: Object.freeze([]),
    }),
    manifest: createManifest(agents),
    applicationManifest: Effect.runSync(compileApplicationManifest([...transmissions.values()])),
    vaultTools: vaultToolsOf(vaultTools),
  };
}
