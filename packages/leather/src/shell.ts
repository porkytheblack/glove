import { spawn } from "node:child_process";
import { providers } from "glove-core/models/providers";

export interface ShellResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly output: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly truncated: boolean;
}

export interface ShellOptions {
  readonly cwd: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  /** Most characters of output kept: the start and the end, with the middle cut. */
  readonly maxOutput?: number;
}

/**
 * Leather's own credentials: the model providers' keys. Commands the model
 * writes never see them. Everything else in the user's environment passes
 * through, as in their own shell: builds need their registry and forge tokens.
 */
const MODEL_KEYS = new Set(
  Object.values(providers)
    .flatMap((provider) => [provider.envVar, ...(provider.fallbackEnvVars ?? [])])
    // AWS credentials are the user's for everything else too (Bedrock reads them).
    .filter((name) => name && !name.startsWith("AWS_")),
);

export function commandEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (name.startsWith("LEATHER_") || name.startsWith("FOUNDRY_")) continue;
    if (MODEL_KEYS.has(name)) continue;
    env[name] = value;
  }
  // Nothing a command starts should wait on a terminal that no one is watching.
  return { ...env, CI: env.CI ?? "1", GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", PAGER: "cat", NO_COLOR: "1" };
}

/** Process groups of commands still running, killed if this process exits first. */
const live = new Set<number>();
let exitHook = false;
function track(pid: number): void {
  live.add(pid);
  if (exitHook) return;
  exitHook = true;
  process.once("exit", () => {
    for (const group of live) {
      try {
        process.kill(-group, "SIGKILL");
      } catch { /* already gone */ }
    }
  });
}

/**
 * Runs a command with bash in its own process group, so a timeout or an
 * abort stops everything it started, not just the shell.
 */
export function runShell(command: string, options: ShellOptions): Promise<ShellResult> {
  const maxOutput = options.maxOutput ?? 30_000;
  const timeoutMs = options.timeoutMs ?? 120_000;
  return new Promise((resolve) => {
    const child = spawn("bash", ["-c", command], {
      cwd: options.cwd,
      env: commandEnv(),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    if (child.pid) track(child.pid);
    let head = "";
    let tail = "";
    let total = 0;
    const take = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      total += text.length;
      if (head.length < maxOutput / 2) {
        const room = maxOutput / 2 - head.length;
        head += text.slice(0, room);
        tail = (tail + text.slice(room)).slice(-maxOutput / 2);
      } else {
        tail = (tail + text).slice(-maxOutput / 2);
      }
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);

    let timedOut = false;
    let aborted = false;
    const kill = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGTERM");
      } catch { /* already gone */ }
      setTimeout(() => {
        try {
          if (child.pid) process.kill(-child.pid, "SIGKILL");
        } catch { /* already gone */ }
      }, 2_000).unref();
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    const onAbort = () => { aborted = true; kill(); };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();

    const finish = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      if (child.pid) live.delete(child.pid);
      options.signal?.removeEventListener("abort", onAbort);
      const truncated = total > head.length + tail.length;
      const output = truncated
        ? `${head}\n\n… ${total - head.length - tail.length} characters cut …\n\n${tail}`
        : head + tail;
      resolve({ exitCode, signal, output, timedOut, aborted, truncated });
    };
    child.on("error", (error) => {
      take(Buffer.from(String(error.message)));
      finish(127, null);
    });
    child.on("close", finish);
  });
}
