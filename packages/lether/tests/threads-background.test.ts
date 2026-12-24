import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import type { Message, StoreAdapter } from "glove-core";
import { HookBus, type HookPayload } from "../src/index.js";
import { ScriptedModel, type Step } from "./helpers.js";
import { lether, processesMatching, project, results, until } from "./threads-helpers.js";

const sleep = (seconds: number): Step => ({ call: "shell", input: { command: `sleep ${seconds}` } });

/** A child's conversation as stored, for checking that no tool call was left without a result. */
async function messagesOf(agent: object, thread: string): Promise<Message[]> {
  const live = (agent as { live: Map<string, { store: StoreAdapter }> }).live.get(thread);
  return live ? [...(await live.store.getMessages())] : [];
}

function unanswered(messages: Message[]): string[] {
  const answered = new Set(messages.flatMap((message) => (message.tool_results ?? []).map((result) => result.call_id)));
  return messages.flatMap((message) => (message.tool_calls ?? []).map((call) => call.id!)).filter((id) => !answered.has(id));
}

test("threads: a background child's report joins the parent's running turn at its next step", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "explore", name: "scout", background: true, goal: "Find where sum is defined." }] } },
      (view) => {
        assert.match(results(view), /^<thread-started id="th_2" name="scout" agent="explore" status="running">\nIt runs in the background; keep working\./);
        return sleep(1.5);
      },
      (view) => {
        // Host-written, inside the parent's turn, after the step during which the child finished.
        assert.match(view.transcript, /<thread-reports note="Written by the host when a background child thread you started finished\.[^"]*">\n<thread-report id="th_2" name="scout" agent="explore" background="true" status="done">\nsum is in src\/sum\.js:1/);
        return { say: "The scout found it in src/sum.js:1." };
      },
    ],
    th_2: [{ call: "grep", input: { pattern: "function sum" } }, { say: "sum is in src/sum.js:1" }],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Where is sum? Keep working meanwhile.");
  assert.equal(result.text, "The scout found it in src/sum.js:1.");
  assert.equal(result.rounds, 0, "the report arrived during the turn; the gate had nothing to hold");
  assert.equal(agent.session.threads.get("th_2")!.status, "done");
});

test("threads: the gate holds a parent whose background child still runs, once; the roster shows its time and tokens; wait returns the report", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "slow", background: true, isolation: "worktree", tools: ["shell"], goal: "Sleep, then report." }] } },
      (view) => {
        assert.match(view.transcript, /child +th_2 +slow +self +running background \d+ s \d+ tokens worktree th_2-[0-9a-f]+\n/);
        return { say: "Done for now." };
      },
      (view) => {
        assert.match(view.transcript, /Background threads you started are still running: th_2 \(slow, \d+ s\)\. Wait for them \(agent tool, wait: th_2\), stop them \(agent tool, stop: th_2\), or say in your reply why you are finishing without them\./);
        return { call: "agent", input: { wait: ["th_2"], timeoutSeconds: 60 } };
      },
      (view) => {
        assert.match(results(view), /^<thread-report id="th_2" name="slow" agent="self" worktree="th_2-[0-9a-f]+" background="true" status="done">\nslow done/);
        return { say: "slow reported." };
      },
    ],
    th_2: [sleep(1.5), { say: "slow done" }],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Run slow in the background.");
  assert.equal(result.text, "slow reported.");
  assert.equal(result.rounds, 1);
  // Its report came back in the wait's result, so it was not delivered a second time as an event.
  assert.equal(model.seenBy("root").filter((request) => /<thread-reports/.test(request.transcript)).length, 0);
});

test("threads: a parent may finish while a detached child runs; the report reaches its next turn", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "late", background: true, detach: true, isolation: "worktree", tools: ["shell"], goal: "Sleep." }] } },
      { say: "Started late; not waiting." },
      (view) => {
        assert.match(view.transcript, /<thread-report id="th_2" name="late"[^>]*status="done">\nlate done/);
        return { say: "late had finished." };
      },
    ],
    th_2: [sleep(0.5), { say: "late done" }],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const first = await agent.run("Start late.");
  assert.equal(first.rounds, 0, "a detached child does not hold the gate");
  // The status turns done before the report (with its worktree summary) is written; wait for the report itself.
  const runs = (agent as unknown as { background: Map<string, { delivered: boolean }> }).background;
  await until(() => runs.get("th_2")?.delivered === true, 20_000, "the child's report");
  assert.equal((await agent.run("Anything new?")).text, "late had finished.");
});

test("threads: stop ends a running child at its next step without leaving a call unanswered; wait gives up at its timeout", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "loop", background: true, isolation: "worktree", tools: ["shell"], goal: "Sleep many times." }] } },
      { call: "agent", input: { wait: ["th_2"], timeoutSeconds: 1 } },
      (view) => {
        assert.match(results(view), /^th_2 is still running after \d+ s \(waited 1 s\)\. Its report arrives as a <thread-report> when it finishes\./);
        return { call: "agent", input: { stop: ["th_2"] } };
      },
      (view) => {
        const text = results(view);
        assert.match(text, /^<thread-report id="th_2" name="loop"[^>]*status="stopped">\nStopped by the host: stopped by its parent th_1/);
        assert.match(text, /budget: stopped by its parent th_1; used \d+ tokens/);
        return { say: "Stopped loop." };
      },
    ],
    th_2: Array.from({ length: 60 }, () => sleep(0.2)),
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Start and stop.");
  assert.equal(result.text, "Stopped loop.");
  assert.ok(model.seenBy("th_2").length < 60, "the child stopped before its script ran out");
  assert.deepEqual(unanswered(await messagesOf(agent, "th_2")), [], "every tool call the child made has a result");
  assert.equal(agent.session.threads.get("th_2")!.status, "done");
});

test("threads: dispose stops running children, removes clean worktrees and keeps (and lists) ones with work", async () => {
  const where = project();
  const hooks = new HookBus();
  const notices: HookPayload[] = [];
  hooks.on("Notification", (payload) => { if (payload.kind === "worktrees-kept") notices.push(payload); });
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [
        { name: "dirty", isolation: "worktree", goal: "Edit notes.txt." },
        { name: "clean", isolation: "worktree", goal: "Read notes.txt." },
      ] } },
      { call: "agent", input: { runs: [{ name: "long", background: true, detach: true, isolation: "worktree", tools: ["shell"], goal: "Run a long command." }] } },
      { say: "Leaving." },
      { say: "dirty's change is for the user to look at first." },
    ],
    th_2: [{ call: "read", input: { path: "notes.txt" } }, { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } }, { say: "edited" }],
    th_3: [{ call: "read", input: { path: "notes.txt" } }, { say: "read" }],
    th_4: [sleep(41.3), { say: "never" }],
  });
  const agent = lether(model, where, { hooks });
  let disposed = false;
  try {
    const result = await agent.run("Do three things.");
    assert.equal(result.complete, true, result.problems.join("; "));
    await until(() => processesMatching("sleep 41.3").length > 0, 20_000, "the long command to start");
    const [dirty, clean, long] = ["th_2", "th_3", "th_4"].map((id) => agent.session.threads.get(id)!);
    await agent.dispose();
    disposed = true;
    assert.deepEqual(processesMatching("sleep 41.3"), [], "no process outlives dispose");
    assert.equal(long!.status, "cancelled");
    assert.equal(existsSync(clean!.worktree!.path), false, "a worktree with no changes is removed");
    assert.equal(existsSync(long!.worktree!.path), false);
    assert.equal(existsSync(dirty!.worktree!.path), true, "a worktree with work is kept");
    assert.equal(dirty!.worktree!.state, "open");
    assert.deepEqual(agent.keptWorktrees.map((kept) => [kept.thread, kept.files]), [["th_2", ["notes.txt"]]]);
    assert.equal(notices.length, 1);
    assert.match(String(notices[0]!.text), /^Kept 1 worktree with work that was not integrated:\n- th_2: .+ \(branch lether\/[0-9a-f]+\/th_2-[0-9a-f]+\), changes to notes\.txt/);
  } finally {
    if (!disposed) await agent.dispose();
  }
});
