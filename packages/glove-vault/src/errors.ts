// What can go wrong, for the two who have to be told. An agent gets a code and
// one plain sentence. The application gets a VaultError it can act on.
// Neither ever carries what was typed, sent or opened.

import type { VaultErrorCode } from "./protocol.js";

/** Problems only the application can do something about. An agent never sees these codes. */
export type VaultProblem =
  /** The vault needs two ways in before it holds its first item. */
  | "needs_two_ways_in"
  /** A site that can't be saved on an item: not https, a shared ending, a bare address. */
  | "bad_site"
  | "bad_item" | "bad_answer" | "bad_grant" | "bad_keyholder"
  /** A keyholder that nobody in the vault let in, or a copy of the vault key that one of them made. */
  | "untrusted_keyholder"
  /** A release whose signature is not from the executor this device remembers. */
  | "unknown_executor"
  /** Something changed since the application read it, or an old vault key was shown to a device that knows a newer one. Read again and repeat. */
  | "vault_changed"
  | "no_such_release" | "release_over" | "no_such_save" | "no_such_keyholder"
  | "no_key_service" | "no_task"
  | "wrong_code"
  | "executor_unavailable" | "not_set_up"
  /** Over HTTP: the vault's server doesn't know who asks, or it can't be reached. */
  | "no_access" | "unreachable";

export class VaultError extends Error {
  readonly code: VaultErrorCode | VaultProblem;

  constructor(code: VaultErrorCode | VaultProblem, message: string) {
    super(message);
    this.name = "VaultError";
    this.code = code;
  }
}

/** True for a VaultError from any copy of this package. */
export function isVaultError(error: unknown): error is VaultError {
  return error instanceof Error && error.name === "VaultError" && typeof (error as { code?: unknown }).code === "string";
}

const SENTENCES: Readonly<Record<VaultErrorCode, string>> = {
  release_pending: "The person has been asked to allow this. Carry on with other work. You will be told what they answer.",
  declined: "The person said no. Find another way, or tell them what is stuck.",
  expired: "Nobody answered in time. Nothing was used. You can make the same call again.",
  wrong_destination: "This item is saved for another site or tool. Check the address, or ask to save an item for this one with glove_vault_save.",
  wrong_field: "That field doesn't suit this item or this place. Pick a field the item has, and a place that takes its kind.",
  not_accepted: "This tool or argument doesn't take references to secrets. Use a tool that does.",
  pay_only: "Cards can only be used to pay in a browser, and that isn't available here.",
  no_keyholder: "No device or key service can open the vault now. Tell the person once.",
  no_such_item: "There is no such item. List the items again with glove_vault_list.",
  screen_dark: "The screen is blank while a secret is in use. Wait.",
  malformed: "The reference isn't written correctly.",
  failed: "The call failed.",
};

/** The one sentence an agent gets with a code. */
export function sentenceFor(code: VaultErrorCode): string {
  return SENTENCES[code];
}
