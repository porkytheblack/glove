// Who counts as a keyholder. There are two ways to tell, for two kinds of
// readers:
//
// - An executor can't open the vault. It believes a signing key when a
//   keyholder that it believes already signed for it (`voucher`).
// - A keyholder can open the vault. It believes whoever has a `proof` made
//   with the vault key. Nobody else can make one, and a new vault key ends
//   the old ones.
//
// Without them, whoever controls the application's server could add a
// keyholder of its own. It could then answer releases with values it made up,
// or be handed the next vault key.

import { digestOf, memberBinding } from "./bound.js";
import type { Bytes } from "./bytes.js";
import type { VaultKey } from "./items.js";
import type { Keyholder, KeyholderCard, SignedVaultKey } from "./protocol.js";
import { openWithKey, sealWithKey, type Sealed } from "./seal.js";
import { signMessage, verifyMessage } from "./signatures.js";

/** Somebody who can sign, by id. */
export interface Signer {
  readonly id: string;
  readonly key: CryptoKey;
}

/** Keyholder id → the key its signatures are checked with. */
export type TrustedKeys = Readonly<Record<string, string>>;

/** Who a keyholder is and its public keys. The name is left out: it is only what the person calls it. */
type Identity = Omit<KeyholderCard, "voucher" | "name">;

function identityMessage(owner: string, { id, kind, public_key, signing_key }: Identity): Record<string, unknown> {
  return { owner, id, kind, public_key, signing_key };
}

// ─── For an executor ──────────────────────────────────────────────────────────

/** Sign for a keyholder. The first one of a vault signs for itself. */
export async function vouchFor(owner: string, card: Identity, by: Signer): Promise<KeyholderCard["voucher"]> {
  return { by: by.id, signature: await signMessage(by.key, "keyholder", identityMessage(owner, card)) };
}

/**
 * The keyholders to trust, given the ones trusted so far. `trusted` is
 * undefined for an owner that was never seen: only then does a keyholder that
 * vouches for itself count, because there is nobody else to ask. Everybody
 * after that needs the signature of one who is trusted already.
 */
export async function extendTrust(owner: string, trusted: TrustedKeys | undefined, cards: ReadonlyArray<KeyholderCard>): Promise<TrustedKeys> {
  const keys: Record<string, string> = { ...trusted };
  if (!trusted) {
    for (const card of cards) {
      if (card.voucher.by === card.id && await signedBy(owner, card, card.signing_key)) keys[card.id] = card.signing_key;
    }
  }
  for (let grew = true; grew;) {
    grew = false;
    for (const card of cards) {
      const voucherKey = Object.hasOwn(keys, card.voucher.by) ? keys[card.voucher.by] : undefined;
      if (Object.hasOwn(keys, card.id) || !voucherKey || !await signedBy(owner, card, voucherKey)) continue;
      keys[card.id] = card.signing_key;
      grew = true;
    }
  }
  return keys;
}

function signedBy(owner: string, card: KeyholderCard, key: string): Promise<boolean> {
  return verifyMessage(key, "keyholder", identityMessage(owner, card), card.voucher.signature);
}

// ─── For a keyholder ──────────────────────────────────────────────────────────

/** The proof for a keyholder: a seal around nothing, bound to who it is. */
export async function proveMember(vaultKey: VaultKey, owner: string, card: Identity): Promise<Sealed> {
  return sealWithKey(vaultKey.bytes, await bindingOf(vaultKey, owner, card), new Uint8Array(0));
}

/** Whether somebody who has this vault key let this keyholder in, with these public keys. */
export async function isMember(vaultKey: VaultKey, owner: string, keyholder: Keyholder): Promise<boolean> {
  try {
    return (await openWithKey(vaultKey.bytes, await bindingOf(vaultKey, owner, keyholder), keyholder.proof)).length === 0;
  } catch {
    return false;
  }
}

async function bindingOf({ version }: VaultKey, owner: string, card: Identity): Promise<Bytes> {
  return memberBinding(card.id, version, await digestOf(identityMessage(owner, card)));
}

/** Sign a copy of the vault key, for the keyholder it is sealed to. */
export async function signCopy(owner: string, keyholder: string, copy: Pick<SignedVaultKey, "version" | "sealed">, by: Signer): Promise<SignedVaultKey> {
  return { ...copy, by: by.id, signature: await signMessage(by.key, "vault_key", copyMessage(owner, keyholder, copy)) };
}

/** Whether the keyholder with this signing key made this copy of the vault key, for this owner and this keyholder. */
export async function copySignedBy(owner: string, keyholder: string, copy: SignedVaultKey, signingKey: string): Promise<boolean> {
  return verifyMessage(signingKey, "vault_key", copyMessage(owner, keyholder, copy), copy.signature);
}

function copyMessage(owner: string, keyholder: string, { version, sealed }: Pick<SignedVaultKey, "version" | "sealed">): Record<string, unknown> {
  return { owner, keyholder, version, sealed: { enc: sealed.enc, ct: sealed.ct } };
}
