import assert from "node:assert/strict";
import test from "node:test";
import { createInteractions, denyAll, eventsExtension } from "../src/events/index.js";
import { ScriptedModel, type Step, type View } from "./helpers.js";
import { ofType, rig, until } from "./events-helpers.js";

const edit: Step[] = [
  { call: "read", input: { path: "src/sum.js" } },
  { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
];

test("a call a surface's policy declines with nobody present does not tell the model to ask anyone", async (t) => {
  let seen = "";
  const model = new ScriptedModel({ root: [...edit, (view: View) => { seen = view.lastResult; return { say: "left it" }; }] });
  const { agent } = rig(model, { lether: { mode: "default", gate: { maxRounds: 0 } }, interactions: { policy: denyAll("Nobody is at the keyboard.") } });
  t.after(() => agent.dispose());
  await agent.run("Fix sum.");
  assert.match(seen, /The call was declined by the surface's policy: Nobody is at the keyboard\. Do not retry it unchanged: nobody is there to approve it now\. Do the work another way, or leave it and say in your report that it needs approval\./);
  assert.doesNotMatch(seen, /ask what they want/);
});

test("a person who declines is still the one to ask", async (t) => {
  let seen = "";
  const model = new ScriptedModel({ root: [...edit, (view: View) => { seen = view.lastResult; return { say: "asked" }; }] });
  const { agent, interactions } = rig(model, { lether: { mode: "default", gate: { maxRounds: 0 } } });
  t.after(() => agent.dispose());
  const running = agent.run("Fix sum.");
  await until(() => interactions.pending().length === 1, 20_000, "the approval");
  interactions.respond(interactions.pending()[0]!.id, { decision: "deny", note: "not now" });
  await running;
  assert.match(seen, /The user declined this call: not now\. Do not retry it unchanged; ask what they want instead\./);
});

test("the broker answers one request by id: respond as a policy, or cancel with a reason", async () => {
  const events = eventsExtension({ external: false });
  const interactions = createInteractions({ events });
  const verdict = { decision: "ask" as const, reason: "Edits ask." };
  const first = interactions.approve({ thread: "th_1", call: { tool: "edit", kind: "edit", paths: ["a.txt"] }, input: {}, verdict });
  const second = interactions.approve({ thread: "th_1", call: { tool: "edit", kind: "edit", paths: ["b.txt"] }, input: {}, verdict });
  const question = interactions.ask({ thread: "th_1", question: "Which?" });
  await until(() => interactions.pending().length === 3, 5_000, "three requests");
  const [a, b, q] = interactions.pending();
  assert.deepEqual(interactions.respond(a!.id, { decision: "deny", note: "the client refused" }, { by: "policy" }), { ok: true });
  assert.deepEqual(interactions.cancel(b!.id, "The client disconnected."), { ok: true });
  assert.deepEqual(interactions.cancel(q!.id, "The client disconnected."), { ok: true });
  assert.deepEqual(await first, { allow: false, reason: "The call was declined by the surface's policy: the client refused", answeredBy: "policy" });
  assert.deepEqual(await second, { allow: false, reason: "The call was declined: the approval request was cancelled before anyone answered (The client disconnected.).", answeredBy: "cancelled" });
  assert.equal(await question, undefined);
  const resolved = ofType(events.history(), "approval.resolved");
  assert.deepEqual(resolved.map((event) => [event.by, event.note]), [["policy", "the client refused"], ["cancelled", "The client disconnected."]]);
  assert.equal(ofType(events.history(), "question.answered")[0]!.by, "cancelled");
  assert.equal(interactions.cancel(b!.id).ok, false, "an answered request cannot be cancelled again");
  assert.equal(interactions.pending().length, 0);
});
