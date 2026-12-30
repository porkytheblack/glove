/**
 * A Foundry with one run at work and others that wait, which kills its whole
 * process group (itself, the execution daemon and the run) with no cleanup.
 * Spawned detached by the run queue's restart test, which starts another on
 * the same files.
 */
import { once } from "node:events";
import { inBackground, startQueueRuntime } from "./runtime.js";

const runtime = await startQueueRuntime();
const agent = await runtime.createAgent("threader", { id: "ann" });
for (const id of ["chat", "news", "jobs", "tasks", "gone"]) await runtime.createConversation(agent.id, { id });

// Its result is in the shared inbox, or would be: the test takes it out again.
const quick = await inBackground(runtime, agent, "tasks", "quick");
await runtime.waitForRun(quick);
while ((await runtime.listSharedInbox(agent.workspaceId)).length === 0) await new Promise((resolve) => setTimeout(resolve, 10));

// It works until something joins it, which nothing does. There is room for one run.
const atWork = await inBackground(runtime, agent, "chat", "hold");
while ((await runtime.getRun(atWork))?.status !== "running") await new Promise((resolve) => setTimeout(resolve, 10));
const waiting = [];
for (const text of ["second", "third"]) waiting.push((await runtime.send(agent.id, "chat", text)).id);
waiting.push((await runtime.send(agent.id, "jobs", "job")).id);
waiting.push(await inBackground(runtime, agent, "tasks", "task"));
const gone = (await runtime.send(agent.id, "gone", "for nobody")).id;
const { runId: news } = await runtime.emitEvent(
  { agentId: agent.id, conversationId: "news" },
  { id: "news-1", source: "test", kind: "news", content: "It rains." },
  { whenIdle: "wake" },
);

process.stdout.write(`${JSON.stringify({ atWork, waiting, gone, news, workspace: agent.workspaceId })}\n`);
await once(process, "message");
process.kill(-process.pid, "SIGKILL");
