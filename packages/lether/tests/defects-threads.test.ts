import assert from "node:assert/strict";
import test from "node:test";
import type { NotificationKind } from "../src/index.js";
import { ScriptedModel } from "./helpers.js";
import { FIXED_PROJECT, ofType, rig, roundTrip } from "./events-helpers.js";

test("a refused spawn announces no thread: two writers in one checkout leave no trace in the events or the registry", async (t) => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "self", name: "w1", goal: "Fix sum." }, { agent: "self", name: "w2", goal: "Fix the tests." }] } },
      (view) => {
        assert.match(view.lastResult, /2 of these threads could change files in the same checkout \(w1, w2\)/);
        return { call: "agent", input: { runs: [{ agent: "self", name: "ok", goal: "Fix sum." }, { agent: "wizard", goal: "Magic." }] } };
      },
      (view) => {
        assert.match(view.lastResult, /There is no agent kind wizard/);
        return { call: "agent", input: { runs: [{ agent: "explore", name: "scout", goal: "Read src." }] } };
      },
      { say: "Explored." },
    ],
    th_2: [{ call: "glob", input: { pattern: "src/*" } }, { say: "src has sum.js" }],
  });
  const { agent, seen } = rig(model);
  t.after(() => agent.dispose());
  const result = await agent.run("Look around.");
  assert.equal(result.text, "Explored.");
  const spawned = ofType(seen, "thread.spawned").map((event) => `${event.thread}:${event.name}`);
  assert.deepEqual(spawned, ["th_1:root", "th_2:scout"], "only threads that ran were announced");
  assert.deepEqual(agent.session.threads.all().map((thread) => `${thread.id}:${thread.status}`), ["th_1:waiting", "th_2:done"]);
  assert.deepEqual(ofType(seen, "thread.status").filter((event) => event.status === "cancelled"), []);
});

test("worktrees kept at dispose are a notification of kind worktrees-kept, and a worktrees.kept event, both valid on the wire", async () => {
  const kind: NotificationKind = "worktrees-kept";
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ name: "dirty", isolation: "worktree", goal: "Edit notes.txt." }] } },
      { say: "Left it for review." }, { say: "Left it for review." },
    ],
    th_2: [{ call: "read", input: { path: "notes.txt" } }, { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } }, { say: "edited" }],
  });
  const { agent, seen } = rig(model, { files: FIXED_PROJECT });
  await agent.run("Edit it.");
  await agent.dispose();
  const notices = ofType(roundTrip(seen), "notification").filter((event) => event.kind === kind);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!.text, /Kept 1 worktree with work that was not integrated/);
  const kept = ofType(roundTrip(seen), "worktrees.kept");
  assert.equal(kept.length, 1);
  assert.deepEqual(kept[0]!.worktrees.map((tree) => [tree.thread, tree.files]), [["th_2", ["notes.txt"]]]);
});
