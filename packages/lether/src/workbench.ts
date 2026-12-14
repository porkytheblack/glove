/**
 * The host workbench: the one place Lether touches a checkout.
 *
 * It confines paths to the project root, runs commands in a shell session
 * whose working directory and exported environment carry over between calls,
 * keeps background commands and services and kills them on dispose, bounds
 * what a command returns, names the working tree by its git tree oid so
 * evidence can be keyed on it, manages git worktrees for parallel writers,
 * and reports changes made to the checkout from outside.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { physicalPath, readRootOf, rootRelative } from "./physical.js";
import { Job, type JobInfo, type JobRead } from "./workbench/jobs.js";
import { ShellEnvironment, envCaptureScript, parseCapture } from "./workbench/shell-env.js";
import { ChangeWatcher, inside, type ExternalChangeListener } from "./workbench/watcher.js";
import {
  WorkbenchError, applyConflicts, checkRefName, parseWorktreeList,
  type WorktreeInfo, type WorktreeMeta,
} from "./workbench/worktrees.js";

export { WorkbenchError } from "./workbench/worktrees.js";
export type { WorktreeInfo } from "./workbench/worktrees.js";
export type { JobInfo, JobRead, JobStatus } from "./workbench/jobs.js";
export type { ExternalChange, ExternalChangeListener } from "./workbench/watcher.js";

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

export interface ShellOptions {
  /** How long to wait before the command is moved to the background. Default 120 000. */
  timeoutMs?: number;
  /** Start in the background at once. */
  background?: boolean;
  /** Aborting kills a command that is still in the foreground. */
  signal?: AbortSignal;
  maxOutput?: number;
}

/** What `shell` came to: a finished command, or one now running in the background. */
export type ShellOutcome =
  | { background: false; result: ExecResult }
  | { background: true; job: JobRead; reason: "requested" | "time limit" };

export interface ServiceOptions {
  name: string;
  command: string;
  /** A regular expression; the service is ready when its output matches. */
  readyPattern?: string;
  /** A TCP port on 127.0.0.1; the service is ready when it accepts a connection. */
  port?: number;
  /** How long to wait for readiness. Default 60 000. */
  timeoutMs?: number;
  cwd?: string;
  maxOutput?: number;
}

export interface ServiceStart {
  name: string;
  handle: string;
  ready: boolean;
  /** Why it is not ready, when it is not. */
  reason?: string;
  /** Set when the process has ended. */
  exit?: number;
  output: string;
  truncated: boolean;
  log: string;
  durationMs: number;
}

export interface WorktreeDiff {
  name: string;
  branch: string;
  base: string;
  /** Tree oid of the worktree as it is now, uncommitted changes included. */
  tree: string;
  /** `M path`, `A path`, `D path`. */
  files: string[];
  patch: string;
  truncated: boolean;
  log?: string;
}

export interface IntegrationResult {
  ok: boolean;
  mode: "merge" | "apply";
  /** Paths the worktree changed. */
  files: string[];
  /** Paths that conflict; for a merge they hold conflict markers and the merge is left in progress. */
  conflicts: string[];
  /** True when a merge stopped on conflicts and waits to be resolved or aborted. */
  inProgress: boolean;
  output: string;
}

/** A path outside the project root, or one that leaves it through a link. */
export class PathError extends Error {
  override readonly name = "PathError";
}

/** How many levels of embedded repositories (inside embedded repositories) the tree oid folds in. */
const EMBEDDED_DEPTH = 4;

/** Git's empty tree. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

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

const unique = () => `${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
/** Events this long after a command of Lether's ended are still its doing. */
const OWN_GRACE_MS = 750;
const MAX_RUNNING_JOBS = 16;

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ host: "127.0.0.1", port });
    const done = (open: boolean) => { socket.destroy(); resolvePromise(open); };
    socket.setTimeout(1000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/**
 * Lether's own writes and command spans for one root. Each thread has its
 * own workbench on the same checkout, and a write by any of them is still
 * Lether's to the one watcher.
 */
interface Ownership {
  /** Root-relative path to the hash of what Lether last wrote there, null for a removal. */
  writes: Map<string, string | null>;
  /** When Lether's own commands ran; end is undefined while one runs. */
  windows: Array<{ start: number; end?: number }>;
}

const ownerships = new Map<string, Ownership>();

function ownershipOf(root: string): Ownership {
  let own = ownerships.get(root);
  if (!own) ownerships.set(root, own = { writes: new Map(), windows: [] });
  return own;
}

export class HostWorkbench {
  /** Absolute, link-resolved project root. */
  readonly root: string;
  /** Where logs, the private index and spilled output live. Outside the repository. */
  readonly stateDir: string;
  /**
   * Variables every command gets on top of the host's environment: the
   * settings' `env`. They count as the starting point, so the shell session
   * does not record them as its own changes or save them with the session.
   */
  baseEnv: Record<string, string> = {};
  /** The exported environment the shell session carries between commands. */
  readonly shellEnv = new ShellEnvironment(() => ({ ...process.env, ...this.baseEnv }));
  /**
   * Directories outside the root that reads may open (`readPaths`, `readFile`), absolute and
   * links resolved, as `physicalRoots` gives them. Whether a call may is the policy's to say.
   * Default: none.
   */
  readRoots: string[] = [];
  private cwdRelative = ".";
  private logCounter = 0;
  private jobCounter = 0;
  private gitDir: string | undefined | null;
  /** The checkout's own git directory, absolute, once asked for. */
  private absoluteGitDir: string | undefined;
  private rootInRepository: { top: string; prefix: string } | undefined;
  private readonly jobs = new Map<string, Job>();
  private readonly worktreeBenches = new Map<string, HostWorkbench>();
  /** What Lether did to this root, shared by every workbench on it in this process. */
  private readonly own: Ownership;
  private watcher: ChangeWatcher | undefined;
  private disposed = false;

  constructor(options: { root: string; stateDir?: string }) {
    this.root = realpathSync(resolve(options.root));
    this.stateDir = options.stateDir ?? join(tmpdir(), "lether", hashContent(this.root));
    mkdirSync(this.stateDir, { recursive: true });
    this.own = ownershipOf(this.root);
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
    const within = (candidate: string) => candidate === this.root || candidate.startsWith(this.root + sep);
    if (!within(absolute)) throw new PathError(`${path} is outside the project root.`);
    // A link inside the root must not lead out of it, a dangling one included: writing through it creates its target.
    const physical = physicalPath(absolute);
    if (physical === undefined || !within(physical)) throw new PathError(`${path} leaves the project root through a link.`);
    return absolute;
  }

  /** A path relative to the root, as tool results print it. */
  relative(path: string, from: string = this.cwdRelative): string {
    return relative(this.root, this.resolve(path, from)).split(sep).join("/") || ".";
  }

  /**
   * The root-relative paths a call on `path` acts on, for the permission
   * policy: the path as named and, when a link leads elsewhere in the
   * project, where it leads, so `notes.txt` linked to `.env` is decided as
   * `.env` too. Throws as `resolve` does.
   */
  decisionPaths(path: string, from: string = this.cwdRelative): string[] {
    const absolute = this.resolve(path, from);
    const named = rootRelative(this.root, absolute);
    const physical = physicalPath(absolute);
    const real = physical === undefined ? named : rootRelative(this.root, physical);
    return real === named ? [named] : [named, real];
  }

  /**
   * A path inside one of the read roots, absolute; undefined for any other. Only reads
   * look there: `resolve`, and so every write, still refuses it.
   */
  private inReadRoot(path: string, from: string): string | undefined {
    if (!this.readRoots.length) return undefined;
    const absolute = isAbsolute(path) ? resolve(path) : resolve(this.root, from, path);
    return readRootOf(this.readRoots, absolute) ? absolute : undefined;
  }

  /**
   * As `decisionPaths`, for a read: a path in a read root is also accepted, as its
   * absolute path and, when a link leads elsewhere in the read root, where it leads.
   */
  readPaths(path: string, from: string = this.cwdRelative): string[] {
    try {
      return this.decisionPaths(path, from);
    } catch (cause) {
      const absolute = this.inReadRoot(path, from);
      if (absolute === undefined) throw cause;
      const physical = physicalPath(absolute)!;
      return physical === absolute ? [absolute] : [absolute, physical];
    }
  }

  /** As `relative`, for a read: a path in a read root is given absolute. */
  readRelative(path: string, from: string = this.cwdRelative): string {
    try {
      return this.relative(path, from);
    } catch (cause) {
      const absolute = this.inReadRoot(path, from);
      if (absolute === undefined) throw cause;
      return absolute;
    }
  }

  /** The file a read opens: inside the root as `resolve` allows, or inside a read root. */
  private readTarget(path: string): string {
    try {
      return this.resolve(path);
    } catch (cause) {
      const absolute = this.inReadRoot(path, this.cwdRelative);
      if (absolute === undefined) throw cause;
      return absolute;
    }
  }

  async exists(path: string): Promise<boolean> {
    return existsSync(this.readTarget(path));
  }

  async readFile(path: string): Promise<string> {
    return readFile(this.readTarget(path), "utf8");
  }

  /** As `readFile`, the bytes as they are: for telling what a file is before treating it as text. */
  async readBytes(path: string): Promise<Buffer> {
    return readFile(this.readTarget(path));
  }

  async writeFile(path: string, content: string): Promise<void> {
    const absolute = this.resolve(path);
    await mkdir(dirname(absolute), { recursive: true });
    this.noteOwnWrite(absolute, content);
    await writeFile(absolute, content, "utf8");
  }

  async removeFile(path: string): Promise<void> {
    const absolute = this.resolve(path);
    this.noteOwnWrite(absolute, null);
    await rm(absolute, { force: true });
  }

  /**
   * Record that Lether itself wrote `content` at an absolute path (null for a
   * removal), so the watcher does not report it as an external change.
   */
  noteOwnWrite(absolute: string, content: string | Uint8Array | null): void {
    const path = inside(this.root, absolute);
    if (path === undefined) return;
    this.own.writes.set(path, content === null ? null : hashContent(Buffer.from(content)));
    if (this.own.writes.size > 4096) this.own.writes.delete(this.own.writes.keys().next().value!);
  }

  // ── commands ───────────────────────────────────────────────────────────

  /** Run a program with an argument list. No shell reads the arguments. */
  run(file: string, args: ReadonlyArray<string>, options: ExecOptions = {}): Promise<ExecResult> {
    return this.spawnBounded(file, args, options, { track: true });
  }

  /** The shell line for a session command: the command, then the trailer that records where it ended. */
  private sessionScript(command: string, markers: { cwd: string; env: string }): string {
    return `${command}\n__lether_exit=$?\npwd -P > ${JSON.stringify(markers.cwd)} 2>/dev/null\n${envCaptureScript(markers.env)}\nexit $__lether_exit`;
  }

  private markers(): { cwd: string; env: string } {
    const id = unique();
    return { cwd: join(this.stateDir, `cwd-${id}`), env: join(this.stateDir, `env-${id}`) };
  }

  /** Take the directory and environment a finished session command left behind. */
  private async absorbMarkers(markers: { cwd: string; env: string }, apply: boolean): Promise<void> {
    if (apply) {
      try {
        const ended = (await readFile(markers.cwd, "utf8")).trim();
        if (ended && (ended === this.root || ended.startsWith(this.root + sep))) {
          this.cwdRelative = relative(this.root, ended).split(sep).join("/") || ".";
        }
        // Read only when the directory was: a command that exited the shell itself left neither.
        this.shellEnv.absorb(parseCapture(await readFile(markers.env, "utf8")));
      } catch {
        // The command exited the shell itself; the session stays as it was.
      }
    }
    await rm(markers.cwd, { force: true });
    await rm(markers.env, { force: true });
  }

  /**
   * Run a shell command line in the session. The directory it ends in and the
   * variables it exports carry over to the next call, as in a terminal. A
   * command past its time limit is killed.
   */
  async exec(command: string, options: ExecOptions = {}): Promise<ExecResult> {
    const markers = this.markers();
    const result = await this.spawnBounded("bash", ["-c", this.sessionScript(command, markers)], options, { track: true, session: true });
    await this.absorbMarkers(markers, true);
    return result;
  }

  /**
   * Run a shell command line in the session, as the shell tool does. A command
   * still running at its time limit is not killed: it moves to the background
   * and its handle comes back with the output so far. Its directory and
   * environment changes then do not carry over.
   */
  async shell(command: string, options: ShellOptions = {}): Promise<ShellOutcome> {
    const maxOutput = options.maxOutput ?? 12_000;
    if (options.background) {
      const info = this.startBackground(command);
      return { background: true, job: await this.readBackground(info.handle, { maxOutput }), reason: "requested" };
    }
    const markers = this.markers();
    const job = this.launch(this.sessionScript(command, markers), { command });
    const closeWindow = this.openWindow();
    const timeoutMs = options.timeoutMs ?? 120_000;
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const outcome = await Promise.race([
      job.done.then(() => "done" as const),
      new Promise<"time">((resolvePromise) => { timer = setTimeout(() => resolvePromise("time"), timeoutMs); }),
      new Promise<"abort">((resolvePromise) => {
        if (options.signal?.aborted) return resolvePromise("abort");
        onAbort = () => resolvePromise("abort");
        options.signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
    clearTimeout(timer);
    if (onAbort) options.signal?.removeEventListener("abort", onAbort);
    closeWindow();

    if (outcome === "time") {
      // It no longer speaks for the session: whatever directory it ends in is its own.
      void job.done.then(() => this.absorbMarkers(markers, false));
      return { background: true, job: await job.read(maxOutput), reason: "time limit" };
    }
    if (outcome === "abort") await job.kill(500);
    this.jobs.delete(job.info.handle);
    await this.absorbMarkers(markers, outcome === "done");
    const read = await job.read(maxOutput);
    const note = outcome === "abort" ? "\ncancelled" : "";
    if (!read.truncated) await rm(read.log, { force: true });
    return {
      background: false,
      result: {
        exit: outcome === "abort" ? 130 : read.exit ?? 130,
        output: read.output + note,
        truncated: read.truncated,
        ...(read.truncated ? { log: read.log } : {}),
        durationMs: read.durationMs,
        timedOut: false,
      },
    };
  }

  /** Start a job in the session's directory and environment. */
  private launch(script: string, spec: { command: string; service?: string; cwd?: string; onOutput?: (chunk: string) => void }): Job {
    if (this.disposed) throw new WorkbenchError("This workbench has been disposed; it starts no more commands.");
    const running = [...this.jobs.values()].filter((job) => job.running).length;
    if (running >= MAX_RUNNING_JOBS) {
      throw new WorkbenchError(`${running} background commands are already running. Stop one (shell with { handle, kill: true }) before starting another.`);
    }
    const handle = `bg_${++this.jobCounter}`;
    const logs = join(this.stateDir, "logs");
    mkdirSync(logs, { recursive: true });
    const cwd = this.resolve(spec.cwd ?? this.cwdRelative, ".");
    const job = new Job({
      handle, command: spec.command, script, cwd, cwdRelative: relative(this.root, cwd).split(sep).join("/") || ".",
      env: this.commandEnv({}, true), log: join(logs, `${handle}-${unique()}.log`),
      ...(spec.service ? { service: spec.service } : {}), ...(spec.onOutput ? { onOutput: spec.onOutput } : {}),
    });
    this.jobs.set(handle, job);
    return job;
  }

  /** Start a command in the background. Its output goes to a log; read it with `readBackground`. */
  startBackground(command: string, options: { cwd?: string } = {}): JobInfo {
    return { ...this.launch(command, { command, ...(options.cwd ? { cwd: options.cwd } : {}) }).info };
  }

  private job(handle: string): Job {
    const job = this.jobs.get(handle);
    if (!job) {
      const known = [...this.jobs.keys()];
      throw new WorkbenchError(`There is no background command ${handle}.${known.length ? ` Known: ${known.join(", ")}.` : " None is running."}`);
    }
    return job;
  }

  /** What a background command printed since the last read, and whether it still runs. */
  readBackground(handle: string, options: { maxOutput?: number } = {}): Promise<JobRead> {
    return this.job(handle).read(options.maxOutput ?? 12_000);
  }

  /** Stop a background command and its whole process group. */
  async killBackground(handle: string, options: { maxOutput?: number } = {}): Promise<JobRead> {
    const job = this.job(handle);
    await job.kill();
    return job.read(options.maxOutput ?? 12_000);
  }

  /** Background commands and services, running and ended. */
  backgroundJobs(): JobInfo[] {
    return [...this.jobs.values()].map((job) => ({ ...job.info }));
  }

  /** The original command of a background job, for permission checks on reads and kills. */
  jobCommand(handle: string): string | undefined {
    return this.jobs.get(handle)?.info.command;
  }

  // ── services ───────────────────────────────────────────────────────────

  /**
   * Start a long-running service (a dev server) in the background and wait
   * until it is ready: its output matches `readyPattern`, or `port` accepts a
   * connection, or, with neither, it is still running after a second. One
   * that ends or is not ready in time is stopped and reported.
   */
  async startService(options: ServiceOptions): Promise<ServiceStart> {
    checkRefName("Service name", options.name);
    const existing = [...this.jobs.values()].find((job) => job.info.service === options.name && job.running);
    if (existing) throw new WorkbenchError(`Service ${options.name} is already running as ${existing.info.handle}. Stop it first to restart it.`);
    let pattern: RegExp | undefined;
    if (options.readyPattern !== undefined) {
      try { pattern = new RegExp(options.readyPattern); } catch (cause) {
        throw new WorkbenchError(`readyPattern is not a valid regular expression: ${cause instanceof Error ? cause.message : String(cause)}`);
      }
    }
    if (options.port !== undefined && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) {
      throw new WorkbenchError(`port ${options.port} is not a TCP port.`);
    }
    let seen = "";
    let matched = false;
    const job = this.launch(options.command, {
      command: options.command, service: options.name, ...(options.cwd ? { cwd: options.cwd } : {}),
      onOutput: (chunk) => {
        if (!pattern || matched) return;
        // Keep a window big enough for a line split across chunks, small enough to match cheaply.
        seen = (seen + chunk).slice(-16_384);
        if (pattern.test(seen)) matched = true;
      },
    });
    const timeoutMs = options.timeoutMs ?? 60_000;
    const deadline = Date.now() + timeoutMs;
    let ready = false;
    let reason: string | undefined;
    for (;;) {
      if (pattern && matched) { ready = true; break; }
      if (!job.running) { reason = `it exited with ${job.info.exit} before it was ready`; break; }
      if (options.port !== undefined && (await portOpen(options.port))) { ready = true; break; }
      if (!pattern && options.port === undefined && Date.now() - job.info.startedAt >= 1000) { ready = true; break; }
      if (Date.now() >= deadline) { reason = `it was not ready after ${timeoutMs} ms, so it was stopped`; break; }
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    }
    if (!ready && job.running) await job.kill(1000);
    const read = await job.read(options.maxOutput ?? 12_000);
    return {
      name: options.name, handle: job.info.handle, ready, ...(reason ? { reason } : {}),
      ...(read.running ? {} : { exit: read.exit! }),
      output: read.output, truncated: read.truncated, log: read.log, durationMs: read.durationMs,
    };
  }

  /** Services started with `startService`, running and ended. */
  services(): JobInfo[] {
    return this.backgroundJobs().filter((job) => job.service !== undefined);
  }

  /** The newest job of a service. */
  serviceHandle(name: string): string | undefined {
    return [...this.jobs.values()].reverse().find((job) => job.info.service === name)?.info.handle;
  }

  async stopService(name: string): Promise<JobRead> {
    const handle = this.serviceHandle(name);
    if (!handle) throw new WorkbenchError(`There is no service named ${name}.`);
    return this.killBackground(handle);
  }

  // ── process plumbing ───────────────────────────────────────────────────

  /**
   * The environment the next shell command gets, for the permission policy:
   * which programs its names find on PATH, and which configuration they read.
   */
  sessionEnvironment(): NodeJS.ProcessEnv {
    return this.commandEnv(undefined, true);
  }

  /** The environment of a command: the session's exports when it is a session command, never NODE_TEST_CONTEXT. */
  private commandEnv(extra: Record<string, string> | undefined, session: boolean): NodeJS.ProcessEnv {
    const host = { ...process.env, ...this.baseEnv };
    const base = session ? this.shellEnv.apply(host) : host;
    const env: NodeJS.ProcessEnv = { ...base, ...extra, LETHER: "1" };
    // Inherited from a parent `node --test`, this makes a child `node --test`
    // exit 0 whatever its tests did. A check must never pass for that reason.
    delete env.NODE_TEST_CONTEXT;
    return env;
  }

  /** Mark a span in which file changes are Lether's own. Returns the function that ends it. */
  private openWindow(): () => void {
    const window: { start: number; end?: number } = { start: Date.now() };
    this.own.windows.push(window);
    const cutoff = Date.now() - 60_000;
    while (this.own.windows.length > 256 || (this.own.windows[0]?.end !== undefined && this.own.windows[0].end < cutoff)) this.own.windows.shift();
    return () => { window.end = Date.now(); };
  }

  private inOwnWindow(at: number): boolean {
    return this.own.windows.some((window) => window.start - 50 <= at && (window.end === undefined || at <= window.end + OWN_GRACE_MS));
  }

  private spawnBounded(file: string, args: ReadonlyArray<string>, options: ExecOptions, mode: { track?: boolean; session?: boolean } = {}): Promise<ExecResult> {
    const started = Date.now();
    const cwd = this.resolve(options.cwd ?? this.cwdRelative, ".");
    const timeoutMs = options.timeoutMs ?? 120_000;
    const maxOutput = options.maxOutput ?? 12_000;
    const env = this.commandEnv(options.env, mode.session === true);
    const closeWindow = mode.track ? this.openWindow() : () => {};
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
      let finished = false;
      const finish = async (exit: number, note?: string) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        closeWindow();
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

  private async git(args: ReadonlyArray<string>, privateIndex = true, track = false): Promise<ExecResult> {
    await this.ensureGit();
    return this.spawnBounded("git", args, {
      cwd: ".",
      env: privateIndex ? this.gitEnv() : this.gitDir ? { GIT_DIR: this.gitDir, GIT_WORK_TREE: this.root } : {},
      maxOutput: 200_000,
    }, { track });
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
    const outer = tree.output.trim();
    // A directory with a repository of its own is recorded as a gitlink (its HEAD), which does
    // not change when files in it do; its files are folded in instead. One call when there are none.
    const links = await this.embeddedRepositories(this.gitEnv(), this.root);
    return links.length ? this.foldEmbedded(outer, ".", links, 1) : outer;
  }

  // ── embedded repositories in the tree oid ──────────────────────────────

  /**
   * Paths, relative to `dir`, of the gitlink entries (mode 160000) in the
   * index `env` names, less the submodules `.gitmodules` lists there: the
   * directories git saw as repositories of their own. The index is streamed,
   * so a large one costs no memory.
   */
  private embeddedRepositories(env: Record<string, string>, dir: string): Promise<string[]> {
    const submodules = new Set<string>();
    try {
      const text = readFileSync(join(dir, ".gitmodules"), "utf8");
      for (const match of text.matchAll(/^\s*path\s*=\s*(.+?)\s*$/gm)) submodules.add(match[1]!);
    } catch { /* no submodules */ }
    return new Promise((resolvePromise, reject) => {
      const child = spawn("git", ["ls-files", "--stage", "-z"], { cwd: dir, env: this.commandEnv(env, false), stdio: ["ignore", "pipe", "pipe"] });
      const found: string[] = [];
      let rest = "";
      let errors = "";
      const take = (entry: string) => {
        // "<mode> <oid> <stage>\t<path>"
        if (!entry.startsWith("160000 ")) return;
        const path = entry.slice(entry.indexOf("\t") + 1);
        if (path && !submodules.has(path)) found.push(path);
      };
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        const entries = (rest + chunk).split("\0");
        rest = entries.pop() ?? "";
        for (const entry of entries) take(entry);
      });
      child.stderr.on("data", (chunk: Buffer) => { if (errors.length < 2000) errors += chunk.toString("utf8"); });
      child.on("error", reject);
      child.on("close", (code) => {
        if (rest) take(rest);
        if (code === 0) resolvePromise(found);
        else reject(new Error(`git ls-files failed: ${errors.trim()}`));
      });
    });
  }

  /** The repository's git directory, absolute: where the objects of folded trees are written. */
  private async objectsGitDir(): Promise<string> {
    await this.ensureGit();
    if (this.gitDir) return this.gitDir;
    if (this.absoluteGitDir) return this.absoluteGitDir;
    const probe = await this.spawnBounded("git", ["rev-parse", "--absolute-git-dir"], { cwd: "." });
    if (probe.exit !== 0) throw new Error(`git rev-parse failed: ${probe.output.trim()}`);
    return (this.absoluteGitDir = probe.output.trim());
  }

  /** The top of the work tree the root's index describes, and the root's path under it ("" or "dir/"). */
  private async repositoryTop(): Promise<{ top: string; prefix: string }> {
    await this.ensureGit();
    if (this.gitDir) return { top: this.root, prefix: "" };
    if (this.rootInRepository) return this.rootInRepository;
    const probe = await this.spawnBounded("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd: "." });
    if (probe.exit !== 0) throw new Error(`git rev-parse failed: ${probe.output.trim()}`);
    const [top = this.root, prefix = ""] = probe.output.split("\n");
    return (this.rootInRepository = { top: top.trim(), prefix: prefix.trim() });
  }

  private async gitIn(rel: string,env: Record<string, string>, args: ReadonlyArray<string>): Promise<string> {
    const result = await this.spawnBounded("git", args, { cwd: rel, env, maxOutput: 200_000 });
    if (result.exit !== 0) throw new Error(`git ${args[0]} failed in ${rel}: ${result.output.trim()}`);
    return result.output.trim();
  }

  /**
   * The tree of the embedded repository at `rel` (relative to the root) as
   * its files are now, written into this repository's objects through an
   * index of its own; its own embedded repositories are folded in the same
   * way, down to EMBEDDED_DEPTH levels.
   */
  private async embeddedTree(rel: string, depth: number): Promise<string> {
    const dir = join(this.root, rel);
    await mkdir(join(this.stateDir, "embedded"), { recursive: true });
    const env = {
      GIT_DIR: await this.objectsGitDir(),
      GIT_WORK_TREE: dir,
      GIT_INDEX_FILE: join(this.stateDir, "embedded", `${hashContent(rel)}.index`),
    };
    await this.gitIn(rel, env, ["add", "-A", "."]);
    const tree = await this.gitIn(rel, env, ["write-tree"]);
    if (depth >= EMBEDDED_DEPTH) return tree;
    const links = await this.embeddedRepositories(env, dir);
    return links.length ? this.foldEmbedded(tree, rel, links, depth + 1) : tree;
  }

  /** `tree` (the tree at `rel`) with each gitlink in `links` replaced by the embedded repository's files. */
  private async foldEmbedded(tree: string, rel: string, links: ReadonlyArray<string>, depth: number): Promise<string> {
    const subtrees: Array<[string, string]> = [];
    for (const link of links) subtrees.push([link, await this.embeddedTree(rel === "." ? link : `${rel}/${link}`, depth)]);
    const index = join(this.stateDir, "embedded", `${hashContent(`compose:${rel}`)}.index`);
    await rm(index, { force: true });
    // The root's tree is the whole repository's when the root is a directory inside it: paths
    // given to update-index are read from the root, a --prefix from the top of the repository.
    const { top, prefix } = rel === "." ? await this.repositoryTop() : { top: join(this.root, rel), prefix: "" };
    const env = { GIT_DIR: await this.objectsGitDir(), GIT_WORK_TREE: top, GIT_INDEX_FILE: index };
    await this.gitIn(rel, env, ["read-tree", tree]);
    await this.gitIn(rel, env, ["update-index", "--force-remove", "--", ...links]);
    for (const [link, subtree] of subtrees) {
      if (subtree !== EMPTY_TREE) await this.gitIn(rel, env, ["read-tree", `--prefix=${prefix}${link}/`, subtree]);
    }
    return this.gitIn(rel, env, ["write-tree"]);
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
    const checkout = await this.git(["checkout-index", "-a", "-f"], true, true);
    if (checkout.exit !== 0) throw new Error(`git checkout-index failed: ${checkout.output.trim()}`);
    const clean = await this.git(["clean", "-fdq"], true, true);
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

  // ── worktrees ──────────────────────────────────────────────────────────

  private plainGit(args: ReadonlyArray<string>, options: { track?: boolean; env?: Record<string, string>; maxOutput?: number } = {}): Promise<ExecResult> {
    return this.spawnBounded("git", args, { cwd: ".", maxOutput: options.maxOutput ?? 200_000, ...(options.env ? { env: options.env } : {}) }, { track: options.track ?? false });
  }

  private async requireRepository(what: string): Promise<void> {
    if (!(await this.isRepository())) {
      throw new WorkbenchError(`${what} needs a git repository, and ${this.root} is not one. Run git init and make a first commit, or work in the one checkout.`);
    }
  }

  /** Identity for commits Lether makes, used only when the repository has none configured. */
  private async commitIdentity(): Promise<Record<string, string>> {
    const configured = await this.plainGit(["config", "--get", "user.email"]);
    if (configured.exit === 0 && configured.output.trim()) return {};
    return { GIT_AUTHOR_NAME: "Lether", GIT_AUTHOR_EMAIL: "lether@localhost", GIT_COMMITTER_NAME: "Lether", GIT_COMMITTER_EMAIL: "lether@localhost" };
  }

  private worktreePath(name: string): string {
    return join(this.stateDir, "worktrees", name);
  }

  private worktreeState(name: string): string {
    return join(this.stateDir, "worktree-state", name);
  }

  private async worktreeMeta(name: string): Promise<WorktreeMeta> {
    try {
      return JSON.parse(await readFile(join(this.worktreeState(name), "meta.json"), "utf8")) as WorktreeMeta;
    } catch {
      throw new WorkbenchError(`There is no Lether worktree named ${name}.`);
    }
  }

  /**
   * A git worktree under `<stateDir>/worktrees/<name>` on branch
   * `lether/<session>/<name>`, branched from `from` (default HEAD). Asking
   * again for the same name returns the same checkout. Uncommitted changes in
   * this checkout are not carried into it.
   */
  async createWorktree(options: { name: string; session: string; from?: string }): Promise<HostWorkbench> {
    await this.requireRepository("A worktree");
    const name = checkRefName("Worktree name", options.name);
    const session = checkRefName("Session", options.session);
    const branch = `lether/${session}/${name}`;
    const open = this.worktreeBenches.get(name);
    if (open) {
      const meta = await this.worktreeMeta(name);
      if (meta.branch !== branch) throw new WorkbenchError(`Worktree ${name} exists on ${meta.branch}, not ${branch}.`);
      return open;
    }
    const path = this.worktreePath(name);
    if (existsSync(path)) {
      const meta = await this.worktreeMeta(name);
      if (meta.branch !== branch) throw new WorkbenchError(`Worktree ${name} exists on ${meta.branch}, not ${branch}.`);
      return this.openWorktree(name);
    }
    const from = options.from ?? "HEAD";
    if (from.startsWith("-")) throw new WorkbenchError(`${from} is not a commit.`);
    const base = await this.plainGit(["rev-parse", "--verify", "--quiet", "--end-of-options", `${from}^{commit}`]);
    if (base.exit !== 0) throw new WorkbenchError(`${from} does not name a commit${from === "HEAD" ? " (the repository has no commits yet)" : ""}.`);
    const baseOid = base.output.trim();
    mkdirSync(join(this.stateDir, "worktrees"), { recursive: true });
    const exists = (await this.plainGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).exit === 0;
    const added = await this.plainGit(exists ? ["worktree", "add", "--quiet", path, branch] : ["worktree", "add", "--quiet", "-b", branch, path, baseOid]);
    if (added.exit !== 0) throw new WorkbenchError(`git worktree add failed: ${added.output.trim()}`);
    mkdirSync(this.worktreeState(name), { recursive: true });
    const meta: WorktreeMeta = { name, session, branch, base: baseOid };
    await writeFile(join(this.worktreeState(name), "meta.json"), JSON.stringify(meta), "utf8");
    return this.openWorktree(name);
  }

  private openWorktree(name: string): HostWorkbench {
    let bench = this.worktreeBenches.get(name);
    if (!bench) {
      // Its own state directory: a shared private index would mix the two trees' oids.
      bench = new HostWorkbench({ root: this.worktreePath(name), stateDir: this.worktreeState(name) });
      bench.baseEnv = this.baseEnv;
      bench.readRoots = this.readRoots;
      this.worktreeBenches.set(name, bench);
    }
    return bench;
  }

  /** The workbench of an existing Lether worktree. */
  async worktree(name: string): Promise<HostWorkbench> {
    await this.requireRepository("A worktree");
    await this.worktreeMeta(checkRefName("Worktree name", name));
    if (!existsSync(this.worktreePath(name))) throw new WorkbenchError(`Worktree ${name} is recorded but its directory is gone. Remove it and create it again.`);
    return this.openWorktree(name);
  }

  /** Worktrees Lether made for this checkout. */
  async listWorktrees(): Promise<WorktreeInfo[]> {
    await this.requireRepository("Listing worktrees");
    const listed = await this.plainGit(["worktree", "list", "--porcelain"]);
    if (listed.exit !== 0) throw new WorkbenchError(`git worktree list failed: ${listed.output.trim()}`);
    const dir = join(this.stateDir, "worktrees");
    const real = existsSync(dir) ? realpathSync(dir) : dir;
    const out: WorktreeInfo[] = [];
    for (const entry of parseWorktreeList(listed.output)) {
      const name = inside(real, entry.path) ?? inside(dir, entry.path);
      if (!name || name.includes("/")) continue;
      let meta: WorktreeMeta | undefined;
      try { meta = await this.worktreeMeta(name); } catch { /* made by hand under our directory */ }
      out.push({
        name, path: entry.path,
        ...(entry.branch ? { branch: entry.branch } : {}), ...(entry.head ? { head: entry.head } : {}),
        ...(meta ? { base: meta.base, session: meta.session } : {}),
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Remove a worktree, stopping what runs in it. The branch is kept unless `deleteBranch`. */
  async removeWorktree(name: string, options: { deleteBranch?: boolean } = {}): Promise<void> {
    await this.requireRepository("Removing a worktree");
    checkRefName("Worktree name", name);
    const meta = await this.worktreeMeta(name);
    await this.worktreeBenches.get(name)?.dispose();
    this.worktreeBenches.delete(name);
    const path = this.worktreePath(name);
    if (existsSync(path)) {
      const removed = await this.plainGit(["worktree", "remove", "--force", path]);
      if (removed.exit !== 0) throw new WorkbenchError(`git worktree remove failed: ${removed.output.trim()}`);
    }
    await this.plainGit(["worktree", "prune"]);
    if (options.deleteBranch) {
      const deleted = await this.plainGit(["branch", "-D", meta.branch]);
      if (deleted.exit !== 0) throw new WorkbenchError(`The worktree is gone, but its branch could not be deleted: ${deleted.output.trim()}`);
    }
    await rm(this.worktreeState(name), { recursive: true, force: true });
  }

  /** What a worktree changed since it branched, uncommitted changes included. */
  async worktreeDiff(name: string, options: { maxOutput?: number } = {}): Promise<WorktreeDiff> {
    const bench = await this.worktree(name);
    const meta = await this.worktreeMeta(name);
    const baseTree = (await this.plainGit(["rev-parse", `${meta.base}^{tree}`])).output.trim();
    const tree = await bench.treeOid();
    const files = await this.changedBetween(baseTree, tree);
    const patch = await this.plainGit(["diff-tree", "-p", "-r", "--no-renames", baseTree, tree], { maxOutput: options.maxOutput ?? 40_000 });
    return {
      name, branch: meta.branch, base: meta.base, tree, files,
      patch: patch.output, truncated: patch.truncated, ...(patch.log ? { log: patch.log } : {}),
    };
  }

  /**
   * Bring a worktree's work into this checkout.
   *
   * `apply` puts its changes (committed or not) into the working tree
   * without committing; it applies all or nothing, and names the files that
   * do not apply. `merge` commits what is pending in the worktree, then
   * merges its branch into the checked-out branch; on conflicts the merge is
   * left in progress with markers in the files, for the caller to resolve or
   * abort with `abortMerge`.
   */
  async integrateWorktree(name: string, options: { mode?: "merge" | "apply"; message?: string } = {}): Promise<IntegrationResult> {
    const mode = options.mode ?? "merge";
    const diff = await this.worktreeDiff(name, { maxOutput: 1000 });
    const meta = await this.worktreeMeta(name);
    if (!diff.files.length) return { ok: true, mode, files: [], conflicts: [], inProgress: false, output: `Worktree ${name} has no changes.` };
    const identity = await this.commitIdentity();

    if (mode === "apply") {
      const baseTree = (await this.plainGit(["rev-parse", `${meta.base}^{tree}`])).output.trim();
      const file = join(this.stateDir, `integrate-${unique()}.patch`);
      try {
        // Straight to a file: a large binary patch must not pass through the bounded output.
        const written = await this.plainGit(["diff-tree", "-p", "-r", "--binary", "--no-renames", `--output=${file}`, baseTree, diff.tree]);
        if (written.exit !== 0) return { ok: false, mode, files: diff.files, conflicts: [], inProgress: false, output: `Could not make the patch: ${written.output.trim()}` };
        const check = await this.plainGit(["apply", "--check", "--binary", file]);
        if (check.exit !== 0) {
          return { ok: false, mode, files: diff.files, conflicts: applyConflicts(check.output), inProgress: false, output: `Nothing was applied.\n${check.output.trim()}` };
        }
        const applied = await this.plainGit(["apply", "--binary", file], { track: true });
        return { ok: applied.exit === 0, mode, files: diff.files, conflicts: applied.exit === 0 ? [] : applyConflicts(applied.output), inProgress: false, output: applied.output.trim() };
      } finally {
        await rm(file, { force: true });
      }
    }

    const bench = await this.worktree(name);
    const status = await bench.plainGit(["status", "--porcelain"]);
    if (status.output.trim()) {
      const add = await bench.plainGit(["add", "-A"]);
      const commit = await bench.plainGit(["commit", "--quiet", "--no-verify", "-m", options.message ?? `Work from worktree ${name}`], { env: identity });
      if (add.exit !== 0 || commit.exit !== 0) {
        return { ok: false, mode, files: diff.files, conflicts: [], inProgress: false, output: `Could not commit the worktree's changes: ${(add.output + commit.output).trim()}` };
      }
    }
    const merged = await this.plainGit(["merge", "--no-ff", "--no-edit", "-m", options.message ?? `Merge ${meta.branch}`, meta.branch], { track: true, env: identity });
    if (merged.exit === 0) return { ok: true, mode, files: diff.files, conflicts: [], inProgress: false, output: merged.output.trim() };
    const unmerged = await this.plainGit(["diff", "--name-only", "--diff-filter=U"]);
    const conflicts = unmerged.output.split("\n").map((line) => line.trim()).filter(Boolean).sort();
    const inProgress = (await this.plainGit(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"])).exit === 0;
    return { ok: false, mode, files: diff.files, conflicts, inProgress, output: merged.output.trim() };
  }

  /** Abandon a merge that stopped on conflicts. */
  async abortMerge(): Promise<void> {
    await this.requireRepository("Aborting a merge");
    const aborted = await this.plainGit(["merge", "--abort"], { track: true });
    if (aborted.exit !== 0) throw new WorkbenchError(`git merge --abort failed: ${aborted.output.trim()}`);
  }

  // ── external changes ───────────────────────────────────────────────────

  /**
   * Be told about edits made to the checkout from outside Lether, and about
   * branch switches. Events are debounced and batched. Writes through this
   * workbench and changes made while one of its own commands was running are
   * not reported. Returns the function that unsubscribes.
   */
  onExternalChange(listener: ExternalChangeListener, options: { debounceMs?: number } = {}): () => void {
    if (this.disposed) throw new WorkbenchError("This workbench has been disposed.");
    this.watcher ??= new ChangeWatcher({
      root: this.root,
      skip: [this.stateDir, ...(existsSync(this.stateDir) ? [realpathSync(this.stateDir)] : [])],
      debounceMs: options.debounceMs ?? 300,
      ownWindow: (at) => this.inOwnWindow(at),
      isOwn: async (path, at) => {
        if (this.inOwnWindow(at)) return true;
        if (!this.own.writes.has(path)) return false;
        const expected = this.own.writes.get(path);
        let actual: string | null;
        try { actual = hashContent(await readFile(join(this.root, path))); } catch { actual = null; }
        if (actual === expected) return true;
        this.own.writes.delete(path);
        return false;
      },
      ignored: (paths) => this.ignoredPaths(paths),
      branch: async () => {
        if (!(await this.isRepository())) return undefined;
        const ref = await this.plainGit(["symbolic-ref", "--short", "-q", "HEAD"]);
        return ref.exit === 0 ? ref.output.trim() || undefined : undefined;
      },
      headFile: async () => {
        if (!(await this.isRepository())) return undefined;
        const head = await this.plainGit(["rev-parse", "--path-format=absolute", "--git-path", "HEAD"]);
        if (head.exit !== 0) return undefined;
        const path = head.output.trim();
        return inside(this.root, path) === undefined ? path : undefined;
      },
    });
    return this.watcher.subscribe(listener);
  }

  /** For tests and callers that need to know watching has begun. */
  async watching(): Promise<void> {
    await this.watcher?.ready();
  }

  private async ignoredPaths(paths: string[]): Promise<Set<string>> {
    const ignored = new Set<string>();
    if (!(await this.isRepository())) return ignored;
    for (let at = 0; at < paths.length; at += 200) {
      const chunk = paths.slice(at, at + 200);
      const checked = await this.plainGit(["check-ignore", "-z", "--", ...chunk]);
      if (checked.exit !== 0) continue;
      for (const path of checked.output.split("\0")) if (path) ignored.add(path);
    }
    return ignored;
  }

  // ── lifetime ───────────────────────────────────────────────────────────

  /** Stop watching and kill every background command and service, here and in worktrees. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.watcher?.close();
    this.watcher = undefined;
    await Promise.all([...this.jobs.values()].map((job) => job.kill(1000)));
    await Promise.all([...this.worktreeBenches.values()].map((bench) => bench.dispose()));
  }

  get isDisposed(): boolean {
    return this.disposed;
  }
}
