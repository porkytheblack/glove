/**
 * `git.*` for execute_js: read-only subcommands with argument arrays. Revs
 * are checked so none can pass as an option or name a blob by path, and file
 * contents (blame, show, diff) pass the same read rules as `fs.read`.
 */
import type { ReplCallContext, ReplFunction, ReplHookCall } from "./registry.js";

/** A branch, tag, commit or relative rev such as HEAD~2. No `:`, which would name a blob, and no leading `-`. */
const REV = /^[A-Za-z0-9_@][A-Za-z0-9_.\/~^@{}+-]*$/;

function rev(value: unknown, what: string): string {
  if (typeof value !== "string" || !REV.test(value) || value.includes("..") || value.length > 200) {
    throw new Error(`${what} must be a branch, tag, commit or rev such as HEAD~1.`);
  }
  return value;
}

function options(value: unknown, what: string): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error(`${what} takes an options object.`);
  return value as Record<string, unknown>;
}

function count(value: unknown, what: string, fallback: number, max: number): number {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new Error(`${what} must be a whole number from 1.`);
  return Math.min(value, max);
}

function pathArg(value: unknown, what: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${what} must be a non-empty string.`);
  return value;
}

/** `cut`: a long output may lose its middle (a diff); otherwise it is an error, since a cut would corrupt it. */
async function git(ctx: ReplCallContext, args: string[], maxOutput = 400_000, cut = false): Promise<string> {
  if (!(await ctx.workbench.isRepository())) throw new Error("This project is not a git repository, so git.* has nothing to show.");
  // Repository config must not run anything: no fsmonitor hook, no external diff or textconv driver.
  const result = await ctx.workbench.run("git", ["-c", "core.fsmonitor=false", "-c", "core.quotePath=false", ...args], {
    cwd: ".",
    maxOutput,
    timeoutMs: 30_000,
    signal: ctx.signal,
    env: { GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", PAGER: "cat" },
  });
  if (result.exit !== 0) throw new Error(`git ${args[0]} failed: ${result.output.trim().slice(0, 400)}`);
  ctx.charge(result.output.length);
  if (result.truncated) {
    if (!cut) throw new Error(`git ${args[0]} printed more than ${maxOutput} characters; narrow it to a path or a smaller range.`);
    ctx.note(`git ${args[0]} printed more than ${maxOutput} characters; the middle was left out. Narrow it with path.`);
  }
  return result.output;
}

/** Where the root sits inside its repository, as `a/b/` or "". Git prints paths from the repository's top. */
async function prefix(ctx: ReplCallContext): Promise<string> {
  return (await git(ctx, ["rev-parse", "--show-prefix"])).trim();
}

/**
 * What hooks see of a git function: the shell command a direct call would
 * run and, when it shows a file's content or history, a read of that path,
 * so a hook that keeps a file from `read` keeps it from git.* too.
 */
function gitHooks(command: string, path?: unknown): ReplHookCall[] {
  return [
    { tool: "shell", input: { command } },
    ...(typeof path === "string" ? [{ tool: "read", input: { path } }] : []),
  ];
}

export function gitFunctions(): Record<string, ReplFunction> {
  return {
    status: {
      signature: "status() → { branch, files: { path, status }[] }",
      description: "The branch and changed files; status is git's two-letter code (\" M\", \"A \", \"??\").",
      hookCalls: () => gitHooks("git status"),
      async run(ctx) {
        const top = await prefix(ctx);
        const output = await git(ctx, ["status", "--porcelain=v1", "-z", "--branch", "--", "."]);
        const fields = output.split("\u0000");
        let branch: string | undefined;
        const files: Array<{ path: string; status: string }> = [];
        for (let i = 0; i < fields.length; i++) {
          const field = fields[i]!;
          if (!field) continue;
          if (field.startsWith("## ")) { branch = field.slice(3).split("...")[0]!.replace(/^No commits yet on /, ""); continue; }
          const status = field.slice(0, 2);
          const path = field.slice(3);
          if (status.startsWith("R") || status.startsWith("C")) i++; // the old name follows
          if (path.startsWith(top)) files.push({ path: path.slice(top.length), status });
        }
        return { branch: branch ?? null, files };
      },
    },
    log: {
      signature: "log({ path?, limit? }) → { hash, author, date, subject }[]",
      description: "Recent commits, newest first, for the project or one path. limit defaults to 20, at most 200.",
      hookCalls: (opts) => {
        const given = options(opts, "git.log");
        return gitHooks(`git log -n ${String(given.limit ?? 20)}${given.path === undefined ? "" : ` -- ${String(given.path)}`}`, given.path);
      },
      async run(ctx, opts) {
        const given = options(opts, "git.log");
        const limit = count(given.limit, "git.log: limit", 20, 200);
        const path = given.path === undefined ? undefined : ctx.checkRead(pathArg(given.path, "git.log: path"), "git.log");
        const output = await git(ctx, ["log", "--no-color", "--date=short", "--format=%h%x1f%an%x1f%ad%x1f%s%x1e", "-n", String(limit), "--", path ?? "."]);
        return output.split("\u001e").map((row) => row.trim()).filter(Boolean).map((row) => {
          const [hash, author, date, subject] = row.split("\u001f");
          return { hash, author, date, subject };
        });
      },
    },
    blame: {
      signature: "blame(path, { from?, to? }) → { line, hash, author, text }[]",
      description: "Who last changed each line of the working-tree file; at most 400 lines a call.",
      hookCalls: (path) => gitHooks(`git blame -- ${String(path)}`, path),
      async run(ctx, input, opts) {
        const path = ctx.checkRead(pathArg(input, "git.blame: path"), "git.blame");
        const given = options(opts, "git.blame");
        const from = count(given.from, "git.blame: from", 1, Number.MAX_SAFE_INTEGER);
        const to = Math.min(count(given.to, "git.blame: to", from + 399, Number.MAX_SAFE_INTEGER), from + 399);
        const output = await git(ctx, ["blame", "--line-porcelain", "--no-textconv", "-L", `${from},${to}`, "--", path], 2_000_000);
        const rows: Array<{ line: number; hash: string; author: string; text: string }> = [];
        let current: { line: number; hash: string; author: string } | undefined;
        for (const line of output.split("\n")) {
          const header = /^([0-9a-f]{40}) \d+ (\d+)/.exec(line);
          if (header) { current = { hash: header[1]!.slice(0, 8), line: Number(header[2]), author: "" }; continue; }
          if (!current) continue;
          if (line.startsWith("author ")) current.author = line.slice(7);
          else if (line.startsWith("\t")) { rows.push({ ...current, text: line.slice(1) }); current = undefined; }
        }
        return rows;
      },
    },
    diff: {
      signature: "diff({ from?, to?, path? }) → string",
      description: "A unified diff: the working tree against from (default HEAD), or from against to. Untracked files are not in it.",
      hookCalls: (opts) => {
        const given = options(opts, "git.diff");
        const revs = [given.from ?? "HEAD", ...(given.to === undefined ? [] : [given.to])].map(String).join(" ");
        return gitHooks(`git diff ${revs}${given.path === undefined ? "" : ` -- ${String(given.path)}`}`, given.path);
      },
      async run(ctx, opts) {
        const given = options(opts, "git.diff");
        const revs = [rev(given.from ?? "HEAD", "git.diff: from"), ...(given.to === undefined ? [] : [rev(given.to, "git.diff: to")])];
        const path = given.path === undefined ? "." : ctx.checkRead(pathArg(given.path, "git.diff: path"), "git.diff");
        const base = ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--relative", ...revs];
        const names = (await git(ctx, [...base, "--name-only", "--", path])).split("\n").map((name) => name.trim()).filter(Boolean);
        const allowed = names.filter((name) => ctx.mayRead(name));
        if (allowed.length < names.length) {
          ctx.note(`git.diff left out ${names.length - allowed.length} file${names.length - allowed.length > 1 ? "s" : ""} the rules do not let you read.`);
          if (!allowed.length) return "";
          return git(ctx, [...base, "--", ...allowed], 400_000, true);
        }
        return names.length ? git(ctx, [...base, "--", path], 400_000, true) : "";
      },
    },
    show: {
      signature: "show(rev, path) → string",
      description: "A file's content as it was at a commit.",
      hookCalls: (revision, path) => gitHooks(`git show ${String(revision)}:${String(path)}`, path),
      async run(ctx, revision, input) {
        const at = rev(revision, "git.show: rev");
        const path = ctx.checkRead(pathArg(input, "git.show: path"), "git.show");
        // cat-file prints the blob as stored: no textconv, no filters.
        const content = await git(ctx, ["cat-file", "blob", `${at}:./${path}`], 4_000_000);
        if (content.includes("\u0000")) throw new Error(`git.show: ${path} is binary at ${at}.`);
        return content;
      },
    },
  };
}
