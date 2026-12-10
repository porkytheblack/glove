/**
 * glove-execution's `SandboxBackend` over the host workbench, where a sandbox
 * is a checkout: `primary` is the project itself, and `create` makes a git
 * worktree. Foundry's sandbox adapter (`createSandboxAdapter`) can drive it,
 * adding grants and capacity; this layer adds Lether's permission rules,
 * which hold on this path to commands and files as on every other.
 */
import { Buffer } from "node:buffer";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SandboxBackend, SandboxInput, SandboxMethod } from "glove-execution";
import type { CallDescriptor, Verdict } from "../permissions.js";
import { WorkbenchError, type HostWorkbench, type JobInfo } from "../workbench.js";
import { readRange } from "./jobs.js";
import { checkRefName } from "./worktrees.js";

export interface WorkbenchSandboxOptions {
  /**
   * Decides each command and file access, as a thread's `PermissionPolicy`
   * does. "ask" is refused: nobody can be asked on this path.
   */
  policy: { decide(call: CallDescriptor): Verdict };
  /** Session name for worktree branches. Default "sandbox". */
  session?: string;
  /** The id of the primary checkout. Default "primary". */
  primaryId?: string;
}

/** Shaped like station-sandbox's `CommandRun`, which the sandbox adapter's operations describe. */
interface CommandRun {
  id: string;
  sandboxId: string;
  status: "running" | "completed" | "failed" | "cancelled";
  stdout: string;
  stderr: string;
  truncated: boolean;
  exitCode: number | null;
  startedAt: string;
  finishedAt?: string;
}

export class SandboxRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

/**
 * The sandbox adapter passes on the code and message only of its own
 * `ExecutionError`. It is loaded when a refusal happens, not at import, so
 * Lether does not load glove-execution (and its REPL) unless this is used.
 */
async function asExecutionError(refusal: SandboxRefusal): Promise<Error> {
  try {
    const { ExecutionError } = await import("glove-execution");
    return new ExecutionError(refusal.code, refusal.message);
  } catch {
    return refusal;
  }
}

const METHODS = [
  "create", "get", "destroy", "exec", "command", "cancel",
  "listFiles", "readFile", "writeFile", "removeFile",
  "startService", "services", "service", "stopService", "restartService", "removeService",
] as const satisfies ReadonlyArray<Exclude<SandboxMethod, "list">>;

export function workbenchSandboxBackend(primary: HostWorkbench, options: WorkbenchSandboxOptions): SandboxBackend {
  const primaryId = options.primaryId ?? "primary";
  const session = checkRefName("Session", options.session ?? "sandbox");
  const created = new Map<string, string>();
  const services = new Map<string, { sandbox: string; name: string; command: string; cwd?: string; createdAt: string }>();
  let counter = 0;

  const guard = (call: CallDescriptor) => {
    const verdict = options.policy.decide(call);
    if (verdict.decision !== "allow") throw new SandboxRefusal("forbidden", verdict.decision === "ask" ? `${verdict.reason} Nobody can approve it here.` : verdict.reason);
  };
  const bench = async (id: string): Promise<HostWorkbench> => {
    if (id === primaryId) return primary;
    try { return await primary.worktree(id); } catch { throw new SandboxRefusal("not_found", `Sandbox ${id} not found.`); }
  };
  const describe = async (id: string) => ({ id, backend: "lether-workbench", createdAt: created.get(id) ?? new Date(0).toISOString(), root: (await bench(id)).root });
  /** A run as station-sandbox reports one: the whole output so far (bounded), not what is new since a read. */
  const run = async (sandbox: string, info: JobInfo): Promise<CommandRun> => {
    // Status first: once it says ended, the log is complete.
    const running = info.endedAt === undefined;
    const output = await readRange(info.log, 0, 32_000);
    return {
      id: info.handle, sandboxId: sandbox,
      status: running ? "running" : info.status === "killed" ? "cancelled" : info.exit === 0 ? "completed" : "failed",
      stdout: output.text, stderr: "", truncated: output.truncated, exitCode: running ? null : info.exit ?? null,
      startedAt: new Date(info.startedAt).toISOString(), ...(info.endedAt ? { finishedAt: new Date(info.endedAt).toISOString() } : {}),
    };
  };
  const info = (b: HostWorkbench, handle: string): JobInfo => {
    const found = b.backgroundJobs().find((job) => job.handle === handle);
    if (!found) throw new SandboxRefusal("not_found", `Command ${handle} not found.`);
    return found;
  };
  const serviceView = (key: string, b: HostWorkbench) => {
    const entry = services.get(key)!;
    const handle = b.serviceHandle(entry.name);
    const job = handle ? b.backgroundJobs().find((candidate) => candidate.handle === handle) : undefined;
    return {
      id: entry.name, sandboxId: entry.sandbox, name: entry.name, command: entry.command, ...(entry.cwd ? { cwd: entry.cwd } : {}),
      restart: { policy: "never" as const, maxRestarts: 0, delayMs: 1000 },
      status: !job ? "stopped" as const : job.status === "running" ? "running" as const : job.status === "killed" ? "stopped" as const : "failed" as const,
      restartCount: 0, stdout: "", stderr: "", truncated: false, createdAt: entry.createdAt,
      ...(job ? { startedAt: new Date(job.startedAt).toISOString() } : {}),
      ...(job?.endedAt ? { finishedAt: new Date(job.endedAt).toISOString() } : {}),
      exitCode: job?.exit ?? null, history: [],
    };
  };
  const serviceKey = (id: string, name: string) => `${id}\u0000${name}`;
  const startService = async (id: string, input: { name: string; command: string; cwd?: string }) => {
    const b = await bench(id);
    const cwd = input.cwd ? b.relative(input.cwd, ".") : ".";
    guard({ tool: "shell", kind: "shell", command: input.command });
    const started = await b.startService({ name: input.name, command: input.command, cwd });
    if (!started.ready) throw new SandboxRefusal("service_failed", `Service ${input.name} did not start: ${started.reason}.`);
    const key = serviceKey(id, input.name);
    services.set(key, { sandbox: id, name: input.name, command: input.command, ...(input.cwd ? { cwd } : {}), createdAt: services.get(key)?.createdAt ?? new Date().toISOString() });
    return serviceView(key, b);
  };
  const requireService = (id: string, name: string) => {
    const key = serviceKey(id, name);
    if (!services.has(key)) throw new SandboxRefusal("not_found", `Service ${name} not found.`);
    return key;
  };

  async function invoke<M extends SandboxMethod>(method: M, raw: SandboxInput<M>, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    const input = raw as Record<string, any>;
    try {
      switch (method) {
        case "create": {
          const id = `sb-${Date.now().toString(36)}-${++counter}`;
          await primary.createWorktree({ name: id, session });
          created.set(id, new Date().toISOString());
          return describe(id);
        }
        case "list":
          throw new SandboxRefusal("forbidden", "Unscoped listing is unavailable.");
        case "get":
          return describe(input.id);
        case "destroy": {
          if (input.id === primaryId) throw new SandboxRefusal("forbidden", "The primary checkout cannot be destroyed.");
          await bench(input.id);
          await primary.removeWorktree(input.id, { deleteBranch: true });
          created.delete(input.id);
          for (const key of [...services.keys()]) if (key.startsWith(`${input.id}\u0000`)) services.delete(key);
          return { id: input.id, destroyed: true };
        }
        case "exec": {
          const b = await bench(input.id);
          guard({ tool: "shell", kind: "shell", command: input.command });
          const job = b.startBackground(input.command, input.cwd ? { cwd: b.relative(input.cwd, ".") } : {});
          return run(input.id, job);
        }
        case "command":
        case "cancel": {
          const b = await bench(input.id);
          info(b, input.runId);
          if (method === "cancel") await b.killBackground(input.runId, { maxOutput: 0 });
          return run(input.id, info(b, input.runId));
        }
        case "listFiles": {
          const b = await bench(input.id);
          const path = b.relative(input.path ?? ".", ".");
          guard({ tool: "read", kind: "read", paths: b.decisionPaths(path, ".") });
          const dir = b.resolve(path, ".");
          const names = (await readdir(dir, { withFileTypes: true })).map((entry) => entry.name).sort();
          const offset = input.options?.offset ?? 0;
          const limit = input.options?.limit ?? 200;
          const entries = [];
          for (const name of names.slice(offset, offset + limit)) {
            const child = join(dir, name);
            const info = await stat(child).catch(() => undefined);
            if (!info) continue;
            entries.push({
              name, path: path === "." ? name : `${path}/${name}`, type: info.isDirectory() ? "directory" : "file",
              size: info.isDirectory() ? 0 : info.size, modifiedAt: info.mtime.toISOString(),
            });
          }
          return { entries, ...(offset + limit < names.length ? { nextOffset: offset + limit } : {}) };
        }
        case "readFile": {
          const b = await bench(input.id);
          const path = b.relative(input.path, ".");
          guard({ tool: "read", kind: "read", paths: b.decisionPaths(path, ".") });
          const data = await readFile(b.resolve(path, "."));
          const offset = Math.min(input.options?.offset ?? 0, data.length);
          const chunk = data.subarray(offset, offset + (input.options?.length ?? 1024 * 1024));
          return { path, base64: chunk.toString("base64"), bytes: chunk.length, totalBytes: data.length, nextOffset: offset + chunk.length };
        }
        case "writeFile": {
          const b = await bench(input.id);
          const path = b.relative(input.path, ".");
          // Writing through a link writes what it names, so both are decided.
          guard({ tool: "write", kind: "edit", paths: b.decisionPaths(path, ".") });
          const absolute = b.resolve(path, ".");
          if (input.options.createParents) await mkdir(dirname(absolute), { recursive: true });
          const data = Buffer.from(input.options.base64, "base64");
          b.noteOwnWrite(absolute, data);
          await writeFile(absolute, data);
          const info = await stat(absolute);
          return { name: path.split("/").pop(), path, type: "file", size: info.size, modifiedAt: info.mtime.toISOString() };
        }
        case "removeFile": {
          const b = await bench(input.id);
          const path = b.relative(input.path, ".");
          if (path === ".") throw new SandboxRefusal("forbidden", "The checkout root cannot be removed.");
          // A link among the parents leads the removal elsewhere; a final link is removed itself, but is decided as the write tool decides it.
          guard({ tool: "write", kind: "edit", paths: b.decisionPaths(path, ".") });
          const absolute = b.resolve(path, ".");
          b.noteOwnWrite(absolute, null);
          await rm(absolute, { recursive: input.options?.recursive ?? false, force: false });
          return { path, removed: true };
        }
        case "startService":
          return startService(input.id, input.options);
        case "services": {
          const b = await bench(input.id);
          return [...services.keys()].filter((key) => key.startsWith(`${input.id}\u0000`)).map((key) => serviceView(key, b));
        }
        case "service": {
          const b = await bench(input.id);
          return serviceView(requireService(input.id, input.serviceId), b);
        }
        case "stopService": {
          const b = await bench(input.id);
          const key = requireService(input.id, input.serviceId);
          if (b.serviceHandle(input.serviceId)) await b.stopService(input.serviceId);
          return serviceView(key, b);
        }
        case "restartService": {
          const b = await bench(input.id);
          const entry = services.get(requireService(input.id, input.serviceId))!;
          if (b.serviceHandle(entry.name)) await b.stopService(entry.name);
          return startService(input.id, { name: entry.name, command: entry.command, ...(entry.cwd ? { cwd: entry.cwd } : {}) });
        }
        case "removeService": {
          const b = await bench(input.id);
          const key = requireService(input.id, input.serviceId);
          if (b.serviceHandle(input.serviceId)) await b.stopService(input.serviceId);
          services.delete(key);
          return { id: input.serviceId, removed: true };
        }
        default:
          throw new SandboxRefusal("unsupported", `${method} is not supported by the workbench backend.`);
      }
    } catch (cause) {
      if (cause instanceof SandboxRefusal) throw await asExecutionError(cause);
      if (cause instanceof WorkbenchError) throw await asExecutionError(new SandboxRefusal("invalid_request", cause.message));
      if (cause instanceof Error && cause.name === "PathError") throw await asExecutionError(new SandboxRefusal("forbidden", cause.message));
      const code = (cause as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") throw await asExecutionError(new SandboxRefusal("not_found", "No such file or directory."));
      if (code === "EISDIR" || code === "ENOTDIR" || code === "ENOTEMPTY" || code === "EEXIST") throw await asExecutionError(new SandboxRefusal("invalid_request", `The path is not usable that way (${code}).`));
      throw cause;
    }
  }

  return { name: "lether-workbench", methods: METHODS, invoke };
}
