// What the vault and its executor say to each other. Plain JSON behind a
// small interface, so that the executor can be a child process, as the one in
// `glove-vault/executor` is, or run on another machine. Nothing in these
// messages can be opened by whoever carries them. `release.answer`,
// `release.settle`, `release.ask` and `item.put` are the protocol's own
// messages; the others are this package's.

import type {
  Grant, ItemLabels, KeyholderCard, KeyServiceCard, LockedVaultKey, Release, ReleaseAnswer, SealedItem, SealedSave, VaultCallReply,
} from "./protocol.js";

/** The keyholders a vault has now, and the ids of those it had before. */
export interface TrustNotes {
  readonly keyholders: ReadonlyArray<KeyholderCard>;
  readonly removed: ReadonlyArray<string>;
}

/** A call on its way to the executor, with every reference in its object form. */
export interface OpenedCall {
  readonly uid: string;
  readonly tool: string;
  readonly args: unknown;
  readonly agent: { readonly id: string; readonly name?: string };
  readonly task?: string;
  readonly purpose?: string;
  readonly ownerStarted: boolean;
}

/** How a person allowed a release, or the grant that did. A key service opens nothing without one. */
export type Approval =
  | { readonly by: string; readonly via: string; readonly remember?: "task" | "always" }
  | { readonly grant: Grant };

/** Every request, with what it carries and what comes back. */
export interface ChannelRequests {
  /** Who is there. `boot` is another one each time the process starts. */
  "executor.hello": {
    readonly request: { readonly type: "executor.hello" };
    /** `executor` is its long-term public key, and null for a key service in a process of its own. */
    readonly reply: { readonly executor: string | null; readonly boot: string; readonly key_service: boolean; readonly tools: ReadonlyArray<string> };
  };
  /**
   * Take a call, work out where its values would go, and make a release for
   * each. A call without references gets none, and can be run at once.
   */
  "call.open": {
    readonly request: {
      readonly type: "call.open"; readonly owner: string; readonly call: OpenedCall;
      readonly items: Readonly<Record<string, { readonly labels: ItemLabels; readonly fields: ReadonlyArray<string> }>>;
    };
    readonly reply: { readonly releases: ReadonlyArray<Release> };
  };
  /** Open an answer and hold its value for the call. */
  "release.answer": {
    readonly request: { readonly type: "release.answer"; readonly answer: ReleaseAnswer } & TrustNotes;
    readonly reply: { readonly state: "sealed" };
  };
  /**
   * Make the call, now that every value it needs is there. Answers when it is
   * done. `state` is `used` when a value was handed to its destination.
   */
  "call.run": {
    readonly request: { readonly type: "call.run"; readonly owner: string; readonly uid: string };
    readonly reply: { readonly reply: VaultCallReply; readonly state: "used" | "failed" };
  };
  /** Give a call up and wipe what it held. One that is running is stopped, and may have gone through already. */
  "call.close": {
    readonly request: { readonly type: "call.close"; readonly owner: string; readonly uid: string };
    readonly reply: Record<string, never>;
  };
  /** The keyholders changed. The sooner an executor hears of the first ones, the less time somebody has to put in their own. */
  "keyholder.note": {
    readonly request: { readonly type: "keyholder.note"; readonly owner: string } & TrustNotes;
    readonly reply: { readonly trusted: ReadonlyArray<string> };
  };
  /** The public half of the key service's keys for an owner. Made the first time it is asked. */
  "keyholder.service": {
    readonly request: { readonly type: "keyholder.service"; readonly owner: string };
    readonly reply: KeyServiceCard;
  };
  /** Ask the key service to answer a release. `vault_key` is its own locked copy, which only it can open, and which a keyholder it trusts must have signed. */
  "release.ask": {
    readonly request: {
      readonly type: "release.ask"; readonly release: Release; readonly item: SealedItem; readonly approval: Approval;
      readonly vault_key: LockedVaultKey;
    } & TrustNotes;
    readonly reply: { readonly answer: ReleaseAnswer; readonly grant?: Grant };
  };
  /** Ask the key service to make an item from values sealed to it. */
  "item.put": {
    readonly request: {
      readonly type: "item.put"; readonly owner: string; readonly save: SealedSave; readonly version: number; readonly vault_key: LockedVaultKey;
    } & TrustNotes;
    readonly reply: SealedItem;
  };
}

export type ChannelRequest = ChannelRequests[keyof ChannelRequests]["request"];
export type ChannelReply<T extends keyof ChannelRequests> = ChannelRequests[T]["reply"];

export type ChannelEvent =
  /** `used` when a value was handed to its destination; `expired` when nobody answered and the one-time key is gone. */
  | { readonly type: "release.settle"; readonly release: string; readonly state: "used" | "expired" }
  /** The process ended. Everything it held is lost, and its releases can never be used. */
  | { readonly type: "executor.gone" };

/** The way to an executor or a key service. */
export interface VaultChannel {
  /** Rejects with a `VaultError` that says what was wrong with the request, or `executor_unavailable`. */
  request<M extends ChannelRequest>(message: M): Promise<ChannelReply<M["type"]>>;
  on(listener: (event: ChannelEvent) => void): () => void;
  close(): Promise<void>;
}

export type ExecutorChannel = VaultChannel;
