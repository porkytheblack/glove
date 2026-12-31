/** Runs in the runtime's own process: on threads they share, or on the runtime's own. */
import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { AnySignal, ProcessRuntime, ProcessSpawnOptions, Run } from "station-signal";
import type { FoundryApplication } from "./application.js";
import { internalAgentName } from "./definition.js";
import { executionEntry, processEnvironment, type ExecutionBackend, type ExecutionBackendOptions } from "./execution-backend.js";
import { ExecutionCore } from "./execution-core.js";
import type { ExecutionAgent, GivenToFactories } from "./execution-protocol.js";
import { FOUNDRY_FACTORIES_ENV } from "./factories/process-env.js";
import { RunHost, type RunHostOptions, type RunOrder, type RunReport } from "./run-host.js";
import type { LeftRuns, OpenWork, OwedRuns } from "./run-queue.js";
import { RunThreads, type PlacedRun, type RunPlace } from "./run-threads.js";
import { RunWaits } from "./run-waits.js";
import { sparingly } from "./uncaught.js";

export interface SingleProcessOptions extends ExecutionBackendOptions {
  readonly application: FoundryApplication;
  /** How many threads runs may share. With 0 they share the runtime's own. */
  readonly threads: number;
  /** The definitions whose runs get a process each all the same. */
  readonly ownProcess: ReadonlySet<string>;
}

export class SingleProcessBackend implements ExecutionBackend {
  private core?: ExecutionCore;
  private place?: RunPlace;
  private directory?: string;
  private given: GivenToFactories = {};
  private opening?: Promise<LeftRuns>;
  private stopping?: Promise<void>;
  private readonly waits = new RunWaits();
  private readonly processes = new Set<ChildProcess>();
  /** Nothing else ends them when this process ends without being asked. */
  private readonly endProcesses = (): void => { for (const child of this.processes) child.kill("SIGKILL"); };
  private finish!: () => void;
  private readonly loop = new Promise<void>((resolve) => { this.finish = resolve; });

  constructor(private readonly options: SingleProcessOptions) {}

  get processId(): number { return process.pid; }

  async initialize(agents: ExecutionAgent[], given: GivenToFactories = {}): Promise<LeftRuns> {
    if (this.opening || this.stopping) throw new Error("Execution backend cannot be initialized twice.");
    this.given = given;
    this.opening = this.open(agents);
    try {
      return await this.opening;
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  private async open(agents: ExecutionAgent[]): Promise<LeftRuns> {
    process.on("exit", this.endProcesses);
    this.directory = await mkdtemp(join(tmpdir(), "glove-foundry-runs-"));
    this.core = await ExecutionCore.start({
      init: { rootDir: this.options.rootDir, directory: this.directory, loader: executionEntry("execution-loader"), agents, given: this.given, runner: this.options.runner },
      application: this.options.application,
      processRuntime: (signals) => this.runtime(agents, signals),
      gone: this.options.gone,
      emit: (event, value) => {
        (this.options.observer[event] as (value: unknown) => void).call(this.options.observer, value);
        if (event === "onRunCompleted" || event === "onRunFailed" || event === "onRunCancelled") this.waits.over((value as { run: Run }).run.id);
      },
    });
    if (this.stopping) {
      // Whoever stopped it may have given up waiting for this.
      await this.close();
      throw new Error("The runtime was stopped while it started.");
    }
    return this.core.left;
  }

  private runtime(agents: ExecutionAgent[], signals: ReadonlyMap<string, AnySignal>): ProcessRuntime {
    const { rootDir, env, threads, application, ownProcess, uncaught } = this.options;
    const host: RunHostOptions = { rootDir, agents, given: this.given, env };
    this.place = threads > 0 ? new RunThreads(host, threads, uncaught) : new OwnThread({ ...host, application, signals }, uncaught);
    const own = new Set([...ownProcess].map(internalAgentName));
    return {
      name: "foundry-shared",
      spawn: (options) => own.has(options.env.STATION_SIGNAL_NAME!)
        ? this.spawnProcess(options)
        : new SharedRun(this.place!, options.env) as unknown as ChildProcess,
    };
  }

  /** What the managed daemon does for every run. */
  private spawnProcess({ entrypoint, env, tsxImport }: ProcessSpawnOptions): ChildProcess {
    const child = spawn(process.execPath, [...(tsxImport ? ["--import", tsxImport] : []), entrypoint], {
      cwd: this.options.rootDir, env: processEnvironment({ ...env, ...this.options.env, [FOUNDRY_FACTORIES_ENV]: JSON.stringify(this.given) }), stdio: ["ignore", "pipe", "pipe", "ipc"], serialization: "json",
    });
    this.processes.add(child);
    const gone = (): void => { this.processes.delete(child); };
    child.once("exit", gone);
    child.once("error", gone);
    return child;
  }

  private live(): ExecutionCore {
    if (!this.core || this.stopping) throw new Error("Execution is unavailable: the runtime isn't running.");
    return this.core;
  }

  start(): Promise<void> { return this.core ? this.loop : Promise.reject(new Error("Execution backend is not initialized.")); }

  stop({ timeoutMs = 10_000 }: { timeoutMs?: number } = {}): Promise<void> {
    return this.stopping ??= (async () => {
      try {
        // What is still starting is closed once it has.
        if (this.opening) await Promise.race([this.opening.catch(() => {}), sleep(timeoutMs, undefined, { ref: false })]);
        await this.close();
      } finally {
        this.finish();
      }
    })();
  }

  private async close(): Promise<void> {
    try {
      await this.core?.stop();
    } finally {
      this.endProcesses();
      process.off("exit", this.endProcesses);
      await this.place?.close();
      if (this.directory) await rm(this.directory, { recursive: true, force: true });
    }
  }

  async define(agents: ExecutionAgent[], given: GivenToFactories): Promise<void> {
    this.given = { ...this.given, ...given };
    await this.live().handle({ method: "define", agents, given });
    this.place!.define(agents, given);
  }

  async triggerSignal(name: string, input: unknown, { parked }: { parked?: boolean } = {}): Promise<string> {
    return await this.live().handle({ method: "trigger", name, input, ...(parked ? { parked } : {}) }) as string;
  }
  async releaseRun(id: string, input: unknown): Promise<boolean> { return await this.live().handle({ method: "release", id, input }) as boolean; }
  async getRun(id: string): Promise<Run | null> { return await this.live().handle({ method: "get", id }) as Run | null; }
  async listAllRuns(options: { signalName?: string; live?: boolean } = {}): Promise<Run[]> { return await this.live().handle({ method: "list", ...options }) as Run[]; }
  async owedRuns(open: OpenWork): Promise<OwedRuns> { return await this.live().handle({ method: "owed", open }) as OwedRuns; }
  async cancel(id: string): Promise<boolean> { return await this.live().handle({ method: "cancel", id }) as boolean; }
  async dropRun(id: string, reason: string): Promise<void> { await this.live().handle({ method: "drop", id, reason }); }
  async forgetRuns(signalName: string | undefined, agentId: string): Promise<void> { await this.live().handle({ method: "forget", signalName, agentId }); }
  async ping(): Promise<boolean> { return await this.live().handle({ method: "ping" }) as boolean; }
  waitForRun(id: string, options: { timeoutMs?: number } = {}): Promise<Run | null> { return this.waits.wait(id, () => this.getRun(id), options); }
}

/** Runs share the runtime's own thread. */
class OwnThread implements RunPlace {
  private readonly host: RunHost;

  constructor(options: RunHostOptions, uncaught: SingleProcessOptions["uncaught"]) {
    const tell = sparingly(uncaught);
    this.host = new RunHost(options, () => {}, (cause, id, agent) => tell(cause, "run", id, agent));
  }

  run(id: string, order: RunOrder, report: (report: RunReport) => void): PlacedRun {
    // What hears of the run is the runtime, and no part of it.
    this.host.start(id, order, AsyncLocalStorage.bind(report));
    return {
      stop: () => this.host.stop(id),
      drop: () => {
        // Nothing can end code on the runtime's own thread. It is not heard any more.
        if (!this.host.drop(id)) return;
        report({ type: "output", level: "stderr", text: "The run didn't stop when it was told to. Its code goes on until it ends by itself: runs that share the runtime's thread can't be stopped by force.\n" });
        report({ type: "exit", code: 1 });
      },
    };
  }

  define(agents: ReadonlyArray<ExecutionAgent>, given: GivenToFactories): void { this.host.define(agents, given); }
  async close(): Promise<void> { this.host.close(); }
}

let placed = 0;

/** A run on a shared thread, as Station sees it: a child process that starts, sends, prints and exits. */
class SharedRun extends EventEmitter {
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  readonly pid = process.pid;
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  connected = true;
  private run?: PlacedRun;

  constructor(private readonly place: RunPlace, private readonly env: Record<string, string>) {
    super();
    setImmediate(() => this.emit("spawn"));
  }

  send(message: { readonly type: string; readonly data: { readonly signalName: string; readonly input: string } }, done?: (error: Error | null) => void): boolean {
    const { STATION_SIGNAL_NAME = "", STATION_SIGNAL_RUN_ID = "", STATION_SIGNAL_TIMEOUT = "" } = this.env;
    this.run = this.place.run(`${STATION_SIGNAL_RUN_ID}#${++placed}`, {
      signalName: message.data.signalName,
      input: message.data.input,
      env: { STATION_SIGNAL_NAME, STATION_SIGNAL_RUN_ID, STATION_SIGNAL_TIMEOUT },
    }, (report) => this.hear(report));
    done?.(null);
    return true;
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.exitCode !== null) return false;
    // A process hears of a signal later, never while it is being sent.
    setImmediate(() => {
      if (!this.run) this.hear({ type: "exit", code: 1 });
      else if (signal === "SIGKILL") this.run.drop();
      else this.run.stop();
    });
    return true;
  }

  disconnect(): void { this.connected = false; }

  private hear(report: RunReport): void {
    if (this.exitCode !== null) return;
    if (report.type === "output") this[report.level].emit("data", report.text);
    else if (report.type === "message") this.emit("message", report.message);
    else {
      this.exitCode = report.code;
      this.connected = false;
      this.emit("exit", report.code, null);
    }
  }
}
