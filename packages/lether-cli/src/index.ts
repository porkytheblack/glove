/** The lether command as a library: `main` runs it with explicit arguments and streams. */
export { main, type HeadlessResult, type MainIo, type OutputFormat } from "./run.js";
export type { RunTui, TuiOptions } from "./contract.js";
export { runTui } from "./tui/index.js";
export { headlessPolicy } from "./cli/headless.js";
export { resolveLeadModel, resolveNamedModel, NO_MODEL_HELP, type ModelSetup, type ModelResolution } from "./cli/model.js";
