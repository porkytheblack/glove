/**
 * `fs.*` for execute_js: the project's files, read-only, through the same
 * confinement and rules as the direct read, glob and grep tools.
 */
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { matchPath } from "../permissions.js";
import type { ReplCallContext, ReplFunction } from "./registry.js";

export interface FsLimits {
  /** A larger file is refused; the answer is nearly always a search. */
  maxFileBytes: number;
  /** Most entries glob, list and grep return. */
  maxEntries: number;
}

function text(value: unknown, what: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${what} must be a non-empty string.`);
  return value;
}

function options(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} takes an options object as its last argument.`);
  return value as Record<string, unknown>;
}

function positive(value: unknown, what: string): number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`${what} must be a whole number from 1.`);
  return value;
}

async function readOne(ctx: ReplCallContext, limits: FsLimits, input: unknown, offset: number | undefined, limit: number | undefined): Promise<string> {
  const path = ctx.checkRead(text(input, "fs.read: path"), "fs.read");
  const absolute = ctx.workbench.resolve(path, ".");
  let info;
  try {
    info = await stat(absolute);
  } catch {
    throw new Error(`fs.read: ${path} does not exist.`);
  }
  if (info.isDirectory()) throw new Error(`fs.read: ${path} is a directory; use fs.list.`);
  if (info.size > limits.maxFileBytes) {
    throw new Error(`fs.read: ${path} is ${info.size} bytes, over the ${limits.maxFileBytes}-byte limit. Search it with fs.grep(pattern, { path: "${path}" }).`);
  }
  ctx.charge(info.size);
  const content = await readFile(absolute, "utf8");
  if (content.includes("\u0000")) throw new Error(`fs.read: ${path} is a binary file.`);
  // The model sees only what the program returns, so this is focus, not a read for edit.
  ctx.session.noteFocus(path);
  if (offset === undefined && limit === undefined) return content;
  const lines = content.split("\n");
  const from = (offset ?? 1) - 1;
  return lines.slice(from, limit === undefined ? undefined : from + limit).join("\n");
}

/** `{ key: value }` for each defined value: the input a direct call would have sent. */
function defined(entries: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));
}

/** fs.list and fs.stat are reads of a path: hooks see them as the read tool, whose rules they are checked under. */
const readOfPath = (path: unknown) => [{ tool: "read", input: { path: path === undefined ? "." : path } }];

export function fsFunctions(limits: FsLimits): Record<string, ReplFunction> {
  return {
    read: {
      signature: "read(path, { offset?, limit? }) → string",
      description: "A file's text, or lines offset..offset+limit-1 (from 1). Pass an array of paths to read several at once → string[].",
      hookCalls: (path, opts) => {
        const given = options(opts, "fs.read");
        return (Array.isArray(path) ? path : [path]).map((one) => ({ tool: "read", input: defined({ path: one, offset: given.offset, limit: given.limit }) }));
      },
      async run(ctx, path, opts) {
        const given = options(opts, "fs.read");
        const offset = positive(given.offset, "fs.read: offset");
        const limit = positive(given.limit, "fs.read: limit");
        if (Array.isArray(path)) {
          if (path.length > 50) throw new Error("fs.read takes at most 50 paths at once.");
          return Promise.all(path.map((one) => readOne(ctx, limits, one, offset, limit)));
        }
        return readOne(ctx, limits, path, offset, limit);
      },
    },
    list: {
      signature: "list(dir = \".\") → { name, kind }[]",
      description: "A directory's entries; kind is file, dir or link.",
      hookCalls: readOfPath,
      async run(ctx, dir) {
        const path = ctx.checkRead(dir === undefined ? "." : text(dir, "fs.list: dir"), "fs.list");
        let entries;
        try {
          entries = await readdir(ctx.workbench.resolve(path, "."), { withFileTypes: true });
        } catch {
          throw new Error(`fs.list: ${path} is not a directory.`);
        }
        const shown = entries
          .filter((entry) => entry.name !== ".git")
          .map((entry) => ({ name: entry.name, kind: entry.isDirectory() ? "dir" : entry.isSymbolicLink() ? "link" : "file" }))
          .sort((a, b) => a.name.localeCompare(b.name));
        if (shown.length > limits.maxEntries) ctx.note(`fs.list(${path}) returned the first ${limits.maxEntries} of ${shown.length} entries.`);
        return shown.slice(0, limits.maxEntries);
      },
    },
    glob: {
      signature: "glob(pattern) → string[]",
      description: "Project files matching a pattern such as src/**/*.ts; ignored files are left out.",
      hookCalls: (pattern) => [{ tool: "glob", input: { pattern } }],
      async run(ctx, pattern) {
        const wanted = text(pattern, "fs.glob: pattern");
        const files = (await ctx.workbench.listFiles()).filter((file) => matchPath(wanted, file));
        if (files.length > limits.maxEntries) ctx.note(`fs.glob(${wanted}) returned the first ${limits.maxEntries} of ${files.length} files.`);
        return files.slice(0, limits.maxEntries);
      },
    },
    grep: {
      signature: "grep(pattern, { path?, glob?, ignoreCase? }) → { path, line, text }[]",
      description: "Lines matching a regular expression (ripgrep syntax), at most 100 per file.",
      hookCalls: (pattern, opts) => {
        const given = options(opts, "fs.grep");
        return [{ tool: "grep", input: defined({ pattern, path: given.path, glob: given.glob, ignoreCase: given.ignoreCase }) }];
      },
      async run(ctx, pattern, opts) {
        const wanted = text(pattern, "fs.grep: pattern");
        const given = options(opts, "fs.grep");
        const target = given.path === undefined ? "." : ctx.checkRead(text(given.path, "fs.grep: path"), "fs.grep");
        const glob = given.glob === undefined ? undefined : text(given.glob, "fs.grep: glob");
        const ignoreCase = given.ignoreCase === true;
        const run = { cwd: ".", maxOutput: 2_000_000, timeoutMs: 60_000, signal: ctx.signal };
        const args = ["--line-number", "--no-heading", "--with-filename", "--null", "--color", "never", "--max-columns", "500", "--max-count", "100"];
        if (ignoreCase) args.push("--ignore-case");
        if (glob) args.push("--glob", glob);
        args.push("-e", wanted, "--", target);
        let result = await ctx.workbench.run("rg", args, run);
        if (result.exit === 127) {
          const fallback = ["-rnZE", "-m", "100", ...(ignoreCase ? ["-i"] : []), ...(glob ? [`--include=${glob}`] : []), "--exclude-dir=.git", "--exclude-dir=node_modules", "-e", wanted, "--", target];
          result = await ctx.workbench.run("grep", fallback, run);
        }
        if (result.exit === 1 && !result.output.trim()) return [];
        if (result.exit > 1) throw new Error(`fs.grep failed: ${result.output.trim().slice(0, 500) || `exit ${result.exit}`}`);
        ctx.charge(result.output.length);
        const matches: Array<{ path: string; line: number; text: string }> = [];
        const withheld = new Set<string>();
        for (const row of result.output.split("\n")) {
          const nul = row.indexOf("\u0000");
          if (nul < 0) continue;
          const path = row.slice(0, nul).replace(/^\.\//, "");
          const rest = /^(\d+)[:-](.*)$/s.exec(row.slice(nul + 1));
          if (!rest) continue;
          // A file the rules keep from `read` must not leak through a search either.
          if (!ctx.mayRead(path)) { withheld.add(path); continue; }
          matches.push({ path, line: Number(rest[1]), text: rest[2]! });
        }
        if (withheld.size) ctx.note(`fs.grep left out matches in ${withheld.size} file${withheld.size > 1 ? "s" : ""} the rules do not let you read.`);
        if (result.truncated) ctx.note(`fs.grep(${wanted}) found more than it could return; narrow it with path or glob.`);
        if (matches.length > limits.maxEntries) ctx.note(`fs.grep(${wanted}) returned the first ${limits.maxEntries} of ${matches.length} matches.`);
        return matches.slice(0, limits.maxEntries);
      },
    },
    stat: {
      signature: "stat(path) → { path, kind, size, mtime } | null",
      description: "Kind (file, dir, link), size in bytes and modified time (ms) without reading; null when absent.",
      hookCalls: readOfPath,
      async run(ctx, input) {
        const path = ctx.checkRead(text(input, "fs.stat: path"), "fs.stat");
        try {
          const info = await lstat(ctx.workbench.resolve(path, "."));
          return { path, kind: info.isDirectory() ? "dir" : info.isSymbolicLink() ? "link" : "file", size: info.size, mtime: Math.round(info.mtimeMs) };
        } catch {
          return null;
        }
      },
    },
  };
}
