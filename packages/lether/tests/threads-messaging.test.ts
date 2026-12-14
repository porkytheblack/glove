import assert from "node:assert/strict";
import test from "node:test";
import { ThreadRegistry } from "../src/index.js";
import { ScriptedModel, type Step } from "./helpers.js";
import { lether, project, results } from "./threads-helpers.js";

const sleep = (seconds: number): Step => ({ call: "shell", input: { command: `sleep ${seconds}` } });

test("threads: running siblings message each other by id from the roster, and the answer threads back with re", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [
        { name: "asker", isolation: "worktree", tools: ["shell", "message"], goal: "Ask the answerer which file to use." },
        { name: "answerer", isolation: "worktree", tools: ["shell", "message"], goal: "Answer questions from your sibling." },
      ] } },
      (view) => {
        assert.match(results(view), /<thread-report id="th_2" name="asker"[^>]*status="done">\nUse notes\.txt, says th_3\./);
        return { say: "The siblings agreed on notes.txt." };
      },
    ],
    th_2: [
      (view) => {
        // The roster names the sibling the thread can address.
        assert.match(view.transcript, /sibling +th_3 +answerer +self +running/);
        return { call: "message", input: { to: "th_3", expects: "reply", body: "Which file should I edit?" } };
      },
      sleep(1.5),
      (view) => {
        assert.match(view.transcript, /<thread-message id="m_4" from="th_3" name="answerer" relation="sibling" to="th_2" re="m_3" kind="answer">\nnotes\.txt\n<\/thread-message>/);
        return { say: "Use notes.txt, says th_3." };
      },
    ],
    th_3: [
      sleep(0.5),
      (view) => {
        // The question joined this thread's running turn at its next step.
        assert.match(view.transcript, /<thread-message id="m_3" from="th_2" name="asker" relation="sibling" to="th_3" kind="question" expects="reply">\nWhich file should I edit\?\n<\/thread-message>/);
        return { call: "message", input: { to: "th_2", re: "m_3", body: "notes.txt" } };
      },
      { say: "Answered th_2." },
    ],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  const result = await agent.run("Coordinate.");
  assert.equal(result.text, "The siblings agreed on notes.txt.");
  assert.deepEqual(agent.session.threads.log().map((message) => `${message.id} ${message.from}>${message.to} ${message.kind}${message.re ? ` re ${message.re}` : ""}`), [
    "m_1 th_1>th_2 brief", "m_2 th_1>th_3 brief", "m_3 th_2>th_3 question", "m_4 th_3>th_2 answer re m_3",
  ]);
  assert.equal(agent.session.threads.open().length, 0);
  assert.ok(agent.session.threads.log().every((message) => message.deliveredAt), "every message was delivered");
});

test("threads: a parent's message to a running background child joins the child's turn at its next step", async (t) => {
  const where = project();
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "worker", background: true, isolation: "worktree", tools: ["shell", "message"], goal: "Wait for instructions." }] } },
      { call: "message", input: { to: "th_2", body: "Use tabs, not spaces." } },
      (view) => {
        assert.match(results(view), /^Sent m_2 to th_2\.$/, "delivered at once to the running thread");
        return { call: "agent", input: { wait: ["th_2"] } };
      },
      (view) => {
        assert.match(results(view), /status="done">\nGot it: tabs\./);
        return { say: "The worker has its instructions." };
      },
    ],
    th_2: [
      sleep(1),
      (view) => ({ say: /<thread-message id="m_2" from="th_1" name="root" relation="parent" to="th_2" kind="note">\nUse tabs, not spaces\./.test(view.transcript) ? "Got it: tabs." : "no message" }),
    ],
  });
  const agent = lether(model, where);
  t.after(() => agent.dispose());
  assert.equal((await agent.run("Instruct the worker.")).text, "The worker has its instructions.");
});

test("threads: a message being handed over is not handed over again by a pending delivery", async () => {
  const registry = new ThreadRegistry();
  const root = registry.createRoot({ checkout: "/repo" });
  const child = registry.spawn(root.id, { agent: "self", goal: "Listen." });
  const delivered: string[] = [];
  let release!: () => void;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  registry.attach(child.id, async (message) => { delivered.push(message.id); await slow; });
  const sending = registry.send(root.id, { to: child.id, body: "Once only." });
  // The thread starts up while the send is still being delivered.
  const pending = registry.deliverPending(child.id);
  release();
  const [sent] = await sending;
  assert.equal(await pending, 0);
  assert.deepEqual(delivered, [sent!.id]);
  assert.ok(sent!.deliveredAt);
});

test("threads: a message to a thread that is not built yet waits and is delivered when it is", async () => {
  const registry = new ThreadRegistry();
  const root = registry.createRoot({ checkout: "/repo" });
  const child = registry.spawn(root.id, { agent: "self", goal: "Later." });
  const [sent] = await registry.send(root.id, { to: child.id, body: "Read this first." });
  assert.equal(sent!.deliveredAt, undefined);
  const delivered: string[] = [];
  registry.attach(child.id, (message) => { delivered.push(message.id); });
  assert.equal(await registry.deliverPending(child.id), 1);
  assert.equal(await registry.deliverPending(child.id), 0, "a message is handed over once");
  assert.deepEqual(delivered, [sent!.id]);
  assert.ok(registry.message(sent!.id)!.deliveredAt);
});

test("threads: message count and size are bounded, with messages that say what to do", async () => {
  const registry = new ThreadRegistry({ maxMessages: 2, maxBodyChars: 50 });
  const root = registry.createRoot({ checkout: "/repo" });
  const a = registry.spawn(root.id, { agent: "self", goal: "A." });
  const b = registry.spawn(root.id, { agent: "self", goal: "B." });
  await assert.rejects(registry.send(a.id, { to: b.id, body: "x".repeat(51) }), /The body is 51 characters; the limit is 50\. Write the material to a file and send its path\./);
  await registry.send(a.id, { to: b.id, body: "one" });
  await registry.send(b.id, { to: a.id, body: "two" });
  await assert.rejects(registry.send(a.id, { to: b.id, body: "three" }), /reached its limit of 2 thread messages \(threads\.maxMessages\)/);
  // A fan-out that would cross the limit is refused whole.
  const wide = new ThreadRegistry({ maxMessages: 2 });
  const top = wide.createRoot({ checkout: "/repo" });
  for (const goal of ["x", "y", "z"]) wide.spawn(top.id, { agent: "self", goal });
  await assert.rejects(wide.send(top.id, { to: "children", body: "all of you" }), /threads\.maxMessages/);
  assert.equal(wide.log().length, 0);
});
