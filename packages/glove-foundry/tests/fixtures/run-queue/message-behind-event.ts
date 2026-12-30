/**
 * A Foundry whose agent is at work on an event while a message waits in the
 * same conversation. It kills itself, and leaves the execution daemon to
 * finish the run that has the event.
 */
import { dieAlone, startQueueRuntime } from "./runtime.js";

const runtime = await startQueueRuntime();
const agent = await runtime.createAgent("threader", { id: "ann" });
await runtime.createConversation(agent.id, { id: "chat" });
const { runId } = await runtime.emitEvent(
  { agentId: agent.id, conversationId: "chat" },
  { id: "news-1", source: "test", kind: "news", content: "linger: It rains." },
  { whenIdle: "wake" },
);
while ((await runtime.getRun(runId!))?.status !== "running") await new Promise((resolve) => setTimeout(resolve, 10));
await runtime.send(agent.id, "chat", "after the rain");
await dieAlone(runtime);
