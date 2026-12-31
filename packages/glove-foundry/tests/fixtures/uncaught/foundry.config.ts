import { defineConfig, type FoundryExecutionConfig } from "../../../src/config.js";

const exit = process.env.FOUNDRY_TEST_ON_UNCAUGHT === "exit";
const execution: FoundryExecutionConfig = { pollIntervalMs: 20, idlePollIntervalMs: 20, ...(process.env.FOUNDRY_TEST_THREADS ? { mode: "single-process", threads: Number(process.env.FOUNDRY_TEST_THREADS), ...(process.env.FOUNDRY_TEST_OWN ? { ownProcess: ["caller"] } : {}) } : {}) };

export default defineConfig({ execution, server: { onUncaughtError: exit ? "exit" : undefined } });
