// Runs the suite in another execution mode: `FOUNDRY_TEST_MODE=threads` or
// `own-thread`, with `--import ./tests/support/execution-mode.ts`. Tests that
// set an execution mode themselves keep it.
import { DEFAULT_FOUNDRY_CONFIG } from "../../src/config.js";

const mode = process.env.FOUNDRY_TEST_MODE;
if (mode) Object.assign(DEFAULT_FOUNDRY_CONFIG.execution, { mode: "single-process", ...(mode === "own-thread" ? { threads: 0 } : {}) });
