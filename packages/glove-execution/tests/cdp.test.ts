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

test("a browser the guard can't be put in place for isn't used, and says why", async () => {
  let attach: () => Promise<never> = async () => { throw new Error("Protocol error (Target.attachToBrowserTarget): Not allowed\nCall log: …"); };
  const touched: string[] = [];
  let connections = 0, open = 0;
  // Anything asked of the browser but the guard's own session is recorded.
  const context = new Proxy({}, { get(_, name) { return () => { touched.push(String(name)); return []; }; } });
  const connect = async () => {
    connections++; open++;
    let connected = true;
    return {
      contexts: () => [context], isConnected: () => connected, newBrowserCDPSession: () => attach(),
      async close() { if (connected) open--; connected = false; },
    } as never;
  };
  const sessions: CdpSessionSource = {
    async open() { return { id: "b_1", websocketUrl: "ws://x" }; },
    async get(id) { return { id, websocketUrl: "ws://x" }; },
    async release() {},
  };
  const adapter = cdpBrowser({ sessions, connect, guard: () => true, actionTimeoutMs: 1000 });
  const opened = await op(adapter, "open").execute({});
  assert.equal(opened.error?.code, "unguarded");
  assert.match(opened.error?.message ?? "", /can't be used: the host's guard could not be put in place \(Protocol error \(Target\.attachToBrowserTarget\): Not allowed\)/);
  // Every later call tries again and stays out; no connection is left behind.
  assert.equal((await op(adapter, "navigate").execute({ sessionId: "b_1", url: "https://example.com" })).error?.code, "unguarded");
  assert.deepEqual((await op(adapter, "sessions").execute({})).data, [{ id: "b_1", connected: false }]);
  // Nor does a browser that never answers leave the call hanging.
  attach = () => new Promise<never>(() => {});
  const silent = await op(adapter, "observe").execute({ sessionId: "b_1" });
  assert.equal(silent.error?.code, "unguarded");
  assert.match(silent.error?.message ?? "", /didn't answer within 1000 ms/);
  assert.deepEqual({ connections, open, touched }, { connections: 3, open: 0, touched: [] });
  await adapter.close();
});

test("the guard sees redirects, popups and workers in a real Chrome, also in a page that was open before", { skip: process.env.GLOVE_BROWSER_INTEGRATION !== "1" }, async () => {
  // Two names for this computer: the guard lets 127.0.0.1 through and refuses localhost.
  const received: string[] = [], refused: string[] = [], asked: string[] = [];
  const listen = (server: ReturnType<typeof createServer>) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
  const away = createServer((request, response) => { refused.push(request.url!); response.setHeader("access-control-allow-origin", "*"); response.end("away"); });
  const outside = `http://localhost:${await listen(away)}`;
  const site = createServer((request, response) => {
    const url = new URL(request.url!, "http://site");
    received.push(url.pathname);
    if (url.pathname === "/hop") return void response.writeHead(302, { location: `${outside}/${url.search.slice(1)}` }).end();
    if (url.pathname.endsWith(".js")) {
      response.setHeader("content-type", "text/javascript");
      return void response.end(url.pathname === "/shared.js"
        ? `fetch("/hop?shared-worker-redirect", { mode: "no-cors" }).catch(() => {}); fetch("${outside}/shared-worker", { mode: "no-cors" }).catch(() => {});`
        : `self.addEventListener("install", () => self.skipWaiting()); self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
           self.addEventListener("fetch", (event) => event.respondWith(new Response("from the service worker")));`);
    }
    response.setHeader("content-type", "text/html");
    response.end('<title>Site</title><a target="_blank" href="/hop?popup">Open</a>from the site');
  });
  const origin = `http://127.0.0.1:${await listen(site)}`;
  const dir = await mkdtemp(join(tmpdir(), "glove-cdp-"));
  const chrome = await chromium.launchPersistentContext(dir, { headless: true, executablePath: process.env.GLOVE_BROWSER_EXECUTABLE, args: ["--remote-debugging-port=0"] });
  const [port, path] = (await readFile(join(dir, "DevToolsActivePort"), "utf8")).trim().split("\n");
  await chrome.pages()[0]!.goto(`${origin}/before`);
  const session = { id: "local_1", websocketUrl: `ws://127.0.0.1:${port}${path}` };
  let attachable = false;
  const adapter = cdpBrowser({
    sessions: { async open() { return session; }, async get() { return session; }, async release() {} },
    allowEvaluate: true,
    async connect(url) {
      const browser = await chromium.connectOverCDP(url);
      if (!attachable) browser.newBrowserCDPSession = async () => { throw new Error("no session for you"); };
      return browser;
    },
    guard: ({ url }) => { asked.push(`${url.hostname}${url.pathname}`); return url.hostname !== "localhost"; },
  });
  const run = (name: string, input: object = {}) => op(adapter, name).execute({ sessionId: "local_1", ...input });
  /** Waits for the guard to be asked, then a little longer for a request that would leave anyway. */
  const refuses = async (target: string) => {
    for (let waited = 0; !asked.includes(`localhost/${target}`); waited += 50) {
      assert.ok(waited < 5000, `the guard was never asked about ${target}; the refused host received ${JSON.stringify(refused)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.deepEqual(refused, [], `${target} reached the refused host`);
  };
  const load = (path: string) => `fetch(${JSON.stringify(path)}, { mode: "no-cors" }).then(() => "loaded", () => "failed")`;
  try {
    // While the guard can't attach, nothing the model does reaches the page.
    assert.equal((await op(adapter, "open").execute({})).error?.code, "unguarded");
    assert.equal((await run("navigate", { url: `${origin}/unguarded` })).error?.code, "unguarded");
    assert.deepEqual(received.filter((path) => path !== "/favicon.ico"), ["/before"]);

    // Once it can, the page that was already open is under it too.
    attachable = true;
    assert.equal((await run("observe")).status, "success");
    assert.equal((await run("evaluate", { expression: load("/hop?open-before") })).data, "failed");
    await refuses("open-before");

    const redirected = await run("navigate", { url: `${origin}/hop?page` });
    assert.equal(redirected.error?.code, "blocked");
    await refuses("page");

    await run("navigate", { url: `${origin}/` });
    await run("evaluate", { expression: "void new SharedWorker('/shared.js')" });
    await refuses("shared-worker");
    await refuses("shared-worker-redirect");

    // The popup's very first load is a redirect.
    await run("interact", { command: { op: "click", target: { by: "role", role: "link", name: "Open" } } });
    await refuses("popup");

    // A service worker doesn't answer for the page: the guard is asked about the page's own request.
    await run("navigate", { url: `${origin}/` });
    await run("evaluate", { expression: "navigator.serviceWorker.register('/service.js').then(() => navigator.serviceWorker.ready).then(() => true)" });
    await run("navigate", { url: `${origin}/` });
    assert.match(String((await run("evaluate", { expression: "fetch('/own').then((response) => response.text())" })).data), /from the site/);
    assert.ok(asked.includes("127.0.0.1/own"));
  } finally {
    await adapter.close();
    await chrome.close();
    await rm(dir, { recursive: true, force: true });
    for (const server of [site, away]) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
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

test("while something on the page matches hideWhile, the model gets nothing of it, not even what was on its way", { skip: process.env.GLOVE_BROWSER_INTEGRATION !== "1" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "glove-hide-"));
  const chrome = await chromium.launchPersistentContext(dir, { headless: true, executablePath: process.env.GLOVE_BROWSER_EXECUTABLE, args: ["--remote-debugging-port=0"] });
  const [port, path] = (await readFile(join(dir, "DevToolsActivePort"), "utf8")).trim().split("\n");
  const page = chrome.pages()[0]!;
  await page.setContent(`<title>Sign in</title><input aria-label="Password" type="password"><button>Go</button>`);
  const session = { id: "b_1", websocketUrl: `ws://127.0.0.1:${port}${path}` };
  const adapter = cdpBrowser({ sessions: { async open() { return session; }, async get() { return session; }, async release() {}, async settle() {} }, sessionIds: ["b_1"], hideWhile: "[data-secret]", allowEvaluate: true });
  const run = (name: string, input: object = {}) => op(adapter, name).execute({ sessionId: "b_1", ...input });
  const set = (marked: boolean, value: string) => page.evaluate(([mark, text]) => {
    const field = document.querySelector("input")!;
    if (mark) field.setAttribute("data-secret", "");
    field.value = text as string;
    if (!mark) field.removeAttribute("data-secret");
  }, [marked, value] as const);
  const click = { command: { op: "click", target: { by: "role", role: "button" } } };
  try {
    for (const [name, input] of [["observe", {}], ["screenshot", {}], ["evaluate", { expression: "1" }], ["interact", click]] as const) assert.equal((await run(name, input)).status, "success", name);

    await set(true, "made-up");
    for (const [name, input] of [["observe", {}], ["observe", { mode: "text" }], ["screenshot", {}], ["evaluate", { expression: "1" }], ["interact", click], ["navigate", { url: "https://example.com" }]] as const) {
      const result = await run(name, input);
      assert.equal(result.error?.code, "hidden", name);
      assert.ok(!JSON.stringify(result).includes("made-up"));
    }

    await set(false, "");
    assert.equal((await run("observe")).status, "success");

    // Marked, read and gone again while one script of the model's runs.
    const slow = run("evaluate", { expression: "new Promise((done) => { let all = ''; const timer = setInterval(() => { all += document.querySelector('input').value; }, 5); setTimeout(() => { clearInterval(timer); done(all); }, 600); })" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    await set(true, "made-up");
    await new Promise((resolve) => setTimeout(resolve, 100));
    await set(false, "");
    const late = await slow;
    assert.equal(late.error?.code, "hidden");
    assert.ok(!JSON.stringify(late).includes("made-up"));

    // Closed over another connection, as a sign-in tool does with a page that keeps showing what it typed.
    for (const [name, input] of [["observe", {}], ["evaluate", { expression: "1" }], ["back", {}]] as const) {
      const other = await chrome.newPage();
      await other.goto(`data:text/html,${name}`);
      assert.equal((await run("observe")).status, "success");
      await other.close();
      assert.equal((await run(name, input)).status, "success", name);
    }
  } finally {
    await adapter.close();
    await chrome.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("a page that was closed a moment ago makes room for the one that is there now", async () => {
  const said: string[] = [];
  const pageThat = (name: string, answers: () => Promise<unknown>) => {
    let isClosed = false;
    return {
      url: () => `https://example.com/${name}`,
      title: async () => name,
      isClosed: () => isClosed,
      evaluate: async () => { said.push(name); return answers(); },
      // Chrome says so a little later than it is.
      waitForEvent: async () => { await new Promise((done) => setTimeout(done, 10)); isClosed = true; pages.pop(); },
      goBack: async () => { said.push(`${name} goes back`); },
    };
  };
  const closed = async () => { throw new Error("page.evaluate: Target page, context or browser has been closed"); };
  const pages = [pageThat("first", async () => false), pageThat("second", closed), pageThat("third", closed)];
  const adapter = cdpBrowser({
    sessions: { async open() { throw new Error("not reached"); }, async get(id) { return { id, websocketUrl: "ws://x" }; }, async release() {} },
    connect: async () => ({ isConnected: () => true, contexts: () => [{ pages: () => pages }], close: async () => {} }) as never,
    sessionIds: ["b_1"], hideWhile: "[data-secret]",
  });
  const result = await op(adapter, "back").execute({ sessionId: "b_1" });
  assert.equal(result.status, "success", JSON.stringify(result));
  assert.deepEqual(said, ["third", "second", "first", "first goes back", "first"]);

  // What goes wrong on a page that stays is said at once.
  pages.push(pageThat("broken", async () => { throw new Error("Execution context was destroyed"); }));
  assert.match((await op(adapter, "back").execute({ sessionId: "b_1" })).error?.message ?? "", /context was destroyed/);
  assert.equal(pages.length, 2);
  await adapter.close();
});
