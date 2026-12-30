import type { SignalSubscriber } from "station-signal";
import type { OpenWork } from "./run-queue.js";
import type { UncaughtError } from "./uncaught.js";
export const executionEvents = ["onSignalDiscovered", "onRunDispatched", "onRunStarted", "onRunCompleted", "onRunTimeout", "onRunRetry", "onRunFailed", "onRunCancelled", "onRunSkipped", "onRunRescheduled", "onCompleteError", "onLogOutput"] as const satisfies readonly (keyof SignalSubscriber)[];
export type ExecutionEvent = typeof executionEvents[number];
export interface DaemonInit {
  rootDir: string;
  directory: string;
  loader: string;
  agents: Array<{ route: string; filePath: string; agentsDir?: string }>;
  runner: { pollIntervalMs: number; maxConcurrent: number; maxAttempts: number; retryBackoffMs: number };
}
export type DaemonCommand =
  | { method: "init"; options: DaemonInit }
  | { method: "trigger"; name: string; input: unknown; parked?: boolean }
  | { method: "release"; id: string; input: unknown }
  | { method: "get"; id: string }
  | { method: "list"; signalName?: string; live?: boolean }
  | { method: "owed"; open: OpenWork }
  | { method: "cancel"; id: string }
  /** Settles a waiting run that something else stands in for, without a word to who follows runs. */
  | { method: "drop"; id: string; reason: string }
  /** Removes an agent's ended runs, with the messages and results they hold. */
  | { method: "forget"; signalName?: string; agentId: string }
  | { method: "ping" }
  | { method: "stop" };
export interface DaemonRequest { id: number; command: DaemonCommand }
export type DaemonResponse = { id: number; value?: unknown; error?: string } | { event: ExecutionEvent; value: unknown } | { uncaught: UncaughtError };
