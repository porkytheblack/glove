// Two codes that people handle: the recovery code they write down, and the
// short one they compare on two screens when a device joins.

import { concat, randomBytes, sha256, utf8, wipe, type Bytes } from "./bytes.js";
import { canonicalJson } from "./canonical.js";
import { VaultError } from "./errors.js";
import type { KeyholderCard } from "./protocol.js";

/** What others have to know of a keyholder, and what they vouch for. */
export type PairedKeys = Pick<KeyholderCard, "id" | "public_key" | "signing_key">;

/** Digits and capitals without I, L, O and U, which are easy to misread or misspell. */
const LETTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_BYTES = 20;
const CODE_LETTERS = 32;
const CHECK_LETTERS = 4;

/**
 * A new recovery code: 160 random bits as 32 letters and digits, and four more
 * that catch a slip in copying. Written in nine groups of four. Make it on the
 * person's own device and show it there, once: it opens the vault.
 */
export async function newRecoveryCode(): Promise<string> {
  const bits = randomBytes(CODE_BYTES);
  try {
    return grouped(toLetters(bits) + await checkOf(bits));
  } finally {
    wipe(bits);
  }
}

/** The 160 bits of a code as somebody typed it. Throws `wrong_code` when it was not copied right. */
export async function readRecoveryCode(typed: string): Promise<Bytes> {
  const text = typed.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (text.length !== CODE_LETTERS + CHECK_LETTERS) {
    throw new VaultError("wrong_code", `A recovery code has ${CODE_LETTERS + CHECK_LETTERS} letters and digits.`);
  }
  if ([...text].some((letter) => !LETTERS.includes(letter))) throw new VaultError("wrong_code", "A recovery code has only digits and letters, and no U.");
  const bits = fromLetters(text.slice(0, CODE_LETTERS));
  if (await checkOf(bits) !== text.slice(CODE_LETTERS)) {
    wipe(bits);
    throw new VaultError("wrong_code", "That code isn't copied right. Check it letter by letter.");
  }
  return bits;
}

/**
 * The code both screens show while a device is being added, made from the
 * public halves of both devices' keys. When it is the same on both, nobody
 * swapped a key on the way.
 *
 * It covers the key a device's signatures are checked with too, and not only
 * the one that is sealed to. With that one swapped, somebody else could
 * answer for the new device and make grants.
 *
 * Somebody in the middle would have to find keys of their own that give the
 * same code while the person waits. Sixty bits and a slow hash put that out of
 * reach; a shorter code or a plain hash would not.
 */
export async function pairingCode(one: PairedKeys, other: PairedKeys): Promise<string> {
  const both = [one, other].map(({ id, public_key, signing_key }) => {
    if (![id, signing_key].every((part) => typeof part === "string" && part) || public_key === undefined) {
      throw new VaultError("bad_keyholder", "The code needs the whole card of both devices: id, public_key and signing_key.");
    }
    return canonicalJson({ id, public_key, signing_key });
  });
  // Sorted, so that neither screen has to know which device came first.
  const material = await crypto.subtle.importKey("raw", utf8(both.sort().join("\n")), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: utf8("vault.pairing.v1"), iterations: 300_000 },
    material,
    64,
  );
  return grouped(toLetters(new Uint8Array(bits)).slice(0, 12));
}

async function checkOf(bits: Uint8Array): Promise<string> {
  const digest = await sha256(concat(utf8("vault.recovery.check.v1"), bits));
  return toLetters(digest).slice(0, CHECK_LETTERS);
}

function grouped(letters: string): string {
  return letters.match(/.{4}/g)!.join("-");
}

function toLetters(bytes: Uint8Array): string {
  let text = "";
  let bits = 0;
  let held = 0;
  for (const byte of bytes) {
    held = ((held << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      text += LETTERS[(held >> bits) & 31]!;
    }
  }
  return text;
}

function fromLetters(text: string): Bytes {
  const bytes = new Uint8Array(CODE_BYTES);
  let bits = 0;
  let held = 0;
  let at = 0;
  for (const letter of text) {
    held = ((held << 5) | LETTERS.indexOf(letter)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[at++] = (held >> bits) & 0xff;
    }
  }
  return bytes;
}
