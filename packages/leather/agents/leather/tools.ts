import { constants } from "node:fs";
import { access, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { GloveFoldArgs, ToolResultData } from "glove-core";
import { z } from "zod";
import { bashDecision, editDecision, type LeatherConfig } from "../../src/config.js";
import { runShell } from "../../src/shell.js";
import type { Workspace } from "../../src/workspace.js";

/** A tool of any input: what Foundry's `tools` field and `defineSubagent` take. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each tool has its own input type
export type AnyTool = GloveFoldArgs<any>;

const MAX_LINES = 2_000;
const MAX_LINE_CHARS = 2_000;
const MAX_MATCHES = 200;
const MAX_LISTED = 500;

const ok = (data: unknown, message?: string): ToolResultData => ({ status: "success", data, ...(message ? { message } : {}) });
const fail = (message: string, data: unknown = null): ToolResultData => ({ status: "error", data, message });

async function guarded(run: () => Promise<ToolResultData>): Promise<ToolResultData> {
  try {
    return await run();
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

function refused(what: string): ToolResultData {
  return fail(`${what} is denied by the permission settings in leather.json. Do not try another way to do the same thing; tell the user what you needed and why.`);
}

// ── Reading ────────────────────────────────────────────────────────────────

function readFileTool(ws: Workspace): GloveFoldArgs<{ path: string; offset?: number; limit?: number }> {
  return {
    name: "read_file",
    description: `Read a text file in the project. Lines come back numbered ("12| text"), up to ${MAX_LINES} at a time; use offset and limit to page through long files. Paths are relative to the project root.`,
    inputSchema: z.object({
      path: z.string().describe("File path, relative to the project root"),
      offset: z.number().int().min(1).optional().describe("First line to read, from 1"),
      limit: z.number().int().min(1).max(MAX_LINES).optional().describe(`How many lines, at most ${MAX_LINES}`),
    }),
    async do({ path, offset = 1, limit = MAX_LINES }) {
      return guarded(async () => {
        const file = await ws.resolve(path);
        const info = await stat(file);
        if (info.isDirectory()) return fail(`${path} is a directory. Use list to see what is in it.`);
        const bytes = await readFile(file);
        if (bytes.subarray(0, 8_000).includes(0)) return fail(`${path} looks like a binary file (${info.size} bytes); it was not read.`);
        const lines = bytes.toString("utf8").split("\n");
        const slice = lines.slice(offset - 1, offset - 1 + limit);
        const body = slice
          .map((line, i) => `${offset + i}| ${line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}… (line cut)` : line}`)
          .join("\n");
        const end = offset - 1 + slice.length;
        const more = end < lines.length ? `\n(lines ${offset}-${end} of ${lines.length}; read on with offset ${end + 1})` : "";
        return ok(`${ws.display(file)}\n${body}${more}`);
      });
    },
  };
}

const IGNORED_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "target", ".venv", "__pycache__", ".turbo", ".cache"]);

async function walk(dir: string, out: string[], limit: number): Promise<void> {
  if (out.length >= limit) return;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (out.length >= limit) return;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name)) await walk(full, out, limit);
    } else {
      out.push(full);
    }
  }
}

async function isGitRepo(root: string): Promise<boolean> {
  return access(join(root, ".git"), constants.F_OK).then(() => true, () => false);
}

function globToRegExp(glob: string): RegExp {
  let source = "";
  for (let i = 0; i < glob.length; i++) {
    const char = glob[i]!;
    if (char === "*" && glob[i + 1] === "*") {
      source += glob[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += glob[i + 2] === "/" ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "{") {
      const close = glob.indexOf("}", i);
      source += `(?:${glob.slice(i + 1, close).split(",").map((part) => part.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|")})`;
      i = close;
    } else source += char.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

function listTool(ws: Workspace): GloveFoldArgs<{ path?: string; pattern?: string }> {
  return {
    name: "list",
    description: `List files in the project, optionally under a directory and matching a glob ("**/*.ts", "src/*.{js,ts}"). In a git repository this honours .gitignore. Returns at most ${MAX_LISTED} paths.`,
    inputSchema: z.object({
      path: z.string().optional().describe("Directory to list, relative to the project root. Default: the root"),
      pattern: z.string().optional().describe("Glob over paths relative to that directory"),
    }),
    async do({ path = ".", pattern }, _display, _glove, signal) {
      return guarded(async () => {
        const dir = await ws.resolve(path);
        let files: string[];
        if (await isGitRepo(ws.root)) {
          const listed = await runShell(`git ls-files -co --exclude-standard -- ${shellQuote(ws.display(dir))}`, { cwd: ws.root, signal, maxOutput: 2_000_000 });
          files = listed.output.split("\n").filter(Boolean).map((file) => join(ws.root, file));
        } else {
          files = [];
          await walk(dir, files, 20_000);
        }
        const matcher = pattern ? globToRegExp(pattern) : undefined;
        const relativeToDir = (file: string) => (dir === ws.root ? ws.display(file) : file.slice(dir.length + 1));
        const matched = files.filter((file) => !matcher || matcher.test(relativeToDir(file))).map((file) => ws.display(file));
        const shown = matched.slice(0, MAX_LISTED);
        const more = matched.length > shown.length ? `\n(${matched.length - shown.length} more; narrow the path or pattern)` : "";
        return ok(shown.length ? shown.join("\n") + more : "No files match.");
      });
    },
  };
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

let ripgrep: Promise<boolean> | undefined;
const hasRipgrep = () => (ripgrep ??= runShell("command -v rg", { cwd: "/" }).then((result) => result.exitCode === 0));

function grepTool(ws: Workspace): GloveFoldArgs<{ pattern: string; path?: string; include?: string; ignore_case?: boolean }> {
  return {
    name: "grep",
    description: `Search file contents with a regular expression (extended syntax). Returns "path:line: text" for up to ${MAX_MATCHES} matches. Skips ignored and binary files.`,
    inputSchema: z.object({
      pattern: z.string().describe("Regular expression"),
      path: z.string().optional().describe("File or directory to search, relative to the project root. Default: the root"),
      include: z.string().optional().describe('Only files matching this glob, e.g. "*.ts"'),
      ignore_case: z.boolean().optional(),
    }),
    async do({ pattern, path = ".", include, ignore_case }, _display, _glove, signal) {
      return guarded(async () => {
        const target = ws.display(await ws.resolve(path));
        const flags = ignore_case ? "-i" : "";
        let command: string;
        if (await hasRipgrep()) {
          command = `rg -n --no-heading --color never ${flags} ${include ? `-g ${shellQuote(include)}` : ""} -e ${shellQuote(pattern)} -- ${shellQuote(target)}`;
        } else if (await isGitRepo(ws.root)) {
          command = `git grep -n -I -E --untracked ${flags} -e ${shellQuote(pattern)} -- ${shellQuote(include ? join(target, `**/${include}`) : target)}`;
        } else {
          const skip = [...IGNORED_DIRS].map((dir) => `--exclude-dir=${shellQuote(dir)}`).join(" ");
          command = `grep -rnIE ${flags} ${skip} ${include ? `--include=${shellQuote(include)}` : ""} -e ${shellQuote(pattern)} -- ${shellQuote(target)}`;
        }
        const result = await runShell(command, { cwd: ws.root, signal, maxOutput: 400_000 });
        if (result.exitCode === 1 && !result.output.trim()) return ok("No matches.");
        if (result.exitCode !== 0 && result.exitCode !== 1) return fail(`Search failed: ${result.output.slice(0, 2_000)}`);
        const lines = result.output.split("\n").filter(Boolean);
        const shown = lines.slice(0, MAX_MATCHES).map((line) => (line.length > 300 ? `${line.slice(0, 300)}…` : line));
        const more = lines.length > shown.length ? `\n(${lines.length - shown.length}+ more matches; narrow the search)` : "";
        return ok(shown.join("\n") + more);
      });
    },
  };
}

// ── Writing ────────────────────────────────────────────────────────────────

function writeFileTool(ws: Workspace, config: LeatherConfig): GloveFoldArgs<{ path: string; content: string }> {
  return {
    name: "write_file",
    description: "Create a file, or replace a whole file. To change part of an existing file, use edit_file instead. Creates missing directories.",
    inputSchema: z.object({
      path: z.string().describe("File path, relative to the project root"),
      content: z.string().describe("The complete new contents"),
    }),
    requiresPermission: () => editDecision(config) === "ask",
    async do({ path, content }) {
      if (editDecision(config) === "deny") return refused("Writing files");
      return guarded(async () => {
        const file = await ws.resolve(path);
        const existed = await stat(file).then((info) => info.isFile(), () => false);
        await mkdir(dirname(file), { recursive: true });
        await writeFile(file, content);
        const lines = content === "" ? 0 : content.split("\n").length;
        return ok(`${existed ? "Replaced" : "Created"} ${ws.display(file)} (${lines} lines).`);
      });
    },
  };
}

function editFileTool(ws: Workspace, config: LeatherConfig): GloveFoldArgs<{ path: string; old_string: string; new_string: string; replace_all?: boolean }> {
  return {
    name: "edit_file",
    description: "Replace exact text in a file. old_string must match the file exactly, whitespace included, and must be unique unless replace_all is set: include enough surrounding lines to make it so. Read the file first.",
    inputSchema: z.object({
      path: z.string().describe("File path, relative to the project root"),
      old_string: z.string().min(1).describe("The exact text to replace"),
      new_string: z.string().describe("The text to put in its place"),
      replace_all: z.boolean().optional().describe("Replace every occurrence instead of exactly one"),
    }),
    requiresPermission: () => editDecision(config) === "ask",
    async do({ path, old_string, new_string, replace_all }) {
      if (editDecision(config) === "deny") return refused("Editing files");
      return guarded(async () => {
        if (old_string === new_string) return fail("old_string and new_string are the same; nothing to change.");
        const file = await ws.resolve(path);
        const text = await readFile(file, "utf8");
        const count = text.split(old_string).length - 1;
        if (count === 0) return fail(`old_string was not found in ${ws.display(file)}. Read the file again and copy the text exactly.`);
        if (count > 1 && !replace_all) return fail(`old_string appears ${count} times in ${ws.display(file)}. Add surrounding lines to make it unique, or set replace_all.`);
        const updated = replace_all ? text.split(old_string).join(new_string) : text.replace(old_string, () => new_string);
        await writeFile(file, updated);
        const firstLine = text.slice(0, text.indexOf(old_string)).split("\n").length;
        return ok(`Edited ${ws.display(file)}: ${replace_all ? `${count} replacements` : `1 replacement at line ${firstLine}`}.`);
      });
    },
  };
}

// ── Running ────────────────────────────────────────────────────────────────

function bashTool(ws: Workspace, config: LeatherConfig): GloveFoldArgs<{ command: string; description?: string; timeout_ms?: number }> {
  return {
    name: "bash",
    description: [
      "Run a shell command with bash in the project root and get its combined output and exit code.",
      "Use it for builds, tests, git and package managers. Prefer read_file, list and grep for reading files.",
      "Commands that only read run straight away; others may need the user's approval.",
      "Nothing is interactive: pass flags such as --yes, and never start a pager, an editor or a server that does not exit.",
    ].join(" "),
    inputSchema: z.object({
      command: z.string().min(1),
      description: z.string().optional().describe("Five to ten words on what this does, shown to the user when it needs approval"),
      timeout_ms: z.number().int().min(1_000).max(600_000).optional().describe("Default 120000"),
    }),
    requiresPermission: ({ command }) => bashDecision(config, command) === "ask",
    async do({ command, timeout_ms }, _display, _glove, signal) {
      if (bashDecision(config, command) === "deny") return refused(`The command \`${command}\``);
      const result = await runShell(command, { cwd: ws.root, timeoutMs: timeout_ms, signal });
      const status = result.timedOut
        ? `timed out after ${timeout_ms ?? 120_000} ms`
        : result.aborted
          ? "stopped"
          : result.signal
            ? `killed by ${result.signal}`
            : `exit code ${result.exitCode}`;
      const data = `$ ${command}\n${result.output || "(no output)"}\n[${status}]`;
      if (result.aborted) return { status: "aborted", data, message: "The user stopped the command." };
      return result.exitCode === 0 ? ok(data) : fail(`Command failed (${status}).`, data);
    },
  };
}

function runChecksTool(ws: Workspace, config: LeatherConfig): GloveFoldArgs<{ names?: string[] }> {
  const checks = config.checks ?? {};
  const names = Object.keys(checks);
  return {
    name: "run_checks",
    description: `Run the project's checks from leather.json and report which pass. They run without asking. Configured: ${names.map((name) => `${name} (\`${checks[name]}\`)`).join(", ")}.`,
    inputSchema: z.object({
      names: z.array(z.string()).optional().describe("Which checks to run. Default: all"),
    }),
    async do({ names: wanted }, _display, _glove, signal) {
      const selected = wanted?.length ? wanted : names;
      const unknown = selected.filter((name) => !(name in checks));
      if (unknown.length) return fail(`No check named ${unknown.join(", ")}. Configured: ${names.join(", ")}.`);
      const results: string[] = [];
      let passed = 0;
      for (const name of selected) {
        const result = await runShell(checks[name]!, { cwd: ws.root, timeoutMs: 600_000, signal, maxOutput: 12_000 });
        if (result.aborted) return { status: "aborted", data: results.join("\n\n"), message: "The user stopped the checks." };
        const ok = result.exitCode === 0;
        if (ok) passed++;
        results.push(`## ${name}: ${ok ? "pass" : "FAIL"} (\`${checks[name]}\`)${ok ? "" : `\n${result.output}`}`);
      }
      const summary = `${passed}/${selected.length} checks pass.`;
      return passed === selected.length ? ok(`${summary}\n\n${results.join("\n\n")}`) : fail(summary, results.join("\n\n"));
    },
  };
}

/** Tools that cannot change anything: plan mode and the explorer get only these. */
export function readOnlyTools(ws: Workspace): AnyTool[] {
  return [readFileTool(ws), listTool(ws), grepTool(ws)];
}

export const WRITE_TOOLS = new Set(["write_file", "edit_file", "bash", "run_checks"]);

/** Every tool Leather works with, gated by the project's permission settings. */
export function leatherTools(ws: Workspace, config: LeatherConfig): AnyTool[] {
  const tools: AnyTool[] = [...readOnlyTools(ws), writeFileTool(ws, config), editFileTool(ws, config), bashTool(ws, config)];
  if (Object.keys(config.checks ?? {}).length > 0) tools.push(runChecksTool(ws, config));
  return tools;
}
