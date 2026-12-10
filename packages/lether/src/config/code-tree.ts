/**
 * The code a project's hook modules and tools can run: every file under
 * `.lether/hooks` or `.lether/tools`, hashed, and the relative imports that
 * would leave that folder.
 *
 * A trusted module is only as trusted as what it imports. Files inside the
 * folder are covered by hashing the whole tree. A static relative import
 * (or an absolute path or `file:` URL) that resolves outside the folder, or
 * into a `node_modules` inside it, would run code the fingerprint does not
 * cover, so the importing entry is refused instead of loaded. Following
 * such imports into the rest of the repository would make every edit to the
 * repository's own source a trust change.
 *
 * Only files Node can import are hashed (see LOADABLE); an import that
 * resolves to any other file in the folder is refused too.
 *
 * Out of scope, by design: bare package imports (`zod`, `node:fs`; resolved
 * from node_modules, which are the project's dependencies, not its
 * configuration), tsconfig `paths` aliases, and imports whose specifier is
 * computed at run time. The module's own code, which is hashed, chose those.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Bounds on a tree: past them nothing in it is loaded, since not all of it is hashed. */
export const MAX_TREE_FILES = 1000;
export const MAX_TREE_BYTES = 64 * 1024 * 1024;
const MAX_DEPTH = 24;

const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
/**
 * What Node or tsx can load from a relative import: these are hashed. Other
 * files (notes, logs, caches a hook writes next to itself) are not, so they
 * do not change the fingerprint; an import that resolves to one is refused.
 */
const LOADABLE = /\.(?:[cm]?[jt]s|[jt]sx|json|node|wasm)$/i;
const IMPORT_PATTERNS = [
  /\b(?:import|export)\b[^'"`;]*?\bfrom\s*(['"`])([^'"`]+)\1/g,
  /\bimport\s*(['"`])([^'"`]+)\1/g,
  /\bimport\s*\(\s*(['"`])([^'"`]+)\1\s*[,)]/g,
  /\brequire\s*\(\s*(['"`])([^'"`]+)\1\s*\)/g,
];
const RESOLVE_EXTENSIONS = [".ts", ".mts", ".cts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".json"];
const TS_FOR_JS: Record<string, string[]> = { ".js": [".ts", ".tsx"], ".mjs": [".mts"], ".cjs": [".cts"], ".jsx": [".tsx"] };

export interface TreeFile {
  /** Relative to the tree's directory, with forward slashes. */
  rel: string;
  /** Absolute real path. */
  path: string;
  hash: string;
  /** Kept for code files, to read their imports from the bytes that were hashed. */
  bytes?: Buffer;
}

export interface CodeTree {
  /** The directory as given; `real` is its real path. */
  dir: string;
  real: string;
  exists: boolean;
  files: Map<string, TreeFile>;
  /** Symbolic links, by relative path, to what they point at: hashed as text, never followed by the walk. */
  links: Map<string, string>;
  /** More than MAX_TREE_FILES files or MAX_TREE_BYTES bytes: the hash does not cover all of it. */
  truncated: boolean;
}

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

function realOr(path: string): string {
  try { return realpathSync(path); } catch { return path; }
}

/** Every file under `dir`, hashed, without following links. */
export function readCodeTree(dir: string): CodeTree {
  const real = realOr(dir);
  const tree: CodeTree = { dir, real, exists: false, files: new Map(), links: new Map(), truncated: false };
  try { tree.exists = statSync(real).isDirectory(); } catch { return tree; }
  if (!tree.exists) return tree;
  let bytes = 0;
  const walk = (at: string, depth: number): void => {
    if (tree.truncated) return;
    if (depth > MAX_DEPTH) { tree.truncated = true; return; }
    let entries;
    try { entries = readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); } catch { return; }
    for (const entry of entries) {
      if (tree.truncated) return;
      const path = join(at, entry.name);
      const rel = relative(real, path).split(sep).join("/");
      // A package folder is dependencies, not the project's code; an import into it counts as leaving the tree.
      if (entry.name === "node_modules") continue;
      if (entry.isSymbolicLink()) {
        try { tree.links.set(rel, readlinkSync(path)); } catch { /* vanished */ }
        continue;
      }
      if (entry.isDirectory()) { walk(path, depth + 1); continue; }
      if (!entry.isFile() || !LOADABLE.test(entry.name)) continue;
      if (tree.files.size >= MAX_TREE_FILES) { tree.truncated = true; return; }
      try {
        const data = readFileSync(path);
        bytes += data.length;
        if (bytes > MAX_TREE_BYTES) { tree.truncated = true; return; }
        tree.files.set(rel, { rel, path, hash: sha256(data), ...(CODE.test(entry.name) ? { bytes: data } : {}) });
      } catch { /* vanished between listing and reading */ }
    }
  };
  walk(real, 0);
  return tree;
}

/**
 * One hash for the files of the tree that are not `exclude` (the entry
 * modules, which are listed and pinned one by one). Undefined when there
 * are none, so a folder of entry modules alone needs no extra item.
 */
export function supportHash(tree: CodeTree, exclude: ReadonlySet<string>): { hash: string; count: number } | undefined {
  const lines: string[] = [];
  let count = 0;
  for (const [rel, file] of tree.files) if (!exclude.has(rel)) { lines.push(`f\u0000${rel}\u0000${file.hash}`); count++; }
  for (const [rel, target] of tree.links) { lines.push(`l\u0000${rel}\u0000${target}`); count++; }
  if (tree.truncated) lines.push("truncated");
  if (!lines.length) return undefined;
  return { hash: sha256(lines.sort().join("\n")), count };
}

function inside(base: string, path: string): boolean {
  const rel = relative(base, path);
  return rel === "" || (!!rel && !rel.startsWith("..") && !isAbsolute(rel));
}

/** The real path of `path`, resolving links in whatever part of it exists. */
function realish(path: string): string {
  let head = path;
  const tail: string[] = [];
  for (;;) {
    try { return join(realpathSync(head), ...tail.reverse()); } catch { /* not there yet */ }
    const up = dirname(head);
    if (up === head) return path;
    tail.push(basename(head));
    head = up;
  }
}

export function importsOf(source: string): string[] {
  const found = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) {
    for (const match of source.matchAll(pattern)) found.add(match[2]!);
  }
  return [...found];
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}

function candidates(target: string): string[] {
  const out = [target];
  for (const ext of RESOLVE_EXTENSIONS) out.push(target + ext);
  const dot = target.lastIndexOf(".");
  const ext = dot > target.lastIndexOf("/") ? target.slice(dot) : "";
  for (const swap of TS_FOR_JS[ext] ?? []) out.push(target.slice(0, -ext.length) + swap);
  for (const ext of RESOLVE_EXTENSIONS) out.push(join(target, `index${ext}`));
  return out;
}

/**
 * The relative imports, reachable from `entry` through files of the tree,
 * that resolve outside it. Each is `<importing file>: <specifier>`. Read from
 * the bytes that were hashed. An entry that is itself outside the tree (a
 * link out) is reported as such.
 */
export function importsLeaving(tree: CodeTree, entry: string): string[] {
  const out: string[] = [];
  const entryReal = realOr(resolve(entry));
  if (!inside(tree.real, entryReal)) return [`${basename(entry)}: is a link to ${entryReal}`];
  const byPath = new Map([...tree.files.values()].map((file) => [file.path, file]));
  const seen = new Set<string>();
  const queue = [entryReal];
  while (queue.length) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const file = byPath.get(path);
    if (!file?.bytes) continue;
    for (const raw of importsOf(file.bytes.toString("utf8"))) {
      const specifier = raw.replace(/[?#].*$/, "");
      let target: string;
      if (specifier.startsWith("file:")) {
        try { target = fileURLToPath(specifier); } catch { out.push(`${file.rel}: ${raw}`); continue; }
      } else if (isAbsolute(specifier)) target = specifier;
      else if (specifier.startsWith("./") || specifier.startsWith("../") || specifier === "." || specifier === "..") target = resolve(dirname(path), specifier);
      else continue; // a bare package import: out of scope, see above
      const real = realish(target);
      if (!inside(tree.real, real) || relative(tree.real, real).split(sep).includes("node_modules")) { out.push(`${file.rel}: ${raw}`); continue; }
      let resolved = false;
      for (const candidate of candidates(real)) {
        const found = byPath.get(realOr(candidate));
        if (found) { queue.push(found.path); resolved = true; break; }
      }
      // A file that is there but not hashed (no loadable extension): its bytes are not covered.
      if (!resolved && candidates(real).some(isFile)) out.push(`${file.rel}: ${raw}`);
    }
  }
  return out;
}

/** The top-level files of the tree that `pattern` names: the entry modules, listed and pinned one by one. */
export function entryNames(tree: CodeTree, pattern: RegExp): Set<string> {
  return new Set([...tree.files.keys()].filter((rel) => !rel.includes("/") && pattern.test(rel)));
}

/** Why an entry in this tree must not be loaded, or undefined. `folder` names the tree for a person. */
export function refusal(tree: CodeTree, entry: string, name: string, folder: string): string | undefined {
  if (tree.truncated) return `${name}: ${folder} has more than ${MAX_TREE_FILES} files or ${MAX_TREE_BYTES / 1024 / 1024} MB, so not all of it is covered by trust; not loaded.`;
  const leaving = importsLeaving(tree, entry);
  if (!leaving.length) return undefined;
  const own = relative(tree.real, realOr(resolve(entry))).split(sep).join("/");
  const shown = leaving.slice(0, 3).map((line) => {
    const at = line.indexOf(": ");
    const from = line.slice(0, at);
    return from === own ? line.slice(at + 2) : `${line.slice(at + 2)} (from ${from})`;
  }).join(", ");
  return `${name} imports ${shown}${leaving.length > 3 ? ` and ${leaving.length - 3} more` : ""}, outside ${folder} or not a module file in it, which trust does not cover; not loaded. Move that code into ${folder}.`;
}
