// Reading a description field by field. A field knows what it holds, so it
// asks the source for that: this is where `4.50` becomes text or a number.
//
// A value a field can't use is left out and reported, never guessed at. Whether
// the description still works without it is decided later, on the whole of it.

import type { Data, TerminalProblem } from "./document";
import { plainObject, type SourceNode } from "./source/index";

/** Collects what was left out while reading. */
export interface FieldReport {
  readonly leftOut: TerminalProblem[];
}

/** Reads one field. `undefined` when it can't be used, which has then been reported. */
export type Field = (node: SourceNode, at: string, report: FieldReport) => Data;

function leaveOut(report: FieldReport, node: SourceNode, at: string, problem: string): undefined {
  report.leftOut.push({ at, problem, ...(node.line === undefined ? {} : { line: node.line }) });
  return undefined;
}

/** The characters as they were written. The line break a block of text ends with isn't part of it. */
export const text: Field = (node, at, report) =>
  node.text()?.replace(/\n+$/, "") ?? leaveOut(report, node, at, "This holds text.");

export const number: Field = (node, at, report) => {
  const written = node.text()?.trim();
  const value = written ? Number(written.replaceAll("_", "")) : NaN;
  return Number.isFinite(value) ? value : leaveOut(report, node, at, "This holds a number.");
};

export const flag: Field = (node, at, report) => {
  const written = node.text()?.trim().toLowerCase();
  if (written === "true") return true;
  if (written === "false") return false;
  return leaveOut(report, node, at, "This holds true or false.");
};

/** One of a few words. Any other is left out. */
export const oneOf = (...words: string[]): Field => (node, at, report) => {
  const written = node.text()?.trim();
  if (written !== undefined && words.includes(written)) return written;
  return leaveOut(report, node, at, `This takes ${words.slice(0, -1).join(", ")} or ${words.at(-1)}${written === undefined ? "" : `, not ${JSON.stringify(written)}`}.`);
};

/** Any data, with the types its format gives it. */
export const data: Field = (node) => node.data();

/** Text as it was written when it is one value, and any data otherwise. */
export const textOrData: Field = (node) => node.entries()?.length || node.fields()?.size ? node.data() : node.text() ?? node.data();

export const list = (entry: Field): Field => (node, at, report) => {
  const entries = node.entries();
  if (!entries) return leaveOut(report, node, at, "This holds a list.");
  return entries.map((item, index) => entry(item, `${at}[${index}]`, report)).filter((value) => value !== undefined);
};

/** A list, or one entry written without it. */
export const listOrOne = (entry: Field): Field => (node, at, report) =>
  node.entries() ? list(entry)(node, at, report) : [entry(node, at, report)].filter((value) => value !== undefined);

/** Fields with names of the author's own. */
export const named = (entry: Field): Field => (node, at, report) => {
  const fields = node.fields();
  if (!fields) return leaveOut(report, node, at, "This holds fields with names.");
  return plainObject([...fields].flatMap(([name, value]) => {
    const read = value.nothing ? null : entry(value, `${at}.${name}`, report);
    return read === undefined ? [] : [[name, read] as const];
  }));
};

export type Shape = Readonly<Record<string, Field>>;

/** Fields the shape knows. `null` stays, because in a change it takes a field away. Any other field is left out. */
export const shape = (fields: Shape | (() => Shape), what: string): Field => (node, at, report) => {
  const known = typeof fields === "function" ? fields() : fields;
  const given = node.fields();
  if (!given) return leaveOut(report, node, at, `This holds the fields of ${what}.`);
  const read: Array<readonly [string, Data]> = [];
  for (const [name, value] of given) {
    const place = at ? `${at}.${name}` : name;
    const field = Object.hasOwn(known, name) ? known[name] : undefined;
    if (!field) leaveOut(report, value, place, `${JSON.stringify(name)} is no field of ${what}.`);
    else if (value.nothing) read.push([name, null]);
    else {
      const result = field(value, place, report);
      if (result !== undefined) read.push([name, result]);
    }
  }
  return plainObject(read);
};
