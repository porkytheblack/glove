/**
 * The threads runs share when the runtime is one process. Each is an event
 * loop of its own on a core of its own, so many runs go on at once on several
 * cores, and one that keeps its thread busy leaves the runtime alone.
 */
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Worker, type WorkerOptions } from "node:worker_threads";
import type { ExecutionAgent, GivenToFactories } from "./execution-protocol.js";
import { environmentOfHost } from "./factories/process-env.js";
import type { RunHostOptions, RunOrder, RunReport } from "./run-host.js";
import type { UncaughtError } from "./uncaught.js";

export type ThreadCommand =
  | { readonly type: "run"; readonly id: string; readonly order: RunOrder }
  | { readonly type: "define"; readonly agents: ReadonlyArray<ExecutionAgent>; readonly given: GivenToFactories }
  | { readonly type: "stop"; readonly id: string }
  | { readonly type: "drop"; readonly id: string };

export type ThreadReport =
  | { readonly type: "ready" }
  | { readonly type: "lingers" }
  | { readonly type: "uncaught"; readonly error: UncaughtError }
  | { readonly type: "report"; readonly id: string; readonly report: RunReport }
  | { readonly type: "dropped"; readonly id: string; readonly ignored: boolean };

/** Where a run is, for whoever started it. */
export interface PlacedRun {
  /** Ask it to stop, as SIGTERM would. */
  stop(): void;
  /** Be rid of it, as SIGKILL would. */
  drop(): void;
}

/** Where runs share something. */
export interface RunPlace {
  run(id: string, order: RunOrder, report: (report: RunReport) => void): PlacedRun;
  /** Take in agents, for runs that start from now on. */
  define(agents: ReadonlyArray<ExecutionAgent>, given: GivenToFactories): void;
  close(): Promise<void>;
}

/** One core is left to the runtime itself. */
export function defaultThreads(): number {
  return Math.max(1, availableParallelism() - 1);
}

/** Another thread starts when every thread has this many runs, or is this busy. */
const FULL_RUNS = 16;
const BUSY = 0.7;
/** How often how busy a thread is is measured anew. */
const MEASURE_MS = 250;
/** A thread nobody needed for this long ends, as long as another is left. */
const IDLE_MS = 60_000;
/** A thread that doesn't answer for this long is stuck in a run's code. */
const STUCK_MS = 1_000;

class RunThread {
  readonly runs = new Map<string, (report: RunReport) => void>();
  ready = false;
  /** Gets no more runs, and ends with the last one it has. */
  retired = false;
  idleSince = Date.now();
  private readonly worker: Worker;
  private measured: { readonly at: number; readonly elu: ReturnType<Worker["performance"]["eventLoopUtilization"]>; busy: number };
  private readonly dropping = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(host: RunHostOptions, private readonly uncaught: (error: UncaughtError) => void, private readonly ended: (thread: RunThread, why?: unknown) => void) {
    // tsx takes no effect in a thread that only inherits it, so it is registered there.
    const start = [
      `import { register } from ${JSON.stringify(import.meta.resolve("tsx/esm/api"))};`,
      `import { register as registerCommonJs } from ${JSON.stringify(import.meta.resolve("tsx/cjs/api"))};`,
      "registerCommonJs(); register();",
      `await import(${JSON.stringify(pathToFileURL(threadEntry()).href)});`,
    ].join("\n");
    this.worker = new Worker(new URL(`data:text/javascript,${encodeURIComponent(start)}`), {
      name: "foundry-runs",
      workerData: host,
      env: { ...environmentOfHost(), ...host.env },
      execArgv: [],
    } satisfies WorkerOptions);
    this.measured = { at: 0, elu: this.worker.performance.eventLoopUtilization(), busy: 0 };
    this.worker.on("message", (message: ThreadReport) => this.hear(message));
    this.worker.once("error", (cause) => this.end(cause));
    this.worker.once("exit", () => this.end());
    // It holds the runtime's process open no longer than the runtime does.
    this.worker.unref();
  }

  /** The part of the time it was at work lately, from 0 to 1. A thread stuck in a run's code is at 1. */
  busy(): number {
    const now = Date.now();
    if (now - this.measured.at >= MEASURE_MS) {
      const elu = this.worker.performance.eventLoopUtilization();
      const { utilization } = this.worker.performance.eventLoopUtilization(elu, this.measured.elu);
      this.measured = { at: now, elu, busy: Number.isFinite(utilization) ? utilization : 0 };
    }
    return this.measured.busy;
  }

  run(id: string, order: RunOrder, report: (report: RunReport) => void): PlacedRun {
    this.runs.set(id, report);
    this.tell({ type: "run", id, order });
    return {
      stop: () => this.tell({ type: "stop", id }),
      drop: () => {
        if (!this.runs.has(id) || this.dropping.has(id)) return;
        this.dropping.set(id, setTimeout(() => {
          // The id also says which start of the run it is.
          this.end(new Error(`Run ${id.split("#")[0]} didn't stop when it was told to, and kept the thread from doing anything else.`), true);
        }, STUCK_MS));
        this.tell({ type: "drop", id });
      },
    };
  }

  define(agents: ReadonlyArray<ExecutionAgent>, given: GivenToFactories): void { this.tell({ type: "define", agents, given }); }

  /** End it when its last run is over. */
  retire(): void {
    this.retired = true;
    if (this.runs.size === 0) this.end();
  }

  /** End it now, and with it every run it has. */
  end(why?: unknown, isStuck = false): void {
    if (this.over) return;
    this.over = true;
    for (const timer of this.dropping.values()) clearTimeout(timer);
    this.stopped = this.worker.terminate().then(() => undefined);
    const runs = [...this.runs];
    this.runs.clear();
    for (const [id, report] of runs) {
      const error = isStuck && !this.dropping.has(id)
        ? "Nothing was wrong with this run. The thread that it shared was ended, because another run kept it busy and didn't stop when it was told to."
        : why instanceof Error ? why.message : String(why);
      if (why) report({ type: "message", message: { type: "run:failed", data: { error } } });
      report({ type: "exit", code: 1 });
    }
    this.ended(this, why);
  }

  over = false;
  stopped: Promise<void> = Promise.resolve();

  private tell(command: ThreadCommand): void {
    if (!this.over) this.worker.postMessage(command);
  }

  private hear(message: ThreadReport): void {
    if (this.over) return;
    if (message.type === "ready") {
      this.ready = true;
      return;
    }
    if (message.type === "uncaught") {
      this.uncaught(message.error);
      return;
    }
    // What ignores that it was stopped can only be ended with its thread. The
    // other runs in there finish first, and new ones go elsewhere.
    if (message.type === "lingers") {
      this.retire();
      return;
    }
    const { id } = message;
    const report = this.runs.get(id);
    if (message.type === "report") {
      if (message.report.type === "exit") this.forget(id);
      report?.(message.report);
      return;
    }
    clearTimeout(this.dropping.get(id));
    this.dropping.delete(id);
    if (message.ignored) this.retired = true;
    this.forget(id);
    report?.({ type: "exit", code: 1 });
  }

  private forget(id: string): void {
    this.runs.delete(id);
    if (this.runs.size > 0) return;
    this.idleSince = Date.now();
    if (this.retired) this.end();
  }
}

export class RunThreads implements RunPlace {
  private readonly threads = new Set<RunThread>();
  private readonly tidy = setInterval(() => this.endIdle(), IDLE_MS / 4);
  private closed = false;

  constructor(private host: RunHostOptions, private readonly size: number, private readonly uncaught: (error: UncaughtError) => void) {
    this.tidy.unref();
    this.add();
  }

  get count(): number { return this.threads.size; }

  run(id: string, order: RunOrder, report: (report: RunReport) => void): PlacedRun {
    return this.pick().run(id, order, report);
  }

  define(agents: ReadonlyArray<ExecutionAgent>, given: GivenToFactories): void {
    const routes = new Set(agents.map(({ route }) => route));
    this.host = { ...this.host, agents: [...this.host.agents.filter(({ route }) => !routes.has(route)), ...agents], given: { ...this.host.given, ...given } };
    for (const thread of this.threads) thread.define(agents, given);
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.tidy);
    await Promise.all([...this.threads].map((thread) => { thread.end(); return thread.stopped; }));
  }

  /** The thread with the most room. When none has much, the next one starts for the runs to come. */
  private pick(): RunThread {
    const open = [...this.threads].filter((thread) => !thread.retired && !thread.over);
    const load = (thread: RunThread): number => thread.runs.size / FULL_RUNS + (thread.busy() >= BUSY ? 1 : 0);
    const loads = new Map(open.map((thread) => [thread, load(thread)]));
    open.sort((a, b) => Number(b.ready) - Number(a.ready) || loads.get(a)! - loads.get(b)!);
    const best = open[0];
    if (!best) return this.add();
    if (loads.get(best)! >= 1 && open.length < this.size && open.every(({ ready }) => ready)) this.add();
    return best;
  }

  private add(): RunThread {
    if (this.closed) throw new Error("The runtime is stopping.");
    const thread = new RunThread(this.host, this.uncaught, (ended, why) => {
      this.threads.delete(ended);
      if (why) process.stderr.write(`[foundry] A thread for runs ended: ${why instanceof Error ? why.message : String(why)}\n`);
    });
    this.threads.add(thread);
    return thread;
  }

  private endIdle(): void {
    const open = [...this.threads].filter((thread) => !thread.retired);
    const idle = open.filter((thread) => thread.runs.size === 0 && Date.now() - thread.idleSince >= IDLE_MS);
    for (const thread of idle.slice(0, open.length - 1)) thread.retire();
  }
}

function threadEntry(): string {
  const built = fileURLToPath(new URL("./run-thread.js", import.meta.url));
  return existsSync(built) ? built : fileURLToPath(new URL("./run-thread.ts", import.meta.url));
}
