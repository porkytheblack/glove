// Destinations: where a released value really goes. The executor works one
// out from the call it is about to make, and it is part of what the value is
// sealed to.

import { fromBase64url, toBase64url, utf8 } from "./bytes.js";
import { digestOf } from "./bound.js";
import { VaultError } from "./errors.js";
import { valueAt } from "./marks.js";
import type { ReleaseDestination, VaultBinds, VaultMark } from "./protocol.js";
import { originOf, siteMatches, type SiteRules } from "./sites.js";

/** The word in a mark for "the tool itself is the destination". */
export const TOOL_ITSELF = "tool";

const MOST_TO_SIGN = 64 * 1024;

/**
 * Where a value in a place with this mark would go. `args` are the arguments
 * the call will really run with, so this is what happens and not what the
 * agent says about it.
 */
export function observeDestination(call: { readonly tool: string; readonly server?: string; readonly args: unknown }, mark: VaultMark): ReleaseDestination {
  if (mark.destination === TOOL_ITSELF) {
    return { kind: "tool", tool: call.tool, ...(call.server ? { server: call.server } : {}) };
  }
  const value = valueAt(call.args, mark.destination);
  if (typeof value !== "string") throw new VaultError("malformed", `"${mark.destination}" must be a text: it says where the secret goes.`);
  if (mark.kinds.includes("key")) {
    const data = utf8(value);
    if (data.length > MOST_TO_SIGN) throw new VaultError("malformed", "That is too long to sign. Sign a digest of it.");
    return { kind: "sign", tool: call.tool, data: toBase64url(data) };
  }
  const origin = originOf(value);
  if (!origin) throw new VaultError("malformed", `"${mark.destination}" must be a full web address, such as https://api.example.com/v1.`);
  return { kind: "http", origin };
}

/** Whether an item saved for `binds` may go to this destination. */
export function destinationAllowed(binds: VaultBinds, destination: ReleaseDestination, rules: Pick<SiteRules, "testing"> = {}): boolean {
  const onSite = (origin: string) => binds.origins.some((saved) => siteMatches(saved, origin, rules));
  switch (destination.kind) {
    // A tool that sends a value to an address the agent chose is not a place of its own: the address has to be saved.
    case "http": return onSite(destination.origin);
    case "tool":
    case "sign": return binds.tools.includes(destination.tool);
    case "browser": return onSite(destination.page_origin) && onSite(destination.frame_origin);
  }
}

/**
 * The short name a grant and the log use for a destination. For a site it is
 * the origin. For data to sign it is a digest, so a grant covers signing that
 * exact data again and nothing else.
 */
export async function destinationName(destination: ReleaseDestination): Promise<string> {
  switch (destination.kind) {
    case "http": return destination.origin;
    case "tool": return destination.server ? `tool:${destination.tool}@${destination.server}` : `tool:${destination.tool}`;
    case "sign": return `sign:${destination.tool}:${await digestOf(destination)}`;
    case "browser": return destination.page_origin === destination.frame_origin
      ? destination.page_origin
      : `${destination.frame_origin} inside ${destination.page_origin}`;
  }
}

/** A destination in words, for a prompt. */
export function describeDestination(destination: ReleaseDestination): string {
  switch (destination.kind) {
    case "http": return destination.origin;
    case "tool": return destination.server ? `${destination.tool} on ${destination.server}` : destination.tool;
    case "sign": return `a signature, through ${destination.tool}`;
    case "browser": return destination.page_origin === destination.frame_origin
      ? destination.page_origin
      : `${destination.frame_origin}, inside ${destination.page_origin}`;
  }
}

/** The bytes a `sign` destination asks to have signed. */
export function dataToSign(destination: ReleaseDestination): Uint8Array {
  if (destination.kind !== "sign") throw new VaultError("wrong_field", "A key only signs, and nothing here is to be signed.");
  return fromBase64url(destination.data);
}
