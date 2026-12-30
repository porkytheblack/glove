import type { FoundryStationDaemonAdapter } from "./station.js";
import type { Effect, Layer } from "effect";
import type { StoreAdapter } from "glove-core";
import { assertApplicationCaches } from "./caches.js";
import type { FoundryToolCallIds } from "./definition.js";
import type { AccountReference, AgentBinding, Route } from "./domain.js";
import type { AgentInstance, FoundryDataAdapter } from "./primitives.js";
import type { AccountDirectory, EventStore, TopologyStore } from "./services.js";
import type { FoundryRunQueue } from "./run-queue.js";
import type { FoundryInstanceProvisioner } from "./subscription.js";
import { assertApplicationTerminals } from "./terminals.js";
import { assertApplicationVault } from "./vaults.js";

export const FOUNDRY_APPLICATION_BRAND = Symbol.for(
  "glove-foundry-application",
);

/**
 * Secret-bearing HTTP request data passed only to the consumer-owned
 * authorization adapter. Foundry does not persist or observe this value.
 */
export interface FoundryRequestAuthorizationInput {
  readonly method: string;
  readonly path: string;
  readonly query: string;
  readonly authorization?: string;
  readonly cookie?: string;
  readonly remoteAddress?: string;
}

/**
 * Gate the Foundry HTTP surface without making credential acquisition or
 * refresh a framework concern. The adapter may validate a basic/bearer
 * credential, a session cookie, or an identity asserted by a trusted proxy.
 */
export interface FoundryRequestAuthorizationAdapter<
  TError = never,
> {
  readonly identifier: string;
  /** Value for WWW-Authenticate when access is denied. */
  readonly challenge?: string;
  readonly authorize: (
    input: FoundryRequestAuthorizationInput,
  ) => Effect.Effect<boolean, TError, never>;
}

/** Process infrastructure only; agent files own runtime capabilities. */
export interface FoundryApplicationOptions {
  readonly name: string;
  /** Optional configuration of the managed daemon; loaded from the application file in its process. */
  readonly daemon?: FoundryStationDaemonAdapter;
  readonly accounts?: ReadonlyArray<AccountReference>;
  readonly routes?: ReadonlyArray<Route>;
  readonly bindings?: ReadonlyArray<AgentBinding>;
  readonly data?: FoundryDataAdapter;
  /**
   * Where runs are kept: those that wait, those at work, and how each ended.
   * In memory when left out, so a restart forgets them. Give it a queue
   * adapter of Station's to have waiting runs go on after a restart:
   * `runQueue: () => new SqliteAdapter({ dbPath })`, with `SqliteAdapter`
   * from `station-adapter-sqlite`. The queue is this runtime's alone.
   */
  readonly runQueue?: FoundryRunQueue;
  readonly conversationStore?: (scope: {
    readonly definitionId: string;
    readonly agentId: string;
    readonly conversationId: string;
    readonly workspaceId: string;
  }) => Promise<StoreAdapter> | StoreAdapter;
  /**
   * Where tool call uids come from, for every agent that does not name its
   * own `toolCallIds`. Without it, a conversation store that implements
   * `newToolCallUid` issues them; otherwise they are random.
   */
  readonly toolCallIds?: FoundryToolCallIds;
  /**
   * User-owned HTTP authorization boundary. Required for non-loopback binds;
   * credential values never enter Foundry data, manifests, or observability.
   */
  readonly requestAuthorization?: FoundryRequestAuthorizationAdapter<unknown>;
  /** User-owned strategy for subscriptions using `provisioning.mode = "custom"`. */
  readonly provisioner?: FoundryInstanceProvisioner;
  /**
   * How approvals work. They are durable when the data adapter stores
   * approvals and events (`FileFoundryDataAdapter` and
   * `MemoryFoundryDataAdapter` do): the run that asked waits `waitMs` for a
   * decision, then suspends; the approval stays open for `expiresAfterMs`;
   * and a decision made later resumes the run at the tool call that asked.
   */
  readonly approvals?: {
    /** How long a run waits for a decision before it suspends. Default 60 s (5 min when approvals are not durable). */
    readonly waitMs?: number;
    /** How long a durable approval stays open. Default 7 days. */
    readonly expiresAfterMs?: number;
    /**
     * Where a person decides one approval: a page of your app. Foundry keeps
     * it on the approval (`url`) so whatever tells the person, such as a
     * message or an email, can link straight to it.
     */
    readonly url?: (approval: import("./approval.js").FoundryApproval) => string | undefined;
  };
  /**
   * Where every tool call is written down: one row per call with the acting
   * instance, who asked, the input, the outcome, the records it touched and
   * whether it was refused. Omitted, Foundry keeps no ledger; the event log
   * still holds each call. `MemoryToolCallLedger` from glove-core works for
   * development; write a store of your own for production.
   */
  readonly ledger?: import("glove-core").ToolCallLedger;
  /**
   * Who created each external record. Every record a tool call reports in
   * `result.records` with `action: "created"` is claimed for the acting
   * instance, scoped by workspace, and tools ask with
   * `recordOwnershipOf(call, refs)` instead of stamping records themselves.
   * Default: kept in memory, so it is forgotten on restart (records then
   * read as undetermined, which only "all" reaches). `FileRecordOwnerStore`
   * keeps it in a file; bring a store over your database for production.
   */
  readonly recordOwners?: import("glove-core").RecordOwnerStore;
  /**
   * The hosted mesh under your rules: peers across workspaces, a gate on
   * every message, and threads bound and committed to your own record.
   * Omitted, agents on the mesh see their own workspace, ungated.
   */
  readonly mesh?: import("./mesh.js").FoundryApplicationMesh;
  /**
   * Who an agent works for, in your app's own ids. That person's answer on a
   * terminal is their word and anybody else's is information, their vault is
   * the one the agent uses, and what an agent of somebody else asks for comes
   * from outside. The agent's workspace id when left out.
   */
  readonly owner?: (agent: AgentInstance) => string;
  /**
   * Who sent what came in by a route, in the same ids as `owner`. When that is
   * the person the agent works for, it is their word, as if they had written
   * to the agent in your app. Everybody else, and whoever you leave
   * `undefined`, is somebody from outside.
   *
   * Name a sender only when the channel vouches for them. A messenger knows
   * whose number a message is from. The From line of an email is whatever its
   * writer put there.
   */
  readonly sender?: (arrival: import("./owners.js").FoundryArrival) => string | undefined | Promise<string | undefined>;
  /** Who people are told is asking, on a terminal or before a secret is used. The agent's name when left out. */
  readonly shownAs?: (agent: AgentInstance) => { readonly name?: string; readonly works_for?: string };
  /**
   * Terminals: screens an agent describes and people answer from a link. An
   * agent has them when its definition says `terminals: true`. They are kept
   * in `data`, so it takes an adapter that every process shares.
   */
  readonly terminals?: import("./terminals.js").FoundryApplicationTerminals;
  /**
   * Where agents keep their caches: tables an agent designs for itself, for
   * records that last longer than a conversation. An agent has them when its
   * definition says `caches: true`. `FileCacheStore` keeps them in files.
   */
  readonly caches?: import("glove-caches").CacheStore;
  /**
   * Vaults: secrets that people save, and that their agents use without ever
   * seeing one. An agent has one when its definition says `vault: true`: the
   * vault of the person it works for, which `owner` says. Sealed secrets are
   * kept in `store`. Only the executor, a process that the runtime starts,
   * ever holds a real value.
   */
  readonly vault?: import("./vaults.js").FoundryApplicationVault;
  /**
   * Let factories be added while Foundry runs, with `glove foundry add` or
   * `PUT /api/factories/:name`, and keep them in this folder. Nobody can add
   * one when this is left out.
   */
  readonly factories?: import("./factories/added.js").FoundryApplicationFactories;
  /**
   * How your app opens the accounts of what is in registries, such as
   * `host:github`. A factory never names an account or sees what signs in to
   * one. Agents in code keep naming their own `accountSessions`.
   */
  readonly accountSessions?: import("./capabilities.js").FoundryAccountSessionAdapter;
  /** How the MCP servers of registries are signed in to. */
  readonly mcpAdapter?: import("./capabilities.js").McpAdapterFactory;
  readonly services?: Layer.Layer<
    AccountDirectory | TopologyStore | EventStore,
    unknown
  >;
}

export type FoundryApplication = Readonly<FoundryApplicationOptions> & {
  readonly [FOUNDRY_APPLICATION_BRAND]: true;
};

export function isFoundryApplication(
  value: unknown,
): value is FoundryApplication {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Record<PropertyKey, unknown>)[FOUNDRY_APPLICATION_BRAND] === true,
  );
}

function assertUnique(
  label: string,
  values: ReadonlyArray<{ readonly id: string }>,
): void {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value.id)) {
      throw new Error(`Duplicate Foundry ${label} id "${value.id}".`);
    }
    seen.add(value.id);
  }
}

/** Define infrastructure. Agent composition is deliberately absent here. */
export function defineApplication(
  options: FoundryApplicationOptions,
): FoundryApplication {
  if (!options.name.trim()) throw new Error("Foundry application name is required.");
  const accounts = Object.freeze([...(options.accounts ?? [])]);
  const routes = Object.freeze([...(options.routes ?? [])]);
  const bindings = Object.freeze([...(options.bindings ?? [])]);
  assertUnique("account", accounts);
  assertUnique("route", routes);
  assertUnique("binding", bindings);
  if (options.runQueue !== undefined && typeof options.runQueue !== "function") {
    throw new Error("runQueue is a function that opens the queue: runQueue: () => new SqliteAdapter({ dbPath }). Every process loads the application, and only one is to open it.");
  }
  assertApplicationTerminals(options);
  assertApplicationCaches(options);
  assertApplicationVault(options);
  return Object.freeze({
    ...options,
    accounts,
    routes,
    bindings,
    [FOUNDRY_APPLICATION_BRAND]: true as const,
  });
}

export const EMPTY_FOUNDRY_APPLICATION = defineApplication({
  name: "Glove Foundry",
});
