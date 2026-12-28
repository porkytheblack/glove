// The strings each seal is bound to. A seal opens only for whoever names the
// same place it was made for, so a sealed value can't be moved to another
// item, field, release or destination. Two implementations must write these
// strings the same way.

import { sha256, toBase64url, utf8, type Bytes } from "./bytes.js";
import { canonicalJson } from "./canonical.js";

function bound(name: string, ...parts: ReadonlyArray<string | number>): Bytes {
  for (const part of parts) {
    if (typeof part === "number" ? !Number.isSafeInteger(part) || part < 1 : typeof part !== "string" || part === "") {
      throw new TypeError(`A part of a "${name}" string is missing.`);
    }
    // Escaping would let two implementations disagree on what a part was. Refusing cannot.
    if (String(part).includes(":")) throw new TypeError(`No part of a "${name}" string may contain a colon.`);
  }
  return utf8([name, ...parts].join(":"));
}

/** For a field, sealed with its item's key. */
export function fieldBinding(item: string, version: number, field: string): Bytes {
  return bound("vault.field.v1", item, version, field);
}

/** For an item's key, sealed with the vault key. */
export function itemKeyBinding(item: string, vaultKeyVersion: number): Bytes {
  return bound("vault.item.v1", item, vaultKeyVersion);
}

/** For the vault key, sealed to a keyholder's public key. */
export function vaultKeyBinding(keyholder: string, vaultKeyVersion: number): Bytes {
  return bound("vault.key.v1", keyholder, vaultKeyVersion);
}

/** For the vault key, sealed with a key made from a passkey's PRF value. */
export function passkeyBinding(vaultKeyVersion: number): Bytes {
  return bound("vault.prf.v1", vaultKeyVersion);
}

/** For the vault key, sealed with a key made from the recovery code. */
export function recoveryBinding(vaultKeyVersion: number): Bytes {
  return bound("vault.recovery.v1", vaultKeyVersion);
}

/** For a released value, sealed to the executor's one-time key. */
export function releaseBinding(release: string, item: string, field: string, destinationDigest: string): Bytes {
  return bound("vault.release.v1", release, item, field, destinationDigest);
}

/**
 * For a new value on its way to a key service (an addition to the protocol).
 * The digest covers the labels the person saw while typing, so nobody on the
 * way can change where the item may be used.
 */
export function saveBinding(item: string, field: string, labelsDigest: string): Bytes {
  return bound("vault.save.v1", item, field, labelsDigest);
}

/**
 * For the signing key of a passkey or a recovery code (an addition to the
 * protocol), sealed with the same key that opens the vault key for them.
 */
export function signerBinding(keyholder: string, vaultKeyVersion: number): Bytes {
  return bound("vault.signer.v1", keyholder, vaultKeyVersion);
}

/**
 * For the proof that somebody who can open the vault let a keyholder in (an
 * addition to the protocol), made with the vault key. The digest covers who
 * the keyholder is and its public keys.
 */
export function memberBinding(keyholder: string, vaultKeyVersion: number, cardDigest: string): Bytes {
  return bound("vault.member.v1", keyholder, vaultKeyVersion, cardDigest);
}

/** SHA-256 of an object's canonical JSON, in base64url: how a destination is named inside a bound string. */
export async function digestOf(value: unknown): Promise<string> {
  return toBase64url(await sha256(utf8(canonicalJson(value))));
}
