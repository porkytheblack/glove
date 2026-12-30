import type { FoundryExecutionConfig } from "../../src/config.js";

const quick = { pollIntervalMs: 25, idlePollIntervalMs: 25 } as const;

/** Each way that runs can execute in, for tests of what is the same in all of them. */
export const waysToRun: Readonly<Record<string, FoundryExecutionConfig>> = {
  "a process for each run": { ...quick, mode: "process-per-run" },
  "threads that runs share": { ...quick, mode: "single-process", threads: 1 },
  "Foundry's own thread": { ...quick, mode: "single-process", threads: 0 },
};
