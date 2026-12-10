import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { reject, ScriptedModel, startRig, tempDir, tempProject } from "./acp-helpers.js";

const EDIT = { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } } as const;

test("a rejected permission: the model is told the person chose the editor's reject option, by its label", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.setAnswer(reject);
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    await rig.prompt(session.sessionId, "Change two.");
    const label = rig.permissions[0]!.options.find((option) => option.kind === "reject_once")!.name;
    assert.ok(refusal.includes(`The user declined this call: they chose \\"${label}\\" in the editor`) || refusal.includes(`The user declined this call: they chose "${label}" in the editor`), refusal);
  } finally {
    await rig.close();
  }
});

test("an option the agent did not offer is a deny, and the model is told the editor answered oddly", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.setAnswer(() => ({ outcome: { outcome: "selected", optionId: "allow_once_but_not_really" } }));
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    await rig.prompt(session.sessionId, "Change two.");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "one\ntwo\n");
    assert.match(refusal, /an option Lether did not offer/);
  } finally {
    await rig.close();
  }
});

test("a client that errors instead of answering: the call is denied and the model is told so", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.setAnswer(() => { throw new Error("the editor's dialog crashed"); });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    const response = await rig.prompt(session.sessionId, "Change two.");
    assert.equal(response.stopReason, "end_turn");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "one\ntwo\n");
    assert.match(refusal, /the editor answered the permission request with an error, not a choice/);
  } finally {
    await rig.close();
  }
});

test("maxTurns: a turn that reaches it stops with max_turn_requests", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  const reads = Array.from({ length: 6 }, () => ({ call: "read", input: { path: "notes.txt" } }));
  const model = new ScriptedModel({ root: [...reads, { say: "Done." }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-"), maxTurns: 2 });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    const response = await rig.prompt(session.sessionId, "Read notes.txt a lot.");
    assert.equal(response.stopReason, "max_turn_requests");
  } finally {
    await rig.close();
  }
});
