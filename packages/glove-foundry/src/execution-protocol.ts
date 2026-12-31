import type { SignalSubscriber } from "station-signal";
import type { FoundryEnvironment } from "./factories/environment.js";
import type { RegistryPlace } from "./factories/registries.js";
import type { OpenWork } from "./run-queue.js";
import type { UncaughtError } from "./uncaught.js";
export const executionEvents = ["onSignalDiscovered", "onRunDispatched", "onRunStarted", "onRunCompleted", "onRunTimeout", "onRunRetry", "onRunFailed", "onRunCancelled", "onRunSkipped", "onRunRescheduled", "onCompleteError", "onLogOutput"] as const satisfies readonly (keyof SignalSubscriber)[];
export type ExecutionEvent = typeof executionEvents[number];
/** An agent, as the process of a run finds it. */
export interface ExecutionAgent {
  route: string;
  filePath: string;
  agentsDir?: string;
  /** The project's folder, for a factory of the project. */
  rootDir?: string;
  /** The registries that its factory can point to. An `env` is empty in here: its values are with those of the factories. */
  registries?: ReadonlyArray<RegistryPlace>;
  /** For an agent of a factory that isn't the project's. */
  contained?: boolean;
}
/** Where `GivenToFactories` has what registries were given, by their names. No agents directory is called that. */
export const REGISTRIES = "registries";
/** What factories were given, by their folder, for each agents directory. */
export type GivenToFactories = Record<string, Record<string, FoundryEnvironment>>;
export interface DaemonInit {
  rootDir: string;
  directory: string;
  loader: string;
  agents: ExecutionAgent[];
  given: GivenToFactories;
  runner: { pollIntervalMs: number; maxConcurrent: number; maxAttempts: number; retryBackoffMs: number };
}
export type DaemonCommand =
  | { method: "init"; options: DaemonInit }
  /** Agents that come later, or that take the place of those with the same routes. */
  | { method: "define"; agents: ExecutionAgent[]; given: GivenToFactories }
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
export type DaemonResponse = { id: number; value?: unknown; error?: string } | { event: ExecutionEvent; value: unknown } | { uncaught: UncaughtError } | { gone: string };
