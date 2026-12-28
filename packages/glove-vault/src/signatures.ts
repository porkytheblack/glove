// Signatures over the protocol's messages: ECDSA on P-256 with SHA-256, the
// raw 64-byte form. What is signed is the message's canonical JSON after a
// word that names its kind, so a signature on one kind of message can't be
// shown as a signature on another.

import { concat, copyBytes, fromBase64url, toBase64url, utf8, type Bytes } from "./bytes.js";
import { canonicalJson } from "./canonical.js";

/** What a signature is about. */
export type SignedKind = "release" | "answer" | "grant" | "keyholder" | "vault_key";

const ALGORITHM = { name: "ECDSA", namedCurve: "P-256" } as const;
const SIGN = { name: "ECDSA", hash: "SHA-256" } as const;

export async function generateSigningPair(extractable = false): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(ALGORITHM, extractable, ["sign", "verify"]);
}

/** A signing key's public half, as the protocol writes it. */
export async function signingPublicKey(key: CryptoKey): Promise<string> {
  return toBase64url(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

export async function signingKeyFromPkcs8(pkcs8: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("pkcs8", copyBytes(pkcs8), ALGORITHM, false, ["sign"]);
}

export async function signMessage(key: CryptoKey, kind: SignedKind, message: unknown): Promise<string> {
  return toBase64url(new Uint8Array(await crypto.subtle.sign(SIGN, key, signedBytes(kind, message))));
}

/** False for a wrong signature, and for a key or a signature that can't be read. Never throws. */
export async function verifyMessage(publicKey: string, kind: SignedKind, message: unknown, signature: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", fromBase64url(publicKey), ALGORITHM, false, ["verify"]);
    return await crypto.subtle.verify(SIGN, key, fromBase64url(signature), signedBytes(kind, message));
  } catch {
    return false;
  }
}

function signedBytes(kind: SignedKind, message: unknown): Bytes {
  return concat(utf8(`vault.${kind}.signature.v1:`), utf8(canonicalJson(message)));
}
