/**
 * File helpers for reading other tools' formats: frontmatter, safe reads,
 * confinement to a directory, and where things come from.
 */
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { parse as parseYaml } from "yaml";

/** Where a skill, command, agent or tool file was found. */
export type Scope = "project" | "user" | "plugin";

export interface Origin {
  scope: Scope;
  /** The plugin's name, for `scope: "plugin"`. */
  plugin?: string;
  /** The plugin's root directory, for `${CLAUDE_PLUGIN_ROOT}`. */
  pluginDir?: string;
  /** The directory the file was found under (`<root>/.claude/skills`, a plugin's `commands`, …). */
  dir: string;
}

/**
 * Whether files from an origin may cause commands or code to run. The
 * caller owns the trust decision; everything here is inert without it.
 */
export type Trust = boolean | ((origin: Origin) => boolean);

export function isTrusted(trust: Trust | undefined, origin: Origin): boolean {
  if (typeof trust === "function") return trust(origin);
  return trust === true;
}

export const SCOPE_RANK: Record<Scope, number> = { project: 0, user: 1, plugin: 2 };

/** The tool directories Lether reads, nearest last so that it wins within one scope. */
export const CONFIG_DIRS = [".agents", ".claude", ".lether"] as const;

export interface Frontmatter {
  data: Record<string, unknown>;
  body: string;
  /** Set when the block was there but could not be read. */
  error?: string;
}

/** Split `---` YAML frontmatter from a Markdown body. */
export function parseFrontmatter(text: string): Frontmatter {
  const source = text.replace(/^﻿/, "");
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n?---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!match) return { data: {}, body: source };
  const body = source.slice(match[0].length).replace(/^(?:\r?\n)+/, "");
  try {
    const data: unknown = parseYaml(match[1] ?? "", { prettyErrors: false });
    if (data === null || data === undefined) return { data: {}, body };
    if (typeof data !== "object" || Array.isArray(data)) return { data: {}, body, error: "the frontmatter is not a mapping of keys to values" };
    return { data: data as Record<string, unknown>, body };
  } catch (cause) {
    return { data: {}, body, error: cause instanceof Error ? cause.message.split("\n")[0]! : String(cause) };
  }
}

/** A frontmatter value as a string list: YAML lists, or one string split on commas and spaces. */
export function stringList(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean);
  if (typeof value === "string") return splitToolList(value);
  return undefined;
}

/** `Read, Grep, Bash(git diff:*)` → three entries; commas and spaces inside parentheses stay. */
function splitToolList(text: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if (char === "(") depth++;
    if (char === ")") depth = Math.max(0, depth - 1);
    if (depth === 0 && (char === "," || /\s/.test(char))) {
      if (current.trim()) items.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

export function asString(value: unknown): string | undefined {
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === "true") return true;
  if (value === "false") return false;
  return undefined;
}

export async function readText(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

export async function readJson(path: string): Promise<{ value?: unknown; error?: string; missing?: boolean }> {
  const text = await readText(path);
  if (text === undefined) return { missing: true };
  try {
    return { value: JSON.parse(text) };
  } catch (cause) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

export async function listDir(path: string): Promise<string[]> {
  try {
    return (await readdir(path)).sort();
  } catch {
    return [];
  }
}

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolve `name` under `base`, refusing anything that leaves it, including
 * through a symbolic link. Returns undefined when the path escapes or does
 * not exist.
 */
export async function confined(base: string, name: string): Promise<string | undefined> {
  if (!name || isAbsolute(name) || name.includes("\0")) return undefined;
  const target = resolve(base, name);
  if (!isInside(base, target)) return undefined;
  try {
    const [realBase, realTarget] = await Promise.all([realpath(base), realpath(target)]);
    return isInside(realBase, realTarget) ? realTarget : undefined;
  } catch {
    return undefined;
  }
}

/** Every file under `dir`, relative with forward slashes, without following links, bounded. */
export async function walkFiles(dir: string, options: { maxFiles?: number; maxDepth?: number; skip?: (rel: string) => boolean } = {}): Promise<string[]> {
  const maxFiles = options.maxFiles ?? 200;
  const maxDepth = options.maxDepth ?? 4;
  const found: string[] = [];
  const visit = async (current: string, depth: number): Promise<void> => {
    for (const entry of await listDir(current)) {
      if (found.length >= maxFiles) return;
      if (entry === ".git" || entry === "node_modules") continue;
      const full = join(current, entry);
      const rel = relative(dir, full).split(sep).join("/");
      if (options.skip?.(rel)) continue;
      let info;
      try { info = await lstat(full); } catch { continue; }
      if (info.isDirectory()) { if (depth < maxDepth) await visit(full, depth + 1); }
      else if (info.isFile()) found.push(rel);
    }
  };
  await visit(dir, 0);
  return found;
}

/** A path as the model should see it: relative to the project when inside it, absolute otherwise. */
export function shownPath(path: string, root: string): string {
  if (isInside(root, path)) return relative(root, path).split(sep).join("/") || ".";
  return path.split(sep).join("/");
}

/** The first paragraph of a Markdown body, as a fallback description. */
export function firstParagraph(body: string, max = 240): string {
  const paragraph = body.split(/\r?\n\s*\r?\n/).map((part) => part.replace(/^#+\s.*$/gm, "").trim()).find(Boolean) ?? "";
  const flat = paragraph.replace(/\s+/g, " ");
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** A key a reader saw and did not act on, with the reason, for `doctor`. */
export interface IgnoredKey {
  key: string;
  reason: string;
}
