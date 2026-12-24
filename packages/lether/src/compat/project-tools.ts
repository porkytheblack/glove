/**
 * Project-local tools: `.lether/tools/*.tool.ts` (or `.tool.js`, `.tool.mjs`),
 * each exporting a plain Glove tool. This is code from the repository that
 * runs with the user's rights, so nothing is imported unless the caller
 * says the project is trusted.
 */
import type { GloveFoldArgs } from "glove-core";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readCodeTree, refusal } from "../config/code-tree.js";
import { treeItemName, treeSupport } from "../config/hooks.js";
import { sha256 } from "../config/json.js";
import { confined, isTrusted, listDir, shownPath, type Trust } from "./files.js";

export interface ProjectToolSet {
  tools: GloveFoldArgs<any>[];
  /** Tool files found, relative to the project root. */
  files: string[];
  /** Set when nothing was imported because the project is not trusted. */
  untrusted: boolean;
  problems: string[];
}

const TOOL_FILE = /\.tool\.(ts|mts|js|mjs)$/;

function isFoldArgs(value: unknown): value is GloveFoldArgs<any> {
  if (!value || typeof value !== "object") return false;
  const tool = value as Partial<GloveFoldArgs<unknown>>;
  const schema = tool.inputSchema as { safeParse?: unknown } | undefined;
  return typeof tool.name === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(tool.name)
    && typeof tool.description === "string"
    && typeof tool.do === "function"
    && (typeof schema?.safeParse === "function" || (typeof tool.jsonSchema === "object" && tool.jsonSchema !== null));
}

/**
 * The tools a module exports: its default export (one tool or a list) and
 * any named export that is a tool.
 */
function toolsOf(module: Record<string, unknown>): GloveFoldArgs<any>[] {
  const found: GloveFoldArgs<any>[] = [];
  for (const value of Object.values(module)) {
    for (const item of Array.isArray(value) ? value : [value]) if (isFoldArgs(item) && !found.includes(item)) found.push(item);
  }
  return found;
}

export interface LoadProjectToolsOptions {
  root: string;
  trusted?: Trust;
  /**
   * The sha256 of each tool file the user trusted, by path relative to the
   * root (as the trust record names it). When given, a file is imported only
   * if the bytes read just before the import hash to its entry: a file
   * changed or added since trust was given is never executed.
   */
  expect?: ReadonlyMap<string, string>;
}

export async function loadProjectTools(options: LoadProjectToolsOptions): Promise<ProjectToolSet> {
  const dir = join(options.root, ".lether", "tools");
  const names = (await listDir(dir)).filter((name) => TOOL_FILE.test(name));
  const files = names.map((name) => shownPath(join(dir, name), options.root));
  if (!names.length) return { tools: [], files, untrusted: false, problems: [] };
  if (!isTrusted(options.trusted, { scope: "project", dir })) return { tools: [], files, untrusted: true, problems: [] };
  const tools: GloveFoldArgs<any>[] = [];
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const shown = shownPath(join(dir, name), options.root);
    // A link out of the tools directory is not the project's tool.
    const path = await confined(dir, name);
    if (!path) { problems.push(`${shown}: resolves outside .lether/tools; not loaded.`); continue; }
    // The whole folder is read just before the import: what a tool imports from it is
    // checked too. (Importing a copy of the hashed bytes would lose the project's
    // node_modules and tsconfig, which resolve from the file's own location.)
    const tree = readCodeTree(dir);
    let hash: string;
    try { hash = sha256(await readFile(path)); } catch { problems.push(`${shown}: could not be read; not loaded.`); continue; }
    if (options.expect && options.expect.get(shown) !== hash) {
      problems.push(`${shown}: changed since the project was trusted; not loaded. Trust the project again to load it.`);
      continue;
    }
    if (options.expect && options.expect.get(treeItemName(".lether/tools")) !== treeSupport(tree, TOOL_FILE)?.hash) {
      problems.push(`${shown}: files under .lether/tools that it can import changed since the project was trusted; not loaded. Trust the project again to load it.`);
      continue;
    }
    // An import that leaves .lether/tools runs code the trust fingerprint does not cover.
    const refused = refusal(tree, path, shown, ".lether/tools");
    if (refused) { problems.push(refused); continue; }
    let module: Record<string, unknown>;
    try {
      // The hash in the URL ties the module to the content that was checked: a file
      // edited later is a different URL, never served from the cache under the old one.
      module = (await import(`${pathToFileURL(path).href}?sha=${hash.slice(0, 16)}`)) as Record<string, unknown>;
    } catch (cause) {
      problems.push(`${shown}: could not be loaded: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`);
      continue;
    }
    const exported = toolsOf(module);
    if (!exported.length) problems.push(`${shown}: exports no Glove tool (an object with name, description, inputSchema or jsonSchema, and do).`);
    for (const tool of exported) {
      if (seen.has(tool.name)) { problems.push(`${shown}: a tool named ${tool.name} is already loaded; this one is skipped.`); continue; }
      seen.add(tool.name);
      tools.push(tool);
    }
  }
  return { tools, files, untrusted: false, problems };
}
