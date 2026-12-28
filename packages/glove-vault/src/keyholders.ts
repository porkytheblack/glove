// Checking the keyholders somebody hands to the vault: that each is whole,
// and that one the vault believes already vouches for it.

import { isPlainObject } from "./canonical.js";
import { VaultError } from "./errors.js";
import { isId } from "./ids.js";
import type { Keyholder, KeyholderCard, KeyholderKind, KeyholderRemoval, LockedItemKey, LockedVaultKey } from "./protocol.js";
import type { Sealed } from "./seal.js";
import { copySignedBy, extendTrust, type TrustedKeys } from "./trust.js";
import { hasUnseen } from "./words.js";

const KINDS: ReadonlyArray<KeyholderKind> = ["device", "passkey", "recovery", "service"];

/** Check a keyholder's shape and keep only the names it should have. Throws `bad_keyholder`. */
export function checkKeyholder(value: unknown): Keyholder {
  if (!isPlainObject(value) || !isId("key", value.id) || !(KINDS as ReadonlyArray<unknown>).includes(value.kind)) throw bad("The keyholder isn't complete.");
  const { id, name, public_key, signing_key, voucher, proof, added_at } = value;
  const kind = value.kind as KeyholderKind;
  if (typeof name !== "string" || !name.trim() || name.length > 200 || hasUnseen(name)) throw bad("A keyholder needs a short name the person will recognise.");
  // These two have a key of their own that something can be sealed to. The other two work theirs out from what the person gives.
  const sealsToKey = kind === "device" || kind === "service";
  if (sealsToKey ? !isBytes(public_key) : public_key !== null) throw bad("The keyholder's public key is missing, or it should have none.");
  if (!isBytes(signing_key)) throw bad("The keyholder has no signing key.");
  if (!isPlainObject(voucher) || !isId("key", voucher.by) || !isBytes(voucher.signature)) throw bad("Nobody vouches for the keyholder.");
  if (!isSealed(proof)) throw bad("The keyholder has no proof that somebody in the vault let it in.");
  if (typeof added_at !== "string" || Number.isNaN(Date.parse(added_at))) throw bad("The keyholder isn't complete.");
  return {
    id, kind, name: name.trim(), public_key: public_key as string | null, signing_key,
    voucher: { by: voucher.by, signature: voucher.signature }, proof: { iv: proof.iv, ct: proof.ct },
    vault_key: checkLockedVaultKey(value.vault_key, sealsToKey), added_at,
  };
}

function checkLockedVaultKey(value: unknown, sealsToKey: boolean): LockedVaultKey {
  if (!isPlainObject(value) || !isVersion(value.version)) throw bad("The keyholder has no copy of the vault key.");
  const { version, sealed, by, signature, secret, signer } = value;
  if (sealsToKey) {
    if (!isPlainObject(sealed) || !isBytes(sealed.enc) || !isBytes(sealed.ct)) throw bad("The keyholder's copy of the vault key isn't sealed to it.");
    if (!isId("key", by) || !isBytes(signature)) throw bad("Nobody signed the keyholder's copy of the vault key.");
    return { version, sealed: { enc: sealed.enc, ct: sealed.ct }, by, signature };
  }
  if (!isSealed(secret) || !isSealed(signer)) throw bad("The keyholder's copy of the vault key isn't sealed.");
  return { version, secret: { iv: secret.iv, ct: secret.ct }, signer: { iv: signer.iv, ct: signer.ct } };
}

/** Check a removal's shape. Whether it fits the vault as it is now is for the vault to say. */
export function checkRemoval(value: unknown): KeyholderRemoval {
  if (!isPlainObject(value) || !Array.isArray(value.removed) || !value.removed.length || !value.removed.every((id) => isId("key", id))) {
    throw bad("The removal doesn't say who goes.");
  }
  if (!isVersion(value.vault_key_version) || !Array.isArray(value.keyholders) || !isPlainObject(value.item_keys)) throw bad("The removal isn't complete.");
  const item_keys: Record<string, { version: number; locked_key: LockedItemKey }> = {};
  for (const [id, entry] of Object.entries(value.item_keys)) {
    const key = isPlainObject(entry) ? entry.locked_key : undefined;
    if (!isId("vlt", id) || !isPlainObject(entry) || !isVersion(entry.version) || !isPlainObject(key) || !isBytes(key.iv) || !isBytes(key.ct) || !isVersion(key.vault_key_version)) {
      throw bad("An item key in the removal isn't sealed.");
    }
    item_keys[id] = { version: entry.version, locked_key: { vault_key_version: key.vault_key_version, iv: key.iv, ct: key.ct } };
  }
  return { removed: [...new Set(value.removed as string[])], vault_key_version: value.vault_key_version, keyholders: value.keyholders.map(checkKeyholder), item_keys };
}

/** Whether two cards name the same keyholder with the same keys. */
export function sameKeys(one: KeyholderCard, other: KeyholderCard): boolean {
  return one.id === other.id && one.kind === other.kind && one.public_key === other.public_key && one.signing_key === other.signing_key;
}

/** Throws `untrusted_keyholder` unless each of these is vouched for by one of the trusted, or by another of these that is. */
export async function mustBeVouchedFor(owner: string, trusted: ReadonlyArray<KeyholderCard> | undefined, added: ReadonlyArray<Keyholder>): Promise<void> {
  const known: TrustedKeys | undefined = trusted && Object.fromEntries(trusted.map((card) => [card.id, card.signing_key]));
  const now = await extendTrust(owner, known, added);
  for (const { id, signing_key, vault_key: copy } of added) {
    if (!Object.hasOwn(now, id) || now[id] !== signing_key) {
      throw new VaultError("untrusted_keyholder", "No keyholder of this vault vouches for this one. Add it from a device that is in the vault already.");
    }
    // The keyholder itself would refuse the copy later on. Here somebody can still do something about it.
    if ("sealed" in copy && !(Object.hasOwn(now, copy.by) && await copySignedBy(owner, id, copy, now[copy.by]!))) {
      throw new VaultError("untrusted_keyholder", "The keyholder's copy of the vault key isn't signed by a keyholder of this vault.");
    }
  }
}

function isSealed(value: unknown): value is Sealed {
  return isPlainObject(value) && isBytes(value.iv) && isBytes(value.ct);
}

function isBytes(value: unknown): value is string {
  return typeof value === "string" && value.length <= 4096 && /^[A-Za-z0-9_-]+$/.test(value);
}

function isVersion(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

function bad(message: string): VaultError {
  return new VaultError("bad_keyholder", message);
}
