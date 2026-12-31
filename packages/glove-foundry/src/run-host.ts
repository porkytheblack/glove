/**
 * Runs that share a thread. A run mostly waits, for its model and its tools,
 * and while it does the thread is free for others, so one thread serves
 * hundreds of them. Each has its own scope: its output, its cancellation, and
 * what it throws where nobody catches it stay its own.
 */
import { syncBuiltinESMExports } from "node:module";
import type { AnySignal } from "station-signal";
import { internalAgentName } from "./definition.js";
import type { ExecutionAgent, GivenToFactories } from "./execution-protocol.js";
import { FactoriesHere, loadExecutionAgent } from "./execution-loader.js";
import { separate } from "./factories/process-env.js";
import { exitOfRun, uncaughtInRun, uncaughtLine } from "./run-process.js";
import { inRunScope, runScope, type RunScope } from "./run-scope.js";
import { detailOf, isStopping, messageOf, onItsOwn } from "./uncaught.js";

export interface RunOrder {
  readonly signalName: string;
  /** JSON, as the queue has it. */
  readonly input: string;
  /** What Station tells the process of a run in its environment. */
  readonly env: Readonly<Record<string, string>>;
}

/** What a run reports: what its process would send, print, and exit with. */
export type RunReport =
  | { readonly type: "message"; readonly message: { readonly type: string; readonly data?: Record<string, unknown> } }
  | { readonly type: "output"; readonly level: "stdout" | "stderr"; readonly text: string }
  | { readonly type: "exit"; readonly code: number };

export interface RunHostOptions {
  readonly rootDir: string;
  readonly agents: ReadonlyArray<ExecutionAgent>;
  readonly given: GivenToFactories;
  /** What Foundry tells every run in its environment. */
  readonly env: Readonly<Record<string, string>>;
  /** The application and the loaded definitions, when the host shares the runtime's thread. */
  readonly application?: unknown;
  readonly signals?: ReadonlyMap<string, AnySignal>;
}

/** Code that is told to stop has this long, as a process has between SIGTERM and SIGKILL. */
const STOP_GRACE_MS = 5_000;

interface HostedRun {
  readonly scope: RunScope;
  readonly controller: AbortController;
  readonly report: (report: RunReport) => void;
}

export class RunHost {
  private readonly runs = new Map<string, HostedRun>();
  private readonly agents = new Map<string, ExecutionAgent>();
  private readonly loaded = new Map<string, Promise<AnySignal>>();
  private readonly factories = new FactoriesHere();

  /**
   * `lingers` hears of code that goes on although its run is over and it was
   * told to stop. `left` hears of an uncaught error in what a run left behind.
   */
  constructor(
    private readonly options: RunHostOptions,
    private readonly lingers: () => void = () => {},
    private readonly left: (cause: unknown, runId?: string, signalName?: string) => void = () => {},
  ) {
    shareProcess();
    this.define(options.agents, options.given);
  }

  /** Those with a route that is known take the place of the earlier ones, for runs that start from now on. */
  define(agents: ReadonlyArray<ExecutionAgent>, given: GivenToFactories): void {
    this.factories.give(given);
    for (const agent of agents) {
      const name = internalAgentName(agent.route);
      this.agents.set(name, agent);
      this.loaded.delete(name);
    }
  }

  start(id: string, order: RunOrder, hear: (report: RunReport) => void): void {
    // Whoever hears of a run goes on with work of their own, which isn't the run's.
    const report = (said: RunReport): void => onItsOwn(() => hear(said));
    const controller = new AbortController();
    let result: "none" | "reported" = "none";
    /** Hears that the run's code has ended, when the run was over before it. */
    let gone: (() => void) | undefined;
    const tell = (type: string, data?: Record<string, unknown>): void => {
      if (this.runs.has(id)) report({ type: "message", message: { type, ...(data ? { data } : {}) } });
    };
    /** The one result a run has. What happens to it afterwards changes nothing. */
    const end = (type: "run:completed" | "run:failed", data: Record<string, unknown>): void => {
      if (result === "reported") return;
      result = "reported";
      tell(type, data);
    };
    /** The run is over. It is gone, as its process would be, when its code has noticed. */
    const leave = (code: number): void => {
      this.stop(id);
      if (!this.runs.delete(id)) return;
      const waiting = setTimeout(() => { gone!(); this.lingers(); }, STOP_GRACE_MS).unref();
      gone = () => {
        gone = () => {};
        clearTimeout(waiting);
        report({ type: "exit", code });
      };
    };
    const scope: RunScope = {
      env: { ...this.options.env, ...order.env },
      signal: controller.signal,
      startedAt: Date.now(),
      directory: this.options.rootDir,
      ...(this.options.application !== undefined ? { application: this.options.application } : {}),
      write: (level, text) => {
        if (this.runs.has(id)) report({ type: "output", level, text });
      },
      crash: (cause) => {
        if (isExit(cause)) return;
        if (!this.runs.has(id)) {
          if (!isStopping(cause, controller.signal)) onItsOwn(() => this.left(cause, order.env.STATION_SIGNAL_RUN_ID, order.signalName));
          return;
        }
        scope.write("stderr", `Uncaught ${detailOf(cause)}\n`);
        if (!isStopping(cause, controller.signal)) scope.write("stdout", uncaughtLine(cause));
        end("run:failed", { error: uncaughtInRun(cause) });
        leave(1);
      },
      exit: (code) => {
        end("run:failed", { error: exitOfRun(code) });
        leave(code);
      },
    };
    this.runs.set(id, { scope, controller, report });
    void inRunScope(scope, async () => {
      let code = 0;
      try {
        const signal = await this.signal(order.signalName);
        const input = signal.inputSchema.safeParse(JSON.parse(order.input));
        if (controller.signal.aborted) {
          code = 1;
          end("run:failed", { error: "The run was stopped before it began." });
        } else if (!input.success) {
          end("run:failed", { error: input.error.message, retryable: false });
        } else {
          tell("run:started");
          let output: unknown = await signal.handler!(input.data);
          if (signal.outputSchema && output !== undefined) output = signal.outputSchema.parse(output);
          end("run:completed", { output: output === undefined ? undefined : JSON.stringify(output) });
        }
      } catch (cause) {
        code = 1;
        if (!isExit(cause)) scope.write("stderr", `${detailOf(cause)}\n`);
        end("run:failed", { error: messageOf(cause) });
      }
      // What the run still has to say in this turn of the loop goes with it.
      setImmediate(() => {
        if (this.runs.delete(id)) report({ type: "exit", code });
        else gone?.();
      });
    });
  }

  /** Ask a run to stop, as SIGTERM would. */
  stop(id: string): void {
    const run = this.runs.get(id);
    // Whoever listens in the run is still the run.
    if (run) inRunScope(run.scope, () => run.controller.abort());
  }

  /** Stop hearing from a run. False when it is already over. Its code goes on for as long as it ignores that it was stopped. */
  drop(id: string): boolean {
    this.stop(id);
    return this.runs.delete(id);
  }

  close(): void {
    for (const [id, { report }] of [...this.runs]) if (this.drop(id)) report({ type: "exit", code: 1 });
  }

  private signal(name: string): Promise<AnySignal> {
    const own = this.options.signals?.get(name);
    if (own) return Promise.resolve(own);
    let loading = this.loaded.get(name);
    if (!loading) {
      const agent = this.agents.get(name);
      if (!agent) return Promise.reject(new Error(`No agent definition is registered for "${name}".`));
      // What a module keeps, such as a connection for everyone, isn't the first run's.
      const now = loading = onItsOwn(() => loadExecutionAgent(agent, this.factories));
      this.loaded.set(name, now);
      // The next run tries again, as a process of its own would.
      now.catch(() => { if (this.loaded.get(name) === now) this.loaded.delete(name); });
    }
    return loading;
  }
}

class RunExit extends Error {}

function isExit(cause: unknown): boolean {
  try { return cause instanceof RunExit; } catch { return false; }
}

/** What is in place of the process's own here. */
const shared = new WeakSet<object>();

/**
 * Give each run in this thread its own standard output, uncaught errors,
 * `process.exit()` and the part of the environment that is about the run.
 * Code outside of a run finds all of them as they were. They stay when the last
 * run is over: a timer it left behind is still the run's, and must not end the
 * process either.
 */
function shareProcess(): void {
  for (const level of ["stdout", "stderr"] as const) {
    const stream = process[level];
    const write = stream.write;
    if (shared.has(write)) continue;
    const writeOfRun = function (this: unknown, chunk: string | Uint8Array, ...rest: unknown[]): boolean {
      const scope = runScope();
      if (!scope) return Reflect.apply(write, stream, [chunk, ...rest]) as boolean;
      scope.write(level, typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      const done = rest.find((value) => typeof value === "function") as (() => void) | undefined;
      if (done) queueMicrotask(done);
      return true;
    };
    shared.add(writeOfRun);
    stream.write = writeOfRun as typeof stream.write;
  }

  // What is about the run comes first, whoever's code asks.
  separate();
  if (!shared.has(process.env)) {
    process.env = envOfRuns(process.env);
    shared.add(process.env);
  }

  const exit = process.exit;
  if (!shared.has(exit)) {
    const exitForRun = (code?: number | string | null): never => {
      const scope = runScope();
      if (!scope) return Reflect.apply(exit, process, [code]) as never;
      scope.exit(Number(code ?? process.exitCode ?? 0));
      throw new RunExit("The run called process.exit().");
    };
    shared.add(exitForRun);
    process.exit = exitForRun as typeof process.exit;
  }

  // Node 22 loses whose a microtask was when it throws.
  const { queueMicrotask } = globalThis;
  if (!shared.has(queueMicrotask)) {
    const queueForRun: typeof queueMicrotask = (work) => {
      const scope = runScope();
      queueMicrotask(!scope || typeof work !== "function" ? work : () => { try { work(); } catch (cause) { scope.crash(cause); } });
    };
    shared.add(queueForRun);
    globalThis.queueMicrotask = queueForRun;
  }

  // For those that import them by name.
  syncBuiltinESMExports();

  if (!process.hasUncaughtExceptionCaptureCallback()) process.setUncaughtExceptionCaptureCallback(uncaught);
}

/** `env`, with what each run finds in its own in front of it. */
function envOfRuns(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const own = (name: string | symbol): string | undefined => typeof name === "string" ? runScope()?.env[name] : undefined;
  // What is about the run is the run's to change. The rest is everyone's: a
  // module that loads an .env file does so once, for every run after it too.
  const holder = (name: string | symbol): object => {
    const scope = runScope();
    return scope && typeof name === "string" && Object.hasOwn(scope.env, name) ? scope.env : env;
  };
  return new Proxy(env, {
    get: (target, name) => own(name) ?? Reflect.get(target, name),
    // Node takes nothing but plain assignments here, which a proxy doesn't make by itself.
    set: (_target, name, value) => Reflect.set(holder(name), name, String(value)),
    defineProperty: (_target, name, descriptor) => Reflect.defineProperty(holder(name), name, descriptor),
    deleteProperty: (_target, name) => Reflect.deleteProperty(holder(name), name),
    has: (target, name) => own(name) !== undefined || Reflect.has(target, name),
    ownKeys: (target) => [...new Set([...Reflect.ownKeys(target), ...Object.keys(runScope()?.env ?? {})])],
    getOwnPropertyDescriptor: (target, name) => {
      const value = own(name);
      return value === undefined ? Reflect.getOwnPropertyDescriptor(target, name) : { value, writable: true, enumerable: true, configurable: true };
    },
  });
}

function uncaught(cause: unknown): void {
  const scope = runScope();
  if (scope) {
    scope.crash(cause);
    return;
  }
  // Not a run's: it does what it would have done without this.
  if (process.listenerCount("uncaughtException") > 0) {
    process.emit("uncaughtException", cause as Error, "uncaughtException");
    return;
  }
  process.setUncaughtExceptionCaptureCallback(null);
  setImmediate(() => { throw cause; });
}
