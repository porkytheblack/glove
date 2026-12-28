// HPKE (RFC 9180) on WebCrypto, in the one shape the protocol uses: base mode,
// a single message, DHKEM(P-256, HKDF-SHA256) and HKDF-SHA256. The cipher is a
// parameter only so that the RFC's own test vector, which uses AES-128-GCM,
// can check everything around it. The protocol always uses AES-256-GCM.

import { concat, copyBytes, utf8, wipe, type Bytes } from "./bytes.js";

export type HpkeCipher = "AES-256-GCM" | "AES-128-GCM";

const CIPHERS: Readonly<Record<HpkeCipher, { readonly id: number; readonly keyBytes: number }>> = {
  "AES-128-GCM": { id: 0x0001, keyBytes: 16 },
  "AES-256-GCM": { id: 0x0002, keyBytes: 32 },
};
const KEM_ID = 0x0010;
const KDF_ID = 0x0001;
const HASH_BYTES = 32;
const NONCE_BYTES = 12;
const POINT_BYTES = 65;
const NOTHING = new Uint8Array(0);
const CURVE = { name: "ECDH", namedCurve: "P-256" } as const;

/** A sealed message: the sender's one-time public key and the ciphertext with its tag. */
export interface HpkeMessage {
  readonly enc: Bytes;
  readonly ct: Bytes;
}

export interface HpkeOptions {
  readonly cipher?: HpkeCipher;
  readonly aad?: Uint8Array;
}

/** A P-256 key pair to receive sealed messages with. Not extractable unless asked for. */
export async function generateKeyPair(extractable = false): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(CURVE, extractable, ["deriveBits"]);
}

/** A public key as the uncompressed point RFC 9180 puts on the wire. */
export async function publicKeyBytes(key: CryptoKey): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey("raw", key));
}

/** Seal to a public key. `info` is what the message is bound to: only whoever names the same bytes can open it. */
export async function hpkeSeal(
  recipient: Uint8Array,
  info: Uint8Array,
  plaintext: Uint8Array,
  options: HpkeOptions & { /** For tests with fixed vectors. */ readonly ephemeral?: CryptoKeyPair } = {},
): Promise<HpkeMessage> {
  const publicKey = await importPoint(recipient);
  const ephemeral = options.ephemeral ?? await generateKeyPair();
  const enc = await publicKeyBytes(ephemeral.publicKey);
  const shared = await diffieHellman(ephemeral.privateKey, publicKey);
  const { key, nonce } = await messageKey(shared, concat(enc, recipient), info, options.cipher);
  const ct = await crypto.subtle.encrypt(aes(nonce, options.aad), key, copyBytes(plaintext));
  return { enc, ct: new Uint8Array(ct) };
}

/** Open a message sealed to `keys`. Throws when anything about it is not as it was sealed. */
export async function hpkeOpen(
  keys: { readonly privateKey: CryptoKey; readonly publicKey: Uint8Array },
  info: Uint8Array,
  message: HpkeMessage,
  options: HpkeOptions = {},
): Promise<Bytes> {
  const shared = await diffieHellman(keys.privateKey, await importPoint(message.enc));
  const { key, nonce } = await messageKey(shared, concat(message.enc, keys.publicKey), info, options.cipher);
  return new Uint8Array(await crypto.subtle.decrypt(aes(nonce, options.aad), key, copyBytes(message.ct)));
}

/** WebCrypto checks that the point is on the curve; the length check keeps out the shorter form, which would change the bound context. */
async function importPoint(point: Uint8Array): Promise<CryptoKey> {
  if (point.length !== POINT_BYTES) throw new TypeError("A P-256 public key is 65 bytes long.");
  return crypto.subtle.importKey("raw", copyBytes(point), CURVE, true, []);
}

async function diffieHellman(privateKey: CryptoKey, publicKey: CryptoKey): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256));
}

/** The key and nonce for the one message, from the shared secret (RFC 9180, sections 4.1 and 5.1). */
async function messageKey(
  dh: Bytes,
  kemContext: Bytes,
  info: Uint8Array,
  cipherName: HpkeCipher = "AES-256-GCM",
): Promise<{ key: CryptoKey; nonce: Bytes }> {
  const cipher = CIPHERS[cipherName];
  const kem = concat(utf8("KEM"), twoBytes(KEM_ID));
  const suite = concat(utf8("HPKE"), twoBytes(KEM_ID), twoBytes(KDF_ID), twoBytes(cipher.id));

  const kemSecret = await labeledExtract(kem, NOTHING, "eae_prk", dh);
  const shared = await labeledExpand(kem, kemSecret, "shared_secret", kemContext, HASH_BYTES);
  // Base mode is mode 0, with no pre-shared key.
  const context = concat(
    new Uint8Array([0]),
    await labeledExtract(suite, NOTHING, "psk_id_hash", NOTHING),
    await labeledExtract(suite, NOTHING, "info_hash", info),
  );
  const secret = await labeledExtract(suite, shared, "secret", NOTHING);
  const keyBytes = await labeledExpand(suite, secret, "key", context, cipher.keyBytes);
  const nonce = await labeledExpand(suite, secret, "base_nonce", context, NONCE_BYTES);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  wipe(dh, kemSecret, shared, secret, keyBytes);
  return { key, nonce };
}

async function labeledExtract(suite: Bytes, salt: Uint8Array, label: string, material: Uint8Array): Promise<Bytes> {
  // An absent salt means a block of zeros, which WebCrypto wants written out: it refuses an empty HMAC key.
  return hmac(salt.length ? salt : new Uint8Array(HASH_BYTES), concat(utf8("HPKE-v1"), suite, utf8(label), material));
}

async function labeledExpand(suite: Bytes, key: Bytes, label: string, info: Uint8Array, length: number): Promise<Bytes> {
  const labeled = concat(twoBytes(length), utf8("HPKE-v1"), suite, utf8(label), info);
  // Nothing here asks for more than one block of output, so the first is enough.
  const block = await hmac(key, concat(labeled, new Uint8Array([1])));
  const result = block.slice(0, length);
  wipe(block);
  return result;
}

async function hmac(key: Uint8Array, message: Bytes): Promise<Bytes> {
  const imported = await crypto.subtle.importKey("raw", copyBytes(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", imported, message));
}

function aes(nonce: Bytes, aad: Uint8Array | undefined): AesGcmParams {
  return { name: "AES-GCM", iv: nonce, additionalData: copyBytes(aad ?? NOTHING), tagLength: 128 };
}

function twoBytes(value: number): Bytes {
  return new Uint8Array([value >> 8, value & 0xff]);
}
