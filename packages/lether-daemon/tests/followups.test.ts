import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { providers } from "glove-core";
import type { LetherEvent } from "lether";
import { connect, LetherdError } from "../src/client.js";
import { startFoundryBridge } from "../src/foundry/bridge.js";
import { modelsFromSpecs } from "../src/models.js";
import { collect, eventually, modelQueue, ScriptedModel, tempProject, testDaemon } from "./helpers.js";

const EDIT = { call: "edit", input: { path: "a.txt", old: "one", new: "two" } } as const;

test("surface.outputLimit reaches Lether, and a cut-off turn's outcome says so", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  // One output token a reply and no stop reason: at a limit of 1, every reply is cut off.
  const model = new ScriptedModel({ root: [{ say: "1 + 2 +" }, { say: "1 + 2 + 3 +" }, { say: "1 + 2 + 3 + 4 +" }] });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(model), surface: { outputLimit: 1 } });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    const outcome = await client.run(session.id, "What is 1+2+3+4?");
    assert.equal(outcome.status, "completed");
    assert.equal(outcome.complete, false);
    assert.equal(outcome.cutOff, "1 output tokens, at the limit of 1");
    assert.equal((await client.getSession(session.id)).lastResult?.cutOff, "1 output tokens, at the limit of 1");
  } finally {
    await daemon.close();
  }
});

test("modelsFromSpecs builds every adapter with the spec's maxTokens", () => {
  // A provider that needs no key, so no secret is involved.
  const keyless = Object.values(providers).find((def) => def.requiresApiKey === false && def.format !== "bedrock");
  assert.ok(keyless, "glove-core has a provider that needs no key");
  const resolve = modelsFromSpecs({ provider: keyless.id, model: "some-model", maxTokens: 4321 }, { small: { provider: keyless.id, model: "other", maxTokens: 4321 } });
  for (const name of [undefined, "small"]) {
    const adapter = resolve(name) as unknown as { maxTokens: number };
    assert.equal(adapter.maxTokens, 4321, `model ${name ?? "default"}`);
  }
});

test("cancel withdraws one open request: the model is told it was cancelled, not refused, and a second cancel is a 404", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(model) });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    let request = "";
    const events = collect(client.events(session.id), (event, seen) => {
      if (event.type === "approval.requested") {
        request = event.id;
        void client.cancel(session.id, event.id, "the reviewing service went away");
      }
      return event.type === "turn.finished" && seen.some((earlier) => earlier.type === "approval.resolved");
    });
    await client.prompt(session.id, "Change one to two.");
    const seen = await events;
    const resolved = seen.find((event): event is Extract<LetherEvent, { type: "approval.resolved" }> => event.type === "approval.resolved");
    assert.equal(resolved?.by, "cancelled");
    assert.match(refusal, /cancelled before anyone answered \(the reviewing service went away\)/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
    await assert.rejects(client.cancel(session.id, request), (error: LetherdError) => error.status === 404);
  } finally {
    await daemon.close();
  }
});

test("a Foundry approval that expires cancels the one Lether request; the model is not told a person refused", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(model) });
  try {
    const bridge = await startFoundryBridge(daemon, { approvalWaitMs: 1500, execution: { pollIntervalMs: 20, idlePollIntervalMs: 50 } });
    const foundry = bridge.client();
    const agent = await foundry.createAgent("lether", { name: "checkout", context: { root, trust: "trusted" } });
    const conversation = await foundry.createConversation(agent.id);
    const run = await foundry.send(agent.id, conversation.id, "Change one to two in a.txt.");
    const approval = await eventually(async () => (await foundry.approvals({}))[0], "the Foundry approval", 90_000);
    const done = await run.wait({ timeoutMs: 120_000 });
    assert.equal(done.status, "completed", done.error);
    assert.equal((await foundry.approval(approval.id)).status, "expired");
    assert.match(refusal, /cancelled before anyone answered \(No decision came in Foundry within its approval wait/);
    assert.doesNotMatch(refusal, /The user declined/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
  } finally {
    await daemon.close();
  }
});
