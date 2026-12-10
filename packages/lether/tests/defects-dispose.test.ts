import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import type { Message, StoreAdapter } from "glove-core";
import { openSurface } from "../src/index.js";
import { tempHome } from "./config-helpers.js";
import { ofType } from "./events-helpers.js";
import { ScriptedModel, tempProject } from "./helpers.js";
import { lether, project, until } from "./threads-helpers.js";

async function messagesOf(agent: object, thread: string): Promise<Message[]> {
  const live = (agent as { live: Map<string, { store: StoreAdapter }> }).live.get(thread);
  return live ? [...(await live.store.getMessages())] : [];
}

test("dispose settles, within a bound, while a background child waits on an approver that never answers and holds nothing open", async () => {
  const where = project();
  let asked = false;
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "stuck", background: true, detach: true, isolation: "worktree", goal: "Install." }] } },
      { say: "Started." }, { say: "Started." },
    ],
    th_2: [{ call: "shell", input: { command: "npm install left-pad" } }, { say: "never" }, { say: "never" }],
  });
  // A promise and nothing else: no timer, no socket. If dispose's own waits do not hold the
  // event loop, the process runs out of work and the test ends with dispose still pending.
  const agent = lether(model, where, { approve: () => { asked = true; return new Promise<boolean>(() => {}); } });
  await agent.run("Start it.");
  await until(() => asked, 20_000, "the approval");
  const child = agent.session.threads.get("th_2")!;
  const tree = child.worktree!.path;
  const started = Date.now();
  await agent.dispose();
  const took = Date.now() - started;
  assert.ok(took < 15_000, `dispose took ${took} ms`);
  assert.notEqual(child.status, "running", "the child's turn ended");
  assert.equal(existsSync(tree), false, "the child's worktree held no work, so it was removed as on any dispose");
  const messages = await messagesOf(agent, "th_2");
  const answered = new Set(messages.flatMap((message) => (message.tool_results ?? []).map((result) => result.call_id)));
  const calls = messages.flatMap((message) => message.tool_calls ?? []);
  assert.ok(calls.length >= 1);
  for (const call of calls) assert.ok(answered.has(call.id!), `call ${call.id} has a result: ${JSON.stringify(messages)}`);
  assert.match(JSON.stringify(messages), /The session ended before anyone answered the approval request/);
});

test("a surface's close denies, at once and with its reason, an approval a child asks for after close started", async () => {
  const root = tempProject({
    "a.txt": "one\n",
    ".lether/settings.json": JSON.stringify({ permissions: { allow: ["shell(sleep *)"] } }),
  });
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "late", background: true, detach: true, isolation: "worktree", tools: ["shell"], goal: "Sleep, then print." }] } },
      { say: "Started." }, { say: "Started." },
    ],
    // Two calls in one step: the second asks after the first, whatever stop arrives between them.
    th_2: [{ calls: [{ call: "shell", input: { command: "sleep 0.6" } }, { call: "shell", input: { command: "printf hi" } }] }, { say: "done" }, { say: "done" }],
  });
  const surface = await openSurface({ root, home: tempHome(), model, persist: false, watch: false, semantic: false, trust: "trusted" });
  await surface.lether.run("Start it.");
  await until(() => surface.lether.session.threads.get("th_2")?.status === "running", 20_000, "the child to start");
  const started = Date.now();
  await surface.close("Closing for the night.");
  const took = Date.now() - started;
  const resolved = ofType(surface.events.history(), "approval.resolved");
  assert.equal(resolved.length, 1, "the child asked after close started");
  assert.equal(resolved[0]!.by, "cancelled");
  assert.equal(resolved[0]!.note, "Closing for the night.");
  assert.ok(took < 1_900, `close took ${took} ms, near or past the 2 s grace`);
});
