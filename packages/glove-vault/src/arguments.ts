// Checking a call's arguments with the tool's own schema. The schema was
// written for the values, and there are none here: it sees a stand-in text
// where each reference is.

import type { z } from "zod";
import { randomBytes } from "./bytes.js";
import { isPlainObject } from "./canonical.js";
import { mapReferences, writeReference, type Reference } from "./references.js";

export type CheckedArguments = { readonly ok: true; readonly args: unknown } | { readonly ok: false; readonly message: string };

/**
 * The arguments as the schema returns them, with its defaults filled in and
 * the references back in their places. `args` have their references in the
 * object form.
 */
export async function checkArguments(schema: z.ZodType, args: unknown): Promise<CheckedArguments> {
  const references: Reference[] = [];
  // As long as a key usually is, for a schema that asks for that. Small letters and digits, which one that trims a text
  // or makes its letters small leaves alone. Random, so no other text holds it.
  const mark = `ref${Array.from(randomBytes(16), (byte) => byte.toString(16).padStart(2, "0")).join("")}n`;
  const withStandIns = mapReferences(args, (parts) =>
    parts.map((part) => typeof part === "string" ? part : `${mark}${references.push(part) - 1}e`).join(""));
  const checked = await schema.safeParseAsync(withStandIns);
  if (!checked.success) {
    const problems = checked.error.issues.slice(0, 10).map((issue) => `${issue.path.length ? `"${issue.path.join(".")}": ` : ""}${issue.message}`);
    return { ok: false, message: `The arguments don't fit the tool. ${problems.join(" ")}` };
  }
  const back = new Set<number>();
  const put = (value: unknown): unknown => {
    if (typeof value === "string") return putInText(value, mark, references, back);
    if (Array.isArray(value)) return value.map(put);
    return isPlainObject(value) ? Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, put(entry)])) : value;
  };
  const result = put(checked.data);
  // A schema drops arguments it doesn't know. Going on without the secret would make another call than the agent asked for.
  if (back.size < references.length) return { ok: false, message: "A reference is in an argument this tool doesn't have." };
  return { ok: true, args: result };
}

function putInText(text: string, mark: string, references: ReadonlyArray<Reference>, back: Set<number>): unknown {
  if (!text.includes(mark)) return text;
  const parts = text.split(new RegExp(`${mark}(\\d+)e`)).map((part, at) => {
    if (at % 2 === 0) return part;
    back.add(Number(part));
    return writeReference(references[Number(part)]!);
  }).filter((part) => part !== "");
  return parts.length === 1 ? parts[0] : { $vaultText: parts };
}
