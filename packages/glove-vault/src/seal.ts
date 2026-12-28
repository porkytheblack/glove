// The seals an item is stored with. AES-256-GCM with a random nonce, bound to
// a string that says where the sealed value belongs.

import { copyBytes, fromBase64url, randomBytes, toBase64url, wipe, type Bytes } from "./bytes.js";
import { hpkeOpen, hpkeSeal } from "./hpke.js";

/** Bytes sealed with AES-256-GCM: the nonce, and the ciphertext with its 16-byte tag at the end. */
export interface Sealed {
  readonly iv: string;
  readonly ct: string;
}

/** Bytes sealed to a public key with HPKE: the sender's one-time public key, and the ciphertext. */
export interface SealedToKey {
  readonly enc: string;
  readonly ct: string;
}

const NONCE_BYTES = 12;
export const KEY_BYTES = 32;

/** Seal `plaintext` with a 32-byte key. `binding` is authenticated, not stored: opening takes the same one. */
export async function sealWithKey(key: Uint8Array, binding: Uint8Array, plaintext: Uint8Array): Promise<Sealed> {
  const iv = randomBytes(NONCE_BYTES);
  const ct = await crypto.subtle.encrypt(gcm(iv, binding), await aesKey(key, "encrypt"), copyBytes(plaintext));
  return { iv: toBase64url(iv), ct: toBase64url(new Uint8Array(ct)) };
}

/** Open a seal made with the same key and binding. Throws when either is another. */
export async function openWithKey(key: Uint8Array, binding: Uint8Array, sealed: Sealed): Promise<Bytes> {
  const iv = fromBase64url(sealed.iv);
  if (iv.length !== NONCE_BYTES) throw new TypeError("A seal's nonce is 12 bytes long.");
  return new Uint8Array(await crypto.subtle.decrypt(gcm(iv, binding), await aesKey(key, "decrypt"), fromBase64url(sealed.ct)));
}

/** Seal to a public key written in base64url. */
export async function sealToKey(publicKey: string, binding: Uint8Array, plaintext: Uint8Array): Promise<SealedToKey> {
  const { enc, ct } = await hpkeSeal(fromBase64url(publicKey), binding, plaintext);
  return { enc: toBase64url(enc), ct: toBase64url(ct) };
}

/** Open what was sealed to a public key, with its private half. */
export async function openFromKey(
  keys: { readonly privateKey: CryptoKey; readonly publicKey: string },
  binding: Uint8Array,
  sealed: SealedToKey,
): Promise<Bytes> {
  return hpkeOpen(
    { privateKey: keys.privateKey, publicKey: fromBase64url(keys.publicKey) },
    binding,
    { enc: fromBase64url(sealed.enc), ct: fromBase64url(sealed.ct) },
  );
}

/**
 * A 32-byte key worked out from a secret that is itself random: a passkey's
 * PRF value, or the bits of a recovery code. The binding goes in as well, so
 * each use of the same secret gets a key of its own.
 */
export async function deriveKey(secret: Uint8Array, binding: Uint8Array): Promise<Bytes> {
  if (secret.length < 16) throw new TypeError("This secret is too short to make a key from.");
  const material = await crypto.subtle.importKey("raw", copyBytes(secret), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: copyBytes(binding) },
    material,
    KEY_BYTES * 8,
  );
  return new Uint8Array(bits);
}

/** Seal with a key worked out from `secret` for this binding alone. */
export async function sealWithSecret(secret: Uint8Array, binding: Uint8Array, plaintext: Uint8Array): Promise<Sealed> {
  const key = await deriveKey(secret, binding);
  try {
    return await sealWithKey(key, binding, plaintext);
  } finally {
    wipe(key);
  }
}

export async function openWithSecret(secret: Uint8Array, binding: Uint8Array, sealed: Sealed): Promise<Bytes> {
  const key = await deriveKey(secret, binding);
  try {
    return await openWithKey(key, binding, sealed);
  } finally {
    wipe(key);
  }
}

async function aesKey(key: Uint8Array, use: "encrypt" | "decrypt"): Promise<CryptoKey> {
  if (key.length !== KEY_BYTES) throw new TypeError("An AES-256 key is 32 bytes long.");
  return crypto.subtle.importKey("raw", copyBytes(key), "AES-GCM", false, [use]);
}

function gcm(iv: Bytes, binding: Uint8Array): AesGcmParams {
  return { name: "AES-GCM", iv, additionalData: copyBytes(binding), tagLength: 128 };
}
