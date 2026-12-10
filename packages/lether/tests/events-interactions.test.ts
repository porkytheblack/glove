import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { allowKinds, createInteractions, denyAll, reduceAll, rulesFor } from "../src/events/index.js";
import { BUGGY_PROJECT, ScriptedModel, type Step } from "./helpers.js";
import { ofType, rig, roundTrip, until } from "./events-helpers.js";

const FIXED = "export function sum(a, b) {\n  return a + b;\n}\n";

const editSteps = (after: Step): Step[] => [
  { call: "read", input: { path: "src/sum.js" } },
  { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
  after,
];

const sumOf = (root: string) => readFileSync(join(root, "src/sum.js"), "utf8");

test("interactions: an edit in default mode waits for approval; allow lets it finish", async (t) => {
  const model = new ScriptedModel({ root: editSteps((view) => ({ say: /Replaced|Edited|src\/sum\.js/.test(view.lastResult) && !/declined/.test(view.lastResult) ? "edited" : `unexpected: ${view.lastResult}` })) });
  const { agent, interactions, seen, root } = rig(model, { lether: { mode: "default", gate: { maxRounds: 0 } } });
  t.after(() => agent.dispose());
  const asked: string[] = [];
  interactions.onRequest((request) => asked.push(request.id));
  const running = agent.run("Fix sum.");
  await until(() => interactions.pending().length === 1, 20_000, "the approval");
  const [pending] = interactions.pending();
  assert.equal(pending!.kind, "approval");
  if (pending!.kind !== "approval") return;
  assert.equal(pending.tool, "edit");
  assert.deepEqual(pending.paths, ["src/sum.js"]);
  assert.equal(pending.description, "Change src/sum.js (edit)");
  assert.deepEqual(pending.alwaysAllow, ["edit(src/sum.js)"]);
  assert.match(pending.reason, /Edits ask unless a rule allows them/);
  assert.equal(sumOf(root), BUGGY_PROJECT["src/sum.js"], "nothing ran while it waited");
  assert.deepEqual(asked, [pending.id]);
  assert.deepEqual(interactions.respond(pending.id, { decision: "allow" }), { ok: true });
  const result = await running;
  assert.equal(result.text, "edited");
  assert.equal(sumOf(root), FIXED);
  assert.equal(interactions.pending().length, 0);

  const requested = ofType(seen, "approval.requested")[0]!;
  const started = ofType(seen, "tool.started").find((event) => event.tool === "edit")!;
  assert.equal(requested.call, started.call, "the approval names the call it is for");
  const flow = seen.filter((event) => (event.type === "tool.decision" && event.call === started.call) || event.type.startsWith("approval."))
    .map((event) => event.type === "tool.decision" ? `decision:${event.decision}:${event.by}` : event.type === "approval.resolved" ? `resolved:${event.decision}:${event.by}` : event.type);
  assert.deepEqual(flow, ["decision:ask:policy", "approval.requested", "resolved:allow:user", "decision:allow:user"]);
  const view = reduceAll(roundTrip(seen));
  assert.equal(view.approvals.length, 0);
  const entry = view.threads[agent.root.id]!.transcript.find((item) => item.kind === "tool" && item.tool === "edit");
  assert.ok(entry && entry.kind === "tool" && entry.status === "done" && entry.approval === requested.id && entry.decidedBy === "user");
});

test("interactions: while an approval waits the view says waiting-on-user; deny produces a refusal the model sees", async (t) => {
  const model = new ScriptedModel({ root: editSteps((view) => ({ say: /The user declined this call/.test(view.lastResult) ? "declined" : `unexpected: ${view.lastResult}` })) });
  const { agent, interactions, seen, root } = rig(model, { lether: { mode: "default" } });
  t.after(() => agent.dispose());
  const running = agent.run("Fix sum.");
  await until(() => interactions.pending().length === 1, 20_000, "the approval");
  assert.equal(reduceAll(seen).status, "waiting-on-user");
  interactions.respond(interactions.pending()[0]!.id, { decision: "deny", note: "Not now." });
  const result = await running;
  assert.equal(result.text, "declined");
  assert.equal(sumOf(root), BUGGY_PROJECT["src/sum.js"]);
  const resolved = ofType(seen, "approval.resolved")[0]!;
  assert.equal(resolved.decision, "deny");
  assert.equal(resolved.note, "Not now.");
  assert.deepEqual(agent.calls().map((call) => `${call.tool}:${call.decision}`), ["read:allow", "edit:deny"]);
  const view = reduceAll(seen);
  assert.equal(view.status, "idle");
  const edit = view.threads[agent.root.id]!.transcript.find((item) => item.kind === "tool" && item.tool === "edit");
  assert.ok(edit && edit.kind === "tool" && edit.status === "denied");
});

test("interactions: allow-always hands the rule to the surface and covers the next matching call", async (t) => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a + b", new: "b + a" } },
      { say: "edited twice" },
    ],
  });
  const kept: string[][] = [];
  const { agent, interactions, seen, root } = rig(model, { lether: { mode: "default", gate: { maxRounds: 0 } }, interactions: { alwaysAllow: (rules) => { kept.push(rules); } } });
  t.after(() => agent.dispose());
  const running = agent.run("Fix sum.");
  await until(() => interactions.pending().length === 1, 20_000, "the approval");
  interactions.respond(interactions.pending()[0]!.id, { decision: "allow-always" });
  await running;
  assert.match(sumOf(root), /return b \+ a;/);
  assert.deepEqual(kept, [["edit(src/sum.js)"]]);
  assert.deepEqual(interactions.remembered(), ["edit(src/sum.js)"]);
  const resolved = ofType(seen, "approval.resolved");
  assert.deepEqual(resolved.map((event) => `${event.decision}:${event.by}`), ["allow-always:user", "allow:policy"]);
  assert.deepEqual(resolved[0]!.alwaysAllow, ["edit(src/sum.js)"]);
  assert.match(resolved[1]!.note ?? "", /Allowed by edit\(src\/sum\.js\), kept from an earlier allow-always answer/);
});

test("interactions: two child threads wait for approval at once and are answered separately", async (t) => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [
        { name: "one", isolation: "worktree", tools: ["shell"], goal: "Run printf one." },
        { name: "two", isolation: "worktree", tools: ["shell"], goal: "Run printf two." },
      ] } },
      { say: "Both ran." },
    ],
    th_2: [{ call: "shell", input: { command: "printf one" } }, (view) => ({ say: /one/.test(view.lastResult) && !/declined/.test(view.lastResult) ? "one ran" : "one refused" })],
    th_3: [{ call: "shell", input: { command: "printf two" } }, (view) => ({ say: /declined/.test(view.lastResult) ? "two refused" : "two ran" })],
  });
  const { agent, interactions, seen } = rig(model, { lether: { mode: "default" } });
  t.after(() => agent.dispose());
  const running = agent.run("Run both.");
  await until(() => interactions.pending().length === 2, 30_000, "two approvals");
  const pending = interactions.pending();
  assert.deepEqual(pending.map((request) => request.thread).sort(), ["th_2", "th_3"]);
  const byThread = new Map(pending.map((request) => [request.thread, request]));
  const one = byThread.get("th_2")!;
  assert.equal(one.kind === "approval" && one.description, "Run: printf one");
  assert.deepEqual(one.kind === "approval" && one.alwaysAllow, ["shell(printf one)"]);
  interactions.respond(byThread.get("th_3")!.id, { decision: "deny" });
  interactions.respond(one.id, { decision: "allow" });
  await running;
  const reports = ofType(seen, "thread.report");
  assert.deepEqual(reports.map((event) => `${event.from}:${event.body}`).sort(), ["th_2:one ran", "th_3:two refused"]);
  const requested = ofType(seen, "approval.requested");
  const resolved = ofType(seen, "approval.resolved");
  assert.equal(requested.length, 2);
  assert.ok(requested.every((event) => event.seq < resolved[0]!.seq), "both were pending before either was answered");
  for (const event of requested) {
    const started = ofType(seen, "tool.started").find((item) => item.call === event.call)!;
    assert.equal(started.thread, event.thread, "each approval is tied to its own thread's call");
  }
});

test("interactions: a request times out as a denial, said plainly", async (t) => {
  const model = new ScriptedModel({ root: editSteps((view) => ({ say: /declined/.test(view.lastResult) ? "timed out" : "unexpected" })) });
  const { agent, seen, root } = rig(model, { lether: { mode: "default" }, interactions: { timeoutMs: 150 } });
  t.after(() => agent.dispose());
  const result = await agent.run("Fix sum.");
  assert.equal(result.text, "timed out");
  assert.equal(sumOf(root), BUGGY_PROJECT["src/sum.js"]);
  const requested = ofType(seen, "approval.requested")[0]!;
  assert.ok(requested.expiresAt && Date.parse(requested.expiresAt) > Date.parse(requested.at));
  const resolved = ofType(seen, "approval.resolved")[0]!;
  assert.equal(resolved.by, "timeout");
  assert.equal(resolved.decision, "deny");
  assert.match(resolved.note ?? "", /timed out/);
});

test("interactions: cancelAll and dispose answer everything still open, so no run is left hanging", async (t) => {
  const model = new ScriptedModel({
    root: [
      ...editSteps((view) => ({ say: /declined/.test(view.lastResult) ? "cancelled" : "unexpected" })),
      { call: "ask", input: { question: "Which approach?", options: ["A", "B"] } },
      (view) => ({ say: /gave no answer/.test(view.lastResult) ? "unanswered" : `unexpected: ${view.lastResult}` }),
    ],
  });
  const { agent, interactions, seen } = rig(model, { lether: { mode: "default" } });
  t.after(() => agent.dispose());
  const first = agent.run("Fix sum.");
  await until(() => interactions.pending().length === 1, 20_000, "the approval");
  assert.equal(interactions.cancelAll("The surface closed."), 1);
  assert.equal((await first).text, "cancelled");
  assert.equal(ofType(seen, "approval.resolved")[0]!.by, "cancelled");
  // A question is open when the Lether is disposed: the broker's extension answers it.
  const second = agent.run("Ask me.");
  await until(() => interactions.pending().length === 1, 20_000, "the question");
  const started = Date.now();
  await agent.dispose();
  assert.equal((await second).text, "unanswered");
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(interactions.pending(), []);
  // Once closed, later requests are answered at once.
  assert.equal(await interactions.ask({ thread: "th_1", question: "Still there?" }), undefined);
  const late = await interactions.approve({ thread: "th_1", call: { tool: "edit", kind: "edit", paths: ["a"] }, input: {}, verdict: { decision: "ask", reason: "r" } });
  assert.equal(typeof late === "boolean" ? late : late.allow, false);
  // The model is told why: the request was cancelled, not declined by a person.
  assert.match(typeof late === "boolean" ? "" : late.reason ?? "", /cancelled before anyone answered/);
});

test("interactions: a question through the ask tool round-trips", async (t) => {
  const model = new ScriptedModel({
    root: [
      { call: "ask", input: { question: "Fix it with + or with a helper?", options: ["plus", "helper"] } },
      (view) => ({ say: /The user answered: plus/.test(view.lastResult) ? "going with plus" : `unexpected: ${view.lastResult}` }),
    ],
  });
  const { agent, interactions, seen } = rig(model);
  t.after(() => agent.dispose());
  const running = agent.run("Fix sum, ask me how.");
  await until(() => interactions.pending().length === 1, 20_000, "the question");
  const [question] = interactions.pending();
  assert.equal(question!.kind, "question");
  assert.deepEqual(question!.kind === "question" && question.options, ["plus", "helper"]);
  assert.equal(reduceAll(seen).questions.length, 1);
  assert.deepEqual(interactions.respond(question!.id, { decision: "allow" }), { ok: false, error: `${question!.id} is a question: respond with { answer }.` });
  assert.deepEqual(interactions.respond(question!.id, { answer: "plus" }), { ok: true });
  assert.equal((await running).text, "going with plus");
  assert.deepEqual(interactions.respond(question!.id, { answer: "again" }).ok, false);
  const asked = ofType(seen, "question.asked")[0]!;
  const answered = ofType(seen, "question.answered")[0]!;
  assert.equal(asked.question, "Fix it with + or with a helper?");
  assert.equal(answered.id, asked.id);
  assert.equal(answered.answer, "plus");
  assert.equal(reduceAll(seen).questions.length, 0);
});

test("interactions: a policy answers before anyone is asked", async (t) => {
  const denying = new ScriptedModel({ root: editSteps((view) => ({ say: /declined/.test(view.lastResult) ? "denied by policy" : "unexpected" })) });
  const headless = rig(denying, { lether: { mode: "default" }, interactions: { policy: denyAll() } });
  t.after(() => headless.agent.dispose());
  let asked = 0;
  headless.interactions.onRequest(() => asked++);
  assert.equal((await headless.agent.run("Fix sum.")).text, "denied by policy");
  assert.equal(asked, 0);
  assert.equal(ofType(headless.seen, "approval.resolved")[0]!.by, "policy");

  const allowing = new ScriptedModel({ root: editSteps({ say: "edited" }) });
  const edits = rig(allowing, { lether: { mode: "default", gate: { maxRounds: 0 } }, interactions: { policy: allowKinds(["edit"]) } });
  t.after(() => edits.agent.dispose());
  assert.equal((await edits.agent.run("Fix sum.")).text, "edited");
  assert.equal(sumOf(edits.root), FIXED);
});

test("interactions: rules offered for allow-always are ones that would in fact allow the call", () => {
  assert.deepEqual(rulesFor({ tool: "shell", kind: "shell", command: "npm test && npm run lint" }), { rules: ["shell(npm test)", "shell(npm run lint)"] });
  assert.deepEqual(rulesFor({ tool: "shell", kind: "shell", command: "echo $(whoami)" }).rules, []);
  assert.match(rulesFor({ tool: "shell", kind: "shell", command: "rm *.log" }).note ?? "", /would also allow other commands/);
  assert.match(rulesFor({ tool: "edit", kind: "edit", paths: [".github/workflows/ci.yml"] }).note ?? "", /always asks/);
  assert.deepEqual(rulesFor({ tool: "integrate", kind: "external", paths: ["merge"] }).rules, ["integrate(merge)"]);
  assert.deepEqual(rulesFor({ tool: "deploy", kind: "external" }).rules, ["deploy"]);
  // Without an events sink the broker still works.
  const bare = createInteractions();
  assert.deepEqual(bare.respond("approval_9", { decision: "allow" }).ok, false);
});
