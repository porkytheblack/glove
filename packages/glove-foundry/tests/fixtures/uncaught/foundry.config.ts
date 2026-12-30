import { defineConfig, type FoundryExecutionConfig } from "../../../src/config.js";

const exit = process.env.FOUNDRY_TEST_ON_UNCAUGHT === "exit";
const execution: FoundryExecutionConfig = { pollIntervalMs: 20, idlePollIntervalMs: 20, ...(process.env.FOUNDRY_TEST_THREADS ? { mode: "single-process", threads: Number(process.env.FOUNDRY_TEST_THREADS) } : {}) };

export default defineConfig(exit ? { execution, server: { onUncaughtError: "exit" } } : { execution });
