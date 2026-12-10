/**
 * The host workbench: the one place Lether touches a checkout.
 *
 * It confines paths to the project root, runs commands with a working
 * directory that persists between calls, bounds what a command returns, and
 * names the working tree by its git tree oid so evidence can be keyed on it.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface ExecResult {
  exit: number;
  /** stdout and stderr interleaved, bounded. */
  output: string;
  /** True when `output` is shorter than what the command printed. */
  truncated: boolean;
  /** Where the full output is, when it was truncated. */
  log?: string;
  durationMs: number;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  env?: Record<string, string>;
  /** Most characters returned. Default 12 000, split between head and tail. */
  maxOutput?: number;
}

/** A path outside the project root, or one that leaves it through a link. */
export class PathError extends Error {
  override readonly name = "PathError";
}

export function hashContent(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

function bound(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  const head = Math.floor(max * 0.4);
  const tail = max - head;
  const dropped = text.length - max;
  return { text: `${text.slice(0, head)}\n… ${dropped} characters omitted …\n${text.slice(-tail)}`, truncated: true };
}

export class HostWorkbench {
  /** Absolute, link-resolved project root. */
  readonly root: string;
  /** Where logs, the private index and spilled output live. Outside the repository. */
  readonly stateDir: string;
  private cwdRelative = ".";
  private logCounter = 0;
  private gitDir: string | undefined | null;

  constructor(options: { root: string; stateDir?: string }) {
    this.root = realpathSync(resolve(options.root));
    this.stateDir = options.stateDir ?? join(tmpdir(), "lether", hashContent(this.root));
    mkdirSync(this.stateDir, { recursive: true });
  }

  /** The shell's working directory, relative to the root. */
  get cwd(): string {
    return this.cwdRelative;
  }

  /** Put the shell in a directory, as a restored session does. Outside the root is refused. */
  setCwd(path: string): void {
    this.cwdRelative = relative(this.root, this.resolve(path, ".")).split(sep).join("/") || ".";
  }

  /** Resolve a path against the root and refuse anything that lands outside it. */
  resolve(path: string, from: string = this.cwdRelative): string {
    const absolute = isAbsolute(path) ? resolve(path) : resolve(this.root, from, path);
    const inside = (candidate: string) => candidate === this.root || candidate.startsWith(this.root + sep);
    if (!inside(absolute)) throw new PathError(`${path} is outside the project root.`);
    // A link inside the root must not lead out of it: check the nearest existing ancestor.
    let existing = absolute;
    while (!existsSync(existing) && existing !== this.root) existing = dirname(existing);
    if (!inside(realpathSync(existing))) throw new PathError(`${path} leaves the project root through a link.`);
    return absolute;
  }

  /** A path relative to the root, as tool results print it. */
  relative(path: string, from: string = this.cwdRelative): string {
    return relative(this.root, this.resolve(path, from)).split(sep).join("/") || ".";
  }

  async exists(path: string): Promise<boolean> {
    return existsSync(this.resolve(path));
  }

  async readFile(path: string): Promise<string> {
    return readFile(this.resolve(path), "utf8");
  }

  async writeFile(path: string, content: string): Promise<void> {
    const absolute = this.resolve(path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, content, "utf8");
  }

  async removeFile(path: string): Promise<void> {
    await rm(this.resolve(path), { force: true });
  }

  /** Run a program with an argument list. No shell reads the arguments. */
  run(file: string, args: ReadonlyArray<string>, options: ExecOptions = {}): Promise<ExecResult> {
    return this.spawnBounded(file, args, options);
  }

  /**
   * Run a shell command line. The directory it ends in becomes the working
   * directory of the next call, as in a terminal.
   */
  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const marker = join(this.stateDir, `cwd-${process.pid}-${++this.logCounter}-${Math.random().toString(36).slice(2, 10)}`);
    const script = `${command}\n__lether_exit=$?\npwd -P > ${JSON.stringify(marker)} 2>/dev/null\nexit $__lether_exit`;
    const result = await this.spawnBounded("bash", ["-c", script], options);
    try {
      const ended = (await readFile(marker, "utf8")).trim();
      if (ended && (ended === this.root || ended.startsWith(this.root + sep))) {
        this.cwdRelative = relative(this.root, ended).split(sep).join("/") || ".";
      }
    } catch {
      // The command exited the shell itself; the working directory stays.
    }
    await rm(marker, { force: true });
    return result;
  }

  private spawnBounded(file: string, args: ReadonlyArray<string>, options: ExecOptions): Promise<ExecResult> {
    const started = Date.now();
    const cwd = this.resolve(options.cwd ?? this.cwdRelative, ".");
    const timeoutMs = options.timeoutMs ?? 120_000;
    const maxOutput = options.maxOutput ?? 12_000;
    const env: NodeJS.ProcessEnv = { ...process.env, ...options.env, LETHER: "1" };
    // Inherited from a parent `node --test`, this makes a child `node --test`
    // exit 0 whatever its tests did. A check must never pass for that reason.
    delete env.NODE_TEST_CONTEXT;
    return new Promise((resolvePromise) => {
      const child = spawn(file, [...args], {
        cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      });
      const chunks: Buffer[] = [];
      let size = 0;
      let timedOut = false;
      const kill = () => {
        try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); }
      };
      const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
      const onAbort = () => kill();
      options.signal?.addEventListener("abort", onAbort, { once: true });
      const collect = (chunk: Buffer) => {
        // Keep at most 4 MB in memory; the tail is what matters after that.
        size += chunk.length;
        chunks.push(chunk);
        while (size > 4_000_000 && chunks.length > 1) size -= chunks.shift()!.length;
      };
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      const finish = async (exit: number, note?: string) => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        const full = Buffer.concat(chunks).toString("utf8") + (note ? `\n${note}` : "");
        const bounded = bound(full, maxOutput);
        let log: string | undefined;
        if (bounded.truncated) {
          log = join(this.stateDir, `output-${Date.now()}-${++this.logCounter}-${Math.random().toString(36).slice(2, 8)}.log`);
          await writeFile(log, full, "utf8").catch(() => { log = undefined; });
        }
        resolvePromise({
          exit,
          output: bounded.text,
          truncated: bounded.truncated,
          ...(log ? { log } : {}),
          durationMs: Date.now() - started,
          timedOut,
        });
      };
      child.on("error", (cause) => { void finish(127, `could not start ${file}: ${cause.message}`); });
      child.on("close", (code, signal) => {
        void finish(code ?? (timedOut ? 124 : 130), timedOut ? `timed out after ${timeoutMs} ms` : signal ? `killed by ${signal}` : undefined);
      });
    });
  }

  // ── git ────────────────────────────────────────────────────────────────

  private gitEnv(): Record<string, string> {
    return {
      GIT_INDEX_FILE: join(this.stateDir, "index"),
      GIT_AUTHOR_NAME: "Lether", GIT_AUTHOR_EMAIL: "lether@localhost",
      GIT_COMMITTER_NAME: "Lether", GIT_COMMITTER_EMAIL: "lether@localhost",
      ...(this.gitDir ? { GIT_DIR: this.gitDir, GIT_WORK_TREE: this.root } : {}),
    };
  }

  private async git(args: ReadonlyArray<string>, privateIndex = true): Promise<ExecResult> {
    await this.ensureGit();
    return this.spawnBounded("git", args, {
      cwd: ".",
      env: privateIndex ? this.gitEnv() : this.gitDir ? { GIT_DIR: this.gitDir, GIT_WORK_TREE: this.root } : {},
      maxOutput: 200_000,
    });
  }

  /** Use the checkout's own repository, or a private one beside the state when there is none. */
  private async ensureGit(): Promise<void> {
    if (this.gitDir !== undefined) return;
    const probe = await this.spawnBounded("git", ["rev-parse", "--git-dir"], { cwd: "." });
    if (probe.exit === 0) { this.gitDir = null; return; }
    const shadow = join(this.stateDir, "shadow.git");
    if (!existsSync(shadow)) {
      await this.spawnBounded("git", ["init", "--quiet", "--bare", shadow], { cwd: "." });
    }
    this.gitDir = shadow;
  }

  /** True when the root is inside a git repository of its own. */
  async isRepository(): Promise<boolean> {
    await this.ensureGit();
    return this.gitDir === null;
  }

  /**
   * The oid of the working tree as it is now: tracked and untracked files,
   * ignore rules respected. It uses a private index, so the user's staging
   * area is never touched.
   */
  async treeOid(): Promise<string> {
    const add = await this.git(["add", "-A", "."]);
    if (add.exit !== 0) throw new Error(`git add failed: ${add.output.trim()}`);
    const tree = await this.git(["write-tree"]);
    if (tree.exit !== 0) throw new Error(`git write-tree failed: ${tree.output.trim()}`);
    return tree.output.trim();
  }

  /** Record the working tree as a commit under refs/lether/checkpoints. Returns its tree oid. */
  async checkpoint(label: string, session = "default"): Promise<{ tree: string; commit: string }> {
    const tree = await this.treeOid();
    const ref = `refs/lether/checkpoints/${session}`;
    const previous = await this.git(["rev-parse", "--verify", "--quiet", ref], false);
    const parents = previous.exit === 0 ? ["-p", previous.output.trim()] : [];
    const commit = await this.git(["commit-tree", tree, ...parents, "-m", label]);
    if (commit.exit !== 0) throw new Error(`git commit-tree failed: ${commit.output.trim()}`);
    const oid = commit.output.trim();
    await this.git(["update-ref", ref, oid], false);
    return { tree, commit: oid };
  }

  /** Make the working tree equal a tree oid: files are rewritten, and files not in it are removed. */
  async restore(tree: string): Promise<void> {
    const read = await this.git(["read-tree", tree]);
    if (read.exit !== 0) throw new Error(`git read-tree failed: ${read.output.trim()}`);
    const checkout = await this.git(["checkout-index", "-a", "-f"]);
    if (checkout.exit !== 0) throw new Error(`git checkout-index failed: ${checkout.output.trim()}`);
    const clean = await this.git(["clean", "-fdq"]);
    if (clean.exit !== 0) throw new Error(`git clean failed: ${clean.output.trim()}`);
  }

  /** Paths that differ between two trees, as `M path`, `A path`, `D path`. */
  async changedBetween(before: string, after: string): Promise<string[]> {
    if (before === after) return [];
    const diff = await this.git(["diff-tree", "-r", "--name-status", "--no-renames", before, after]);
    if (diff.exit !== 0) return [];
    return diff.output.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => line.replace(/\s+/, " "));
  }

  /** Branch, HEAD and how dirty the checkout is, for the location block. */
  async gitStatus(): Promise<{ branch?: string; head?: string; modified: number; untracked: number } | undefined> {
    if (!(await this.isRepository())) return undefined;
    const status = await this.spawnBounded("git", ["status", "--porcelain=v1", "--branch"], { cwd: "." });
    if (status.exit !== 0) return undefined;
    const lines = status.output.split("\n").filter(Boolean);
    const branchLine = lines.find((line) => line.startsWith("## "));
    const branch = branchLine?.slice(3).split("...")[0]?.replace(/^No commits yet on /, "");
    const head = await this.spawnBounded("git", ["rev-parse", "--short", "HEAD"], { cwd: "." });
    const changes = lines.filter((line) => !line.startsWith("## "));
    return {
      ...(branch ? { branch } : {}),
      ...(head.exit === 0 ? { head: head.output.trim() } : {}),
      modified: changes.filter((line) => !line.startsWith("??")).length,
      untracked: changes.filter((line) => line.startsWith("??")).length,
    };
  }

  /** Files in the checkout that are not ignored, relative to the root. */
  async listFiles(): Promise<string[]> {
    await this.ensureGit();
    const listed = this.gitDir === null
      ? await this.spawnBounded("git", ["ls-files", "-co", "--exclude-standard"], { cwd: ".", maxOutput: 2_000_000 })
      : await this.spawnBounded("rg", ["--files", "--hidden", "-g", "!.git"], { cwd: ".", maxOutput: 2_000_000 });
    if (listed.exit !== 0 && !listed.output.trim()) return [];
    return listed.output.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("…")).sort();
  }
}
