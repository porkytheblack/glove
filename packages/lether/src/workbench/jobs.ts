/**
 * Background commands: started detached in their own process group, output
 * kept whole in a log file on disk, read back incrementally and bounded.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createWriteStream, openSync, type WriteStream } from "node:fs";
import { open, stat } from "node:fs/promises";

export type JobStatus = "running" | "exited" | "killed";

export interface JobInfo {
  handle: string;
  command: string;
  /** Working directory, relative to the root. */
  cwd: string;
  /** Set for a service. */
  service?: string;
  status: JobStatus;
  pid?: number;
  exit?: number;
  startedAt: number;
  endedAt?: number;
  /** The whole output, on disk. */
  log: string;
}

export interface JobRead {
  handle: string;
  running: boolean;
  /** Set once the command has ended. */
  exit?: number;
  status: JobStatus;
  /** What it printed since the last read, bounded. */
  output: string;
  truncated: boolean;
  log: string;
  durationMs: number;
}

/** Head and tail of a byte range of a file, without reading the middle. */
export async function readRange(file: string, from: number, max: number): Promise<{ text: string; end: number; truncated: boolean }> {
  let size: number;
  try { size = (await stat(file)).size; } catch { return { text: "", end: from, truncated: false }; }
  if (size <= from) return { text: "", end: size, truncated: false };
  const handle = await open(file, "r");
  try {
    const read = async (position: number, length: number) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead).toString("utf8");
    };
    const length = size - from;
    if (length <= max) return { text: await read(from, length), end: size, truncated: false };
    const head = Math.floor(max * 0.4);
    const tail = max - head;
    const text = `${await read(from, head)}\n… ${length - max} bytes omitted …\n${await read(size - tail, tail)}`;
    return { text, end: size, truncated: true };
  } finally {
    await handle.close();
  }
}

export interface JobSpawn {
  handle: string;
  /** What it was asked to run, for reports and permission checks. */
  command: string;
  /** The shell text actually run, when it adds to `command`. */
  script?: string;
  /** Absolute directory to run in. */
  cwd: string;
  /** Relative form, for reports. */
  cwdRelative: string;
  env: NodeJS.ProcessEnv;
  log: string;
  service?: string;
  /** Called with each chunk of output, for readiness patterns. */
  onOutput?: (chunk: string) => void;
}

/**
 * Process groups still running, so they can be killed when this process
 * exits without disposing its workbenches. A process killed outright (SIGKILL)
 * runs no handler, and its groups outlive it.
 */
const live = new Set<number>();
let exitHook = false;

function track(pid: number): void {
  live.add(pid);
  if (exitHook) return;
  exitHook = true;
  process.once("exit", () => {
    for (const group of live) {
      try { process.kill(-group, "SIGKILL"); } catch { /* already gone */ }
    }
  });
}

export class Job {
  readonly info: JobInfo;
  /** Resolves with the exit code once the process has ended and its output is on disk. */
  readonly done: Promise<number>;
  private readonly child: ChildProcess;
  private readonly sink: WriteStream;
  private offset = 0;

  constructor(spec: JobSpawn) {
    this.info = {
      handle: spec.handle, command: spec.command, cwd: spec.cwdRelative, status: "running",
      startedAt: Date.now(), log: spec.log, ...(spec.service ? { service: spec.service } : {}),
    };
    // Opened now, so the log exists the moment the handle is returned.
    this.sink = createWriteStream(spec.log, { fd: openSync(spec.log, "a") });
    this.child = spawn("bash", ["-c", spec.script ?? spec.command], { cwd: spec.cwd, env: spec.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    if (this.child.pid) {
      this.info.pid = this.child.pid;
      track(this.child.pid);
    }
    const collect = (chunk: Buffer) => {
      this.sink.write(chunk);
      spec.onOutput?.(chunk.toString("utf8"));
    };
    this.child.stdout!.on("data", collect);
    this.child.stderr!.on("data", collect);
    this.done = new Promise((resolve) => {
      let ended = false;
      const finish = (code: number, note?: string) => {
        if (ended) return;
        ended = true;
        const at = Date.now();
        if (note) this.sink.write(`\n${note}\n`);
        // Ended only once the log holds everything, so a read that sees the end sees all the output.
        this.sink.end(() => {
          if (this.info.status === "running") this.info.status = "exited";
          this.info.exit = code;
          this.info.endedAt = at;
          resolve(code);
        });
      };
      this.child.on("error", (cause) => finish(127, `could not start bash: ${cause.message}`));
      this.child.on("close", (code, signal) => finish(code ?? 128 + (signal === "SIGKILL" ? 9 : 15), signal ? `killed by ${signal}` : undefined));
    });
  }

  /** True until the process has ended, a kill in progress included. */
  get running(): boolean {
    return this.info.endedAt === undefined;
  }

  /** Signal the whole process group. */
  signal(sig: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (!pid) return;
    try { process.kill(-pid, sig); } catch { if (this.running) try { this.child.kill(sig); } catch { /* already gone */ } }
  }

  /**
   * Stop the process group: TERM, then KILL after a grace period. Resolves
   * when the leader has ended. A group whose leader already exited may still
   * hold what it started in the background (`server &`), so it is killed too.
   */
  async kill(graceMs = 2000): Promise<number> {
    if (this.running && this.info.status !== "killed") {
      this.info.status = "killed";
      this.signal("SIGTERM");
      const timer = setTimeout(() => this.signal("SIGKILL"), graceMs);
      try { await this.done; } finally { clearTimeout(timer); }
    }
    await this.done;
    // Children that ignored TERM, or outlived the leader, are still in the group.
    this.signal("SIGKILL");
    if (this.info.pid) live.delete(this.info.pid);
    return this.info.exit!;
  }

  /** Output since the last read, bounded. */
  async read(max: number): Promise<JobRead> {
    // Whether it ran is taken before the read: once ended, the log is complete.
    const running = this.running;
    const range = await readRange(this.info.log, this.offset, max);
    this.offset = range.end;
    return {
      handle: this.info.handle, running, status: running ? "running" : this.info.status,
      ...(running ? {} : { exit: this.info.exit! }),
      output: range.text, truncated: range.truncated, log: this.info.log,
      durationMs: (this.info.endedAt ?? Date.now()) - this.info.startedAt,
    };
  }
}
