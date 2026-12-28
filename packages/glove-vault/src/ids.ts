// Ids for everything the protocol names. Letters and digits only after the
// prefix, so an id can stand in a bound string, a URI and a file name.

import { randomBytes } from "./bytes.js";

const CHARACTERS = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export type IdPrefix = "vlt" | "rel" | "grn" | "key" | "log";

/** A new random id: 20 characters of 5 bits each. */
export function newId(prefix: IdPrefix): string {
  return `${prefix}_${Array.from(randomBytes(20), (byte) => CHARACTERS[byte & 31]).join("")}`;
}

const SHAPES: Readonly<Record<IdPrefix, RegExp>> = {
  vlt: /^vlt_[A-Za-z0-9]{1,64}$/,
  rel: /^rel_[A-Za-z0-9]{1,64}$/,
  grn: /^grn_[A-Za-z0-9]{1,64}$/,
  key: /^key_[A-Za-z0-9_]{1,64}$/,
  log: /^log_[A-Za-z0-9]{1,64}$/,
};

export function isId(prefix: IdPrefix, value: unknown): value is string {
  return typeof value === "string" && SHAPES[prefix].test(value);
}
