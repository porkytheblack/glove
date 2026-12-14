import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether } from "../src/index.js";
import { McpConnections, loadMcpCatalogue, mcpExtension } from "../src/mcp/index.js";
import { bridgeTool } from "../src/mcp/tools.js";
import { BUGGY_PROJECT, ScriptedModel, scratchDir, tempProject, tempState } from "./helpers.js";
import { alive, eventually, markerFile, pids, starts, tempHome, writeUserConfig } from "./mcp-helpers.js";

/**
 * A stdio MCP server for these tests: `pid` answers with its pid, `slow` never answers,
 * `die` exits mid-call. With `--refuse <file>`, it exits at start while that file exists.
 */
const SERVER = `
import { appendFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
const args = process.argv.slice(2);
const option = (flag) => { const at = args.indexOf(flag); return at >= 0 ? args[at + 1] : undefined; };
const marker = option("--marker");
const refuse = option("--refuse");
if (marker) appendFileSync(marker, "start " + process.pid + "\\n");
if (refuse && existsSync(refuse)) { process.stderr.write("flaky: the lock file is held\\n"); process.exit(1); }
const reply = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
const tools = ["pid", "slow", "die"].map((name) => ({ name, description: name, inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }));
createInterface({ input: process.stdin }).on("line", (line) => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.id === undefined) return;
  const { id, method, params = {} } = message;
  if (method === "initialize") return reply(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "flaky", version: "1" } });
  if (method === "tools/list") return reply(id, { tools });
  if (method === "tools/call") {
    if (params.name === "pid") return reply(id, { content: [{ type: "text", text: "pid=" + process.pid }] });
    if (params.name === "slow") return;
    if (params.name === "die") process.exit(3);
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "no " + method } }) + "\\n");
}).on("close", () => process.exit(0));
`;

function serverFile(): string {
  const path = join(scratchDir("lether-flaky-"), "flaky.mjs");
  writeFileSync(path, SERVER);
  return path;
}

function place() {
  const home = tempHome();
  const marker = markerFile();
  const refuse = join(scratchDir("lether-flaky-lock-"), "lock");
  writeUserConfig(home, { fx: { command: process.execPath, args: [serverFile(), "--marker", marker, "--refuse", refuse] } });
  const root = tempProject(BUGGY_PROJECT);
  return { home, root, marker, refuse, stateDir: tempState() };
}

function bridged(where: ReturnType<typeof place>, requestTimeoutMs?: number) {
  const entry = loadMcpCatalogue({ root: where.root, home: where.home, env: process.env }).entries[0]!;
  const connections = new McpConnections({
    root: where.root, home: where.home, env: process.env, cacheDir: where.stateDir, mayStart: () => true,
    ...(requestTimeoutMs ? { requestTimeoutMs } : {}),
  });
  const tool = (name: string) => bridgeTool({ connections, entry }, { name, inputSchema: { type: "object", properties: {} } }, `fx__${name}`);
  return { entry, connections, tool };
}

test("review2: an MCP server that crashed is started again on the next call", async () => {
  const where = place();
  const { connections, tool } = bridged(where);
  try {
    const first = await tool("pid").run({});
    assert.equal(first.ok, true);
    const [pid] = pids(where.marker);
    process.kill(pid!, "SIGKILL");
    assert.ok(await eventually(() => !alive(pid!)));
    assert.ok(await eventually(() => !connections.connected().includes("fx")), "the closed connection is dropped");
    assert.match(connections.stopped("fx") ?? "", /fx stopped unexpectedly/);

    const second = await tool("pid").run({});
    assert.equal(second.ok, true, second.text);
    assert.doesNotMatch(second.text, /Not connected/);
    assert.notEqual(second.text, first.text, "a new process answered");
    assert.equal(starts(where.marker), 2);
    assert.equal(connections.stopped("fx"), undefined, "running again");
    const third = await tool("pid").run({});
    assert.equal(third.text, second.text, "and that connection is reused");
    assert.equal(starts(where.marker), 2);
  } finally {
    await connections.closeAll();
  }
});

test("review2: a call in flight when the server dies fails clearly and is not retried", async () => {
  const where = place();
  const { connections, tool } = bridged(where);
  try {
    const died = await tool("die").run({});
    assert.equal(died.ok, false);
    assert.match(died.text, /fx stopped while the call was running/);
    assert.match(died.text, /not retried/);
    assert.equal(starts(where.marker), 1, "not retried");
    const next = await tool("pid").run({});
    assert.equal(next.ok, true, next.text);
    assert.equal(starts(where.marker), 2);
  } finally {
    await connections.closeAll();
  }
});

test("review2: a server that crashes and will not start again is failed with its reason, once, and status shows it", async () => {
  const where = place();
  const extension = mcpExtension({ home: where.home, env: {} });
  const model = new ScriptedModel({
    root: [
      { call: "fx__pid", input: {} },
      { say: "first" },
      { call: "fx__pid", input: {} },
      { call: "fx__pid", input: {} },
      { say: "second" },
    ],
  });
  const agent = createLether({ root: where.root, stateDir: where.stateDir, model, extensions: [extension] });
  try {
    await agent.run("Call it.");
    assert.match(model.seenBy("root")[1]!.lastResult, /pid=/);
    const [pid] = pids(where.marker);
    writeFileSync(where.refuse, "held");
    process.kill(pid!, "SIGKILL");
    assert.ok(await eventually(() => /stopped unexpectedly/.test(extension.servers()[0]!.reason ?? "")));
    assert.equal(extension.servers()[0]!.state, "ready");
    const before = starts(where.marker);

    await agent.run("Call it again.");
    const seen = model.seenBy("root");
    assert.match(seen[3]!.lastResult, /The MCP server fx could not be started/);
    assert.match(seen[4]!.lastResult, /The MCP server fx could not be started/);
    assert.equal(starts(where.marker), before + 1, "one fresh attempt, then not again");
    const status = extension.servers()[0]!;
    assert.equal(status.state, "failed");
    assert.match(status.reason ?? "", /could not be started/);
    assert.ok(existsSync(where.refuse));
  } finally {
    await agent.dispose();
  }
});

test("review2: stopping a thread ends a slow MCP call at once, with the aborted result", async () => {
  const where = place();
  const { connections, tool } = bridged(where, 60_000);
  try {
    assert.equal((await tool("pid").run({})).ok, true);
    const controller = new AbortController();
    const started = Date.now();
    const call = tool("slow").run({}, controller.signal);
    setTimeout(() => controller.abort(), 200);
    await assert.rejects(call, (cause: Error) => cause.name === "AbortError");
    assert.ok(Date.now() - started < 5_000, `ended after ${Date.now() - started} ms`);
    // The connection is still good for the next call.
    assert.equal((await tool("pid").run({})).ok, true);
  } finally {
    await connections.closeAll();
  }
});

test("review2: an aborted MCP call through the gateway is recorded as cancelled, not as a 60 s failure", async () => {
  const where = place();
  const extension = mcpExtension({ home: where.home, env: {} });
  const controller = new AbortController();
  const model = new ScriptedModel({
    root: [
      { call: "fx__slow", input: {} },
      { say: "never" },
    ],
  });
  const agent = createLether({ root: where.root, stateDir: where.stateDir, model, extensions: [extension] });
  try {
    const started = Date.now();
    setTimeout(() => controller.abort(), 1_500);
    await agent.run("Call slow.", controller.signal).catch(() => undefined);
    assert.ok(Date.now() - started < 15_000, `ended after ${Date.now() - started} ms`);
    const calls = agent.calls().filter((call) => call.tool === "fx__slow");
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.ok, false);
  } finally {
    await agent.dispose();
  }
});
