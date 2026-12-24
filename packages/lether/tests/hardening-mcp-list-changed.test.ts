import assert from "node:assert/strict";
import test from "node:test";
import { createLether, type CallDescriptor } from "../src/index.js";
import { mcpExtension, type McpExtensionOptions } from "../src/mcp/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";
import { eventually, markerFile, stdioServer, tempHome, writeUserConfig } from "./mcp-helpers.js";

function setup(mcp: McpExtensionOptions, script: Record<string, Step[]>) {
  const home = tempHome();
  writeUserConfig(home, { live: stdioServer(markerFile(), { args: ["--list-changed"] }) });
  const model = new ScriptedModel(script);
  const extension = mcpExtension({ home, env: {}, ...mcp });
  const asked: CallDescriptor[] = [];
  const agent = createLether({
    root: tempProject(BUGGY_PROJECT), stateDir: tempState(), model, extensions: [extension],
    approve: ({ call }) => { asked.push(call); return true; },
  });
  const grown = () => eventually(() => extension.servers().find((server) => server.entry.name === "live")!.tools.includes("live__extra"));
  return { agent, model, extension, asked, grown };
}

test("a tool a server adds after announcing tools/list_changed is offered from the next turn, behind the gateway", async () => {
  const { agent, model, asked, grown } = setup({}, {
    root: [
      { call: "live__grow", input: {} },
      { say: "grew" },
      { call: "live__extra", input: {} },
      { say: "used it" },
    ],
  });
  try {
    assert.equal((await agent.run("Grow.")).text, "grew");
    assert.ok(await grown(), "the extension re-listed the server's tools");
    assert.ok(!model.seenBy("root")[1]!.tools.includes("live__extra"), "the list does not change mid-turn");
    assert.equal((await agent.run("Use the new tool.")).text, "used it");
    const seen = model.seenBy("root");
    assert.ok(seen[2]!.tools.includes("live__extra"), "offered at the next turn");
    assert.match(seen[3]!.lastResult, /extra:ok/);
    assert.deepEqual(asked.map((call) => call.tool), ["live__grow"], "the read-only new tool did not ask; the writing one did");
    assert.deepEqual(agent.calls().map((call) => [call.tool, call.decision]), [["live__grow", "allow"], ["live__extra", "allow"]]);
  } finally {
    await agent.dispose();
  }
});

test("a new tool stays hidden when a hidden pattern covers it, and waits for activation when tools are deferred", async () => {
  const hidden = setup({ hidden: ["live__extra"] }, { root: [{ call: "live__grow", input: {} }, { say: "grew" }, { say: "second" }] });
  try {
    await hidden.agent.run("Grow.");
    await new Promise((done) => setTimeout(done, 500));
    await hidden.agent.run("Again.");
    assert.ok(!hidden.model.seenBy("root")[2]!.tools.includes("live__extra"));
  } finally {
    await hidden.agent.dispose();
  }

  const deferred = setup({ deferAbove: 0 }, {
    root: [
      { call: "mcp_servers", input: { activate: ["live"] } },
      { call: "live__grow", input: {} },
      { say: "grew" },
      { say: "not active here" },
    ],
  });
  try {
    await deferred.agent.run("Grow.");
    assert.ok(await deferred.grown());
    await deferred.agent.run("Again.");
    const seen = deferred.model.seenBy("root");
    assert.ok(seen[3]!.tools.includes("live__extra"), "the root activated live, so its new tool is offered");
    assert.ok(!seen[0]!.tools.includes("live__grow"), "nothing of live was offered before activation");
  } finally {
    await deferred.agent.dispose();
  }
});
