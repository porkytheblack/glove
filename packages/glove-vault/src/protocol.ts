// The objects the parts of a vault send each other, and what a store keeps.
// Everything here is plain JSON, so any part can move to another process or
// another machine. Names with an underscore are the protocol's own wire names.
// `docs/vaults.md` says which of them this package added.

import type { Sealed, SealedToKey } from "./seal.js";

// ─── Items ────────────────────────────────────────────────────────────────────

export type VaultItemKind = "login" | "secret" | "card" | "key" | "passkey";

/** Where an item may be used: sites by origin, tools by name. */
export interface VaultBinds {
  readonly origins: ReadonlyArray<string>;
  readonly tools: ReadonlyArray<string>;
}

/** An item as an agent sees it: enough to pick the right one, and nothing shaped like the value. */
export interface VaultItemLabel {
  readonly id: string;
  readonly kind: VaultItemKind;
  readonly title: string;
  readonly username?: string;
  readonly brand?: string;
  readonly last4?: string;
  readonly expiry?: string;
  readonly publicKey?: string;
  readonly site?: string;
  /** The fields a reference can name. */
  readonly fields: ReadonlyArray<string>;
  readonly binds: VaultBinds;
  /** True when a standing grant lets this agent use it without asking, in work the owner started. */
  readonly automatic: boolean;
}

/** What is readable on a stored item. A label that the owner chose to seal is absent here and is one of the item's fields instead. */
export interface ItemLabels {
  readonly kind: VaultItemKind;
  readonly title: string;
  readonly username?: string;
  readonly brand?: string;
  readonly last4?: string;
  readonly expiry?: string;
  readonly publicKey?: string;
  readonly site?: string;
  readonly binds: VaultBinds;
}

/** An item as the vault stores it. Only a holder of the vault key can open its fields. */
export interface SealedItem {
  readonly id: string;
  /** Goes up by one with every change. Each version has an item key of its own. */
  readonly version: number;
  readonly labels: ItemLabels;
  /**
   * The sealed fields by name. One of them, `labels`, is a copy of the labels:
   * whoever opens the item can tell whether the readable ones were changed.
   */
  readonly sealed_fields: Readonly<Record<string, Sealed>>;
  /** The item's key, sealed with the vault key. */
  readonly locked_key: LockedItemKey;
}

export interface LockedItemKey extends Sealed {
  readonly vault_key_version: number;
}

/** A secret an agent asked the person for, or that the application asks for itself. */
export interface SaveRequest {
  /** The id the item will have, so the agent can write its reference as soon as it is saved. */
  readonly id: string;
  readonly owner: string;
  /** The agent that asked. */
  readonly agent: string;
  /** What the person must see next to the field they type in, `binds` above all: the agent suggested them and may have been misled. */
  readonly labels: ItemLabels;
  readonly state: "asked";
  readonly created_at: string;
  /** The `context` it was asked with, or several when it was asked for in several places. */
  readonly contexts?: ReadonlyArray<unknown>;
}

/**
 * A new value on its way to a key service, sealed on the person's device to
 * the service's public key. The service makes the item from it.
 */
export interface SealedSave {
  readonly id: string;
  readonly labels: ItemLabels;
  readonly sealed_fields: Readonly<Record<string, SealedToKey>>;
}

// ─── Marks and calls ──────────────────────────────────────────────────────────

/**
 * The mark a tool puts on an argument that may hold a reference. It is
 * `x-vault` in the tool's JSON Schema.
 *
 * `destination` says what the executor checks: `"tool"` for the tool itself,
 * or the path of the argument that holds the URL the value goes to. For the
 * kind `key` it is the path of the argument that holds the data to sign.
 */
export interface VaultMark {
  readonly version: "0.1";
  readonly kinds: ReadonlyArray<VaultItemKind>;
  readonly destination: string;
}

export type VaultErrorCode =
  | "release_pending" | "declined" | "expired" | "wrong_destination" | "wrong_field"
  | "not_accepted" | "pay_only" | "no_keyholder" | "no_such_item" | "screen_dark" | "malformed" | "failed";

/** One tool call that may hold references. Plain JSON, so that it can cross processes. */
export interface VaultCall {
  readonly tool: string;
  /** The arguments with references as the agent wrote them. */
  readonly args: unknown;
  /** Path in the arguments → mark. A path is names joined by dots, with `*` for any one name. A mark covers everything below its path. */
  readonly marks: Readonly<Record<string, VaultMark>>;
  readonly agent: { readonly id: string; readonly name?: string };
  readonly task?: string;
  /** Why, in the agent's own words. */
  readonly purpose?: string;
  /** True only when the owner started this work. Standing grants count for nothing else. */
  readonly ownerStarted: boolean;
  /** Glove's id for the tool call. The same uid never uses a secret twice. */
  readonly uid: string;
  /**
   * Where the call belongs, as plain JSON of your own, such as the id of a
   * conversation. The prompt comes with it. When the agent was told to wait,
   * `untold` has the outcome with it until you say `told`.
   */
  readonly context?: unknown;
}

export type VaultCallReply =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly code: VaultErrorCode; readonly message: string; readonly release?: string };

/** What an agent's tools need. In the vault's own process, or forwarded to it. */
export interface VaultAccess {
  list(agent: string): Promise<ReadonlyArray<VaultItemLabel>>;
  /** Ask the person for a new secret. `id` is the id the item will have once they saved it. */
  requestSave(request: SaveInput): Promise<{ readonly id: string; readonly state: "asked" }>;
  /**
   * Run a call. Answers within `waitMs`. When the person has not answered by
   * then the code is `release_pending`, and the outcome comes later as a
   * `call.settled` event with the same uid.
   */
  call(call: VaultCall, options?: { readonly waitMs?: number; readonly signal?: AbortSignal }): Promise<VaultCallReply>;
}

export interface SaveInput {
  readonly agent: string;
  readonly kind: VaultItemKind;
  readonly title: string;
  readonly origins?: ReadonlyArray<string>;
  readonly tools?: ReadonlyArray<string>;
  readonly username?: string;
  /** Where it was asked for, like the `context` of a call. */
  readonly context?: unknown;
}

/** Something an agent was told to wait for, and that is over. It has not heard of it yet. */
export type Untold =
  | {
      readonly about: "call"; readonly id: string; readonly tool: string; readonly agent: string;
      readonly reply: VaultCallReply; readonly context: unknown;
    }
  | {
      readonly about: "save"; readonly id: string; readonly title: string; readonly agent: string;
      readonly saved: boolean; readonly contexts: ReadonlyArray<unknown>;
    };

/** Something an agent was told to wait for, and that isn't over yet. */
export type Awaiting =
  | { readonly about: "call"; readonly id: string; readonly context: unknown }
  | { readonly about: "save"; readonly id: string; readonly contexts: ReadonlyArray<unknown> };

// ─── Releases ─────────────────────────────────────────────────────────────────

/** Where a value really goes, as the executor worked it out. Never the agent's description of it. */
export type ReleaseDestination =
  | { readonly kind: "http"; readonly origin: string }
  | { readonly kind: "tool"; readonly tool: string; readonly server?: string }
  /** `data` is the exact bytes to sign, in base64url. */
  | { readonly kind: "sign"; readonly tool: string; readonly data: string }
  /** For the Browser profile, which this package does not have yet. Nothing makes one. */
  | { readonly kind: "browser"; readonly page_origin: string; readonly frame_origin: string };

export type ReleaseState = "pending" | "sealed" | "used" | "declined" | "expired" | "failed";

/** One use of one secret. It holds nothing secret: a prompt can show all of it. */
export interface Release {
  readonly id: string;
  readonly owner: string;
  readonly item: string;
  readonly field: string;
  /** The item's title when the release was made. */
  readonly title: string;
  readonly agent: string;
  readonly agent_name: string | null;
  readonly task: string | null;
  /** The tool the agent called. */
  readonly tool: string;
  /** The tool call. Releases of one call belong in one prompt. */
  readonly call: string;
  readonly owner_started: boolean;
  readonly destination: ReleaseDestination;
  /** The agent's own words. Show them as such. */
  readonly purpose: string | null;
  /** The one-time public key the value must be sealed to. */
  readonly executor_key: string;
  /** The executor's long-term public key, which made `signature`. */
  readonly executor: string;
  readonly created_at: string;
  readonly expires_at: string;
  readonly state: ReleaseState;
  /** Over everything here but `state`, which changes. */
  readonly signature: string;
}

/** A keyholder's answer to a release. */
export interface ReleaseAnswer {
  readonly release: string;
  readonly decision: "allow" | "decline";
  /** How it was approved: `tap`, `face`, `grant`, `terminal`. */
  readonly via: string;
  readonly keyholder: string;
  /** The value, sealed to the release's one-time key. Absent when declined. */
  readonly sealed?: SealedToKey;
  readonly signature: string;
}

// ─── Grants ───────────────────────────────────────────────────────────────────

/** A standing permission. Only a keyholder can make one: `signature` is the one named in `created_by`. */
export interface Grant {
  readonly id: string;
  readonly agent: string;
  readonly item: string;
  readonly field: string;
  readonly destinations: ReadonlyArray<string>;
  /** The task it is for. Null means until the person removes it. */
  readonly task: string | null;
  readonly created_by: string;
  readonly created_at: string;
  readonly signature: string;
}

// ─── Keyholders ───────────────────────────────────────────────────────────────

/**
 * - `device`: a phone, a computer or a browser with a key of its own.
 * - `passkey`: a key worked out from a passkey's PRF value at each unlock.
 * - `recovery`: a key worked out from a code the person wrote down.
 * - `service`: a key service on a server.
 */
export type KeyholderKind = "device" | "passkey" | "recovery" | "service";

/** Who a keyholder is, without its copy of the vault key. An executor remembers these. */
export interface KeyholderCard {
  readonly id: string;
  readonly kind: KeyholderKind;
  readonly name: string;
  /** What the vault key is locked to. Null for a passkey and a recovery code, whose key is worked out each time. */
  readonly public_key: string | null;
  /** What its answers and grants are checked with. */
  readonly signing_key: string;
  /** The signature of a keyholder that was already trusted. The first one vouches for itself. */
  readonly voucher: { readonly by: string; readonly signature: string };
}

/** A way in to the vault: a keyholder and its locked copy of the vault key. */
export interface Keyholder extends KeyholderCard {
  readonly vault_key: LockedVaultKey;
  /**
   * Made with the vault key, which the application never has. It shows the
   * other keyholders that somebody who can open the vault let this one in.
   */
  readonly proof: Sealed;
  readonly added_at: string;
}

export type LockedVaultKey = SignedVaultKey | SecretVaultKey;

/**
 * The vault key, sealed to a keyholder's `public_key`. Anybody can seal a key
 * of their own to a public key, so the one who made this copy signs it.
 */
export interface SignedVaultKey {
  readonly version: number;
  readonly sealed: SealedToKey;
  /** The keyholder that made it. */
  readonly by: string;
  readonly signature: string;
}

/** The vault key, sealed with a key worked out from the PRF value or the recovery code. `signer` is the signing key, sealed the same way. */
export interface SecretVaultKey {
  readonly version: number;
  readonly secret: Sealed;
  readonly signer: Sealed;
}

/**
 * Taking a keyholder away. The one removed may have kept the old vault key, so
 * there is a new one, and every item key and every way in that stays is locked
 * with it.
 */
export interface KeyholderRemoval {
  readonly removed: ReadonlyArray<string>;
  readonly vault_key_version: number;
  /** Every keyholder that stays, and any new one. */
  readonly keyholders: ReadonlyArray<Keyholder>;
  /** Item id → its key, locked with the new vault key. Covers every item. */
  readonly item_keys: Readonly<Record<string, { readonly version: number; readonly locked_key: LockedItemKey }>>;
}

/** A key service's public half, for a device that seals to it. */
export interface KeyServiceCard {
  readonly id: string;
  readonly public_key: string;
  readonly signing_key: string;
}

// ─── The log and events ───────────────────────────────────────────────────────

export type VaultLogAction =
  | "release.asked" | "release.allowed" | "release.declined" | "release.expired" | "release.used" | "release.failed"
  | "grant.added" | "grant.removed" | "grant.ended"
  | "keyholder.added" | "keyholder.removed"
  | "item.saved" | "item.changed" | "item.deleted" | "save.asked" | "save.declined";

/** One line of the log. Never a value, and nothing worked out from one. */
export interface VaultLogEntry {
  readonly id: string;
  readonly at: string;
  readonly what: VaultLogAction;
  /** Who did it: an agent, a person or a keyholder. */
  readonly who: string;
  readonly item?: string;
  readonly title?: string;
  readonly field?: string;
  /** The destination, as a grant names it. */
  readonly where?: string;
  /** How it was approved, or why it ended. */
  readonly how?: string;
  readonly release?: string;
  readonly grant?: string;
  readonly keyholder?: string;
  readonly task?: string;
}

/** A release that waits for the person. */
export interface ReleaseAsk {
  readonly release: Release;
  /** Set when a standing grant covers it, so a device can answer by itself. */
  readonly grant?: Grant;
  /** The `context` of its call. */
  readonly context?: unknown;
}

/** What `watch` reports. Nothing in it is secret. */
export type VaultEvent =
  /** Everything that waits for the person now, for a listener that asked for it. What it was told before and isn't here is over. */
  | { readonly type: "open"; readonly asks: ReadonlyArray<ReleaseAsk>; readonly saves: ReadonlyArray<SaveRequest> }
  /** The person has to be asked. */
  | ({ readonly type: "release.ask" } & ReleaseAsk)
  | { readonly type: "release.changed"; readonly release: Release }
  /** A call has its outcome. `late` is true when its agent may not have heard: it was told `release_pending`, or its process is gone. */
  | { readonly type: "call.settled"; readonly uid: string; readonly tool: string; readonly agent: string; readonly late: boolean; readonly reply: VaultCallReply }
  | { readonly type: "save.asked"; readonly save: SaveRequest }
  | { readonly type: "save.closed"; readonly id: string; readonly saved: boolean }
  | { readonly type: "item.changed"; readonly id: string; readonly deleted: boolean }
  | { readonly type: "grant.changed"; readonly id: string; readonly deleted: boolean }
  | { readonly type: "keyholder.changed"; readonly id: string; readonly deleted: boolean }
  /** For the Browser profile. Nothing sends it yet. */
  | { readonly type: "screen.changed"; readonly tab: string; readonly screen: "clear" | "dark" | "guarded" | "closed"; readonly item?: string };
