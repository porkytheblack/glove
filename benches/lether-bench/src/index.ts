export { DEFAULT_SETTINGS, referenceModel, referenceScript, runSuite, runTask, type RunSuiteOptions, type RunTaskOptions } from "./harness.js";
export { DEFAULT_RESULTS_DIR, compare, compareFiles, readReport, toMarkdown, writeReport, type CompareOptions, type Written } from "./report.js";
export {
  SCHEMA, SCHEMA_VERSION, SCRIPTED_LABEL, TARGETS, evaluateTargets, median, totalsOf,
  type InputConvention, type Source, type SuiteReport, type Target, type TargetStatus, type TaskResult, type Tokens, type Totals,
} from "./schema.js";
export { CHARS_PER_TOKEN, ScriptedModel, estimateTokens, insist, type Script, type Step, type View } from "./scripted.js";
export { counted, newStats, type ModelStats } from "./counting.js";
export { cleanEnv, createFixture, runCheck, runCommand, type CheckOutcome, type CommandOutcome } from "./fixture.js";
export { SUITE, bugfixTask, falseGreenTask, featureTask, questionTask, refactorTask } from "./tasks/index.js";
export { VARIANTS, baseline, full } from "./variants.js";
export type { BenchTask, CheckCommand, CheckContext, TaskCheck, TaskKind, TaskSettings, Variant } from "./types.js";
