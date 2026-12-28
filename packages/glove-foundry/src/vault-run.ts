/**
 * The vault inside a run. The run gives its agent the tools, and checks that
 * no reference to a secret stands where none belongs. Everything else it asks
 * the runtime for, which alone reaches the vault. A run never holds a secret,
 * nor a key that opens one.
 */
import type { IGloveRunnable } from "glove-core";
import { mountVault, outcomeText, VaultError, type VaultCallReply, type VaultItemLabel } from "glove-vault";
import type { FoundryCause } from "./chain.js";
import type { FoundryVaultDelivery } from "./delegation.js";
import { DEFAULT_VAULT_WAIT_MS, LONGEST_VAULT_WAIT_MS, type FoundryVaultOptions, type VaultAnswer, type VaultWork } from "./vaults.js";

/** How long the runtime may take for what it doesn't have to ask anybody. */
const PROMPTLY_MS = 30_000;

export interface RunVaultOptions {
  readonly agentId: string;
  /** What the definition asks for. */
  readonly options: FoundryVaultOptions;
  /** Ask the runtime, and wait for its answer. */
  readonly ask: (work: VaultWork, options: { readonly timeoutMs: number; readonly signal?: AbortSignal }) => Promise<VaultAnswer>;
  /** Which of the tools this run isn't given. */
  readonly withhold: (tool: string) => boolean;
  /** Nobody but the person the agent works for has had a part in what the run is doing. */
  readonly ownerStarted: () => boolean;
  /** As much of a wait as the run still has time for. */
  readonly within: (waitMs: number) => number;
  readonly emit: (event: { readonly type: string; readonly data?: unknown }) => void;
}

export interface RunVault {
  /** The tools it added, and the ones it lets take references. */
  readonly tools: ReadonlyArray<string>;
  /** What the agent is to be told of something it was told to wait for. */
  told(delivery: FoundryVaultDelivery, signal: AbortSignal): Promise<string>;
  remove(): void;
}

/** What became of something the agent waited for, for a handler that hears of it inside a run. */
export interface FoundryVaultTold extends Pick<FoundryVaultDelivery, "about" | "id"> {
  /** The whole of it as the agent would read it, with what a call returned. */
  readonly note: string;
  /** Somebody other than the person the agent works for had a part in the work it belongs to. */
  readonly outside: boolean;
}

/** @internal */
export type VaultToldHandler = (told: ReadonlyArray<FoundryVaultTold>) => void | Promise<void>;

/** @internal */
export function vaultTold({ about, id, note, outside }: FoundryVaultDelivery & FoundryCause): FoundryVaultTold {
  return { about, id, note, outside: outside === true };
}

/** Tools that `markTool` names have to be on the agent before this. */
export function mountRunVault(glove: IGloveRunnable, { agentId, options, withhold, ownerStarted, within, emit, ...run }: RunVaultOptions): RunVault {
  const ask = async (work: VaultWork, signal?: AbortSignal, timeoutMs = PROMPTLY_MS): Promise<unknown> => {
    const answer = await run.ask(work, { timeoutMs, ...(signal ? { signal } : {}) });
    if (answer.ok) return answer.value;
    throw new VaultError(answer.code, answer.message);
  };

  // An app's own tool is only there when the instance has the app.
  const there = new Set(glove.tools.map(({ name }) => name));
  const { http, sign, waitMs = DEFAULT_VAULT_WAIT_MS, tools = [] } = options;
  const missing = tools.filter((tool) => !tool.own && !there.has(tool.name)).map(({ name }) => name);
  if (missing.length) emit({ type: "foundry.vault.tools.missing", data: { tools: missing } });

  const mounted = mountVault(glove, {
    agent: { id: agentId },
    // Whose vault it is, which agent asks and what the work belongs to is for the runtime to say.
    access: {
      list: async () => await ask({ operation: "list" }) as ReadonlyArray<VaultItemLabel>,
      requestSave: async ({ agent: _agent, context: _context, ...save }) => await ask({ operation: "save", save }) as { readonly id: string; readonly state: "asked" },
      call: async ({ agent: _agent, task: _task, context: _context, ...call }, { waitMs: patience = waitMs, signal } = {}) =>
        await ask({ operation: "call", call, waitMs: patience }, signal, patience + PROMPTLY_MS) as VaultCallReply,
    },
    // How things end comes by a delivery, which says whose work they were part of, and comes again when a run fails.
    catchUp: false,
    tools: tools.filter(({ name }) => !missing.includes(name)),
    ...(http === undefined ? {} : { http }),
    ...(sign === undefined ? {} : { sign }),
    withhold,
    ownerStarted,
    // Read for each call: the run has less time left with every one.
    get waitMs() { return within(Math.min(waitMs, LONGEST_VAULT_WAIT_MS)); },
  });

  return {
    tools: mounted.tools,
    async told({ about, id, tool, note }, signal) {
      if (about === "save" || tool === undefined) return note;
      const reply = await ask({ operation: "outcome", uid: id }, signal) as VaultCallReply | null;
      return reply ? outcomeText({ about, id, tool, reply }) : note;
    },
    remove: () => { mounted.remove(); },
  };
}
