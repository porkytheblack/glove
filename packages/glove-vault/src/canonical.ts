// Canonical JSON (RFC 8785): the one text two implementations both write for
// the same object, so that a digest or a signature made by one can be checked
// by the other.

/**
 * The canonical JSON of a plain JSON value. Throws on anything JSON has no
 * form for, instead of leaving it out as `JSON.stringify` does: a digest must
 * never cover less than what was given.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") {
    if (!isWellFormed(value)) throw new TypeError("Canonical JSON has no form for half a character.");
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Canonical JSON has no form for this number.");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${Array.from(value, canonicalJson).join(",")}]`;
  if (isPlainObject(value)) {
    // The default sort compares UTF-16 code units, which is the order the RFC asks for.
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${canonicalJson(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new TypeError("Canonical JSON takes plain JSON values only.");
}

/** An object as `JSON.parse` makes one, or one written as a literal. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype || Object.getPrototypeOf(prototype) === null;
}

/** False when a character outside the basic plane was cut in half. */
function isWellFormed(text: string): boolean {
  return !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text);
}
