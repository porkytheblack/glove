import type { BenchTask } from "../types.js";
import { bugfixTask } from "./bugfix.js";
import { falseGreenTask } from "./false-green.js";
import { featureTask } from "./feature.js";
import { questionTask } from "./question.js";
import { refactorTask } from "./refactor.js";

export { bugfixTask, falseGreenTask, featureTask, questionTask, refactorTask };

/** The fixed suite, in the order it runs. */
export const SUITE: ReadonlyArray<BenchTask> = [bugfixTask, refactorTask, featureTask, questionTask, falseGreenTask];
