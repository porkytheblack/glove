/** The agreement between `main` and the terminal interface. */
import type { Surface } from "lether";

/** What `main` hands the terminal interface when no prompt was given on the command line. */
export interface TuiOptions {
  surface: Surface;
  stdin: NodeJS.ReadStream | NodeJS.ReadableStream;
  stdout: NodeJS.WriteStream | NodeJS.WritableStream;
  /** Shown in the status line, for example "openrouter/deepseek/deepseek-v4.1-flash". */
  modelLabel: string;
  /** A first prompt to run at once. */
  initialPrompt?: string;
  /** Aborted (SIGTERM, or SIGINT from outside the terminal): the interface stops its turn and quits. */
  signal?: AbortSignal;
}

/** Runs until the user quits; resolves the process exit code. It does not close the surface. */
export type RunTui = (options: TuiOptions) => Promise<number>;
