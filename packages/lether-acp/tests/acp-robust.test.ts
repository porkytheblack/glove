import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import * as acp from "@agentclientprotocol/sdk";
import { agentText, HangingModel, ScriptedModel, startRig, tempDir, tempProject, until } from "./acp-helpers.js";

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Every line the agent wrote must be one JSON-RPC 2.0 message. */
function assertProtocolOnly(stdout: string): number {
  const lines = stdout.split("\n").filter((line) => line.length);
  for (const line of lines) {
    const message = JSON.parse(line) as { jsonrpc?: string };
    assert.equal(message.jsonrpc, "2.0", `not a JSON-RPC message: ${line.slice(0, 200)}`);
  }
  return lines.length;
}

test("malformed input gets JSON-RPC errors, never a crash, and stdout carries only protocol messages", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const rig = startRig({ model: new ScriptedModel({ root: [{ say: "still here" }] }), home: tempDir("lether-acp-home-") });
  try {
    rig.raw("this is not json\n");
    rig.raw("[1,2,3]\n");
    rig.raw("42\n");
    rig.raw(`${JSON.stringify({ jsonrpc: "2.0", id: 900, method: "no/such/method", params: {} })}\n`);
    await until(() => (rig.stdout().match(/"error"/g) ?? []).length >= 4, 30_000, "four error responses");
    await rig.initialize();
    rig.raw(`${JSON.stringify({ jsonrpc: "2.0", id: 901, method: "no/such/method", params: {} })}\n`);
    await until(() => /"id":901,"error"/.test(rig.stdout()), 30_000, "the unknown method's error");
    // Wrong parameter types are refused by the schema, not by a crash.
    await assert.rejects(rig.agent.request(acp.methods.agent.session.new, { cwd: 42, mcpServers: "none" } as never), /Invalid params/);
    await assert.rejects(rig.agent.request(acp.methods.agent.session.prompt, { sessionId: 7, prompt: [{ type: "text" }] } as never), /Invalid params/);
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Are you there?")).stopReason, "end_turn");
    assert.match(agentText(rig.of(session.sessionId)), /still here/);
    const errors = rig.stdout().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: unknown; error?: { code: number } }).filter((message) => message.error);
    // Parse error, batch, not an object, a request before initialize; then an unknown method after it.
    assert.deepEqual(errors.slice(0, 5).map((message) => message.error!.code), [-32700, -32600, -32600, -32600, -32601]);
  } finally {
    assert.equal(await rig.close(), 0);
  }
  assert.ok(assertProtocolOnly(rig.stdout()) > 5);
});

test("the agent stays inside the session's cwd: paths outside are refused and never reported as locations", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const outside = tempProject({ "secret.txt": "do not read\n" });
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: join(outside, "secret.txt") } },
      { call: "read", input: { path: "../../../../../../etc/hostname" } },
      (view) => ({ say: /do not read/.test(view.transcript) ? "LEAKED" : "refused" }),
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Read things.")).stopReason, "end_turn");
    const updates = rig.of(session.sessionId);
    assert.match(agentText(updates), /refused/);
    const locations = updates.flatMap((update) => (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update" ? (update.locations ?? []).map((location) => location.path) : []));
    assert.deepEqual(locations, []);
    const statuses = updates.flatMap((update) => (update.sessionUpdate === "tool_call_update" && update.status && ["completed", "failed"].includes(update.status) ? [update.status] : []));
    assert.deepEqual(statuses, ["failed", "failed"]);
  } finally {
    await rig.close();
  }
});

test("questions: asked through an elicitation form when the client offers one", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const model = new ScriptedModel({
    root: [
      { call: "ask", input: { question: "Tabs or spaces?", options: ["tabs", "spaces"] } },
      (view) => ({ say: /spaces/.test(view.lastResult) ? "You said spaces." : `No answer: ${view.lastResult.slice(0, 200)}` }),
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  rig.elicit = () => ({ action: "accept", content: { answer: "spaces" } });
  try {
    await rig.initialize({ elicitation: { form: {} } });
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Pick a style.")).stopReason, "end_turn");
    assert.equal(rig.elicitations.length, 1);
    const asked = rig.elicitations[0]!;
    assert.equal(asked.message, "Tabs or spaces?");
    assert.equal("sessionId" in asked ? asked.sessionId : undefined, session.sessionId);
    assert.match(agentText(rig.of(session.sessionId)), /You said spaces/);
  } finally {
    await rig.close();
  }
});

test("questions: without forms in the client, the question is shown and the turn goes on", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const model = new ScriptedModel({
    root: [
      { call: "ask", input: { question: "Tabs or spaces?", options: ["tabs", "spaces"] } },
      { say: "I will wait for your answer." },
    ],
  });
  const rig = startRig({ model, home: tempDir("lether-acp-home-") });
  try {
    await rig.initialize();
    const session = await rig.newSession(root);
    assert.equal((await rig.prompt(session.sessionId, "Pick a style.")).stopReason, "end_turn");
    const text = agentText(rig.of(session.sessionId));
    assert.match(text, /Question for you: Tabs or spaces\?/);
    assert.match(text, /Options: tabs \| spaces/);
  } finally {
    await rig.close();
  }
});

test("closing stdin mid-turn closes every session: runAcp returns and the sessions are released", async () => {
  const root = tempProject({ "a.txt": "a\n" });
  const home = tempDir("lether-acp-home-");
  const model = new HangingModel({ root: [{ say: "unreached" }] });
  const rig = startRig({ model, home });
  await rig.initialize();
  const a = await rig.newSession(root);
  const b = await rig.newSession(root);
  void rig.prompt(a.sessionId, "Work.").catch(() => undefined);
  await model.started;
  const started = Date.now();
  assert.equal(await rig.close(), 0);
  assert.ok(Date.now() - started < 30_000, "closing did not wait for the model");
  // Released: another connection can open both sessions again (an open one would be locked).
  const again = startRig({ model: new ScriptedModel({ root: [] }), home });
  try {
    await again.initialize();
    await again.agent.request(acp.methods.agent.session.resume, { sessionId: a.sessionId, cwd: root });
    await again.agent.request(acp.methods.agent.session.resume, { sessionId: b.sessionId, cwd: root });
  } finally {
    await again.close();
  }
});

test("the lether-acp entry completes initialize over real pipes and exits when stdin closes", async () => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, ["--import", "tsx", join(PACKAGE, "src", "main.ts")], { cwd: PACKAGE, env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let err = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { out += chunk; });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => { err += chunk; });
  const exited = new Promise<number | null>((resolveExit) => child.on("exit", (code) => resolveExit(code)));
  try {
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`);
    await until(() => out.includes("\n"), 60_000, `the initialize response (stderr: ${err})`);
    const response = JSON.parse(out.split("\n")[0]!) as { id: number; result: acp.InitializeResponse };
    assert.equal(response.id, 1);
    assert.equal(response.result.protocolVersion, 1);
    assert.equal(response.result.agentInfo?.name, "lether");
    child.stdin.end();
    assert.equal(await exited, 0);
    assertProtocolOnly(out);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
