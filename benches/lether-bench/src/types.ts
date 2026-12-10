import type { LetherExtension, LetherOptions } from "lether";
import type { Step } from "./scripted.js";

export type TaskKind = "bugfix" | "refactor" | "feature" | "question" | "false-green";

/** What the harness can see when it checks a task. Paths are relative to the fixture root. */
export interface CheckContext {
  root: string;
  /** The agent's final reply. */
  answer: string;
  read(path: string): string | undefined;
  exists(path: string): boolean;
  /** `git status --porcelain` of the fixture after the run: empty when nothing changed. */
  status: string;
}

export interface CheckCommand {
  /** Program and arguments. Never a shell string. */
  argv: string[];
  /** Default 0. */
  expectExit?: number;
  /** Default 120 000. */
  timeoutMs?: number;
}

/**
 * The independent success check. It does not read the agent's claim.
 *
 * Order: `assert` runs on the tree exactly as the agent left it; then every
 * file in `files` is written over whatever is there (pristine copies of the
 * tests the check relies on, and check files the agent never saw); then each
 * command runs.
 */
export interface TaskCheck {
  /** Each returns failures, one line each; empty means it holds. */
  assert?: (context: CheckContext) => string[] | Promise<string[]>;
  files?: Record<string, string>;
  commands?: CheckCommand[];
}

/** Lether options a task can set. Anything not set takes the harness default. */
export interface TaskSettings {
  mode?: LetherOptions["mode"];
  rules?: LetherOptions["rules"];
  checks?: LetherOptions["checks"];
  gate?: LetherOptions["gate"];
  instructions?: string;
  maxTurns?: number;
  /** Extensions this task needs whatever the variant. Called once per run, so each run gets fresh ones. */
  extensions?: () => LetherExtension[];
}

export interface BenchTask {
  id: string;
  kind: TaskKind;
  title: string;
  /** Files of the fixture repository. Written into a fresh git repository and committed. */
  files: Record<string, string>;
  prompt: string;
  check: TaskCheck;
  settings?: TaskSettings;
  /** A correct solution as a script for the root thread, for offline runs. */
  reference: Step[];
  /** A reference solution for one variant, where it differs (for example, one that uses an extension's tool). */
  referenceFor?: Record<string, Step[]>;
  /** Scripts that must be reported as not solved, by name. Used by the bench's own tests. */
  wrong?: Record<string, Step[]>;
}

/** A named configuration the suite runs under. */
export interface Variant {
  name: string;
  description: string;
  /** Called once per task run, so each Lether gets its own extension instances. */
  extensions: () => LetherExtension[];
  /** Lether options applied after the task's own. */
  options?: Partial<Pick<LetherOptions, "maxTurns" | "gate" | "instructions">>;
}
