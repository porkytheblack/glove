/**
 * The queue and the runner behind Foundry's runs. The managed daemon has one
 * in a process of its own; in single-process mode the runtime has it itself.
 */
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { StationInstance } from "station-daemon/server";
import { NodeProcessRuntime, notifyLocalEnqueue, SignalRunner, type AnySignal, type ProcessRuntime, type SignalQueueAdapter, type SignalSubscriber } from "station-signal";
import type { FoundryApplication } from "./application.js";
import { internalAgentName } from "./definition.js";
import { FactoriesHere, factoriesHere } from "./execution-loader.js";
import { executionEvents, type DaemonCommand, type DaemonInit, type ExecutionAgent, type ExecutionEvent, type GivenToFactories } from "./execution-protocol.js";
import { LiveQueue } from "./live-queue.js";
import { forgetOldRuns, forgetRunsOf, listRuns, openRunQueue, owedRuns, PARKED_UNTIL, takeOver, type LeftRuns } from "./run-queue.js";
import { settledWithin } from "./settled.js";
import type { FoundryStationResources } from "./station.js";

const DAY_MS = 24 * 3_600_000;
/** How long runs may go on when the core is asked to stop. */
const STOP_GRACE_MS = 5_000;
/** How long the process of a run then has to end by itself. */
const END_GRACE_MS = 2_000;

/** An error in words of Foundry's own, which can be passed on. Any other may hold a credential. */
export class Told extends Error {}

export interface ExecutionCoreOptions {
  readonly init: DaemonInit;
  readonly emit: (event: ExecutionEvent, value: unknown) => void;
  /** Brings the queue, and the daemon adapter if any. */
  readonly application?: FoundryApplication;
  /** Always run a whole Station, with its loopback API, as the managed daemon does. Otherwise only when the application brings a daemon adapter. */
  readonly station?: boolean;
  /** Where runs execute. A process for each when left out. */
  readonly processRuntime?: (signals: ReadonlyMap<string, AnySignal>) => ProcessRuntime;
  /** Hears of a run whose process is gone, however it went, unless the run has a new one. */
  readonly gone: (runId: string) => void;
}

/** What starts due runs. */
interface Engine {
  /** Take in a definition, with the file that a run of it begins with in a process of its own. */
  define(made: MadeAgent): void;
  cancel(id: string): Promise<boolean>;
  ping(): Promise<boolean>;
  stop(): Promise<void>;
}

interface MadeAgent {
  readonly signal: AnySignal;
  readonly file: string;
}

/** The runners of Stations, by their queues. A Station shows its own to nobody, and only that one takes definitions while it runs. */
const runners = new WeakMap<SignalQueueAdapter, SignalRunner>();
let noting = false;

function noteRunners(): void {
  if (noting) return;
  noting = true;
  const { initialize } = SignalRunner.prototype;
  SignalRunner.prototype.initialize = function (this: SignalRunner) {
    runners.set(this.getAdapter(), this);
    return initialize.call(this);
  };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No daemon port available.");
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

/** The application's queue, or one in memory. Why it can't be opened is told by its code alone. */
async function openQueue(application: FoundryApplication | undefined): Promise<SignalQueueAdapter> {
  try {
    return await openRunQueue(application?.runQueue ?? (() => new LiveQueue()));
  } catch (cause) {
    const code = (cause as { code?: unknown } | null)?.code;
    throw new Told(`The application's runQueue can't be opened${typeof code === "string" && /^\w+$/.test(code) ? ` (${code})` : ""}.`);
  }
}

export class ExecutionCore {
  /** What the queue still held of the process before. */
  left: LeftRuns = { waiting: [], cutOff: [] };
  private queue!: SignalQueueAdapter;
  private purging?: ReturnType<typeof setInterval>;
  private readonly signals = new Map<string, AnySignal>();
  private readonly factories = new FactoriesHere();
  private files = 0;
  private engine?: Engine;
  private stopping?: Promise<void>;
  /** The processes of runs, by the runs. */
  private readonly processes = new Map<string, ChildProcess>();

  private constructor(private readonly options: ExecutionCoreOptions) {}

  /** Rejects when a definition can't be loaded, or the daemon adapter fails; nothing is left running then. */
  static async start(options: ExecutionCoreOptions): Promise<ExecutionCore> {
    const core = new ExecutionCore(options);
    try {
      await core.open();
    } catch (error) {
      core.end();
      // Whatever got as far as working the queue has closed it.
      await Promise.resolve(core.queue?.close?.()).catch(() => {});
      throw error;
    }
    return core;
  }

  private async open(): Promise<void> {
    const { init, application, processRuntime } = this.options;
    const daemon = application?.daemon;
    if (daemon && daemon.kind !== "station") throw new Error("Unsupported daemon adapter.");
    const directory = join(init.directory, "signals");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "package.json"), '{"type":"module"}', { mode: 0o600 });
    factoriesHere.set(init.directory, this.factories);
    const made = await this.make(init.agents, init.given);
    for (const { signal } of made) this.signals.set(signal.name, signal);
    this.queue = await openQueue(application);
    this.left = await takeOver(this.queue);
    await forgetOldRuns(this.queue);
    // One that fails is made up for by the next.
    this.purging = setInterval(() => void forgetOldRuns(this.queue).catch(() => {}), DAY_MS).unref();
    const subscriber = Object.fromEntries(executionEvents.map((event) => [event, (value: unknown) => this.tell(event, value)])) as SignalSubscriber;
    const runtime = this.watched(processRuntime?.(this.signals) ?? new NodeProcessRuntime());
    this.engine = daemon || this.options.station
      ? await this.openStation(directory, subscriber, runtime)
      : await this.openRunner(made, subscriber, runtime);
  }

  /**
   * Write the files that runs of these agents begin with, and read what the
   * queue has to know of each. All of them are new, so that a run which has
   * begun keeps its own.
   */
  private async make(agents: ReadonlyArray<ExecutionAgent>, given: GivenToFactories): Promise<ReadonlyArray<MadeAgent>> {
    const { directory, loader } = this.options.init;
    this.factories.give(given);
    const made: MadeAgent[] = [];
    for (const agent of agents) {
      const file = join(directory, "signals", `${this.files++}.js`);
      await writeFile(file,
        `import { loadExecutionAgent } from ${JSON.stringify(pathToFileURL(loader).href)};\nexport default await loadExecutionAgent(${JSON.stringify(agent)}, ${JSON.stringify(directory)});\n`, { mode: 0o600 });
      made.push({ signal: (await import(pathToFileURL(file).href)).default as AnySignal, file });
    }
    return made;
  }

  /** Many ways to end leave a process no time to say that it lets go of its conversation. */
  private watched(runtime: ProcessRuntime): ProcessRuntime {
    const { processes } = this;
    return {
      name: runtime.name,
      spawn: (options) => {
        const id = options.env.STATION_SIGNAL_RUN_ID;
        const child = runtime.spawn(options);
        if (id) {
          processes.set(id, child);
          child.once("exit", () => {
            if (processes.get(id) !== child) return;
            processes.delete(id);
            this.options.gone(id);
          });
        }
        return child;
      },
    };
  }

  private tell(event: ExecutionEvent, value: unknown): void {
    this.options.emit(event, value);
    // A run that ends makes room: whoever waits needn't wait for the next poll.
    if (event === "onRunCompleted" || event === "onRunFailed" || event === "onRunCancelled") notifyLocalEnqueue();
  }

  /** Station's runner alone, without its API. */
  private async openRunner(made: ReadonlyArray<MadeAgent>, subscriber: SignalSubscriber, processRuntime: ProcessRuntime): Promise<Engine> {
    const runner = new SignalRunner({ ...this.options.init.runner, adapter: this.queue, subscribers: [subscriber], processRuntime });
    const define = ({ signal, file }: MadeAgent): void => { runner.registerSignal(signal, file); };
    for (const one of made) {
      define(one);
      this.tell("onSignalDiscovered", { signalName: one.signal.name, filePath: one.file });
    }
    const handlers = stationSignalHandlers();
    // A loop that ended by itself starts no more runs, and the health check says so.
    let broken = false;
    const loop = runner.start().catch((cause: unknown) => { broken = true; throw cause; });
    await new Promise((resolve) => setImmediate(resolve));
    handlers.remove();
    return {
      define,
      cancel: (id) => runner.cancel(id),
      ping: async () => !broken,
      stop: async () => { await runner.stop({ graceful: true, timeoutMs: STOP_GRACE_MS }); await loop; },
    };
  }

  private async openStation(signalsDir: string, subscriber: SignalSubscriber, processRuntime: ProcessRuntime): Promise<Engine> {
    const { init, application } = this.options;
    const [{ createStation, MemoryKeyStorage, MemoryLogStorage }, { resolveConfig }, { StationClient, StationApiError }, { ScheduleMemoryAdapter }, { MemoryEnvStorage }] = await Promise.all([
      import("station-daemon/server"), import("station-daemon"), import("station-client"), import("station-schedules"), import("station-env"),
    ]);
    const settings = application?.daemon?.options;
    const resources: FoundryStationResources | undefined = await settings?.resources?.();
    let station: StationInstance | undefined;
    noteRunners();
    try {
      const port = settings?.port ?? await freePort();
      const url = `http://127.0.0.1:${port}`;
      const started = station = await createStation(resolveConfig({
        host: "127.0.0.1", port, stationDir: join(init.directory, "station"),
        // Foundry's controller owns schedules (durably, through its data
        // adapter); Station's own scheduler stays empty.
        signalsDir, adapter: this.queue, scheduleAdapter: new ScheduleMemoryAdapter(),
        processRuntime,
        ...(settings ? { network: { stationId: settings.stationId, name: settings.name ?? settings.stationId } } : {}),
        ...(resources ? { execution: { ...resources, token: randomBytes(32).toString("hex") } } : {}),
        envStorage: new MemoryEnvStorage(), logStorage: new MemoryLogStorage(),
        auth: { username: "foundry", password: randomBytes(32).toString("hex"), keyStorage: new MemoryKeyStorage() },
        subscribers: { signal: [subscriber] }, runner: init.runner,
      }), init.rootDir);
      const key = await started.keyStore!.create("foundry-execution", ["trigger", "read", "cancel"]);
      const client = new StationClient({ url, token: key.key });
      const handlers = stationSignalHandlers();
      await started.start();
      await client.connect();
      for (const { route } of init.agents) await client.request("GET", `/signals/${encodeURIComponent(internalAgentName(route))}`);
      if (!this.options.station) handlers.remove();
      if (settings?.onReady) {
        // Station 3 requires operator/admin scope for its local resource gateway.
        // Expose this only to the trusted application callback, never model context.
        const resourceKey = await started.keyStore!.create("foundry-resources", ["admin"]);
        await settings.onReady({ url, stationId: settings.stationId, token: resourceKey.key });
      }
      return {
        define: ({ signal, file }) => { runners.get(this.queue)!.registerSignal(signal, file); },
        cancel: async (id) => {
          try { await client.request("POST", `/runs/${encodeURIComponent(id)}/cancel`, {}); return true; }
          catch (error) { if (error instanceof StationApiError && ["cannot_cancel", "not_found"].includes(error.code)) return false; throw error; }
        },
        ping: async () => Boolean((await client.health()).ok),
        stop: () => started.stop(),
      };
    } catch (error) {
      // The resources belong to Station once there is one.
      if (station) await station.stop();
      else await Promise.allSettled([resources?.browser?.close(), resources?.sandbox?.close()]);
      throw error;
    }
  }

  private end(): void {
    clearInterval(this.purging);
    factoriesHere.delete(this.options.init.directory);
  }

  stop(): Promise<void> {
    this.end();
    return this.stopping ??= Promise.resolve(this.engine?.stop()).finally(() => this.endProcesses());
  }

  /** Station has told those that are left to stop. It would end the ones that don't some seconds from now, when nobody is there to do so. */
  private async endProcesses(): Promise<void> {
    const left = [...this.processes.values()].filter(({ pid }) => pid !== process.pid);
    const gone = left.map((child) => once(child, "exit"));
    if (await settledWithin(gone, END_GRACE_MS)) return;
    for (const child of left) child.kill("SIGKILL");
    await settledWithin(gone, END_GRACE_MS);
  }

  async handle(command: Exclude<DaemonCommand, { method: "init" }>): Promise<unknown> {
    const { engine, queue } = this;
    if (!engine) throw new Error("The execution core didn't start.");
    switch (command.method) {
      case "define":
        // All of them can be read before any of them counts.
        for (const one of await this.make(command.agents, command.given)) {
          this.signals.set(one.signal.name, one.signal);
          engine.define(one);
        }
        return null;
      case "trigger": {
        const signal = this.signals.get(command.name);
        if (!signal) throw new Error("Unknown agent definition.");
        // Enqueued here rather than through Station's API, which caps a body at
        // 5 MiB: a message can carry images. A parked run waits for its
        // conversation. It exists, so callers can wait on it, but is not due
        // until "release" makes it due.
        const id = queue.generateId();
        await queue.addRun({
          id, signalName: signal.name, kind: "trigger", input: JSON.stringify(signal.inputSchema.parse(command.input)),
          status: "pending", attempts: 0, maxAttempts: signal.maxAttempts, timeout: signal.timeout, createdAt: new Date(),
          ...(command.parked ? { nextRunAt: PARKED_UNTIL } : {}),
        });
        if (!command.parked) notifyLocalEnqueue();
        return id;
      }
      case "release": {
        const run = await queue.getRun(command.id);
        if (!run || run.status !== "pending") return false;
        const signal = this.signals.get(run.signalName);
        if (!signal) throw new Error("Unknown agent definition.");
        await queue.updateRun(command.id, { input: JSON.stringify(signal.inputSchema.parse(command.input)), nextRunAt: undefined });
        notifyLocalEnqueue();
        return true;
      }
      case "get": return queue.getRun(command.id);
      case "list": return listRuns(queue, command);
      case "owed": return owedRuns(queue, command.open);
      case "cancel": return engine.cancel(command.id);
      case "drop":
        await queue.updateRun(command.id, { status: "cancelled", completedAt: new Date(), nextRunAt: undefined, error: command.reason });
        return null;
      case "forget": await forgetRunsOf(queue, command); return null;
      case "ping": return engine.ping();
      case "stop": await this.stop(); return null;
    }
  }
}

/**
 * Station's runners stop on SIGINT and SIGTERM by themselves, which suits a
 * process that is theirs. In the runtime's own process it is the host that
 * decides, so this takes off again what they put on meanwhile.
 */
function stationSignalHandlers(): { remove(): void } {
  const names = ["SIGINT", "SIGTERM"] as const;
  const before = new Map(names.map((name) => [name, new Set<unknown>(process.listeners(name))]));
  return {
    remove() {
      for (const name of names) {
        for (const listener of process.listeners(name)) {
          if (!before.get(name)!.has(listener) && /\[station/.test(String(listener))) process.removeListener(name, listener);
        }
      }
    },
  };
}
