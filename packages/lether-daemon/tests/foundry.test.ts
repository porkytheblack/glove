import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { connect } from "../src/client.js";
import { readDaemonFile } from "../src/daemon-file.js";
import { startFoundryBridge } from "../src/foundry/bridge.js";
import { EDIT_SCRIPT, eventually, modelQueue, ScriptedModel, tempProject, testDaemon } from "./helpers.js";

test("Foundry drives a Lether session: a run is a turn, a Lether approval is a Foundry approval", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({
    roots: [root],
    resolveModel: modelQueue(new ScriptedModel({ root: [...EDIT_SCRIPT, { call: "edit", input: { path: "a.txt", old: "two", new: "three" } }, { say: "Left it." }] })),
  });
  try {
    const bridge = await startFoundryBridge(daemon, { execution: { pollIntervalMs: 20, idlePollIntervalMs: 50 } });
    assert.equal(readDaemonFile(daemon.home)?.foundryPort, bridge.port, "clients find Foundry through daemon.json");

    // Foundry's API takes the daemon's token, and nothing else.
    const anonymous = await fetch(`${bridge.url}/api/approvals`);
    assert.equal(anonymous.status, 401);
    const wrong = await fetch(`${bridge.url}/api/approvals`, { headers: { authorization: `Bearer ${"0".repeat(64)}` } });
    assert.equal(wrong.status, 401);

    const foundry = bridge.client();
    const agent = await foundry.createAgent("lether", { name: "checkout", context: { root, trust: "trusted" } });
    const conversation = await foundry.createConversation(agent.id);
    assert.ok(existsSync(join(daemon.home, ".lether", "state", "foundry.json")), "Foundry's data is under the Lether home");
    const run = await foundry.send(agent.id, conversation.id, "Change one to two in a.txt.");

    const approval = await eventually(async () => (await foundry.approvals({ status: "pending" }))[0], "the Foundry approval", 90_000);
    assert.equal(approval.toolName, "edit");
    assert.equal(approval.conversationId, conversation.id);
    assert.equal(approval.runId, run.id);
    const input = approval.toolInput as { paths: string[]; description: string; lether: { session: string; request: string } };
    assert.deepEqual(input.paths, ["a.txt"]);
    assert.match(input.description, /a\.txt/);
    // The same request is open in the daemon, waiting on Foundry's decision.
    const client = connect({ home: daemon.home });
    const pending = await client.pending(input.lether.session);
    assert.deepEqual(pending.map((item) => item.id), [input.lether.request]);

    await foundry.resolveApproval(approval.id, "approve");
    const done = await run.wait({ timeoutMs: 120_000 });
    assert.equal(done.status, "completed", done.error);
    assert.match(String((done.output as { value?: unknown }).value), /Changed a\.txt/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n");
    assert.equal((await foundry.approval(approval.id)).status, "approved");

    const transcript = await foundry.conversationTranscript(agent.id, conversation.id);
    assert.deepEqual(transcript.messages.map((message) => [message.sender, message.text]), [
      ["user", "Change one to two in a.txt."],
      ["agent", "Changed a.txt."],
    ]);

    // The next message in the conversation is the next turn of the same daemon session; a denial reaches Lether.
    const sessions = await client.listSessions({ label: `foundry:${conversation.id}` });
    assert.equal(sessions.length, 1);
    const second = await foundry.send(agent.id, conversation.id, "Now change two to three.");
    const next = await eventually(async () => (await foundry.approvals({ status: "pending" }))[0], "the second approval", 90_000);
    await foundry.resolveApproval(next.id, "deny");
    const secondDone = await second.wait({ timeoutMs: 120_000 });
    assert.equal(secondDone.status, "completed", secondDone.error);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n", "denied in Foundry, not run in Lether");
    assert.deepEqual((await client.listSessions({ label: `foundry:${conversation.id}` })).map((session) => session.id), [sessions[0]!.id]);
    const info = await client.getSession(sessions[0]!.id);
    assert.equal(info.turns, 2);
  } finally {
    await daemon.close();
  }
  assert.equal(readDaemonFile(daemon.home), undefined);
});

test("a Foundry instance cannot point Lether outside the daemon's roots", async () => {
  const allowed = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [allowed], resolveModel: modelQueue(new ScriptedModel({ root: [{ say: "hi" }] })) });
  try {
    const bridge = await startFoundryBridge(daemon, { execution: { pollIntervalMs: 20, idlePollIntervalMs: 50 } });
    const foundry = bridge.client();
    const agent = await foundry.createAgent("lether", { context: { root: "/" } });
    const conversation = await foundry.createConversation(agent.id);
    const run = await foundry.send(agent.id, conversation.id, "List files.");
    const done = await run.wait({ timeoutMs: 120_000 });
    assert.equal(done.status, "failed");
    assert.equal(daemon.sessions.size, 0);
  } finally {
    await daemon.close();
  }
});

test("cancelling the Foundry run interrupts the Lether turn", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(new ScriptedModel({ root: [...EDIT_SCRIPT.slice(0, 2), { say: "never" }] })) });
  try {
    const bridge = await startFoundryBridge(daemon, { execution: { pollIntervalMs: 20, idlePollIntervalMs: 50 } });
    const foundry = bridge.client();
    const agent = await foundry.createAgent("lether", { context: { root, trust: "trusted" } });
    const conversation = await foundry.createConversation(agent.id);
    const run = await foundry.send(agent.id, conversation.id, "Change one to two in a.txt.");
    await eventually(async () => (await foundry.approvals({ status: "pending" }))[0], "the Foundry approval", 90_000);
    const client = connect({ home: daemon.home });
    const [session] = await client.listSessions({ label: `foundry:${conversation.id}` });
    await run.cancel();
    const outcome = await client.turn(session!.id, 1);
    assert.equal(outcome.status, "interrupted");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
    assert.deepEqual(await client.pending(session!.id), []);
  } finally {
    await daemon.close();
  }
});
