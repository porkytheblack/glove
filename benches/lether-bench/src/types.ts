import type { LetherExtension, LetherOptions } from "lether";
import type { Step } from "./scripted.js";

export type TaskKind = "bugfix" | "refactor" | "feature" | "question" | "false-green" | "ctf" | "document" | "site";

/** Whether the fixture's `.claude/skills` is included in a run. */
export type SkillsSetting = "on" | "off";

/** What the harness can see when it checks a task. Paths are relative to the fixture root. */
export interface CheckContext {
  root: string;
  /** The agent's final reply. */
  answer: string;
  read(path: string): string | undefined;
  exists(path: string): boolean;
  /** `git status --porcelain` of the fixture after the run: empty when nothing changed. */
  status: string;
  /**
   * A directory the check may write what it rendered into (page images,
   * screenshots, its own results). Kept when the run was given an artifacts
   * directory, removed with the run's state otherwise.
   */
  artifacts?: string;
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
  /**
   * Facts about the attempt beyond solved or not (took a decoy, which parts
   * were right), read from the tree as the agent left it, beside `assert`.
   * Recorded in the result as `details`; they never decide `solved`.
   */
  details?: (context: CheckContext) => Record<string, unknown> | Promise<Record<string, unknown>>;
}

/** Lether options a task can set. Anything not set takes the harness default. */
export interface TaskSettings {
  mode?: LetherOptions["mode"];
  rules?: LetherOptions["rules"];
  checks?: LetherOptions["checks"];
  gate?: LetherOptions["gate"];
  instructions?: string;
  maxTurns?: number;
  /** Directories outside the fixture the agent may read without asking: see `LetherOptions.readRoots`. */
  readRoots?: string[];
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
  /**
   * More fixture files, built when a run starts (so they can come from a
   * cache that may be missing, and be binary). Merged over `files`.
   */
  assets?: () => Record<string, string | Uint8Array>;
  /** Why this task cannot run now (a missing cache, say), in one line; undefined when it can. */
  preflight?: () => string | undefined;
  /** The variant this task runs under when none is named. */
  defaultVariant?: string;
  /** The time limit per attempt, in seconds, when none is given. */
  defaultTimeoutS?: number;
  /**
   * Tell the model how long it has, at the end of the request. For open-ended tasks, where a
   * model with no deadline in view goes on improving a result that already passes until the
   * limit ends the attempt.
   */
  statesTimeLimit?: boolean;
  /** Paths of what the agent was asked to make (files or directories), copied out before the fixture is removed. */
  deliverables?: string[];
  /** A correct solution as a script for the root thread, for offline runs. */
  reference: Step[];
  /** A reference solution for one variant, where it differs (for example, one that uses an extension's tool). */
  referenceFor?: Record<string, Step[]>;
  /** Scripts for child threads (by thread id, such as th_2) of a variant's reference solution. */
  referenceThreads?: Record<string, Record<string, Step[]>>;
  /** Scripts that must be reported as not solved, by name. Used by the bench's own tests. */
  wrong?: Record<string, Step[]>;
  /** Scripts for the child threads of a wrong script, by its name, then by thread id. */
  wrongThreads?: Record<string, Record<string, Step[]>>;
}

/** Where one run of a task happens, for variants that need to know. */
export interface VariantContext {
  /** The fixture's root. */
  root: string;
  /** The run's state directory (removed after the run). */
  stateDir: string;
  /** An empty home directory for this run, so nothing reads the real user's settings, plugins or trust. */
  home: string;
}

/** A named configuration the suite runs under. */
export interface Variant {
  name: string;
  description: string;
  /** Called once per task run, so each Lether gets its own extension instances. */
  extensions: (context: VariantContext) => LetherExtension[];
  /** Lether options applied after the task's own. */
  options?: Partial<Pick<LetherOptions, "maxTurns" | "gate" | "instructions">>;
  /**
   * Build the Lether with `assemble()` (settings, skills and agent files, MCP,
   * the code tool with language services, execute_js with its code and MCP
   * groups) instead of `createLether` with `extensions` alone. The task's
   * settings reach it as command-line settings; `maxTurns` has no equivalent
   * there and is not applied.
   */
  assemble?: { semantic?: boolean };
}
