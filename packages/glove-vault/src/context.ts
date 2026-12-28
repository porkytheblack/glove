// What a host says about where a call or a save belongs. The vault keeps it and
// gives it back, and doesn't look at it.

import { canonicalJson } from "./canonical.js";
import { VaultError } from "./errors.js";

/** It is kept in the state and goes along with every prompt, so it has to be short. */
const LONGEST = 10_000;

/** A copy of the host's words as they will be kept. */
export function checkContext(context: unknown): unknown {
  let text: string | undefined;
  try {
    text = canonicalJson(context);
  } catch {
    // Something that JSON has no form for would come back changed.
  }
  if (text === undefined || text.length > LONGEST) throw new VaultError("not_set_up", `A context is plain JSON of at most ${LONGEST} characters.`);
  return JSON.parse(text) as unknown;
}

export function sameContext(one: unknown, other: unknown): boolean {
  return canonicalJson(one) === canonicalJson(other);
}
