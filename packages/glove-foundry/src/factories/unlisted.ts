// Variables that a factory's code reads and that the factory isn't given.
// Nothing else tells: `process.env.API_KEY` is just undefined there. This reads
// the code as text, so it finds what is written out and no more.

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { everybodyHas } from "./process-env.js";

export interface UnlistedVariable {
  readonly name: string;
  readonly filePath: string;
  readonly line: number;
}

const READS = [/\bprocess\.env\??\.([A-Za-z_]\w*)(?!\w|\s*=(?!=))/g, /\bprocess\.env\??\.?\[\s*["'`](\w+)["'`]\s*\](?!\s*=(?!=))/g];
const TAKEN_APART = /\{([^{}]*)\}\s*=\s*process\.env\b(?!\??\.|\[)/g;
const IMPORTS = /\b(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

/** The comments as spaces, so that every line stays where it is. A `//` within a text, as in an address, is none. */
const withoutComments = (code: string): string => code.replace(/\/\*[\s\S]*?\*\/|(?<=^|[\s;,{})])\/\/.*/gm, (comment) => comment.replace(/[^\n]/g, " "));

function* readIn(code: string): Generator<{ readonly name: string; readonly index: number }> {
  for (const pattern of READS) for (const { 1: name, index } of code.matchAll(pattern)) yield { name: name!, index };
  for (const { 1: within, index } of code.matchAll(TAKEN_APART)) {
    for (const one of within!.split(",")) {
      const name = /^\s*([A-Za-z_]\w*)/.exec(one)?.[1];
      if (name) yield { name, index };
    }
  }
}

/** The file that an import leads to. The code can be TypeScript that names what it would be built to. */
function fileAt(path: string): string | undefined {
  const written = path.replace(/\.([cm]?)jsx?$/, "");
  const [, kind = ""] = /\.([cm]?)jsx?$/.exec(path) ?? [];
  return [path, ...[`.${kind}ts`, ".tsx"].map((end) => written + end), ...["ts", "tsx", "js", "mts", "mjs"].flatMap((end) => [`${path}.${end}`, `${path}/index.${end}`])]
    .find((one) => existsSync(one) && statSync(one).isFile());
}

/** What the files read, and those of the project that they import, but for the code of its registries. */
export function unlistedVariables({ code, given, registries }: { readonly code: ReadonlyArray<string>; readonly given: ReadonlyArray<string>; readonly registries: ReadonlyArray<string> }): ReadonlyArray<UnlistedVariable> {
  const found = new Map<string, UnlistedVariable>();
  const files = new Set(code);
  for (const filePath of files) {
    const text = withoutComments(readFileSync(filePath, "utf8"));
    for (const { name, index } of [...readIn(text)].sort((one, other) => one.index - other.index)) {
      if (given.includes(name) || everybodyHas(name) || found.has(name)) continue;
      found.set(name, { name, filePath, line: text.slice(0, index).split("\n").length });
    }
    for (const [, from] of text.matchAll(IMPORTS)) {
      const next = fileAt(resolve(dirname(filePath), from!));
      if (next && /\.[cm]?[jt]sx?$/.test(next) && !next.split(sep).includes("node_modules") && !registries.some((folder) => next.startsWith(folder + sep))) files.add(next);
    }
  }
  return [...found.values()];
}
