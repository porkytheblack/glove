/**
 * A Foundry whose assistant has handed work to another agent, over the agents
 * and with the message in its arguments. It kills itself while the other agent
 * is at work, and leaves the execution daemon to finish that run. With
 * FOUNDRY_TEST_CODER_SLEEPS the other agent sleeps first, and is at work once
 * it has woken.
 */
import { once } from "node:events";
import { startQueueRuntime } from "./runtime.js";

const [agents, message] = process.argv.slice(2) as [string, string];
const runtime = await startQueueRuntime(agents);
const assistant = await runtime.createAgent("assistant");
await runtime.createAgent("coder", { id: "cody" });
const conversation = await runtime.createConversation(assistant.id);
await runtime.send(assistant.id, conversation.id, message);
const woken = async () => new Set((await runtime.listScheduleOccurrences({ status: "accepted" })).map(({ runId }) => runId));
const atWork = async () => {
  const running = (await runtime.listRuns("coder")).filter((run) => run.status === "running");
  const isWoken = process.env.FOUNDRY_TEST_CODER_SLEEPS ? await woken() : undefined;
  return running.some((run) => !isWoken || isWoken.has(run.id));
};
while (!(await atWork())) await new Promise((resolve) => setTimeout(resolve, 10));

const { processId } = (runtime as unknown as { signalRunner: { processId: number } }).signalRunner;
process.stdout.write(`${JSON.stringify({ daemon: processId })}\n`);
await once(process, "message");
process.kill(process.pid, "SIGKILL");
