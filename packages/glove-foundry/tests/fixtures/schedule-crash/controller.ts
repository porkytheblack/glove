/**
 * A Foundry controller that SIGKILLs its whole process group (itself, the
 * execution daemon and its children) at one checkpoint around a schedule
 * occurrence, with no cleanup. Spawned detached by schedule-recovery tests.
 *
 * FOUNDRY_SCHEDULE_DATA      the FileFoundryDataAdapter file
 * FOUNDRY_SCHEDULE_CRASH_AT  checkpoint, or empty to run until told to stop
 * FOUNDRY_SCHEDULE_JSONB     "1": reads return object keys in PostgreSQL jsonb
 *                            order (shorter keys first, then bytewise), as a
 *                            jsonb column would
 * FOUNDRY_SCHEDULE_QUEUE     the database runs are kept in, or empty for memory
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAgents } from "../../../src/discovery.js";
import { FoundryRuntime } from "../../../src/runtime.js";
import application from "./application.js";

const here = dirname(fileURLToPath(import.meta.url));
const agents = await discoverAgents({ agentsDir: resolve(here, "../schedule-agents") });
const runtime = new FoundryRuntime({
  rootDir: resolve(here, ".."),
  agents,
  application,
  ...(application.runQueue ? { applicationFilePath: resolve(here, "application.ts") } : {}),
  config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10 } },
});
await runtime.start();
process.stdout.write(`${JSON.stringify({ started: true })}\n`);
process.on("message", (message: { stop?: boolean }) => {
  if (message.stop) void runtime.stop().finally(() => process.exit(0));
});
