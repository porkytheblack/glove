import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { auth } from "@modelcontextprotocol/sdk/client/auth.js";
import { buildClientMetadata, McpOAuthProvider, MemoryOAuthStore } from "../src/oauth";

const redirectUrl = "https://app.example/oauth/callback";

/** An MCP server that has somebody sign in. `asked` is what it was asked for tokens with. */
async function startServer(t: TestContext) {
  const asked: URLSearchParams[] = [];
  const server = createServer(async (request, response) => {
    const origin = `http://${request.headers.host}`;
    const send = (body: unknown) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
    let sent = "";
    for await (const chunk of request) sent += chunk;
    switch (request.url) {
      case "/.well-known/oauth-protected-resource": return void send({ resource: `${origin}/`, authorization_servers: [origin] });
      case "/.well-known/oauth-authorization-server": return void send({
        issuer: origin, authorization_endpoint: `${origin}/authorize`, token_endpoint: `${origin}/token`, registration_endpoint: `${origin}/register`,
        response_types_supported: ["code"], code_challenge_methods_supported: ["S256"],
      });
      case "/register": return void send({ ...JSON.parse(sent) as object, client_id: "client-1" });
      case "/token": {
        asked.push(new URLSearchParams(sent));
        return void send({ access_token: "token-1", token_type: "Bearer" });
      }
      default: return void response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, asked };
}

/** The two steps as the README has them, where each is a request of its own. */
function signingIn(serverUrl: string, store: MemoryOAuthStore) {
  const providerFor = (key: string, onAuthorizeUrl: (url: URL) => void) =>
    new McpOAuthProvider({ store, key, redirectUrl, clientMetadata: buildClientMetadata({ redirectUrl }), onAuthorizeUrl });
  return {
    async start(key: string): Promise<URL> {
      let page: URL | undefined;
      await auth(providerFor(key, (url) => { page = url; }), { serverUrl });
      assert.ok(page);
      return page;
    },
    async finish(key: string, callback: URL, state: string | null): Promise<void> {
      const { searchParams } = callback;
      if (!state || searchParams.get("state") !== state) throw new Error("This is not the answer to that sign-in.");
      const code = searchParams.get("code");
      if (!code) throw new Error(`The sign-in was refused: ${searchParams.get("error")}`);
      await auth(providerFor(key, () => { throw new Error("Sign in again."); }), { serverUrl, authorizationCode: code });
    },
  };
}

test("somebody signs in with the SDK's own flow, over a store that outlives the request", async (t) => {
  const { serverUrl, asked } = await startServer(t);
  const store = new MemoryOAuthStore();
  const { start, finish } = signingIn(serverUrl, store);

  const page = await start("notion");
  assert.equal(page.pathname, "/authorize");
  assert.equal(page.searchParams.get("client_id"), "client-1");
  assert.equal(page.searchParams.get("redirect_uri"), redirectUrl);
  assert.equal(page.searchParams.get("code_challenge_method"), "S256");
  const state = page.searchParams.get("state");
  assert.match(state!, /^[0-9a-f]{48}$/);

  await finish("notion", new URL(`${redirectUrl}?code=code-1&state=${state}`), state);
  assert.equal((await store.get("notion")).tokens?.access_token, "token-1");
  const [{ code, code_verifier, redirect_uri }] = asked.map((form) => Object.fromEntries(form));
  assert.deepEqual({ code, code_verifier, redirect_uri }, { code: "code-1", code_verifier: (await store.get("notion")).codeVerifier, redirect_uri: redirectUrl });
  assert.equal((await store.get("gmail")).tokens, null, "each server has a place of its own");
});

test("an answer that somebody else made up gets nowhere, because each sign-in has a state of its own", async (t) => {
  const { serverUrl, asked } = await startServer(t);
  const store = new MemoryOAuthStore();
  const { start, finish } = signingIn(serverUrl, store);
  const state = (await start("notion")).searchParams.get("state");
  assert.notEqual((await start("notion")).searchParams.get("state"), state);

  for (const answer of ["code=somebody-elses", "code=somebody-elses&state=guessed", "error=access_denied&state=guessed"]) {
    await assert.rejects(finish("notion", new URL(`${redirectUrl}?${answer}`), state), /not the answer/);
  }
  assert.deepEqual(asked, []);
  assert.equal((await store.get("notion")).tokens, null);
});
