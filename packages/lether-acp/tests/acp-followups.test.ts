import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { providers } from "glove-core";
import { providerModel } from "../src/models.js";
import { ScriptedModel, startRig, tempDir, tempProject } from "./acp-helpers.js";

const EDIT = { call: "edit", input: { path: "notes.txt", old: "two", new: "TWO" } } as const;

test("maxOutputTokens: a turn whose reply is cut off at the output limit stops with max_tokens", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  // One output token a reply and no stop reason: at a limit of 1, every reply is cut off.
  const model = new ScriptedModel({ root: [{ say: "1 + 2 +" }, { say: "1 + 2 + 3 +" }, { say: "1 + 2 + 3 + 4 +" }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-"), maxOutputTokens: 1 });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    const response = await rig.prompt(session.sessionId, "What is 1+2+3+4?");
    assert.equal(response.stopReason, "max_tokens");
  } finally {
    await rig.close();
  }
});

test("without maxOutputTokens the same short replies end the turn normally", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  const model = new ScriptedModel({ root: [{ say: "The sum is 10." }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "What is 1+2+3+4?")).stopReason, "end_turn");
  } finally {
    await rig.close();
  }
});

test("a model built from the registry gets maxOutputTokens as its adapter's maxTokens", () => {
  // A provider that needs no key, so no secret is involved.
  const keyless = Object.values(providers).find((def) => def.requiresApiKey === false && def.format !== "bedrock");
  assert.ok(keyless, "glove-core has a provider that needs no key");
  const choice = providerModel(`${keyless.id}/some-model`, {}, 2345);
  assert.equal(typeof choice, "function");
  const adapter = (choice as () => unknown)() as { maxTokens: number };
  assert.equal(adapter.maxTokens, 2345);
});

test("a permission request the editor fails on is cancelled on its own: the model is not told a person refused", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.setAnswer(() => { throw new Error("the editor's dialog crashed"); });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Change two.")).stopReason, "end_turn");
    assert.equal(readFileSync(join(root, "notes.txt"), "utf8"), "one\ntwo\n");
    assert.match(refusal, /cancelled before anyone answered \(the editor answered the permission request with an error, not a choice/);
    assert.doesNotMatch(refusal, /The user declined/);
  } finally {
    await rig.close();
  }
});

test("an option the agent did not offer withdraws the request rather than counting as the person's refusal", async () => {
  const root = tempProject({ "notes.txt": "one\ntwo\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.setAnswer(() => ({ outcome: { outcome: "selected", optionId: "allow_once_but_not_really" } }));
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    await rig.prompt(session.sessionId, "Change two.");
    assert.match(refusal, /cancelled before anyone answered \(the editor answered with an option Lether did not offer/);
    assert.doesNotMatch(refusal, /The user declined/);
  } finally {
    await rig.close();
  }
});
