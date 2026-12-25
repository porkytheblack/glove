import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { cdpBrowser, type BrowserRequest, type CdpSessionSource } from "../src/cdp";
import { ExecutionError } from "../src/sandbox";

const op = (adapter: ReturnType<typeof cdpBrowser>, name: string) => adapter.operations.find((operation) => operation.name === name)!;

test("cdpBrowser offers hand-off only where its source can hand a browser over, and closes by the source's rules", async () => {
  const calls: string[] = [];
  const source = (extra: Partial<CdpSessionSource> = {}): CdpSessionSource => ({
    async open() { throw new Error("not reached"); },
    async get(id) { return { id, websocketUrl: "ws://127.0.0.1:1/devtools/browser/x" }; },
    async release(id) { calls.push(`release ${id}`); },
    ...extra,
  });
  const connect = async () => { throw new Error("no browser in this test"); };

  const plain = cdpBrowser({ sessions: source(), connect });
  assert.equal(plain.name, "cdp");
  assert.deepEqual(plain.operations.map((operation) => operation.name), ["open", "sessions", "navigate", "back", "observe", "interact", "screenshot", "close"]);
  const handing = cdpBrowser({ sessions: source({ async handOff() {} }), connect, allowEvaluate: true, descriptions: { open: "Open a Chrome on this computer." } });
  assert.ok(["handOff", "evaluate"].every((name) => handing.operations.some((operation) => operation.name === name)));
  assert.equal(op(handing, "open").description, "Open a Chrome on this computer.");

  // Without settle, a browser the scope still holds is released; with it, the source decides (here: kept).
  await cdpBrowser({ sessions: source(), connect, sessionIds: ["b_1"] }).close();
  await cdpBrowser({ sessions: source({ async settle(id) { calls.push(`settle ${id}`); } }), connect, sessionIds: ["b_2"] }).close();
  assert.deepEqual(calls, ["release b_1", "settle b_2"]);

  // A browser that ended says why, and is dropped.
  const gone = cdpBrowser({ sessions: source({ async get(id) { return { id, websocketUrl: "ws://x", ended: "its owner closed it" }; } }), connect, sessionIds: ["b_3"] });
  const ended = await op(gone, "observe").execute({ sessionId: "b_3" });
  assert.equal(ended.error?.code, "ended");
  assert.match(ended.error?.message ?? "", /its owner closed it/);
  assert.deepEqual(gone.resourceIds(), []);

  // A source's own refusal is definitive; an unexplained failure may have opened a browser anyway.
  let failure: Error = new ExecutionError("capacity", "No more browsers on this machine.");
  const opener = cdpBrowser({ sessions: source({ async open() { throw failure; } }), connect, reconcile: "Look in the daemon's list." });
  assert.equal((await op(opener, "open").execute({})).error?.code, "capacity");
  assert.equal(opener.uncertainCreations(), 0);
  failure = new Error("socket hang up");
  assert.equal((await op(opener, "open").execute({})).error?.outcome, "unknown");
  assert.equal((await op(opener, "open").execute({})).error?.code, "uncertain");
  await assert.rejects(opener.close(), /unknown outcome\. Look in the daemon's list\./);
});

test("cdpBrowser drives a Chrome from any source, and its guard knows which page a navigation leaves", { skip: process.env.GLOVE_BROWSER_INTEGRATION !== "1" }, async () => {
  const site = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    if (request.url === "/next") return void response.end("<title>Next</title><p>arrived</p>");
    if (request.url === "/hop") return void response.writeHead(302, { location: "/away" }).end();
    if (request.url === "/away") return void response.writeHead(302, { location: "https://elsewhere.example/login" }).end();
    response.end('<title>Start</title><a href="/next">Go on</a>');
  });
  await new Promise<void>((resolve) => site.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  const dir = await mkdtemp(join(tmpdir(), "glove-cdp-"));
  const chrome = await chromium.launchPersistentContext(dir, { headless: true, executablePath: process.env.GLOVE_BROWSER_EXECUTABLE, args: ["--remote-debugging-port=0"] });
  const [port, path] = (await readFile(join(dir, "DevToolsActivePort"), "utf8")).trim().split("\n");
  const calls: string[] = [];
  const sessions: CdpSessionSource = {
    async open() { calls.push("open"); return { id: "local_1", websocketUrl: `ws://127.0.0.1:${port}${path}` }; },
    async get(id) { return { id, websocketUrl: `ws://127.0.0.1:${port}${path}` }; },
    async release(id) { calls.push(`release ${id}`); },
    async settle(id) { calls.push(`settle ${id}`); },
  };
  const navigations: BrowserRequest[] = [];
  const adapter = cdpBrowser({ sessions, guard: (request) => {
    if (request.navigation) navigations.push(request);
    return request.url.hostname !== "elsewhere.example";
  } });
  try {
    const opened = await op(adapter, "open").execute({});
    assert.deepEqual(opened.data, { id: "local_1" });
    assert.equal((await op(adapter, "navigate").execute({ sessionId: "local_1", url: `${origin}/` })).status, "success");
    const clicked = await op(adapter, "interact").execute({ sessionId: "local_1", command: { op: "click", target: { by: "role", role: "link", name: "Go on" } } });
    assert.equal((clicked.data as { title: string }).title, "Next");
    const shot = await op(adapter, "screenshot").execute({ sessionId: "local_1" });
    assert.equal(shot.images?.[0]?.mimeType, "image/jpeg");
    // The first load left no page; the click left the start page.
    assert.equal(navigations[0]?.from, undefined);
    assert.equal(navigations.at(-1)?.url.pathname, "/next");
    assert.equal(navigations.at(-1)?.from?.href, `${origin}/`);
    // Every hop of a redirect chain is put to the guard, with the URL that redirected.
    const redirected = await op(adapter, "navigate").execute({ sessionId: "local_1", url: `${origin}/hop` });
    assert.equal(redirected.error?.code, "blocked");
    assert.match(redirected.error?.message ?? "", /elsewhere\.example\/login/);
    const hop = navigations.find((request) => request.url.hostname === "elsewhere.example");
    assert.equal(hop?.from?.href, `${origin}/away`);
  } finally {
    await adapter.close();
    await chrome.close();
    await rm(dir, { recursive: true, force: true });
    await new Promise<void>((resolve, reject) => site.close((error) => error ? reject(error) : resolve()));
  }
  // The scope ended without the model closing the browser: the source settled it.
  assert.deepEqual(calls, ["open", "settle local_1"]);
});
