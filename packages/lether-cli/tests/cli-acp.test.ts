import assert from "node:assert/strict";
import test from "node:test";
import { plainProject, run, tempHome } from "./cli-helpers.js";

test("lether acp answers initialize over stdin and stdout and exits when stdin closes", async () => {
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } });
  const result = await run(["acp"], { home: tempHome(), cwd: plainProject(), input: `${request}\n` });
  assert.equal(result.code, 0);
  const lines = result.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { id?: number; result?: { protocolVersion?: number; agentCapabilities?: unknown } });
  const answer = lines.find((line) => line.id === 1);
  assert.equal(answer?.result?.protocolVersion, 1);
  assert.ok(answer?.result?.agentCapabilities, "capabilities are advertised");
});
