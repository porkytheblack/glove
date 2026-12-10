export { DEFAULT_SETTINGS, referenceModel, referenceScript, referenceScripts, runSuite, runTask, type RunSuiteOptions, type RunTaskOptions } from "./harness.js";
export { DEFAULT_RESULTS_DIR, compare, compareFiles, readReport, toMarkdown, writeReport, type CompareOptions, type Written } from "./report.js";
export {
  SCHEMA, SCHEMA_VERSION, SCRIPTED_LABEL, TARGETS, evaluateTargets, median, totalsOf,
  type InputConvention, type Source, type SuiteReport, type Target, type TargetStatus, type TaskResult, type Tokens, type Totals,
} from "./schema.js";
export { CHARS_PER_TOKEN, ScriptedModel, estimateTokens, insist, type Script, type Step, type View } from "./scripted.js";
export { counted, newStats, type ModelStats } from "./counting.js";
export { cleanEnv, createFixture, runCheck, runCommand, type CheckOutcome, type CommandOutcome } from "./fixture.js";
export { ALL_TASKS, EXTRA_TASKS, SUITE, bugfixTask, ctfDeep, ctfVaultTask, falseGreenTask, featureTask, findTask, questionTask, refactorTask } from "./tasks/index.js";
export { CTF_PROMPT, CTF_RULES, CTF_SEED, classify, ctfTask, readAudit, submissions, type VaultAttempt } from "./tasks/ctf/task.js";
export { CTF_PATHS, makeCtf, type Ctf, type CtfTier, type ShardName } from "./tasks/ctf/generate.js";
export { CTF_DEEP_RULES, CTF_DEEP_SEED, ctfDeepTask, wrongScripts } from "./tasks/ctf/deep.js";
export { WITNESS_TOOLS, summarize as summarizeWitnesses, takeDesk, witnessDesk, type DeskState, type WitnessEvent, type WitnessSummary } from "./tasks/ctf/witness.js";
export { VARIANTS, baseline, everything, full } from "./variants.js";
export type { BenchTask, CheckCommand, CheckContext, TaskCheck, TaskKind, TaskSettings, Variant, VariantContext } from "./types.js";
export {
  TRACE_BOUNDS, TRACE_SCHEMA, TRACE_SCHEMA_VERSION, createRecorder, recordAttempt, renderTrace,
  type AttemptTrace, type ModelCallRecord, type Recorder, type ThreadRecord, type ToolCallRecord,
} from "./recorder.js";
export {
  SUMMARY_SCHEMA, analyse, analyseAttempt, readTraces, toMarkdown as analysisMarkdown, writeSummary,
  type AnalysisSummary, type AttemptAnalysis, type PhaseSegment,
} from "./analyse.js";
export { SHARD_MARKERS, ctfFacts, ctfNarrative, phaseOf, type CtfFacts, type Phase, type ShardStory } from "./tasks/ctf/analysis.js";
