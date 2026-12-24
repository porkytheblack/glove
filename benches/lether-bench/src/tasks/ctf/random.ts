/**
 * A seeded random source for the capture-the-flag fixture. Everything the
 * generator draws comes from here, so one seed gives one fixture, byte for
 * byte, on every machine.
 */
import { createHash } from "node:crypto";

/** The alphabet of every shard and of the ledger's words: lowercase base32. */
export const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

export interface Random {
  /** A uint32. */
  u32(): number;
  /** An integer in [0, n). */
  int(n: number): number;
  /** An integer in [min, max]. */
  between(min: number, max: number): number;
  pick<T>(items: ReadonlyArray<T>): T;
  /** `length` characters drawn from `alphabet`. */
  text(length: number, alphabet?: string): string;
  hex(bytes: number): string;
  /** An odd uint32 as eight hex digits: a multiplier that loses no bits. */
  oddHex(): string;
  shuffle<T>(items: T[]): T[];
}

/** sfc32 seeded from the SHA-256 of the seed: small, fast and good enough for a fixture. */
export function seeded(seed: string): Random {
  const digest = createHash("sha256").update(`lether-bench/ctf-vault:${seed}`).digest();
  let a = digest.readUInt32LE(0), b = digest.readUInt32LE(4), c = digest.readUInt32LE(8), d = digest.readUInt32LE(12);
  const u32 = (): number => {
    const t = (((a + b) >>> 0) + d) >>> 0;
    d = (d + 1) >>> 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) >>> 0;
    c = ((c << 21) | (c >>> 11)) >>> 0;
    c = (c + t) >>> 0;
    return t >>> 0;
  };
  for (let i = 0; i < 16; i++) u32();
  const int = (n: number): number => Math.floor((u32() / 0x1_0000_0000) * n);
  const random: Random = {
    u32,
    int,
    between: (min, max) => min + int(max - min + 1),
    pick: (items) => items[int(items.length)]!,
    text: (length, alphabet = ALPHABET) => Array.from({ length }, () => alphabet[int(alphabet.length)]!).join(""),
    hex: (bytes) => Array.from({ length: bytes }, () => int(256).toString(16).padStart(2, "0")).join(""),
    oddHex: () => ((u32() | 1) >>> 0).toString(16).padStart(8, "0"),
    shuffle: (items) => {
      for (let i = items.length - 1; i > 0; i--) {
        const j = int(i + 1);
        [items[i], items[j]] = [items[j]!, items[i]!];
      }
      return items;
    },
  };
  return random;
}
