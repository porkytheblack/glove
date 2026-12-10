import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { ModelChoice } from "lether";
import type { RunTui } from "../contract.js";
import { UsageError } from "./args.js";

/** What `main` reads and writes; tests pass their own. */
export interface MainIo {
  stdin: NodeJS.ReadableStream;
  stdout: NodeJS.WritableStream;
  stderr: NodeJS.WritableStream;
  env: Record<string, string | undefined>;
  cwd: string;
  /** Where settings, trust, plugins and sessions live. Default: `env.HOME`, else the OS's home directory. */
  home?: string;
  /** Aborted on SIGINT: the run stops, the surface closes, and `main` resolves 130. */
  signal?: AbortSignal;
  /** Whether stdin is a terminal. Default: `stdin.isTTY`. */
  isTTY?: boolean;
  /** A model to use instead of resolving one from flags, environment and settings (tests). */
  model?: ModelChoice;
  /** How `model` is shown; default "custom". */
  modelLabel?: string;
  /** Resolves names that settings give model roles; default: `<provider>/<model>` and LETHER_MODEL_<NAME>. */
  resolveModel?: (name: string) => ModelChoice | undefined;
  /** The terminal interface; default the package's own. */
  runTui?: RunTui;
}

export function homeOf(io: MainIo): string {
  return io.home ?? (io.env.HOME || homedir());
}

export function write(stream: NodeJS.WritableStream, text: string): void {
  stream.write(text.endsWith("\n") || text === "" ? text : `${text}\n`);
}

/** The project directory: `--cwd` against the process's directory. */
export function projectRoot(io: MainIo, cwdFlag: string | undefined): string {
  const root = resolve(io.cwd, cwdFlag ?? ".");
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new UsageError(`--cwd ${cwdFlag}: ${root} is not a directory.`);
  return root;
}

export function isTerminal(io: MainIo): boolean {
  return io.isTTY ?? Boolean((io.stdin as NodeJS.ReadStream).isTTY);
}

/**
 * The variable that makes the terminal interface draw nothing, if one is set: Ink treats CI or
 * CONTINUOUS_INTEGRATION (unless "0" or "false") as a CI log and writes frames only on exit.
 */
export function ciSilencesTerminal(env: Record<string, string | undefined>): string | undefined {
  for (const key of ["CI", "CONTINUOUS_INTEGRATION"]) {
    const value = env[key];
    if (value !== undefined && value !== "0" && value !== "false") return key;
  }
  return undefined;
}

export async function readAll(stream: NodeJS.ReadableStream, signal?: AbortSignal): Promise<string> {
  const chunks: Buffer[] = [];
  const iterable = stream as AsyncIterable<Buffer | string>;
  for await (const chunk of iterable) {
    if (signal?.aborted) break;
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
