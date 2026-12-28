// What a vault needs from the place it is kept. There is no default: a vault
// that forgets everything when a program ends is worse than none.
//
// A store never sees a secret. Everything in it is sealed, or could be shown
// to the owner's agents.

import type {
  Grant, Keyholder, Release, ReleaseAnswer, SaveRequest, SealedItem, Untold, VaultCallReply, VaultEvent, VaultLogEntry,
} from "./protocol.js";

/** Everything about one owner's vault but the log and the calls. One document, changed in one step. */
export interface VaultState {
  readonly owner: string;
  /** The version of the vault key in use. 0 before there is a keyholder. */
  readonly vault_key_version: number;
  readonly keyholders: ReadonlyArray<Keyholder>;
  /** Ids of keyholders that were taken away. They never come back. */
  readonly removed_keyholders: ReadonlyArray<string>;
  readonly items: Readonly<Record<string, SealedItem>>;
  readonly saves: Readonly<Record<string, SaveRequest>>;
  readonly grants: Readonly<Record<string, Grant>>;
  /** Tasks that ended, so that a grant for one of them is not added too late. */
  readonly ended_tasks: ReadonlyArray<string>;
  /** Open releases, and the last few that are over. The log has all of them. */
  readonly releases: Readonly<Record<string, StoredRelease>>;
  /** What agents were told to wait for, by the id of the call or the item. */
  readonly waiting: Readonly<Record<string, Waiting>>;
  /** The processes with open calls, and until when each says it is alive. */
  readonly hosts: Readonly<Record<string, string>>;
  /** The last events, numbered, so that every process that shares the store hears of them. */
  readonly events: ReadonlyArray<NumberedEvent>;
}

export interface StoredRelease {
  readonly release: Release;
  /** The process whose executor holds the one-time key. Nobody else can finish it. */
  readonly host: string;
  /** A person's yes, on its way to the key service. */
  readonly approval?: { readonly by: string; readonly via: string; readonly remember?: "task" | "always" };
  /** A device's answer that reached another process than `host`. */
  readonly answer?: ReleaseAnswer;
  /** The person was asked. Not so while the key service answers by itself. */
  readonly asked?: true;
}

/**
 * A call is here from when somebody was told to wait for it until it is over,
 * or with `keep` until they were told how it ended. A save is here once it is
 * over.
 */
export type Waiting =
  | { readonly about: "call"; readonly host: string; readonly keep: boolean; readonly over: boolean }
  | Omit<Extract<Untold, { readonly about: "save" }>, "id">;

export interface NumberedEvent {
  readonly n: number;
  /** What is long or kept elsewhere is looked up and not here: the outcome of a call, and the context of a release. */
  readonly event: Exclude<VaultEvent, { readonly type: "call.settled" | "release.ask" | "open" }>
    | { readonly type: "release.ask"; readonly release: Release; readonly grant?: Grant }
    | { readonly type: "call.settled"; readonly uid: string; readonly late: boolean };
}

/** One tool call, kept under its uid so that it never runs twice. */
export interface StoredCall {
  readonly uid: string;
  readonly tool: string;
  readonly agent: string;
  /** The process that runs it. */
  readonly host: string;
  /** Different for every attempt, which tells whoever kept it that it was the first. */
  readonly claim: string;
  readonly at: string;
  readonly context?: unknown;
  /** Absent until the call is over. */
  readonly reply?: VaultCallReply;
}

/** The new state, and what `update` returns. Leave `next` out to change nothing. */
export interface StateChange<R> {
  readonly next?: VaultState;
  readonly result: R;
}

export interface LogOptions {
  /** Only entries older than the one with this id. */
  readonly before?: string;
  /** Default 50. */
  readonly limit?: number;
}

/** `vaultStoreChecks` tests one of your own. */
export interface VaultStore {
  /** Names the kind of store and where it is. Fit for an error message. */
  readonly identifier: string;
  read(owner: string): Promise<VaultState | undefined>;
  /**
   * Change an owner's state in one step. `change` gets the state as it is now,
   * and nobody else changes it in between. It only works out the next state,
   * so it may be called again when somebody else was faster. When it throws,
   * nothing changes.
   */
  update<R>(owner: string, change: (state: VaultState | undefined) => StateChange<R>): Promise<R>;
  /** Keep a call, unless there is one with its uid. Returns the one that is kept, whoever kept it. */
  keepCall(owner: string, call: StoredCall): Promise<StoredCall>;
  getCall(owner: string, uid: string): Promise<StoredCall | undefined>;
  /** Write down how a kept call ended. The first outcome stays. Returns the call with it. */
  settleCall(owner: string, uid: string, reply: VaultCallReply): Promise<StoredCall>;
  /** Add an entry to the log. There is no way to change or remove one, and a store must not offer one. */
  append(owner: string, entry: VaultLogEntry): Promise<void>;
  /** The log, newest entry first. */
  readLog(owner: string, options?: LogOptions): Promise<ReadonlyArray<VaultLogEntry>>;
  /** Call `listener` soon after the owner's state changed, whichever process changed it. Calling it too often does no harm. */
  onChange(owner: string, listener: () => void): () => void;
}

export function emptyState(owner: string): VaultState {
  return {
    owner, vault_key_version: 0, keyholders: [], removed_keyholders: [], items: {}, saves: {}, grants: {}, ended_tasks: [],
    releases: {}, waiting: {}, hosts: {}, events: [],
  };
}

/** A store in memory, for tests. Everything is gone when the program ends. */
export class MemoryVaultStore implements VaultStore {
  readonly identifier = "memory";
  private readonly states = new Map<string, VaultState>();
  private readonly calls = new Map<string, StoredCall>();
  private readonly logs = new Map<string, VaultLogEntry[]>();
  private readonly listeners = new Map<string, Set<() => void>>();

  async read(owner: string): Promise<VaultState | undefined> {
    return structuredClone(this.states.get(owner));
  }

  async update<R>(owner: string, change: (state: VaultState | undefined) => StateChange<R>): Promise<R> {
    const { next, result } = change(structuredClone(this.states.get(owner)));
    if (next) {
      this.states.set(owner, structuredClone(next));
      for (const listener of [...this.listeners.get(owner) ?? []]) queueMicrotask(listener);
    }
    return result;
  }

  async keepCall(owner: string, call: StoredCall): Promise<StoredCall> {
    const key = JSON.stringify([owner, call.uid]);
    if (!this.calls.has(key)) this.calls.set(key, structuredClone(call));
    return structuredClone(this.calls.get(key)!);
  }

  async getCall(owner: string, uid: string): Promise<StoredCall | undefined> {
    return structuredClone(this.calls.get(JSON.stringify([owner, uid])));
  }

  async settleCall(owner: string, uid: string, reply: VaultCallReply): Promise<StoredCall> {
    const key = JSON.stringify([owner, uid]);
    const call = this.calls.get(key);
    if (!call) throw new Error("There is no such call.");
    if (!call.reply) this.calls.set(key, structuredClone({ ...call, reply }));
    return structuredClone(this.calls.get(key)!);
  }

  async append(owner: string, entry: VaultLogEntry): Promise<void> {
    const log = this.logs.get(owner) ?? [];
    this.logs.set(owner, log);
    log.push(structuredClone(entry));
  }

  async readLog(owner: string, options?: LogOptions): Promise<ReadonlyArray<VaultLogEntry>> {
    return structuredClone(logPage(this.logs.get(owner) ?? [], options));
  }

  onChange(owner: string, listener: () => void): () => void {
    const listeners = this.listeners.get(owner) ?? new Set();
    this.listeners.set(owner, listeners);
    listeners.add(listener);
    return () => listeners.delete(listener);
  }
}

/** One page of a log that is given oldest first. */
export function logPage(entries: ReadonlyArray<VaultLogEntry>, { before, limit = 50 }: LogOptions = {}): ReadonlyArray<VaultLogEntry> {
  const end = before === undefined ? entries.length : entries.findIndex((entry) => entry.id === before);
  // An id that isn't there gives nothing: a page from the wrong place would look like the whole log.
  if (end < 0) return [];
  return entries.slice(Math.max(0, end - Math.max(0, Math.floor(limit))), end).reverse();
}
