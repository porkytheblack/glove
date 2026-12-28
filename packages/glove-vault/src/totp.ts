// The six digits an authenticator app shows (RFC 6238). The keyholder works
// them out when they are needed, so that only the current code is ever sealed
// for the executor and the seed stays with the item.

import { copyBytes, fromUtf8, utf8, wipe, type Bytes } from "./bytes.js";
import { VaultError } from "./errors.js";

export type TotpHash = "SHA-1" | "SHA-256" | "SHA-512";

export interface TotpSeed {
  readonly secret: Bytes;
  readonly hash: TotpHash;
  readonly digits: number;
  /** Seconds that one code is good for. */
  readonly period: number;
}

const HASHES: Readonly<Record<string, TotpHash>> = { SHA1: "SHA-1", SHA256: "SHA-256", SHA512: "SHA-512" };
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * Read a seed the way sites give it out: an `otpauth://totp/…` address from a
 * QR code, or the letters and digits shown beside it. Throws `bad_item`.
 */
export function readTotpSeed(typed: Uint8Array): TotpSeed {
  const text = fromUtf8(typed).trim();
  if (!/^otpauth:/i.test(text)) return { secret: fromBase32(text), hash: "SHA-1", digits: 6, period: 30 };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw badSeed();
  }
  // Browsers disagree on whether `totp` is the host or part of the path of this scheme.
  if (!/^\/*totp(?:\/|$)/i.test(`${url.host}${url.pathname}`)) throw badSeed();
  const hash = HASHES[(url.searchParams.get("algorithm") ?? "SHA1").toUpperCase().replace("-", "")];
  const digits = Number(url.searchParams.get("digits") ?? 6);
  const period = Number(url.searchParams.get("period") ?? 30);
  if (!hash || !Number.isInteger(digits) || digits < 6 || digits > 8 || !Number.isInteger(period) || period < 5 || period > 300) throw badSeed();
  return { secret: fromBase32(url.searchParams.get("secret") ?? ""), hash, digits, period };
}

/** The code for a moment, as the digits to type. */
export async function totpCode(seed: TotpSeed, at: Date = new Date()): Promise<Bytes> {
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(Math.floor(at.getTime() / 1000 / seed.period)));
  const key = await crypto.subtle.importKey("raw", copyBytes(seed.secret), { name: "HMAC", hash: seed.hash }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, counter));
  const offset = mac[mac.length - 1]! & 15;
  const number = new DataView(mac.buffer).getUint32(offset) & 0x7fffffff;
  wipe(mac);
  return utf8(String(number % 10 ** seed.digits).padStart(seed.digits, "0"));
}

function fromBase32(text: string): Bytes {
  const letters = text.replace(/[\s-]/g, "").replace(/=+$/, "").toUpperCase();
  // The shortest seeds in use are ten bytes. Anything under that is a slip of the hand, not a seed.
  if (letters.length < 16 || /[^A-Z2-7]/.test(letters)) throw badSeed();
  const bytes = new Uint8Array(Math.floor((letters.length * 5) / 8));
  let bits = 0;
  let held = 0;
  let at = 0;
  for (const letter of letters) {
    held = ((held << 5) | BASE32.indexOf(letter)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[at++] = (held >> bits) & 0xff;
    }
  }
  return bytes;
}

function badSeed(): VaultError {
  return new VaultError("bad_item", "That is not the setup key of a one-time code. Copy the otpauth address, or the letters shown next to the QR code.");
}
