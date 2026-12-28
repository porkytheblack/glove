// Test keys from the raw numbers that vectors and fixtures give them as.

import { fromBase64url, toBase64url, type Bytes } from "../../src/bytes.js";

export function hex(text: string): Bytes {
  return new Uint8Array(text.match(/../g)!.map((pair) => Number.parseInt(pair, 16)));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A P-256 key pair from its private number and its uncompressed public point, both in base64url. */
export async function keyPairFrom(privateNumber: string, publicPoint: string): Promise<CryptoKeyPair> {
  const point = fromBase64url(publicPoint);
  const jwk = {
    kty: "EC", crv: "P-256", d: privateNumber,
    x: toBase64url(point.subarray(1, 33)), y: toBase64url(point.subarray(33)),
  };
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const privateKey = await crypto.subtle.importKey("jwk", jwk, curve, true, ["deriveBits"]);
  const publicKey = await crypto.subtle.importKey("raw", point, curve, true, []);
  return { privateKey, publicKey };
}
