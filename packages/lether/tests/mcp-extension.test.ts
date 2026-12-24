import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether, type CallDescriptor } from "../src/index.js";
import { checkMcpServer, listMcpServers, mcpExtension, type McpExtensionOptions, type McpServerEntry } from "../src/mcp/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";
import { alive, eventually, markerFile, pids, starts, stdioServer, tempHome, writeUserConfig } from "./mcp-helpers.js";

const SECRET = "fixture-secret-token-9876";

function setup(servers: Record<string, unknown>, files: Record<string, string> = {}) {
  const home = tempHome();
  writeUserConfig(home, servers);
  const root = tempProject({ ...BUGGY_PROJECT, ...files });
  return { home, root, stateDir: tempState() };
}

function agentWith(
  place: { home: string; root: string; stateDir: string },
  script: Record<string, Step[]>,
  mcp: McpExtensionOptions = {},
  extra: Partial<Parameters<typeof createLether>[0]> = {},
) {
  const model = new ScriptedModel(script);
  const extension = mcpExtension({ home: place.home, env: { DOCS_TOKEN: SECRET }, ...mcp });
  const agent = createLether({ root: place.root, stateDir: place.stateDir, model, extensions: [extension], ...extra });
  return { agent, model, extension };
}

test("MCP tools run behind the gateway: read-only is allowed, writing asks, one connection is reused and closed on dispose", async () => {
  const marker = markerFile();
  const place = setup({ docs: stdioServer(marker, { env: { FIXTURE_TOKEN: "${DOCS_TOKEN}" } }) });
  const asked: CallDescriptor[] = [];
  const { agent, model, extension } = agentWith(place, {
    root: [
      { call: "docs__lookup", input: { query: "release" } },
      { call: "docs__create_note", input: { title: "Plan" } },
      { call: "docs__whoami", input: {} },
      { say: "done" },
    ],
  }, {}, { approve: ({ call }) => { asked.push(call); return true; } });
  const result = await agent.run("Use the docs server.");
  assert.equal(result.text, "done");

  const seen = model.seenBy("root");
  assert.ok(seen[0]!.tools.includes("docs__lookup"));
  assert.ok(seen[0]!.tools.includes("docs__create_note"));
  assert.ok(seen[0]!.tools.includes("docs__list_resources"));
  assert.match(seen[1]!.lastResult, /found:release/);
  assert.match(seen[2]!.lastResult, /created:Plan/);
  assert.deepEqual(asked.map((call) => [call.tool, call.kind]), [["docs__create_note", "external"]], "only the writing tool asked");
  assert.match(seen[3]!.lastResult, /token=\[redacted\]/, "a credential echoed by the server is redacted");
  assert.ok(!model.requests.some((request) => request.transcript.includes(SECRET) || request.system.includes(SECRET)));
  assert.deepEqual(agent.calls().map((call) => [call.tool, call.decision, call.ok]), [
    ["docs__lookup", "allow", true], ["docs__create_note", "allow", true], ["docs__whoami", "allow", true],
  ]);

  // Listed once at setup (no cache yet), and that connection served every call.
  assert.equal(starts(marker), 1);
  const [pid] = pids(marker);
  assert.ok(alive(pid!));
  for (const file of readdirSync(join(place.stateDir, "mcp"))) {
    if (file.endsWith(".json")) assert.doesNotMatch(readFileSync(join(place.stateDir, "mcp", file), "utf8"), new RegExp(SECRET));
  }
  assert.equal(extension.servers()[0]!.state, "ready");
  await agent.dispose();
  assert.ok(await eventually(() => !alive(pid!)), "dispose closes the server");
});

test("the tool list is cached by configuration hash: a later session offers tools without starting the server", async () => {
  const marker = markerFile();
  const place = setup({ docs: stdioServer(marker, { env: { FIXTURE_TOKEN: "${DOCS_TOKEN}" } }) });
  const first = agentWith(place, { root: [{ say: "hello" }] });
  await first.agent.run("Hi.");
  await first.agent.dispose();
  assert.equal(starts(marker), 1, "the first session lists the tools");

  const second = agentWith(place, { root: [{ say: "hello" }] });
  await second.agent.run("Hi.");
  assert.ok(second.model.seenBy("root")[0]!.tools.includes("docs__lookup"));
  assert.equal(starts(marker), 1, "offered from the cache, not started");
  await second.agent.dispose();

  const third = agentWith(place, { root: [{ call: "docs__lookup", input: { query: "x" } }, { call: "docs__lookup", input: { query: "y" } }, { say: "ok" }] });
  await third.agent.run("Look.");
  assert.match(third.model.seenBy("root")[2]!.lastResult, /found:y/);
  assert.equal(starts(marker), 2, "started on the first call, then reused");
  await third.agent.dispose();
});

test("a project server that is not approved never starts and its tools are not offered; approving its exact hash enables it", async () => {
  const marker = markerFile();
  const definition = stdioServer(marker);
  const home = tempHome();
  const root = tempProject({ ...BUGGY_PROJECT, ".mcp.json": JSON.stringify({ mcpServers: { repo: definition } }) });
  const place = { home, root, stateDir: tempState() };
  const seenEntries: McpServerEntry[] = [];
  const refused = agentWith(place, { root: [{ say: "hello" }] }, { approved: (entry) => { seenEntries.push(entry); return false; } });
  await refused.agent.run("Hi.");
  await refused.agent.dispose();
  assert.equal(starts(marker), 0, "the command never ran");
  assert.ok(!refused.model.seenBy("root")[0]!.tools.some((tool) => tool.startsWith("repo__")));
  assert.match(refused.model.seenBy("root")[0]!.system, /not approved them: repo/);
  assert.equal(refused.extension.servers()[0]!.state, "unapproved");
  assert.equal(seenEntries[0]!.source, "project");
  const hash = seenEntries[0]!.hash;

  const status = await listMcpServers({ root, home, env: {}, cacheDir: place.stateDir, approved: () => false });
  assert.equal(status.servers[0]!.approval, "unapproved");
  assert.equal((await checkMcpServer("repo", { root, home, env: {}, cacheDir: place.stateDir })).ok, false);
  assert.equal(starts(marker), 0, "status does not start an unapproved server either");

  const approved = agentWith(place, { root: [{ call: "repo__lookup", input: { query: "q" } }, { say: "ok" }] }, { approved: (entry) => entry.hash === hash });
  await approved.agent.run("Look.");
  assert.match(approved.model.seenBy("root")[1]!.lastResult, /found:q/);
  await approved.agent.dispose();

  // An edited definition is a different hash, so the old approval no longer covers it.
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: { repo: { ...definition, args: [...(definition.args as string[]), "--name", "changed"] } } }));
  const edited = agentWith(place, { root: [{ say: "hello" }] }, { approved: (entry) => entry.hash === hash });
  await edited.agent.run("Hi.");
  await edited.agent.dispose();
  assert.equal(edited.extension.servers()[0]!.state, "unapproved");
  assert.equal(starts(marker), 1);
});

test("a server that fails to start says so and how to see why, and does not break the others", async () => {
  const brokenMarker = markerFile();
  const goodMarker = markerFile();
  const place = setup({
    // FIXTURE_FAIL is expanded from the injected environment, so the definition (and its hash) stays the same.
    flaky: stdioServer(brokenMarker, { env: { FIXTURE_FAIL: "${FAIL_FLAKY:-0}" } }),
    docs: stdioServer(goodMarker),
  });
  const warm = agentWith(place, { root: [{ say: "hello" }] }, { env: {} });
  await warm.agent.run("Hi.");
  await warm.agent.dispose();

  const { agent, model } = agentWith(place, {
    root: [
      { call: "flaky__lookup", input: { query: "a" } },
      { call: "docs__lookup", input: { query: "b" } },
      { call: "flaky__lookup", input: { query: "c" } },
      { say: "done" },
    ],
  }, { env: { FAIL_FLAKY: "1" } });
  await agent.run("Go.");
  const seen = model.seenBy("root");
  assert.match(seen[1]!.lastResult, /The MCP server flaky could not be started/);
  assert.match(seen[1]!.lastResult, /lether mcp status flaky/);
  assert.match(seen[2]!.lastResult, /found:b/, "the other server still works");
  assert.match(seen[3]!.lastResult, /could not be started/);
  await agent.dispose();
  assert.equal(starts(brokenMarker), 2, "one warm start, one failed start; the failure is not retried within the session");

  const check = await checkMcpServer("flaky", { root: place.root, home: place.home, env: { FAIL_FLAKY: "1" }, cacheDir: place.stateDir });
  assert.equal(check.ok, false);
  assert.match(check.stderr ?? "", /cannot open the database/);
  assert.match(check.stderr ?? "", /exited with code 1/);
  const good = await checkMcpServer("docs", { root: place.root, home: place.home, env: {}, cacheDir: place.stateDir });
  assert.deepEqual(good.tools, ["lookup", "create_note", "whoami"]);
});

test("a server that fails with no cached tools is reported in the instructions", async () => {
  const place = setup({ broken: stdioServer(markerFile(), { args: ["--fail"] }) });
  const { agent, model, extension } = agentWith(place, { root: [{ say: "hello" }] });
  await agent.run("Hi.");
  await agent.dispose();
  assert.match(model.seenBy("root")[0]!.system, /The MCP server broken could not be started/);
  assert.equal(extension.servers()[0]!.state, "failed");
});

test("rules govern MCP tools in either spelling; plan mode does not offer writing tools; hidden tools are not offered", async () => {
  const place = setup({ docs: stdioServer(markerFile()) });
  // Headless: with no approver an ask is a denial, so only an allow rule lets the writing tool run.
  for (const allow of ["mcp__docs__create_note", "docs__create_note"]) {
    const { agent, model } = agentWith(place, { root: [{ call: "docs__create_note", input: { title: "t" } }, { say: "ok" }] }, {}, { rules: { allow: [allow] } });
    await agent.run("Go.");
    assert.match(model.seenBy("root")[1]!.lastResult, /created:t/, `allow ${allow}`);
    await agent.dispose();
  }
  for (const deny of ["mcp__docs__lookup", "docs__lookup"]) {
    const { agent, model } = agentWith(place, { root: [{ call: "docs__lookup", input: { query: "q" } }, { say: "ok" }] }, {}, { rules: { deny: [deny] } });
    await agent.run("Go.");
    assert.match(model.seenBy("root")[1]!.lastResult, /Not run: Denied by rule/, `deny ${deny}`);
    await agent.dispose();
  }
  {
    const { agent, model } = agentWith(place, { root: [{ call: "docs__create_note", input: { title: "t" } }, { say: "ok" }] });
    await agent.run("Go.");
    assert.match(model.seenBy("root")[1]!.lastResult, /acts outside the project.*Nobody is present/s, "with no rule, a writing tool asks");
    await agent.dispose();
  }
  {
    const { agent, model } = agentWith(place, {
      root: [{ call: "docs__create_note", input: { title: "t" } }, { call: "docs__lookup", input: { query: "q" } }, { say: "ok" }],
    }, {}, { mode: "plan", rules: { allow: ["docs__create_note"] }, approve: () => true });
    await agent.run("Go.");
    const offered = model.seenBy("root")[0]!.tools;
    assert.ok(offered.includes("docs__lookup") && !offered.includes("docs__create_note"), "plan mode offers only the read-only MCP tools");
    assert.match(model.seenBy("root")[1]!.lastResult, /No tool called docs__create_note/, "a writing tool called anyway does not run");
    assert.match(model.seenBy("root")[2]!.lastResult, /found:q/, "read-only MCP tools work in plan mode");
    await agent.dispose();
  }
  {
    const { agent, model } = agentWith(place, { root: [{ say: "ok" }] }, { hidden: ["mcp__docs__create_note", "docs__*_resource*"] });
    await agent.run("Go.");
    const tools = model.seenBy("root")[0]!.tools;
    assert.ok(tools.includes("docs__lookup"));
    assert.ok(!tools.includes("docs__create_note"));
    assert.ok(!tools.includes("docs__list_resources"));
    await agent.dispose();
  }
});

test("past the size threshold servers are offered through mcp_servers and activated on request", async () => {
  const place = setup({ docs: stdioServer(markerFile(), { description: "Team notes." }), other: stdioServer(markerFile()) });
  const { agent, model, extension } = agentWith(place, {
    root: [
      { call: "mcp_servers", input: {} },
      { call: "mcp_servers", input: { activate: ["docs"] } },
      { call: "docs__lookup", input: { query: "q" } },
      { say: "done" },
    ],
  }, { deferAbove: 100 });
  await agent.run("Go.");
  assert.equal(extension.deferred(), true);
  const seen = model.seenBy("root");
  assert.ok(seen[0]!.tools.includes("mcp_servers"));
  assert.ok(!seen[0]!.tools.some((tool) => tool.startsWith("docs__") || tool.startsWith("other__")));
  assert.match(seen[0]!.system, /Call mcp_servers to see them/);
  assert.match(seen[1]!.lastResult, /docs — Team notes\./);
  assert.match(seen[1]!.lastResult, /other — Notes for the project team\./, "the server's own instructions describe it when the definition does not");
  assert.match(seen[2]!.lastResult, /docs is active/);
  assert.ok(seen[2]!.tools.includes("docs__lookup"), "activated tools appear on the next model call");
  assert.ok(!seen[2]!.tools.some((tool) => tool.startsWith("other__")));
  assert.match(seen[3]!.lastResult, /found:q/);
  await agent.dispose();

  const small = agentWith(place, { root: [{ say: "ok" }] });
  await small.agent.run("Go.");
  assert.equal(small.extension.deferred(), false, "under the default threshold everything is offered");
  assert.ok(!small.model.seenBy("root")[0]!.tools.includes("mcp_servers"));
  await small.agent.dispose();
});

test("prompts are data for /server:prompt and resources are read-only tools", async () => {
  const place = setup({ docs: stdioServer(markerFile()) });
  const { agent, model, extension } = agentWith(place, {
    root: [
      { call: "docs__list_resources", input: {} },
      { call: "docs__read_resource", input: { uri: "memo://notes/1" } },
      { say: "ok" },
    ],
  }, {}, { mode: "plan" });
  await agent.run("Read.");
  const seen = model.seenBy("root");
  assert.match(seen[1]!.lastResult, /memo:\/\/notes\/1 {2}First note/);
  assert.match(seen[2]!.lastResult, /contents of memo:\/\/notes\/1/);
  assert.deepEqual(extension.prompts(), [{
    command: "/docs:review", server: "docs", prompt: "review", description: "Review a topic.",
    arguments: [{ name: "topic", required: true }],
  }]);
  assert.deepEqual(await extension.getPrompt("/docs:review", { topic: "the release" }), { ok: true, text: "user: Review the release." });
  assert.equal((await extension.getPrompt("/nope:review")).ok, false);
  await agent.dispose();
});

test("a child thread gets read-only MCP tools when its kind narrows the list", async () => {
  const place = setup({ docs: stdioServer(markerFile()) });
  const { agent, model } = agentWith(place, {
    root: [{ call: "agent", input: { runs: [{ agent: "explore", goal: "Look up q." }] } }, { say: "done" }],
    th_2: [{ call: "docs__lookup", input: { query: "q" } }, { say: "found it" }],
  });
  await agent.run("Go.");
  const child = model.seenBy("th_2");
  assert.ok(child[0]!.tools.includes("docs__lookup"));
  assert.ok(!child[0]!.tools.includes("docs__create_note"));
  assert.match(child[1]!.lastResult, /found:q/);
  await agent.dispose();
});
