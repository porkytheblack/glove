/**
 * Vaults in Foundry: secrets that people save for their agents, and that the
 * agents use without ever seeing one. `glove-vault` holds what a vault is and
 * does. This is what an application and a definition say about it, and what a
 * run asks the runtime for: only the runtime reaches a vault.
 */
import { isDeepStrictEqual } from "node:util";
import {
  HTTP_TOOL, MemoryVaultStore, SAVE_TOOL, SIGN_TOOL,
  type ExecutorChannel, type MountVaultOptions, type SaveInput, type VaultCall, type VaultChannel, type VaultErrorCode, type VaultOptions, type VaultProblem, type VaultStore, type VaultTool,
} from "glove-vault";
import type { ExecutorOptions, KeyServiceOptions } from "glove-vault/executor";
import type { FoundryApplicationOptions } from "./application.js";
import type { FoundryDataAdapter } from "./primitives.js";

/** `vault` on an application: where secrets are kept, and the process that uses them. */
export interface FoundryApplicationVault extends Pick<VaultOptions, "testing" | "isSharedSuffix"> {
  /** Where the sealed items are kept: `new FileVaultStore("./data/vaults")`. */
  readonly store: VaultStore;
  /**
   * The executor, the one process that ever holds a real value. Foundry starts
   * it with the runtime and closes it at the end. Give it a folder of its own,
   * and `keyService: true` when agents should work with nobody around. For one
   * that runs somewhere else, a function that connects to it.
   */
  readonly executor: Omit<ExecutorOptions, "tools" | "testing"> | ((tools: ReadonlyArray<VaultTool>) => ExecutorChannel | Promise<ExecutorChannel>);
  /** A key service in a process of its own, apart from the executor. The function gets the executor's public key. */
  readonly keyService?: Omit<KeyServiceOptions, "executors" | "testing"> | ((executor: string) => VaultChannel | Promise<VaultChannel>);
  /**
   * Your tools that take secrets, from `vaultTool` and `markTool`, when a
   * definition picks them while it runs. The executor loads their handlers
   * when it starts. It finds those that a definition lists by itself.
   */
  readonly tools?: ReadonlyArray<VaultTool>;
}

/** `vault` on an agent definition, when it is more than `true`. */
export interface FoundryVaultOptions extends Pick<MountVaultOptions, "http" | "sign" | "waitMs"> {
  /** Your tools that take secrets, from `vaultTool` and `markTool`. */
  readonly tools?: ReadonlyArray<VaultTool>;
}

/** An application that has vaults. */
export type VaultApplication = Pick<FoundryApplicationOptions, "owner" | "shownAs"> & { readonly vault: FoundryApplicationVault };

/** How long a call may wait for a person before the agent goes on. A run's requests to the runtime last no longer than ten minutes. */
export const LONGEST_VAULT_WAIT_MS = 9 * 60_000;
export const DEFAULT_VAULT_WAIT_MS = 20_000;

/** What a definition asks for. Undefined when it has no vault. */
export function vaultOptions(vault: boolean | FoundryVaultOptions | undefined): FoundryVaultOptions | undefined {
  return vault === true ? {} : vault || undefined;
}

/** An agent that uses secrets needs an application that says where they are kept. */
export function assertHasVault(application: Pick<FoundryApplicationOptions, "vault">, route: string): void {
  if (!application.vault) {
    throw new Error(`Foundry agent "${route}" has a vault, and the application doesn't say where secrets are kept. Add vault: { store: new FileVaultStore(folder), executor: { folder } } to defineApplication.`);
  }
}

/** Say at once what would only show when an agent needs a secret. */
export function assertApplicationVault({ vault, data }: Pick<FoundryApplicationOptions, "vault" | "data">): void {
  if (!vault) return;
  if (!vault.store) throw new Error("An application with a vault must say where sealed secrets are kept: vault.store, such as new FileVaultStore(folder).");
  if (vault.store instanceof MemoryVaultStore) {
    throw new Error("A vault needs a store that lasts, such as FileVaultStore. What people save in memory is gone when the runtime stops.");
  }
  if (typeof vault.executor !== "function" && !vault.executor?.folder) {
    throw new Error("An application with a vault must say how the executor is started: vault.executor, such as { folder }. The folder is for that process alone.");
  }
  const lacks = data ? DELIVERED.filter((method) => data[method] === undefined).join(", ") : "";
  if (lacks) throw new Error(`The data adapter "${data!.identifier}" can't tell an agent how a call with a secret ended: it has no ${lacks}.`);
}

const DELIVERED = ["claimEvent", "putEvent", "listEvents"] as const satisfies ReadonlyArray<keyof FoundryDataAdapter>;

/** Every tool the executor has to know, once. It finds a call's handler by the tool's name. */
export function vaultToolsOf(lists: Iterable<ReadonlyArray<VaultTool> | undefined>): ReadonlyArray<VaultTool> {
  const tools = new Map<string, VaultTool>();
  for (const tool of [...lists].flatMap((list) => list ?? [])) {
    const before = tools.get(tool.name);
    if (before && !isDeepStrictEqual(whatRuns(before), whatRuns(tool))) {
      throw new Error(`Two different vault tools are called "${tool.name}". Declare it once and share the declaration, or give one another name.`);
    }
    tools.set(tool.name, before ?? tool);
  }
  return [...tools.values()];
}

const whatRuns = ({ marks, handler, server }: VaultTool): object => ({ marks, handler, server });

/** A tool that a definition picked while it ran has to be one the executor was started with. */
export function assertKnownVaultTools(application: Pick<FoundryApplicationOptions, "vault">, tools: ReadonlyArray<VaultTool> = [], route: string): void {
  const known = new Set(application.vault?.tools?.map(({ name }) => name));
  const unknown = tools.find(({ name }) => !known.has(name));
  if (unknown) throw new Error(`Foundry agent "${route}" picked the vault tool "${unknown.name}" while it ran, and the executor doesn't have it. List it in vault.tools of defineApplication too.`);
}

// ─── What a run asks the runtime for ─────────────────────────────────────────

/** @internal The runtime adds whose vault it is, which agent asks and what the work belongs to. A run can't say otherwise. */
export type VaultWork =
  | { readonly operation: "list" }
  | { readonly operation: "save"; readonly save: Omit<SaveInput, "agent" | "context"> }
  | { readonly operation: "call"; readonly call: Omit<VaultCall, "agent" | "task" | "context">; readonly waitMs: number }
  | { readonly operation: "outcome"; readonly uid: string };

/**
 * @internal A run asks for something. The event that everybody can see says
 * only which operation it is, and the rest goes through a private file.
 */
export interface FoundryVaultCommand<Work extends Pick<VaultWork, "operation"> = VaultWork> {
  readonly id: string;
  readonly type: "vault";
  readonly definitionId: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly work: Work;
}

/** @internal An error crosses with its code, so that the agent hears the same as it would beside the vault. */
export type VaultAnswer =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly code: VaultErrorCode | VaultProblem; readonly message: string };

/** Whether this is the whole of what a run asked, as its file has it. */
export function isVaultWork(work: unknown): work is VaultWork {
  if (!work || typeof work !== "object") return false;
  const { operation, save, call, waitMs, uid } = work as Record<string, unknown>;
  switch (operation) {
    case "list": return true;
    case "save": return typeof save === "object" && save !== null;
    case "call": return typeof (call as { readonly tool?: unknown } | null | undefined)?.tool === "string" && typeof waitMs === "number";
    case "outcome": return typeof uid === "string";
    default: return false;
  }
}

/**
 * The built-in tool that alone asks for this. The other operations also serve
 * tools of the application's own, and the check of every reference.
 */
export function vaultToolBehind(work: VaultWork): string | undefined {
  if (work.operation === "save") return SAVE_TOOL;
  if (work.operation !== "call") return undefined;
  return work.call.tool === HTTP_TOOL || work.call.tool === SIGN_TOOL ? work.call.tool : undefined;
}
