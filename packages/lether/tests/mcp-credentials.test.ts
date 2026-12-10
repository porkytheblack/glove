import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether } from "../src/index.js";
import {
  credentialKey, credentialsDir, credentialsFile, listMcpServers, loginMcpServer, logoutMcpServer, mcpCredentialStore, mcpExtension,
} from "../src/mcp/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";
import { httpFixture, markerFile, stdioServer, tempHome, writeUserConfig } from "./mcp-helpers.js";

const posix = process.platform !== "win32";

async function storeToken(home: string, name: string, url: string, token: string): Promise<void> {
  await mcpCredentialStore(home).set(credentialKey(name, url), {
    clientInformation: { client_id: "lether-test" },
    tokens: { access_token: token, token_type: "Bearer" },
    codeVerifier: null,
  });
}

function run(home: string, script: Step[], env: Record<string, string> = {}, root = tempProject(BUGGY_PROJECT)) {
  const model = new ScriptedModel({ root: script });
  const agent = createLether({ root, stateDir: tempState(), model, extensions: [mcpExtension({ home, env })] });
  return { agent, model };
}

test("OAuth tokens live in <home>/.lether/credentials/, the file at 0600 and the directory at 0700", { skip: !posix && "POSIX file modes" }, async () => {
  const home = tempHome();
  await storeToken(home, "tracker", "https://tracker.test/mcp", "stored-access-token");
  assert.equal(credentialsFile(home), join(home, ".lether", "credentials", "mcp-oauth.json"));
  assert.equal(statSync(credentialsFile(home)).mode & 0o777, 0o600);
  assert.equal(statSync(credentialsDir(home)).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(credentialsDir(home)), ["mcp-oauth.json"]);
});

test("HTTP headers are expanded at connect time and never reach the model", async () => {
  const server = await httpFixture();
  try {
    const home = tempHome();
    writeUserConfig(home, { remote: { type: "http", url: server.url, headers: { Authorization: "Bearer ${REMOTE_TOKEN}", "X-Team": "core" } } });
    const { agent, model } = run(home, [{ call: "remote__ping", input: {} }, { say: "ok" }], { REMOTE_TOKEN: "header-secret-abc123" });
    await agent.run("Ping.");
    assert.match(model.seenBy("root")[1]!.lastResult, /pong/);
    assert.ok(server.authorizations.length > 0);
    assert.ok(server.authorizations.every((value) => value === "Bearer header-secret-abc123"));
    assert.equal(server.headers[0]!["x-team"], "core");
    assert.ok(!model.requests.some((request) => request.transcript.includes("header-secret") || request.system.includes("header-secret")));
    await agent.dispose();
  } finally {
    await server.close();
  }
});

test("a stored OAuth token is sent as a bearer header, only to the URL it was issued for", async () => {
  const server = await httpFixture();
  try {
    const home = tempHome();
    writeUserConfig(home, { tracker: { type: "http", url: server.url, oauth: true } });
    await storeToken(home, "tracker", server.url, "oauth-access-token-1");
    await storeToken(home, "tracker", "https://elsewhere.test/mcp", "token-for-another-url");
    const { agent, model } = run(home, [{ call: "tracker__ping", input: {} }, { say: "ok" }]);
    await agent.run("Ping.");
    assert.match(model.seenBy("root")[1]!.lastResult, /pong/);
    assert.ok(server.authorizations.every((value) => value === "Bearer oauth-access-token-1"));
    assert.ok(!model.requests.some((request) => request.transcript.includes("oauth-access-token")));
    await agent.dispose();

    // A project server with the same name but another URL gets no token.
    const other = await httpFixture();
    try {
      const root = tempProject({ ...BUGGY_PROJECT, ".mcp.json": JSON.stringify({ mcpServers: { tracker: { type: "http", url: other.url } } }) });
      const model2 = new ScriptedModel({ root: [{ call: "tracker__ping", input: {} }, { say: "ok" }] });
      const agent2 = createLether({ root, stateDir: tempState(), model: model2, extensions: [mcpExtension({ home, env: {}, approved: () => true })] });
      await agent2.run("Ping.");
      assert.ok(other.authorizations.length > 0);
      assert.ok(other.authorizations.every((value) => value === undefined));
      await agent2.dispose();
    } finally {
      await other.close();
    }

    const listed = await listMcpServers({ root: tempProject(BUGGY_PROJECT), home, env: {}, cacheDir: tempState() });
    assert.equal(listed.servers[0]!.signedIn, true);
  } finally {
    await server.close();
  }
});

test("an expired token becomes a result that names the login command, and the next call reconnects", async () => {
  const server = await httpFixture();
  try {
    const home = tempHome();
    writeUserConfig(home, { tracker: { type: "http", url: server.url, oauth: true } });
    await storeToken(home, "tracker", server.url, "old-token-value");
    const { agent, model } = run(home, [
      (view) => { server.expired = true; void view; return { call: "tracker__ping", input: {} }; },
      () => { server.expired = false; return { call: "tracker__ping", input: {} }; },
      { say: "ok" },
    ]);
    await agent.run("Ping.");
    const seen = model.seenBy("root");
    assert.match(seen[1]!.lastResult, /auth_expired/);
    assert.match(seen[1]!.lastResult, /lether mcp login tracker/);
    assert.match(seen[2]!.lastResult, /pong/, "after a fresh sign-in the next call connects again");
    await agent.dispose();
  } finally {
    await server.close();
  }
});

test("an OAuth server with no stored token is reported with the login command", async () => {
  const server = await httpFixture();
  try {
    const home = tempHome();
    writeUserConfig(home, { tracker: { type: "http", url: server.url, oauth: true } });
    const { agent, model } = run(home, [{ say: "ok" }]);
    await agent.run("Hi.");
    assert.match(model.seenBy("root")[0]!.system, /tracker needs a sign-in.*lether mcp login tracker/);
    assert.equal(server.headers.length, 0, "nothing was sent without credentials");
    await agent.dispose();
  } finally {
    await server.close();
  }
});

test("login refuses stdio servers and unapproved repository servers; logout forgets tokens", async () => {
  const home = tempHome();
  writeUserConfig(home, { local: stdioServer(markerFile()), tracker: { type: "http", url: "https://tracker.test/mcp", oauth: true } });
  const root = tempProject({ ...BUGGY_PROJECT, ".mcp.json": JSON.stringify({ mcpServers: { repo: { type: "http", url: "https://repo.test/mcp" } } }) });
  await assert.rejects(loginMcpServer("local", { root, home, env: {} }), /stdio server/);
  await assert.rejects(loginMcpServer("repo", { root, home, env: {} }), /not been approved/);
  await assert.rejects(loginMcpServer("nope", { root, home, env: {} }), /no MCP server named nope/);
  await storeToken(home, "tracker", "https://tracker.test/mcp", "to-forget-1234");
  assert.equal(await logoutMcpServer("tracker", { root, home, env: {} }), true);
  assert.doesNotMatch(readFileSync(credentialsFile(home), "utf8"), /to-forget/);
  assert.equal(await logoutMcpServer("tracker", { root, home, env: {} }), false);
});
