/**
 * Fixture repositories and the independent check.
 */
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import type { CheckContext, TaskCheck } from "./types.js";

/**
 * The environment for every process the harness starts. `NODE_TEST_CONTEXT`
 * is removed because a nested `node --test` that inherits it reports to the
 * parent runner and exits 0 whatever its tests did, which would turn a
 * failing check into a pass whenever the harness itself runs under
 * `node --test`.
 */
export function cleanEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.NODE_TEST_CONTEXT;
  const nodePath = machineNodePath(base.NODE_PATH);
  if (nodePath) env.NODE_PATH = nodePath;
  else delete env.NODE_PATH;
  return env;
}

/**
 * NODE_PATH as the machine has it. The `tsx` shim in this repository's
 * node_modules/.bin prepends pnpm's virtual store to NODE_PATH, so a script
 * a task runs would otherwise load this repository's copies of packages
 * (another Playwright, say, whose browser is not installed) instead of the
 * machine's.
 */
export function machineNodePath(value: string | undefined = process.env.NODE_PATH): string {
  return (value ?? "").split(":").filter((entry) => entry && !/[\\/]node_modules[\\/]\.pnpm([\\/]|$)/.test(entry)).join(":");
}

const GIT_IDENTITY = ["-c", "user.name=lether-bench", "-c", "user.email=bench@localhost", "-c", "commit.gpgsign=false"];

function git(root: string, ...args: string[]): string {
  return execFileSync("git", [...GIT_IDENTITY, ...args], { cwd: root, stdio: "pipe", env: cleanEnv(), encoding: "utf8" });
}

/** Resolve a fixture-relative path, refusing anything that would land outside the root. */
function inside(root: string, path: string): string {
  const full = resolve(root, path);
  const rel = relative(root, full);
  if (rel === "" || rel.startsWith("..") || resolve(root, rel) !== full) throw new Error(`Path ${path} is outside the fixture.`);
  return full;
}

export function writeFiles(root: string, files: Record<string, string | Uint8Array>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = inside(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/** A fresh git repository holding `files`, committed once on `main`. */
export function createFixture(files: Record<string, string | Uint8Array>, parent: string = tmpdir()): string {
  const root = mkdtempSync(join(parent, "lether-bench-"));
  writeFiles(root, files);
  git(root, "init", "--quiet", "--initial-branch=main");
  git(root, "add", "-A");
  git(root, "commit", "--quiet", "--no-verify", "-m", "fixture");
  return root;
}

export interface CommandOutcome {
  argv: string[];
  exit: number;
  expected: number;
  /** The last part of stdout and stderr, for the report. */
  tail: string;
  timedOut: boolean;
}

export function runCommand(root: string, argv: string[], timeoutMs = 120_000): Promise<Omit<CommandOutcome, "expected">> {
  const [program, ...args] = argv;
  if (!program) throw new Error("A check command needs a program.");
  return new Promise((done) => {
    execFile(program, args, { cwd: root, env: cleanEnv(), timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" }, (error, stdout, stderr) => {
      const err = error as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean; signal?: string }) | null;
      const exit = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      const text = `${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim();
      done({ argv, exit, tail: text.length > 1_500 ? `…${text.slice(-1_500)}` : text, timedOut: Boolean(err?.killed) });
    });
  });
}

export interface CheckOutcome {
  passed: boolean;
  /** One line per failed condition. */
  failures: string[];
  commands: CommandOutcome[];
  /** What the check's `details` read from the tree as the agent left it. */
  details?: Record<string, unknown>;
}

/** Run a task's independent check against the fixture as the agent left it. */
export async function runCheck(check: TaskCheck, root: string, answer: string, options: { artifacts?: string } = {}): Promise<CheckOutcome> {
  const failures: string[] = [];
  const read = (path: string): string | undefined => {
    try {
      const full = inside(root, path);
      return existsSync(full) ? readFileSync(full, "utf8") : undefined;
    } catch {
      return undefined;
    }
  };
  let status = "";
  try {
    status = git(root, "status", "--porcelain", "--untracked-files=all");
  } catch (cause) {
    failures.push(`git status failed: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  const context: CheckContext = { root, answer, read, exists: (path) => read(path) !== undefined, status, ...(options.artifacts ? { artifacts: options.artifacts } : {}) };
  if (check.assert) {
    try {
      failures.push(...(await check.assert(context)));
    } catch (cause) {
      failures.push(`assertion threw: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  let details: Record<string, unknown> | undefined;
  if (check.details) {
    try {
      details = await check.details(context);
    } catch (cause) {
      details = { error: `details threw: ${cause instanceof Error ? cause.message : String(cause)}` };
    }
  }
  if (check.files) writeFiles(root, check.files);
  const commands: CommandOutcome[] = [];
  for (const command of check.commands ?? []) {
    const expected = command.expectExit ?? 0;
    const outcome = { ...(await runCommand(root, command.argv, command.timeoutMs)), expected };
    commands.push(outcome);
    if (outcome.exit !== expected) {
      failures.push(`${command.argv.join(" ")} exited ${outcome.exit}${outcome.timedOut ? " (timed out)" : ""}, expected ${expected}`);
    }
  }
  return { passed: failures.length === 0, failures, commands, ...(details ? { details } : {}) };
}
