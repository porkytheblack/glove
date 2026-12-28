// What a browser sends because a page asked it to. Any page can have it send
// something to this computer, so the server has to tell whose page that was.

import assert from "node:assert/strict";
import { request } from "node:http";
import { dirname, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { FoundryRuntime } from "../src/runtime.js";
import { FoundryServer, type FoundryServerOptions } from "../src/server.js";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures");

/** Sends a request with exactly these headers, as `fetch` wouldn't, and gives its status. */
async function serving(t: TestContext, options: FoundryServerOptions = {}) {
  const runtime = await FoundryRuntime.discover({ rootDir, agentsDir: resolve(rootDir, "agents") });
  const server = new FoundryServer(runtime, { port: 0, ...options });
  const { port } = await server.listen();
  t.after(async () => { await server.close(); await runtime.stop(); });
  const send = (method: string, headers: Record<string, string>, path = "/api/agent-instances") => new Promise<number>((done, failed) => {
    const sent = request({ host: "127.0.0.1", port, path, method, headers }, (response) => { response.resume(); done(response.statusCode!); });
    sent.once("error", failed);
    sent.end(method === "POST" ? JSON.stringify({ definitionId: runtime.agents[0]!.route }) : undefined);
  });
  return { port, send, agents: async () => (await runtime.listAgentInstances()).length };
}

test("a page of another site can't use the API in somebody's name", async (t) => {
  const { port, send, agents } = await serving(t);
  // No question goes ahead of a request like this, so nothing but the server can refuse it.
  const simple = { "content-type": "text/plain" };
  for (const site of ["cross-site", "same-site"]) assert.equal(await send("POST", { ...simple, "sec-fetch-site": site }), 403);
  for (const origin of ["https://shop.example", "http://localhost:3000", "null"]) assert.equal(await send("POST", { ...simple, origin }), 403);
  assert.equal(await agents(), 0);
  // Reading does nothing, and the browser keeps the reply from the page.
  assert.equal(await send("GET", { "sec-fetch-site": "cross-site", origin: "https://shop.example" }), 200);

  const own = `http://127.0.0.1:${port}`;
  const ours: ReadonlyArray<Record<string, string>> = [{}, { "sec-fetch-site": "same-origin", origin: own }, { origin: own }, { "sec-fetch-site": "none" }];
  for (const headers of ours) assert.equal(await send("POST", { ...simple, ...headers }), 201);
  assert.equal(await agents(), 4);
});

test("a server that knows its names answers to no other", async (t) => {
  const { port, send } = await serving(t, { hosts: ["agents.example.com"] });
  for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, "agents.example.com", "Agents.Example.com:443"]) assert.equal(await send("GET", { host }), 200, host);
  for (const host of ["shop.example", `shop.example:${port}`, "agents.example.com.shop.example"]) assert.equal(await send("GET", { host }), 421, host);
  assert.equal(await send("GET", { host: "shop.example" }, "/health"), 421);
});
