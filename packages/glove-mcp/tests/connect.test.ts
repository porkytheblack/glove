import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { getEventListeners } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { connectMcp } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));

interface Page {
  readonly tools: ReadonlyArray<string>;
  readonly next?: string;
}

/** A server at an address. It has `pages` of tools, by cursor. Every tool answers with who asked, apart from `stand_still`, which waits until it is stopped. `ends` is what it does when somebody ends their session. */
async function startServer(t: TestContext, { pages = { "": { tools: ["whoami"] } }, ends }: { readonly pages?: Readonly<Record<string, Page>>; readonly ends?: "never" | "badly" } = {}) {
  const received: Array<{ readonly method: string; readonly headers: IncomingHttpHeaders }> = [];
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const cursors: string[] = [];
  const standing: string[] = [];
  const server = createServer(async (request, response) => {
    received.push({ method: request.method!, headers: request.headers });
    if (request.method === "DELETE" && ends === "never") return;
    if (request.method === "DELETE" && ends === "badly") return void response.writeHead(500).end();
    const known = sessions.get(String(request.headers["mcp-session-id"]));
    if (known) return known.handleRequest(request, response);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: randomUUID,
      onsessioninitialized: (id) => { sessions.set(id, transport); },
      onsessionclosed: (id) => { sessions.delete(id); },
    });
    const mcp = new Server({ name: "fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
    mcp.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
      cursors.push(params?.cursor ?? "");
      const { tools, next } = pages[params?.cursor ?? ""]!;
      return { tools: tools.map((name) => ({ name, inputSchema: { type: "object" as const } })), ...(next === undefined ? {} : { nextCursor: next }) };
    });
    mcp.setRequestHandler(CallToolRequestSchema, async ({ params }, { requestInfo, signal }) => {
      if (params.name === "stand_still") {
        standing.push("began");
        await new Promise<void>((stopped) => { signal.addEventListener("abort", () => stopped()); });
        standing.push("stopped");
      }
      return { content: [{ type: "text", text: String(requestInfo?.headers.authorization) }] };
    });
    await mcp.connect(transport);
    await transport.handleRequest(request, response);
  });
  await new Promise<void>((done) => { server.listen(0, "127.0.0.1", done); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, received, sessions, cursors, standing };
}

test("a server's tools are read to the last page", async (t) => {
  const { url } = await startServer(t, { pages: { "": { tools: ["a", "b"], next: "2" }, 2: { tools: ["c", "a"], next: "3" }, 3: { tools: ["d"] } } });
  const connection = await connectMcp({ namespace: "paged", url, excludeTools: ["b"] });
  t.after(() => connection.close());
  assert.deepEqual((await connection.listTools()).map(({ name }) => name), ["a", "c", "d"]);
});

test("pages that go round in a circle come to an end", async (t) => {
  const { url, cursors } = await startServer(t, { pages: { "": { tools: ["a"], next: "2" }, 2: { tools: ["b"], next: "3" }, 3: { tools: ["c"], next: "2" } } });
  const connection = await connectMcp({ namespace: "paged", url });
  t.after(() => connection.close());
  assert.deepEqual((await connection.listTools()).map(({ name }) => name), ["a", "b", "c"]);
  assert.deepEqual(cursors, ["", "2", "3"]);
});

test("closing ends the session at the server", async (t) => {
  const { url, sessions, received } = await startServer(t);
  const connection = await connectMcp({ namespace: "ended", url, auth: { headers: async () => ({ authorization: "Bearer one" }) } });
  assert.equal(sessions.size, 1);
  await connection.close();
  assert.equal(sessions.size, 0);
  assert.equal(received.find(({ method }) => method === "DELETE")?.headers.authorization, "Bearer one");
});

for (const ends of ["never", "badly"] as const) {
  test(`closing works when the server ends its sessions ${ends}`, async (t) => {
    const { url } = await startServer(t, { ends });
    const connection = await connectMcp({ namespace: "ended", url });
    const began = Date.now();
    await connection.close();
    assert.ok(Date.now() - began < 4_000, "it waited too long");
  });
}

test("every request goes through a `fetch` of one's own, so each can be signed anew", async (t) => {
  const { url, received } = await startServer(t);
  let token = "first";
  const connection = await connectMcp({
    namespace: "signed", url,
    fetch: (address, init) => {
      const headers = new Headers(init?.headers);
      headers.set("authorization", `Bearer ${token}`);
      return fetch(address, { ...init, headers });
    },
  });
  assert.equal((await connection.callTool("whoami", {})).content[0]?.text, "Bearer first");
  token = "second";
  assert.equal((await connection.callTool("whoami", {})).content[0]?.text, "Bearer second");
  await connection.close();
  assert.deepEqual(received.filter(({ headers }) => !headers.authorization?.startsWith("Bearer ")), []);
});

test("a call that is stopped is stopped at the server as well", async (t) => {
  const { url, standing } = await startServer(t, { pages: { "": { tools: ["stand_still"] } } });
  const connection = await connectMcp({ namespace: "stopped", url });
  t.after(() => connection.close());
  const turn = new AbortController();
  const call = connection.callTool("stand_still", {}, { signal: turn.signal });
  while (!standing.length) await pause(10);
  turn.abort(new Error("Enough."));
  await assert.rejects(call, /^Error: Enough\.$/);
  for (let tries = 0; tries < 100 && standing.length < 2; tries += 1) await pause(20);
  assert.deepEqual(standing, ["began", "stopped"]);
  await assert.rejects(connection.callTool("stand_still", {}, { signal: turn.signal }), /Enough/);
  assert.equal(standing.length, 2);
});

test("a call that has ended leaves nothing behind at the signal of its turn", async (t) => {
  const { url, received } = await startServer(t);
  const connection = await connectMcp({ namespace: "ended", url });
  t.after(() => connection.close());
  const turn = new AbortController();
  for (let calls = 0; calls < 3; calls += 1) await connection.callTool("whoami", {}, { signal: turn.signal });
  assert.equal(getEventListeners(turn.signal, "abort").length, 0);
  const before = received.length;
  turn.abort();
  await pause(50);
  assert.equal(received.length, before);
});

test("a program can write as much as it likes about itself", async (t) => {
  let heard = "";
  const connection = await connectMcp({
    namespace: "fixture",
    transport: { kind: "stdio", command: process.execPath, args: ["--import", "tsx", resolve(here, "fixtures/stdio-server.ts")], cwd: resolve(here, ".."), stderr: (text) => { heard += text; } },
    requestTimeoutMs: 10_000,
  });
  t.after(() => connection.close());
  assert.equal((await connection.callTool("grumble", { kilobytes: 1_000 })).content[0]?.text, "done");
  assert.match((await connection.callTool("echo", { value: "still there" })).content[0]!.text!, /still there/);
  // It comes over a pipe of its own, so the end of it can be later than the answer.
  for (let tries = 0; tries < 100 && heard.length < 1_000 * 1024; tries += 1) await pause(20);
  assert.equal(heard.length, 1_000 * 1024);
});

test("what a program says before it gives up can be heard", async () => {
  let heard = "";
  await assert.rejects(connectMcp({
    namespace: "broken",
    transport: { kind: "stdio", command: process.execPath, args: ["-e", "console.error('No ACME_KEY.'); process.exit(1)"], stderr: (text) => { heard += text; } },
  }));
  assert.equal(heard, "No ACME_KEY.\n");
});
