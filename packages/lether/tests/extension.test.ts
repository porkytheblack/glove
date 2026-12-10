import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { Session, ThreadStore, createLether, type LetherExtension, type SessionSnapshot, type TurnResult } from "../src/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState } from "./helpers.js";

const base = { mode: "accept-edits" as const, rules: { allow: ["shell(node --test)"] }, checks: { test: "node --test" } };

test("an extension adds a tool behind the gateway, context, instructions, a thread kind, a store and a turn hook", async () => {
  const turns: Array<{ thread: string; result: TurnResult }> = [];
  const stores: string[] = [];
  let setups = 0;
  const extension: LetherExtension = {
    name: "probe",
    setup: () => { setups++; },
    tools: (_session, thread) => [
      { name: "whoami", description: "Say which thread this is.", inputSchema: z.object({}), kind: "read", run: async () => ({ ok: true, text: `you are ${thread.id}` }) },
      { name: "deploy", description: "Deploy.", inputSchema: z.object({}), kind: "other", run: async () => ({ ok: true, text: "deployed" }) },
    ],
    context: (_session, thread) => `<probe thread="${thread.id}"/>`,
    instructions: () => "Prefer small commits.",
    agents: { scout: { description: "Looks around.", tools: ["glob"], mode: "plan", prompt: "You are a scout." } },
    store: (thread) => { stores.push(thread.id); return new ThreadStore(`probe_${thread.id}`); },
    afterTurn: (_session, thread, result) => { turns.push({ thread: thread.id, result }); },
  };
  const model = new ScriptedModel({
    root: [
      { calls: [{ call: "whoami", input: {} }, { call: "deploy", input: {} }] },
      { call: "agent", input: { runs: [{ agent: "scout", goal: "Look." }] } },
      { say: "done" },
    ],
    th_2: [{ call: "whoami", input: {} }, { say: "looked" }],
  });
  const agent = createLether({ root: tempProject(BUGGY_PROJECT), stateDir: tempState(), model, ...base, rules: { deny: ["deploy"] }, instructions: "Use pnpm.", extensions: [extension] });
  const result = await agent.run("Go.");
  assert.equal(result.text, "done");
  assert.equal(setups, 1);

  const root = model.seenBy("root");
  assert.match(root[0]!.system, /Project instructions, from the developer:\nUse pnpm\.\n\nPrefer small commits\./);
  assert.match(root[0]!.transcript, /<\/tasks>\n<probe thread="th_1"\/>/);
  assert.match(root[1]!.lastResult, /you are th_1/);
  assert.match(root[1]!.lastResult, /Denied by rule deploy/, "an extension's tool is subject to the rules");

  const scout = model.seenBy("th_2");
  // message is not in the kind's list: a child always keeps it, so it can reach its parent.
  assert.deepEqual([...scout[0]!.tools].sort(), ["glob", "message", "whoami"], "a kind's tool list also admits read-only extension tools");
  assert.match(scout[0]!.system, /You are a scout\./);
  assert.match(scout[1]!.lastResult, /you are th_2/);
  assert.deepEqual(stores, ["th_1", "th_2"]);
  assert.deepEqual(turns.map((turn) => turn.thread), ["th_2", "th_1"]);
  assert.equal(turns[1]!.result.text, "done");
});

test("two extensions cannot provide the same tool, or share a name", async () => {
  const tool = { name: "read", description: "x", inputSchema: z.object({}), kind: "read" as const, run: async () => ({ ok: true, text: "" }) };
  const agent = createLether({ root: tempProject(BUGGY_PROJECT), stateDir: tempState(), model: new ScriptedModel({ root: [{ say: "x" }] }), extensions: [{ name: "clash", tools: () => [tool] }] });
  await assert.rejects(agent.run("Go."), /Extension clash adds a tool named read, which lether already provides/);
  assert.throws(() => createLether({ root: tempProject(BUGGY_PROJECT), stateDir: tempState(), model: new ScriptedModel({}), extensions: [{ name: "a" }, { name: "a" }] }), /Two extensions are named a/);
});

test("dispose runs extensions in reverse and raises SessionEnd once", async () => {
  const order: string[] = [];
  const agent = createLether({
    root: tempProject(BUGGY_PROJECT), stateDir: tempState(), model: new ScriptedModel({ root: [{ say: "hi" }] }),
    extensions: [{ name: "one", dispose: () => { order.push("one"); } }, { name: "two", dispose: () => { order.push("two"); } }],
  });
  agent.session.hooks.on("SessionEnd", () => { order.push("SessionEnd"); });
  await agent.run("Hello.");
  await agent.dispose();
  await agent.dispose();
  assert.deepEqual(order, ["SessionEnd", "two", "one"]);
});

test("a session saved in one process continues in another: ledger, evidence, reads, threads and the shell directory", async () => {
  const root = tempProject({ ...BUGGY_PROJECT, "docs/a.md": "a\n" });
  const first = createLether({
    root, stateDir: tempState(), ...base, rules: { allow: ["shell(node --test)", "shell(cd *)"] },
    model: new ScriptedModel({
      root: [
        { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix sum" }, { op: "start", id: "T1" }] } },
        { call: "read", input: { path: "src/sum.js" } },
        { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
        { call: "shell", input: { command: "cd docs" } },
        { call: "verify", input: {} },
        { call: "agent", input: { runs: [{ agent: "explore", name: "scout", goal: "Look at docs." }] } },
        { say: "Fixed; not yet marked complete." },
        { say: "Stopping here." }, { say: "Stopping here." }, { say: "Stopping here." },
      ],
      th_2: [{ say: "docs has a.md" }],
    }),
  });
  const stopped = await first.run("Fix sum.");
  assert.equal(stopped.complete, false);
  const snapshot: SessionSnapshot = JSON.parse(JSON.stringify(first.session.toJSON()));
  assert.equal(snapshot.cwd, "docs");

  const model = new ScriptedModel({
    root: [
      // No read is needed first: the restored session remembers what it wrote to this file.
      { call: "edit", input: { path: "../src/sum.js", old: "a + b", new: "b + a" } },
      { call: "verify", input: {} },
      { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
      { say: "Completed T1." },
    ],
  });
  const second = createLether({ root, stateDir: tempState(), ...base, model, restore: snapshot });
  assert.equal(second.session.ledger.get("T1")!.status, "in_progress");
  assert.equal(second.session.evidence.all().length, 1);
  assert.equal(second.session.workbench.cwd, "docs");
  assert.deepEqual(second.session.threads.all().map((thread) => `${thread.id}:${thread.name}:${thread.status}`), ["th_1:root:waiting", "th_2:scout:done"]);
  const result = await second.run("Carry on.");
  assert.equal(result.complete, true, result.problems.join("; "));
  // The saved evidence still covers the tree, so the restored task needs nothing until the next edit.
  assert.match(model.seenBy("root")[0]!.transcript, /T1 in_progress: Fix sum \[th_1\]\n/);
  assert.match(model.seenBy("root")[1]!.transcript, /T1 in_progress: Fix sum \[th_1\] \(needs: test\)/);
  assert.match(model.seenBy("root")[2]!.lastResult, /— E2\./, "evidence ids continue from the saved store");
  assert.equal(second.session.threads.spawn("th_1", { agent: "explore", goal: "next" }).id, "th_3");
  assert.ok(new Session({ root, stateDir: tempState(), restore: second.session.toJSON() }).ledger.get("T1")!.status === "completed");
});
