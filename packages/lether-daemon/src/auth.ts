/**
 * Who may talk to the daemon: a holder of the token, through a Host the
 * daemon answers to, and never a web page from an origin nobody allowed.
 *
 * The token stops other local users and processes. The Host check stops DNS
 * rebinding (a page on evil.example resolving to 127.0.0.1). The Origin check
 * stops a page in the user's browser from driving the daemon even if it got
 * the token some other way: browsers always send Origin on cross-origin
 * fetches and on every POST.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

export function newToken(): string {
  return randomBytes(32).toString("hex");
}

const digest = (value: string): Buffer => createHash("sha256").update(value, "utf8").digest();

/** Compare in constant time: both sides are hashed first, so length does not leak either. */
export function tokenMatches(expected: string, given: string | undefined): boolean {
  if (given === undefined) return false;
  return timingSafeEqual(digest(expected), digest(given));
}

/** The token from `Authorization: Bearer <token>`, or undefined. */
export function bearer(header: string | string[] | undefined): string | undefined {
  if (typeof header !== "string") return undefined;
  const match = /^Bearer[ ]+([^\s]+)\s*$/i.exec(header);
  return match?.[1];
}

export function isLoopbackHost(host: string): boolean {
  const bare = host.replace(/^\[|\]$/g, "");
  if (bare === "localhost") return true;
  if (isIP(bare) === 4) return bare.startsWith("127.");
  if (isIP(bare) === 6) return bare === "::1" || bare === "0:0:0:0:0:0:0:1";
  return false;
}

/** Host header values the daemon answers to. */
export function allowedHostHeaders(host: string, port: number, extra: ReadonlyArray<string> = []): Set<string> {
  const names = new Set<string>(["127.0.0.1", "localhost", "[::1]"]);
  names.add(host.includes(":") && !host.startsWith("[") ? `[${host}]` : host);
  const out = new Set<string>();
  for (const name of names) out.add(`${name}:${port}`.toLowerCase());
  for (const value of extra) out.add(value.toLowerCase());
  return out;
}
