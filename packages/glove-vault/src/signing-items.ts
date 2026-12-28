// Items of the kind `key`. The key signs where it is kept and only the
// finished signature is released.

import { copyBytes, fromBase64url, toBase64url, wipe, type Bytes } from "./bytes.js";
import { VaultError } from "./errors.js";

export type SigningAlgorithm = "ES256" | "Ed25519";

const IMPORT = {
  ES256: { name: "ECDSA", namedCurve: "P-256" },
  Ed25519: { name: "Ed25519" },
} as const;
const SIGN = {
  ES256: { name: "ECDSA", hash: "SHA-256" },
  Ed25519: { name: "Ed25519" },
} as const;

/** A new key pair for a `key` item, made on this device: the private half as PKCS #8, to seal, and the public half as the item's label. */
export async function newSigningKey(algorithm: SigningAlgorithm = "Ed25519"): Promise<{ readonly privateKey: Bytes; readonly publicKey: string }> {
  const pair = await crypto.subtle.generateKey(IMPORT[algorithm], true, ["sign", "verify"]) as CryptoKeyPair;
  return {
    privateKey: new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey)),
    publicKey: toBase64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))),
  };
}

/** The public half of a private key somebody brought, and a check that it is one this package can use. */
export async function publicKeyOf(privateKey: Uint8Array): Promise<string> {
  const { key } = await importPrivateKey(privateKey, true);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  const x = fromBase64url(jwk.x ?? "");
  delete jwk.d;
  if (!jwk.y) return toBase64url(x);
  const point = new Uint8Array(65);
  point[0] = 4;
  point.set(x, 1);
  point.set(fromBase64url(jwk.y), 33);
  return toBase64url(point);
}

export async function signWith(privateKey: Uint8Array, data: Uint8Array): Promise<Bytes> {
  const { key, algorithm } = await importPrivateKey(privateKey, false);
  return new Uint8Array(await crypto.subtle.sign(SIGN[algorithm], key, copyBytes(data)));
}

/** Which algorithm a `key` item signs with, from its public key: a P-256 point is 65 bytes and an Ed25519 key is 32. */
export function algorithmOf(publicKey: string): SigningAlgorithm {
  return fromBase64url(publicKey).length === 32 ? "Ed25519" : "ES256";
}

async function importPrivateKey(pkcs8: Uint8Array, extractable: boolean): Promise<{ key: CryptoKey; algorithm: SigningAlgorithm }> {
  const bytes = copyBytes(pkcs8);
  try {
    // The key says itself what it is for, and an import as the wrong kind fails.
    for (const algorithm of ["Ed25519", "ES256"] as const) {
      try {
        return { key: await crypto.subtle.importKey("pkcs8", bytes, IMPORT[algorithm], extractable, ["sign"]), algorithm };
      } catch {
        // Not this kind.
      }
    }
  } finally {
    wipe(bytes);
  }
  throw new VaultError("bad_item", "This isn't a private key that can be used here. It must be an Ed25519 or a P-256 key in PKCS #8 form.");
}
