import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Run } from "station-signal";
import type { FoundryObserver } from "./observability.js";
import type { LeftRuns, OpenWork, OwedRuns } from "./run-queue.js";
import { RunWaits } from "./run-waits.js";
import type { UncaughtError } from "./uncaught.js";
import { executionEvents, type DaemonCommand, type DaemonInit, type DaemonResponse, type ExecutionAgent, type GivenToFactories } from "./execution-protocol.js";

/** The daemon went away (disconnected or exited) with requests still pending. */
export class DaemonDisconnectedError extends Error {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  /** The end of what the daemon wrote to stderr, with known secret values masked. */
  readonly stderrTail: string;
  constructor(exitCode: number | null, signal: NodeJS.Signals | null, stderrTail: string) {
    const how = exitCode !== null ? ` (exit code ${exitCode})` : signal ? ` (signal ${signal})` : "";
    super(`Foundry execution daemon disconnected${how}. A pending mutation may have completed; inspect state before retrying.`);
    this.name = "DaemonDisconnectedError";
    this.exitCode = exitCode;
    this.signal = signal;
    this.stderrTail = stderrTail;
  }
}

const STDERR_TAIL_BYTES = 4096;
const SECRET_NAME = /(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i;

/** @internal Mask the values of secret-looking variables (keys, tokens, passwords) before keeping the daemon's output. */
export function redactor(env: Record<string, string | undefined>, given: GivenToFactories = {}, more: Iterable<string> = []): (text: string) => string {
  const values = [...new Set([...secretsOf(env), ...secretsGiven(given), ...more])].sort((a, b) => b.length - a.length);
  return (text) => values.reduce((out, value) => out.split(value).join("[redacted]"), text);
}

/** @internal */
export function secretsOf(env: Record<string, unknown>): string[] {
  return Object.entries(env)
    .map(([name, value]) => [name, String(value ?? "")] as const)
    .filter(([name, value]) => value.length >= 8 && SECRET_NAME.test(name))
    .map(([, value]) => value);
}

/** @internal */
export function secretsGiven(given: GivenToFactories): string[] {
  return Object.values(given).flatMap((factories) => Object.values(factories).flatMap(secretsOf));
}

/** What starts runs and knows them. The managed daemon does, or the runtime's own process. */
export interface ExecutionBackend {
  readonly processId: number | undefined;
  /** Answers what the queue still held of the process before. */
  initialize(agents: ExecutionAgent[], given?: GivenToFactories): Promise<LeftRuns>;
  /** Take in agents while it runs. Those with a route that is known take the place of the earlier ones, for runs that start from now on. */
  define(agents: ExecutionAgent[], given: GivenToFactories): Promise<void>;
  /** Settles when it stops, and rejects when it goes away unasked. */
  start(): Promise<void>;
  stop(options?: { graceful: boolean; timeoutMs: number }): Promise<void>;
  triggerSignal(name: string, input: unknown, options?: { parked?: boolean }): Promise<string>;
  /** Make a parked run due, with the input it should start from. False when it is no longer pending. */
  releaseRun(id: string, input: unknown): Promise<boolean>;
  getRun(id: string): Promise<Run | null>;
  listAllRuns(options?: { signalName?: string; live?: boolean }): Promise<Run[]>;
  /** Asked before anything is started: it goes through all runs that are kept, so it may take longer than others. */
  owedRuns(open: OpenWork): Promise<OwedRuns>;
  cancel(id: string): Promise<boolean>;
  /** Settles a waiting run that something else stands in for, without a word to who follows runs. */
  dropRun(id: string, reason: string): Promise<void>;
  /** Removes an agent's ended runs, with the messages and results they hold. */
  forgetRuns(signalName: string | undefined, agentId: string): Promise<void>;
  ping(): Promise<boolean>;
  waitForRun(id: string, options?: { timeoutMs?: number }): Promise<Run | null>;
}

export type ExecutionBackendOptions = Pick<DaemonInit, "rootDir" | "runner"> & {
  /** What every run finds in its environment. */
  readonly env: Record<string, string>;
  readonly observer: FoundryObserver;
  /** Hears of errors that nobody caught in the processes and threads of the backend, which go on. */
  readonly uncaught: (error: UncaughtError) => void;
  /** Hears of a run whose process is gone, or that its thread is rid of. */
  readonly gone: (runId: string) => void;
};

/** The environment for a process of Foundry's own: without what would load code into it. */
export function processEnvironment(env: Record<string, string | undefined>): Record<string, string | undefined> {
  const clean = { ...env };
  for (const name of ["NODE_OPTIONS", "LD_PRELOAD", "LD_LIBRARY_PATH", "DYLD_INSERT_LIBRARIES"]) delete clean[name];
  return clean;
}

export function executionEntry(name: string): string {
  const built = fileURLToPath(new URL(`./${name}.js`, import.meta.url));
  return existsSync(built) ? built : fileURLToPath(new URL(`./${name}.ts`, import.meta.url));
}
/** Private transport. Foundry never constructs or runs a SignalRunner. */
export class FoundryExecutionBackend implements ExecutionBackend {
  private child?: ChildProcess;
  private directory?: string;
  private sequence = 0;
  private stopped = false;
  private stopping?: Promise<void>;
  private readonly pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  private loopResolve?: () => void;
  private loopReject?: (error: Error) => void;
  private loop?: Promise<void>;
  private stderrTail = "";
  private redact: (text: string) => string = (text) => text;
  private readonly waits = new RunWaits();
  constructor(private readonly options: ExecutionBackendOptions) {}
  get processId(): number | undefined { return this.child?.pid; }
  async initialize(agents: ExecutionAgent[], given: GivenToFactories = {}): Promise<LeftRuns> {
    if (this.child || this.stopped) throw new Error("Execution backend cannot be initialized twice.");
    this.directory = await mkdtemp(join(tmpdir(), "glove-foundry-daemon-"));
    if (this.stopped) {
      await rm(this.directory, { recursive: true, force: true });
      throw new Error("The runtime was stopped while it started.");
    }
    const env = processEnvironment({ ...process.env, ...this.options.env });
    const child = this.child = fork(executionEntry("execution-daemon"), [], {
      cwd: this.options.rootDir, env, serialization: "advanced",
      execArgv: ["--import", import.meta.resolve("tsx")], stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    // Keep raw daemon diagnostics out of retained Foundry events; errors at this
    // boundary are deliberately generic. The parent never receives credentials.
    // Only the end of stderr is kept, masked, for the error when the daemon goes away.
    this.redact = redactor(env, given);
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderrTail = this.redact((this.stderrTail + chunk.toString("utf8")).slice(-STDERR_TAIL_BYTES * 2)).slice(-STDERR_TAIL_BYTES);
    });
    this.loop = new Promise<void>((resolve, reject) => { this.loopResolve = resolve; this.loopReject = reject; });
    void this.loop.catch(() => {});
    child.on("message", (message: DaemonResponse) => {
      if ("event" in message) {
        if (executionEvents.includes(message.event)) {
          const handler = this.options.observer[message.event] as (value: unknown) => void;
          handler.call(this.options.observer, message.value);
          if (message.event === "onRunCompleted" || message.event === "onRunFailed" || message.event === "onRunCancelled") this.waits.over((message.value as { run: Run }).run.id);
        }
        return;
      }
      if ("uncaught" in message) {
        this.options.uncaught(message.uncaught);
        return;
      }
      if ("gone" in message) {
        this.options.gone(message.gone);
        return;
      }
      const request = this.pending.get(message.id);
      if (!request) return;
      clearTimeout(request.timer); this.pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error)); else request.resolve(message.value);
    });
    const failed = () => {
      const error = new DaemonDisconnectedError(child.exitCode, child.signalCode, this.stderrTail);
      // Going away unasked is a crash: say why on the host's stderr, masked, so it can be diagnosed.
      if (!this.stopped && error.stderrTail) process.stderr.write(`${error.message}\nThe daemon's last output:\n${error.stderrTail}\n`);
      for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
      this.pending.clear();
      if (this.stopped) this.loopResolve?.(); else this.loopReject?.(error);
    };
    child.once("error", failed); child.once("exit", failed); child.once("disconnect", failed);
    try {
      return await this.request<LeftRuns>({ method: "init", options: {
        rootDir: this.options.rootDir, directory: this.directory, loader: executionEntry("execution-loader"),
        agents, given, runner: this.options.runner,
      } }, 60000);
    } catch (error) { await this.stop(); throw error; }
  }
  private request<T>(command: DaemonCommand, timeout = 30000): Promise<T> {
    if (!this.child?.connected || (this.stopped && command.method !== "stop")) return Promise.reject(new Error("Execution daemon is unavailable."));
    const id = ++this.sequence;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("Execution daemon request timed out. Its outcome may be unknown; do not automatically retry mutations.")); }, timeout);
      this.pending.set(id, { resolve: value => resolve(value as T), reject, timer });
      this.child!.send({ id, command }, error => {
        if (error) { clearTimeout(timer); this.pending.delete(id); reject(new Error("Execution daemon request could not be delivered.")); }
      });
    });
  }
  start(): Promise<void> { return this.loop ?? Promise.reject(new Error("Execution backend is not initialized.")); }
  stop(_options?: { graceful: boolean; timeoutMs: number }): Promise<void> {
    if (this.stopping) return this.stopping;
    this.stopped = true;
    this.stopping = (async () => {
      const child = this.child;
      try {
        if (child) {
          try {
            if (child.connected) await this.request({ method: "stop" }, 15000);
          } catch (error) {
            // Asked to stop, the daemon going away is the stop finishing (#208). Its own
            // "stop failed" answer, or no answer while still connected, still throws.
            if (!(error instanceof DaemonDisconnectedError)) throw error;
          } finally {
            if (child.exitCode === null && child.signalCode === null) {
              await new Promise<void>(resolve => {
                const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
                child.once("exit", () => { clearTimeout(timer); resolve(); });
                if (child.connected) child.disconnect();
              });
            }
          }
        }
      } finally {
        if (this.directory) await rm(this.directory, { recursive: true, force: true });
      }
    })();
    return this.stopping;
  }
  async define(agents: ExecutionAgent[], given: GivenToFactories): Promise<void> {
    const [before, added] = [this.redact, redactor({}, given)];
    this.redact = (text) => added(before(text));
    await this.request({ method: "define", agents, given }, 60000);
  }
  triggerSignal(name: string, input: unknown, options: { parked?: boolean } = {}): Promise<string> {
    return this.request({ method: "trigger", name, input, ...(options.parked ? { parked: true } : {}) });
  }
  releaseRun(id: string, input: unknown): Promise<boolean> { return this.request({ method: "release", id, input }); }
  getRun(id: string): Promise<Run | null> { return this.request({ method: "get", id }); }
  listAllRuns(options: { signalName?: string; live?: boolean } = {}): Promise<Run[]> { return this.request({ method: "list", ...options }); }
  owedRuns(open: OpenWork): Promise<OwedRuns> { return this.request({ method: "owed", open }, 300_000); }
  cancel(id: string): Promise<boolean> { return this.request({ method: "cancel", id }); }
  dropRun(id: string, reason: string): Promise<void> { return this.request({ method: "drop", id, reason }); }
  forgetRuns(signalName: string | undefined, agentId: string): Promise<void> { return this.request({ method: "forget", signalName, agentId }); }
  ping(): Promise<boolean> { return this.request({ method: "ping" }); }
  waitForRun(id: string, options: { timeoutMs?: number } = {}): Promise<Run | null> { return this.waits.wait(id, () => this.getRun(id), options); }
}
