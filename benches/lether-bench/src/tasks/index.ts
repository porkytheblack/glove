import type { BenchTask } from "../types.js";
import { bugfixTask } from "./bugfix.js";
import { ctfDeep } from "./ctf/deep.js";
import { ctfVaultTask } from "./ctf/task.js";
import { falseGreenTask } from "./false-green.js";
import { featureTask } from "./feature.js";
import { questionTask } from "./question.js";
import { refactorTask } from "./refactor.js";

export { bugfixTask, ctfDeep, ctfVaultTask, falseGreenTask, featureTask, questionTask, refactorTask };

/** The fixed suite, in the order it runs. */
export const SUITE: ReadonlyArray<BenchTask> = [bugfixTask, refactorTask, featureTask, questionTask, falseGreenTask];

/**
 * Tasks run only when named (`--tasks ctf-vault`, `--tasks ctf-deep`): the
 * capture-the-flag tasks are for comparing how models and variants approach
 * one larger problem, and would dominate the suite's totals.
 */
export const EXTRA_TASKS: ReadonlyArray<BenchTask> = [ctfVaultTask, ctfDeep];

/** Every task, by id. */
export const ALL_TASKS: ReadonlyArray<BenchTask> = [...SUITE, ...EXTRA_TASKS];

export function findTask(id: string): BenchTask | undefined {
  return ALL_TASKS.find((task) => task.id === id);
}
