import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FoundryCoreCommand } from "../../../src/core-tools.js";
import { discoverAgents } from "../../../src/discovery.js";
import type { AgentInstance, FoundryDataAdapter } from "../../../src/primitives.js";
import { FoundryRuntime } from "../../../src/runtime.js";

const here = dirname(fileURLToPath(import.meta.url));

/** A Foundry on the files in FOUNDRY_TEST_QUEUE_DIR, with room for one run at a time. */
export async function startQueueRuntime(agents = "gate-agents", data?: FoundryDataAdapter): Promise<FoundryRuntime> {
  const applicationFilePath = resolve(here, "application.ts");
  // The folder is known only now: this file's default is for the processes Foundry starts.
  const { queueApplication } = await import("./application.js");
  const runtime = new FoundryRuntime({
    rootDir: resolve(here, ".."),
    agents: await discoverAgents({ agentsDir: resolve(here, "..", agents) }),
    application: queueApplication(process.env.FOUNDRY_TEST_QUEUE_DIR!, data),
    applicationFilePath,
    config: { execution: { pollIntervalMs: 10, idlePollIntervalMs: 10, maxConcurrent: 1 } },
  });
  await runtime.start();
  return runtime;
}

/** Has an agent start a task in the background, as its own tool does, and answers the task's run. */
export async function inBackground(runtime: FoundryRuntime, { id: agentId, definitionId, workspaceId }: AgentInstance, conversationId: string, message: string): Promise<string> {
  const id = `background_${message}`;
  await (runtime as unknown as { executeCoreCommand(command: FoundryCoreCommand, parentRunId: string): Promise<void> })
    .executeCoreCommand({ id, type: "background", definitionId, agentId, conversationId, workspaceId, message, reconvene: true }, "parent");
  return (await runtime.listRuns(definitionId)).find((run) => (run.input as { source?: { id?: string } }).source?.id === id)!.id;
}

/** Kills this process alone, once the test says so, and leaves the execution daemon to finish what is at work. */
export async function dieAlone(runtime: FoundryRuntime): Promise<void> {
  const { processId } = (runtime as unknown as { signalRunner: { processId: number } }).signalRunner;
  process.stdout.write(`${JSON.stringify({ daemon: processId })}\n`);
  await once(process, "message");
  process.kill(process.pid, "SIGKILL");
}
