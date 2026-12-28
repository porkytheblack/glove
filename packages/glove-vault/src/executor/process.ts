// Starting the executor as a process of its own, and talking to it. The
// child gets an empty environment, no open files but the message channel, and
// Node's permission model: it reads what it was given to read, writes to its
// own folder, and can't start programs, threads or a debugger.

import { fork, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { VaultError, type VaultProblem } from "../errors.js";
import type { ChannelEvent, ChannelReply, ChannelRequest, VaultChannel } from "../messages.js";
import type { ChildConfig, FromChild, ToChild } from "./config.js";

export interface Identity {
  readonly uid: number;
  readonly gid: number;
}

export interface ProcessOptions {
  readonly config: ChildConfig;
  /** Files and folders it may read besides its own code and folder. */
  readonly read: ReadonlyArray<string>;
  readonly identity?: Identity;
}

interface Running {
  readonly child: ChildProcess;
  readonly ready: Promise<void>;
  readonly waiting: Map<number, { readonly resolve: (reply: unknown) => void; readonly reject: (error: Error) => void }>;
}

const LONGEST_START = 20_000;

/** A child process behind the channel's interface. One that stopped is started again by the next request, with nothing left of what it held. */
export class ProcessChannel implements VaultChannel {
  private readonly options: ProcessOptions;
  private readonly listeners = new Set<(event: ChannelEvent) => void>();
  private running: Running | undefined;
  private closed = false;
  private last = 0;

  constructor(options: ProcessOptions) {
    this.options = options;
  }

  get pid(): number | undefined {
    return this.running?.child.pid;
  }

  async request<M extends ChannelRequest>(message: M): Promise<ChannelReply<M["type"]>> {
    if (this.closed) throw unavailable("The executor was closed.");
    const running = this.running ??= this.launch();
    await running.ready;
    return new Promise<unknown>((resolve, reject) => {
      if (this.running !== running) return reject(unavailable("The executor stopped."));
      const id = ++this.last;
      running.waiting.set(id, { resolve, reject });
      this.hold(running);
      running.child.send({ id, message } satisfies ToChild, (error) => {
        if (!error || !running.waiting.delete(id)) return;
        reject(unavailable("The executor can't be reached."));
      });
    }) as Promise<ChannelReply<M["type"]>>;
  }

  on(listener: (event: ChannelEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.closed = true;
    const child = this.running?.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.ref();
    const ended = new Promise<void>((done) => child.once("exit", () => done()));
    if (child.connected) child.disconnect();
    // It ends by itself when the channel closes. A handler that never gives way is not allowed to stop that.
    const force = setTimeout(() => child.kill("SIGKILL"), 2000);
    await ended;
    clearTimeout(force);
  }

  private launch(): Running {
    const { config, identity } = this.options;
    const { path, code } = entry();
    const child = fork(path, [], {
      execPath: process.execPath,
      execArgv: flags(code, config.folder, this.options.read),
      // Node writes heap snapshots and reports to the folder a program runs in, and they would hold the values.
      // It may not write to this one.
      cwd: code,
      // Nothing of the host's environment is passed on. Node hands this one variable to every child unless it is named here,
      // and it makes a program write what it did to a folder.
      env: { NODE_V8_COVERAGE: undefined },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "json",
      ...(identity ?? {}),
    });
    const waiting: Running["waiting"] = new Map();
    let ready!: () => void;
    let refused!: (error: Error) => void;
    const running: Running = {
      child, waiting,
      ready: new Promise<void>((resolve, reject) => { ready = resolve; refused = reject; }),
    };
    // Whoever asked gets the rejection. Without this, a start nobody waited for would end the host.
    running.ready.catch(() => {});
    const slow = setTimeout(() => {
      refused(unavailable("The executor took too long to start."));
      child.kill("SIGKILL");
    }, LONGEST_START);

    child.on("message", (incoming: FromChild) => {
      if ("ready" in incoming) {
        clearTimeout(slow);
        ready();
        this.hold(running);
      } else if ("refused" in incoming) {
        refused(new VaultError("not_set_up", `The executor can't start. ${incoming.refused}`));
      } else if ("event" in incoming) {
        this.tell(incoming.event);
      } else {
        const asked = waiting.get(incoming.id);
        waiting.delete(incoming.id);
        this.hold(running);
        if ("error" in incoming) asked?.reject(new VaultError(incoming.error.code as VaultProblem, incoming.error.message));
        else asked?.resolve(incoming.reply);
      }
    });
    const gone = (why: string) => {
      clearTimeout(slow);
      refused(unavailable(`The executor can't start. ${why}`));
      if (this.running === running) this.running = undefined;
      for (const { reject } of waiting.values()) reject(unavailable("The executor stopped."));
      waiting.clear();
      this.tell({ type: "executor.gone" });
    };
    child.once("error", () => gone("The program could not be started."));
    child.once("exit", (code, signal) => gone(`It ended with ${signal ?? `code ${code}`}.`));
    child.send({ start: config } satisfies ToChild, () => {});
    return running;
  }

  /** An executor with nothing to do must not keep the host's process from ending. One that was asked something must. */
  private hold({ child, waiting }: Running): void {
    if (waiting.size) {
      child.ref();
      child.channel?.ref();
    } else {
      child.unref();
      child.channel?.unref();
    }
  }

  private tell(event: ChannelEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

/** The program to start: the built one next to this file, or the source while this package is being worked on. */
function entry(): { readonly path: string; readonly code: string } {
  const here = fileURLToPath(import.meta.url);
  if (here.endsWith(".ts")) {
    const code = dirname(dirname(here));
    return { path: join(code, "executor-child-dev.mjs"), code };
  }
  const code = dirname(here);
  const path = join(code, "executor-child.js");
  if (!existsSync(path)) throw new VaultError("not_set_up", `The executor's program is missing. It belongs next to ${here}, and a bundler may have left it out.`);
  return { path, code };
}

function flags(code: string, folder: string, read: ReadonlyArray<string>): string[] {
  const has = (flag: string) => process.allowedNodeEnvironmentFlags.has(flag);
  const inside = (path: string) => path.endsWith(sep) ? path : path + sep;
  return [
    // The flag lost its first name in Node 22.13.
    has("--permission") ? "--permission" : "--experimental-permission",
    ...[inside(code), inside(folder), ...read].map((path) => `--allow-fs-read=${path}`),
    `--allow-fs-write=${inside(folder)}`,
    // From Node 25 on the network needs a permission as well. It is all or nothing, so it can't name the release's destination.
    ...(has("--allow-net") ? ["--allow-net"] : []),
    ...(has("--disable-sigusr1") ? ["--disable-sigusr1"] : []),
  ];
}

/** A folder for this process alone: made when it isn't there, and refused when others can read it. */
export async function ownFolder(path: string, identity?: Identity): Promise<string> {
  if (typeof path !== "string" || !path.trim()) throw new VaultError("not_set_up", "The executor needs a folder of its own.");
  await mkdir(resolve(path), { recursive: true, mode: 0o700 });
  const real = await realpath(path);
  const { mode, uid } = await stat(real);
  if (process.platform !== "win32") {
    if (mode & 0o077) throw new VaultError("not_set_up", `Other people can open ${real}. It will hold keys, so make it yours alone: chmod 700 "${real}"`);
    if (uid !== (identity?.uid ?? process.getuid!())) throw new VaultError("not_set_up", `${real} belongs to somebody else. It has to belong to the user the executor runs as.`);
  }
  return real;
}

/** A path as the permission model wants it: real, and with a slash at the end of a folder. Both spellings, when a link leads there. */
export async function readable(path: string): Promise<ReadonlyArray<string>> {
  const given = resolve(path);
  try {
    const real = await realpath(given);
    const folder = (await stat(real)).isDirectory();
    return [...new Set([given, real])].map((entry) => folder && !entry.endsWith(sep) ? entry + sep : entry);
  } catch {
    throw new VaultError("not_set_up", `${given} can't be read.`);
  }
}

function unavailable(message: string): VaultError {
  return new VaultError("executor_unavailable", message);
}
