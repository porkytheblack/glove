import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StoredFile, TerminalsConfig } from "../src/host";
import { agentOf, agentsWithWork } from "../src/agents";
import { createTerminalHandler, type TerminalAccessDecision, type TerminalHandlerOptions } from "../src/http";
import { MemoryTerminalStore } from "../src/store";
import { OBJECT_TYPE, type ActReply, type StoredTerminal, type TerminalObject } from "../src/terminal";
import { BUSES, yaml } from "./helpers";
import { opened, request as acts, service, tap } from "./service";

const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const FORM = yaml`
title: Your passport
tabs:
  - id: papers
    label: Papers
    inputs:
      - {id: scan, kind: file, label: A scan, accept: ["image/*", application/pdf]}
      - {id: note, kind: text, label: A note}
    buttons: [{id: send, label: Send}]
`;

/** Files in memory, named by the order they came in. */
function files() {
  const kept: StoredFile[] = [];
  return {
    kept,
    files: {
      keep: async (file: StoredFile) => `file_${kept.push(file)}`,
      read: async (id: string) => kept[Number(id.slice("file_".length)) - 1] ?? null,
    },
  };
}

async function site(text: string = BUSES, options: Partial<TerminalHandlerOptions> & { config?: Partial<TerminalsConfig> } = {}) {
  const { config, ...rest } = options;
  const { terminals, ...agent } = service(config);
  const terminal = await opened(terminals, text);
  const failures: string[] = [];
  const handle = createTerminalHandler({
    terminals,
    access: () => ({ access: "full", by: { id: "jo", name: "Jo", outside: false } }),
    failed: (error) => { failures.push(error instanceof Error ? error.message : String(error)); },
    ...rest,
  });
  const link = `https://ada.example/t/${terminal.token}`;
  const get = (path = "", headers: Record<string, string> = { accept: OBJECT_TYPE }, more: RequestInit = {}) => handle(new Request(`${link}${path}`, { headers, ...more }));
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    handle(new Request(`${link}${path}`, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "application/json", origin: "https://ada.example", ...headers } }));
  return { ...agent, terminals, terminal, handle, link, get, post, failures };
}

const withAccess = (decision: TerminalAccessDecision) => ({ access: () => decision });
const object = async (response: Response) => await response.json() as TerminalObject;
const reply = async (response: Response) => await response.json() as ActReply;

describe("An address for many agents", () => {
  it("leads each link to the terminals of its own agent", async () => {
    const store = new MemoryTerminalStore();
    const agents = new Map(["ada", "bo"].map((agent) => [agent, service({ store, agent })]));
    const asked: string[] = [];
    const handle = createTerminalHandler({
      terminals: async (token) => {
        const agent = await agentOf(store, token);
        asked.push(agent ?? "nobody");
        return agents.get(agent!)?.terminals;
      },
      access: () => ({ access: "full", by: { id: "jo", outside: false } }),
    });
    const [ada, bo] = [await opened(agents.get("ada")!.terminals, BUSES), await opened(agents.get("bo")!.terminals, BUSES)];
    const link = (token: string, path = "") => `https://ada.example/t/${token}${path}`;
    const answer = await handle(new Request(link(bo.token, "/acts"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(acts(bo, tap("early", "pick"))) }));
    assert.equal((await reply(answer)).outcome, "answered");
    for (const { terminals } of agents.values()) await terminals.idle();
    assert.deepEqual([...agents.values()].map(({ woken }) => woken.length), [0, 1]);
    assert.equal((await object(await handle(new Request(link(ada.token), { headers: { accept: OBJECT_TYPE } })))).status, "open");
    assert.equal((await handle(new Request(link("nothing-like-it")))).status, 404);
    assert.deepEqual(asked, ["bo", "ada", "nobody"]);
  });

  it("says which agents have something left to do when the application starts", async () => {
    const store = new MemoryTerminalStore();
    const [ada, bo] = ["ada", "bo"].map((agent) => service({ store, agent, wake: () => new Promise(() => undefined) }));
    const terminal = await opened(ada!.terminals, BUSES);
    await opened(bo!.terminals, BUSES);
    assert.deepEqual(await agentsWithWork(store), []);
    await ada!.terminals.act(terminal.id, acts(terminal, tap("early", "pick")), { access: "full" });
    ada!.terminals.stop();
    assert.deepEqual(await agentsWithWork(store), ["ada"]);
  });
});

describe("A link", () => {
  it("is a page for a browser and data for a client that asks for it", async () => {
    const { get } = await site();
    const page = await get("", { accept: BROWSER });
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
    assert.match(await page.text(), /<h1 dir="auto">Which bus\?<\/h1>/);

    const data = await get();
    assert.equal(data.status, 200);
    assert.equal(data.headers.get("content-type"), OBJECT_TYPE);
    assert.equal((await object(data)).document.title, "Which bus?");

    for (const [accept, type] of [
      [undefined, "text/html; charset=utf-8"], ["*/*", "text/html; charset=utf-8"], ["application/json", "text/html; charset=utf-8"],
      [`text/html, ${OBJECT_TYPE};q=0.5`, "text/html; charset=utf-8"], [`text/html;q=0.5, ${OBJECT_TYPE}`, OBJECT_TYPE], [`${OBJECT_TYPE};q=0`, "text/html; charset=utf-8"],
      [`${OBJECT_TYPE}; present=card`, OBJECT_TYPE],
    ] as const) assert.equal((await get("", accept ? { accept } : {})).headers.get("content-type"), type, String(accept));
  });

  it("gives a full screen as a card to a client that draws only cards", async () => {
    const { get } = await site(yaml`
title: Where?
background: {type: plain}
layers:
  - {id: note, kind: sheet, title: Hello, buttons: [{id: ok, label: OK}]}
`);
    assert.ok((await object(await get())).document.layers);
    const card = await object(await get("", { accept: `${OBJECT_TYPE}; present=card` }));
    assert.equal(card.document.layers, undefined);
    assert.equal(card.document.tabs?.[0]?.label, "Hello");
  });

  it("isn't kept, indexed, framed or told to other sites", async () => {
    const { get, post } = await site();
    for (const response of [await get("", { accept: BROWSER }), await get(), await get("/stream"), await post("/acts", {}), await get("/nothing/here")]) {
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.equal(response.headers.get("referrer-policy"), "no-referrer");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.match(response.headers.get("x-robots-tag")!, /noindex/);
      assert.match(response.headers.get("vary")!, /accept/);
      await response.body?.cancel();
    }
    const page = await get("", { accept: BROWSER });
    const policy = page.headers.get("content-security-policy")!;
    assert.match(policy, /default-src 'none'/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /script-src[^;]*unsafe/);
    assert.equal(page.headers.get("x-frame-options"), "DENY");
    const nonce = /script-src 'nonce-([^']+)'/.exec(policy)![1]!;
    const html = await page.text();
    for (const [tag] of html.matchAll(/<(?:script|style)\b[^>]*>/g)) assert.ok(tag.includes(`nonce="${nonce}"`), tag);
    assert.notEqual(nonce, /nonce-([^']+)'/.exec((await get("", { accept: BROWSER })).headers.get("content-security-policy")!)![1]);
  });

  it("can be framed by the sites the application names", async () => {
    const { get } = await site(BUSES, { frames: ["https://app.example.com"] });
    const page = await get("", { accept: BROWSER });
    assert.match(page.headers.get("content-security-policy")!, /frame-ancestors https:\/\/app\.example\.com$/);
    assert.equal(page.headers.get("x-frame-options"), null);
  });

  it("takes only what belongs to each address", async () => {
    const { get, post, handle, link } = await site();
    for (const [path, method, allow] of [["", "POST", "GET, HEAD"], ["/stream", "POST", "GET, HEAD"], ["/acts", "GET", "POST"], ["/files", "GET", "POST"], ["/files/x", "DELETE", "GET, HEAD"], ["", "PUT", "GET, HEAD"]] as const) {
      const response = await handle(new Request(`${link}${path}`, { method, headers: { origin: "https://ada.example" } }));
      assert.equal(response.status, 405, `${method} ${path}`);
      assert.equal(response.headers.get("allow"), allow);
    }
    const head = await get("", { accept: BROWSER }, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    assert.equal((await handle(new Request("https://ada.example/"))).status, 404);
    assert.equal((await handle(new Request("https://ada.example/%E0%A4%A"))).status, 404);
    assert.equal((await post("/acts/more", {})).status, 405);
  });
});

describe("Who may see it", () => {
  const people: Record<string, TerminalAccessDecision> = {
    full: { access: "full" }, reduced: { access: "reduced" }, sign_in: { access: "sign_in", signInUrl: "https://ada.example/sign-in" }, none: { access: "none" },
  };
  const access = ({ request }: { request: Request }) => people[request.headers.get("authorization") ?? "none"]!;

  it("decides what they get", async () => {
    const { get, post, terminal } = await site(BUSES, { access });
    const as = (who: string) => ({ accept: OBJECT_TYPE, authorization: who });

    const full = await object(await get("", as("full")));
    assert.ok(full.links.acts);
    assert.ok(full.document.tabs![0]!.buttons!.length);

    const reduced = await get("", as("reduced"));
    assert.equal(reduced.status, 200);
    const look = await object(reduced);
    assert.equal(look.access, "reduced");
    assert.equal(look.links.acts, undefined);
    const page = await (await get("", { accept: BROWSER, authorization: "reduced" })).text();
    assert.doesNotMatch(page, /data-button|<input|data-acts/);

    const stranger = await get("", as("sign_in"));
    assert.equal(stranger.status, 401);
    const asked = await object(stranger);
    assert.deepEqual([asked.document, asked.sign_in_url, asked.answers, asked.links], [{ title: "Which bus?" }, "https://ada.example/sign-in", [], {}]);
    const door = await get("", { accept: BROWSER, authorization: "sign_in" });
    assert.equal(door.status, 200, "chat apps read no preview from an error");
    const html = await door.text();
    assert.match(html, /href="https:\/\/ada\.example\/sign-in"/);
    assert.doesNotMatch(html, /1,450|Both arrive/);

    for (const [who, status] of [["reduced", 200], ["sign_in", 401], ["none", 404]] as const) {
      const response = await post("/acts", acts(terminal, tap("early", "pick")), { authorization: who });
      assert.equal(response.status, status);
      if (who !== "none") assert.notEqual((await reply(response)).outcome, "answered");
    }
    assert.equal((await get("/stream", as("sign_in"))).status, 401);
    assert.equal((await get("/files/x", as("sign_in"))).status, 401);
    assert.equal((await post("/files", "x", { authorization: "sign_in" })).status, 401);
  });

  it("hears the same about a terminal that isn't theirs, one that was taken back and one that never was", async () => {
    const { get, terminals, handle, terminal } = await site(BUSES, { access });
    const other = await opened(terminals, BUSES);
    await terminals.withdraw(other.id);
    const plain = async (response: Response) => {
      const text = (await response.text()).replace(/nonce="[^"]+"/g, "");
      return { status: response.status, text, headers: [...response.headers].filter(([name]) => name !== "content-security-policy") };
    };
    for (const accept of [BROWSER, OBJECT_TYPE]) {
      const headers = { accept, authorization: "none" };
      const hidden = await plain(await get("", headers));
      assert.equal(hidden.status, 404);
      assert.doesNotMatch(hidden.text, /bus/i);
      assert.deepEqual(hidden, await plain(await handle(new Request(`https://ada.example/t/${other.token}`, { headers }))));
      assert.deepEqual(hidden, await plain(await handle(new Request(`https://ada.example/t/${"x".repeat(terminal.token.length)}`, { headers }))));
    }
  });
});

describe("The preview", () => {
  const tags = (html: string) => Object.fromEntries([...html.matchAll(/<meta property="([^"]+)" content="([^"]*)">/g)].map(([, name, value]) => [name, value]));

  it("is the same whoever asks, and holds nothing that goes out of date", async () => {
    const known = { access: "full" as const, by: { id: "jo", outside: false } };
    const asked: string[] = [];
    const { get, link } = await site(BUSES, {
      access: ({ request }) => { asked.push(request.headers.get("cookie") ?? ""); return request.headers.has("cookie") ? known : { access: "reduced" }; },
      previewImage: () => "https://ada.example/card.png",
    });
    const mine = tags(await (await get("", { accept: BROWSER, cookie: "session=1" })).text());
    const theirs = tags(await (await get("", { accept: BROWSER })).text());
    assert.deepEqual(mine, theirs);
    assert.deepEqual(asked, ["session=1", "", ""]);
    assert.deepEqual(mine, { "og:title": "Which bus?", "og:description": "Both arrive before noon.", "og:type": "website", "og:url": link, "og:image": "https://ada.example/card.png", "terminal:version": "1" });
    const html = await (await get("", { accept: BROWSER })).text();
    assert.ok(html.indexOf("og:title") < html.indexOf("<style"), "chat apps read only the beginning of a page");
    assert.ok(html.includes(`<link rel="alternate" type="application/vnd.glove.terminal+json" href="${link}">`));
  });

  it("leaves live values out", async () => {
    const { get } = await site(yaml`
      title: Pay Amina?
      prompt: "It is due tomorrow. Paid so far: {{paid}}."
      state: {paid: 1200}
      background: {type: plain}
      layers: [{id: pay, kind: sheet, title: Invoice, buttons: [{id: ok, label: OK}]}]
    `);
    const { "og:title": title, "og:description": description } = tags(await (await get("", { accept: BROWSER })).text());
    assert.equal(title, "Pay Amina?");
    assert.doesNotMatch(description!, /1200|1,200|\{\{/);
    assert.match(description!, /It is due tomorrow\./);
  });

  it("holds only the title when signing in comes first, and isn't there for a terminal strangers may not know of", async () => {
    const door = await site(BUSES, { access: ({ request }) => request.headers.has("cookie") ? { access: "full" } : { access: "sign_in" } });
    assert.deepEqual(tags(await (await door.get("", { accept: BROWSER, cookie: "a=b" })).text()), { "og:title": "Which bus?", "og:type": "website", "og:url": door.link, "terminal:version": "1" });
    const secret = await site(BUSES, { access: ({ request }) => request.headers.has("cookie") ? { access: "full" } : { access: "none" } });
    const html = await (await secret.get("", { accept: BROWSER, cookie: "a=b" })).text();
    assert.deepEqual(tags(html), {});
    assert.match(html, /Which bus\?/);
  });

  it("never costs anybody the page", async () => {
    const { get, failures } = await site(BUSES, { access: ({ request }) => { if (!request.headers.has("cookie")) throw new Error("no session"); return { access: "full" }; } });
    const page = await get("", { accept: BROWSER, cookie: "a=b" });
    assert.equal(page.status, 200);
    assert.deepEqual(tags(await page.text()), {});
    assert.deepEqual(failures, ["no session"]);
  });
});

describe("What people do", () => {
  it("is answered once, and a request that comes again gets the same reply", async () => {
    const { post, terminal, terminals, woken } = await site();
    const request = acts(terminal, tap("early", "pick"));
    const first = await post("/acts", request);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("content-type"), "application/json");
    const answered = await reply(first);
    assert.equal(answered.outcome, "answered");
    assert.equal(answered.terminal.status, "resolved");
    const again = await reply(await post("/acts", request));
    assert.deepEqual([again.outcome, again.terminal.answers], [answered.outcome, answered.terminal.answers]);
    const late = await reply(await post("/acts", acts(terminal, tap("late", "pick"))));
    assert.equal(late.outcome, "unchanged");
    assert.equal(late.terminal.answers[0]!.tab, "early");
    await terminals.idle();
    assert.equal(woken.length, 1);
  });

  it("comes with 401 when it needs signing in, and isn't carried out", async () => {
    const { post, terminal, get } = await site(BUSES, withAccess({ access: "full", signInUrl: "https://ada.example/sign-in", signInFor: ["early/pick"] }));
    const response = await post("/acts", acts(terminal, tap("early", "pick")));
    assert.equal(response.status, 401);
    const asked = await reply(response);
    assert.deepEqual([asked.outcome, asked.sign_in_url], ["sign_in", "https://ada.example/sign-in"]);
    assert.equal((await object(await get())).status, "open");
  });

  it("is refused from another site's page", async () => {
    const { post, terminal, get, handle, link } = await site(BUSES, { origins: ["https://app.example.com/anything"] });
    for (const headers of [{ origin: "https://evil.example" }, { origin: "null" }, { origin: "http://ada.example" }, { origin: "https://ada.example.evil.example" }]) {
      const response = await post("/acts", acts(terminal, tap("early", "pick")), headers);
      assert.equal(response.status, 403, headers.origin);
      assert.equal(response.headers.get("access-control-allow-origin"), null);
    }
    const bare = (headers: Record<string, string>) => handle(new Request(`${link}/acts`, { method: "POST", body: JSON.stringify(acts(terminal, tap("early", "nothing"))), headers: { "content-type": "application/json", ...headers } }));
    assert.equal((await bare({ "sec-fetch-site": "cross-site" })).status, 403);
    assert.equal((await bare({ "sec-fetch-site": "same-site" })).status, 403);
    assert.equal((await bare({ "sec-fetch-site": "same-origin" })).status, 200);
    assert.equal((await bare({})).status, 200, "an app on a phone sends neither");
    assert.equal((await object(await get())).status, "open");

    const known = await post("/acts", acts(terminal, tap("early", "pick")), { origin: "https://app.example.com" });
    assert.equal((await reply(known)).outcome, "answered");
    assert.equal(known.headers.get("access-control-allow-origin"), "https://app.example.com");
    assert.equal(known.headers.get("access-control-allow-credentials"), "true");
    const before = await handle(new Request(`${link}/acts`, { method: "OPTIONS", headers: { origin: "https://app.example.com", "access-control-request-method": "POST" } }));
    assert.equal(before.status, 204);
    assert.match(before.headers.get("access-control-allow-headers")!, /content-type/);
    assert.equal((await handle(new Request(`${link}/acts`, { method: "OPTIONS", headers: { origin: "https://evil.example" } }))).headers.get("access-control-allow-origin"), null);
  });

  it("has to be a request, and of a size", async () => {
    const { post, terminal } = await site();
    const request = JSON.stringify(acts(terminal, tap("early", "pick")));
    assert.equal((await post("/acts", request, { "content-type": "text/plain" })).status, 415);
    assert.equal((await post("/acts", request, { "content-type": "application/jsonp" })).status, 415);
    for (const body of ["", "{", "[]", "{}", '{"key":"a","revision":1,"acts":[{"act":"fly"}]}', '{"revision":1,"acts":[{"act":"back"}]}']) assert.equal((await post("/acts", body)).status, 400, body);
    assert.equal((await post("/acts", " ".repeat(1024 * 1024 + 1))).status, 413);
    assert.equal((await post("/acts", request, { "content-type": "application/json; charset=utf-8" })).status, 200);
  });

  it("slows down a link that is used too often, and no other", async () => {
    const { get, terminals, handle, post, terminal } = await site(BUSES, { perMinute: { looks: 3, acts: 1 } });
    for (let look = 0; look < 3; look++) assert.equal((await get()).status, 200);
    const tooMany = await get();
    assert.equal(tooMany.status, 429);
    const wait = Number(tooMany.headers.get("retry-after"));
    assert.ok(wait > 0 && wait <= 60, String(wait));
    const other = await opened(terminals, BUSES);
    assert.equal((await handle(new Request(`https://ada.example/t/${other.token}`))).status, 200);
    assert.equal((await post("/acts", acts(terminal, tap("early", "pick")))).status, 200);
    assert.equal((await post("/acts", acts(terminal, tap("early", "pick")))).status, 429);
  });

  it("fails without telling anybody how", async () => {
    const { get, failures } = await site(BUSES, { access: () => { throw new Error("password of the database: hunter2"); } });
    const response = await get();
    assert.equal(response.status, 500);
    assert.doesNotMatch(await response.text(), /hunter2/);
    assert.deepEqual(failures, ["password of the database: hunter2"]);
  });
});

describe("The stream", () => {
  /** What arrives, one event at a time. */
  function events(response: Response) {
    const reader = response.body!.getReader();
    const text = new TextDecoder();
    let rest = "";
    const next = async (): Promise<{ id: number; terminal: TerminalObject } | "end"> => {
      for (;;) {
        const at = rest.indexOf("\n\n");
        if (at >= 0) {
          const block = rest.slice(0, at);
          rest = rest.slice(at + 2);
          const found = /^event: terminal\nid: (\d+)\ndata: (.*)$/s.exec(block);
          if (found) return { id: Number(found[1]), terminal: JSON.parse(found[2]!) as TerminalObject };
          continue;
        }
        const { done, value } = await reader.read();
        if (done) return "end";
        rest += text.decode(value, { stream: true });
      }
    };
    return { next, stop: () => reader.cancel() };
  }
  const soon = async <T>(promise: Promise<T>): Promise<T | "nothing"> => Promise.race([promise, new Promise<"nothing">((resolve) => { setTimeout(resolve, 150, "nothing"); })]);

  it("sends the whole terminal at the start and with each change, and ends with it", async () => {
    const { get, terminal, terminals } = await site();
    const response = await get("/stream", { accept: "text/event-stream" });
    assert.match(response.headers.get("content-type")!, /^text\/event-stream/);
    const stream = events(response);
    const first = await stream.next();
    assert.ok(first !== "end");
    assert.deepEqual([first.id, first.terminal.document.title], [terminal.revision, "Which bus?"]);
    await terminals.update(terminal.id, { text: "prompt: One is full now." });
    const second = await stream.next();
    assert.ok(second !== "end");
    assert.equal(second.terminal.document.prompt, "One is full now.");
    assert.ok(second.id > first.id);
    await terminals.act(terminal.id, acts({ revision: second.id }, tap("late", "pick")), { access: "full" });
    const third = await stream.next();
    assert.ok(third !== "end");
    assert.equal(third.terminal.status, "resolved");
    assert.equal(await stream.next(), "end");
  });

  it("goes on from what the client has, and says when there is nothing more", async () => {
    const { get, terminal, terminals } = await site();
    const later = events(await get("/stream", { "last-event-id": String(terminal.revision) }));
    const next = later.next();
    assert.equal(await soon(next), "nothing");
    await terminals.close(terminal.id);
    const closed = await next;
    assert.ok(closed !== "end");
    assert.equal(closed.terminal.status, "cancelled");
    assert.equal(await later.next(), "end");
    assert.equal((await get("/stream", { "last-event-id": String(closed.id) })).status, 204);
    const again = events(await get("/stream", { "last-event-id": String(terminal.revision) }));
    assert.notEqual(await again.next(), "end");
    assert.equal(await again.next(), "end");
  });

  it("stays silent about changes nobody can see, and stops when the link is taken back", async () => {
    const { get, terminal, terminals } = await site(FORM, { config: { files: files().files } });
    const stream = events(await get("/stream"));
    await stream.next();
    const next = stream.next();
    await terminals.keepFile(terminal.id, { type: "image/png", bytes: new Uint8Array([1]) }, { access: "full" });
    assert.ok((await terminals.get(terminal.id))!.revision > terminal.revision);
    assert.equal(await soon(next), "nothing");
    await terminals.withdraw(terminal.id);
    assert.equal(await next, "end");
    assert.equal((await get("/stream")).status, 404);
  });

  it("isn't started for somebody who only asks whether it is there", async () => {
    const { handle, link } = await site();
    const response = await handle(new Request(`${link}/stream`, { method: "HEAD" }));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type")!, /^text\/event-stream/);
    assert.equal(response.body, null);
  });

  it("lets go when the client leaves", async () => {
    const watching = new Set<unknown>();
    const { terminals } = service();
    const terminal = await opened(terminals, BUSES);
    const watched = { ...terminals, find: terminals.find.bind(terminals), read: terminals.read.bind(terminals), act: terminals.act.bind(terminals), keepFile: terminals.keepFile.bind(terminals), readFile: terminals.readFile.bind(terminals),
      watch: (one: StoredTerminal, listener: (now: StoredTerminal) => void) => { watching.add(listener); const stop = terminals.watch(one, listener); return () => { watching.delete(listener); stop(); }; } };
    const handle = createTerminalHandler({ terminals: watched, access: () => ({ access: "full" }) });
    const url = `https://ada.example/t/${terminal.token}/stream`;
    const stream = events(await handle(new Request(url)));
    await stream.next();
    assert.equal(watching.size, 1);
    await stream.stop();
    assert.equal(watching.size, 0);
    const gone = new AbortController();
    const second = events(await handle(new Request(url, { signal: gone.signal })));
    await second.next();
    gone.abort();
    assert.equal(await second.next(), "end");
    assert.equal(watching.size, 0);
  });
});

describe("Files", () => {
  const form = (file: File) => { const body = new FormData(); body.append("file", file); return body; };

  it("are taken as a form or as they are, and only the agent gets them", async () => {
    const { kept, files: store } = files();
    const { handle, link, get, post, terminal, terminals } = await site(FORM, { config: { files: store } });
    const send = (body: BodyInit, headers: Record<string, string> = {}) => handle(new Request(`${link}/files`, { method: "POST", body, headers: { origin: "https://ada.example", ...headers } }));
    const sent = await send(form(new File([new Uint8Array([1, 2, 3])], "C:\\papers\\my scan é.png", { type: "image/png" })));
    assert.equal(sent.status, 200);
    assert.deepEqual(await sent.json(), { file: "file_1" });
    assert.deepEqual([kept[0]!.name, kept[0]!.type, [...kept[0]!.bytes]], ["my scan é.png", "image/png", [1, 2, 3]]);
    assert.deepEqual(await (await send(new Uint8Array([9]), { "content-type": "application/pdf", "content-disposition": "attachment; filename*=UTF-8''second%20scan.pdf" })).json(), { file: "file_2" });
    assert.equal(kept[1]!.name, "second scan.pdf");

    assert.equal((await get("/files/file_1", {})).status, 404, "what somebody gave can't be opened with the link");
    assert.equal((await reply(await post("/acts", acts(terminal, tap("papers", "send", { inputs: { scan: "file_1" } }))))).outcome, "answered");
    assert.deepEqual((await terminals.get(terminal.id))!.answers[0]!.inputs.scan, ["file_1"]);
    assert.equal((await get("/files/file_1", {})).status, 404);
  });

  it("that the terminal shows come as they are", async () => {
    const { files: store, kept } = files();
    const { get } = await site(yaml`
      title: Your ticket
      tabs: [{id: a, label: A, images: [{file: file_1}], buttons: [{id: ok, label: OK}]}]
    `, { config: { files: store } });
    kept.push({ name: "my scan é.png", type: "image/png", bytes: new Uint8Array([1, 2, 3]) });
    const { document } = await object(await get());
    const { url } = document.tabs![0]!.images![0]!;
    const picture = await get(new URL(url!).pathname.replace(/^\/t\/[^/]+/, ""), {});
    assert.equal(picture.headers.get("content-type"), "image/png");
    assert.match(picture.headers.get("content-disposition")!, /^inline; filename\*=UTF-8''my%20scan%20%C3%A9\.png$/);
    assert.match(picture.headers.get("content-security-policy")!, /sandbox/);
    assert.deepEqual([...new Uint8Array(await picture.arrayBuffer())], [1, 2, 3]);
  });

  it("that could run something are only downloaded", async () => {
    const { files: store, kept } = files();
    const { get } = await site(yaml`
title: Look at this
tabs: [{id: a, label: A, files: [{file: file_1, name: page.html}, {file: file_2, name: drawing.svg}], buttons: [{id: ok, label: OK}]}]
`, { config: { files: store } });
    kept.push({ name: "page.html", type: "text/html", bytes: new TextEncoder().encode("<script>alert(1)</script>") }, { name: 'a"b\r\nx: y.svg', type: "image/svg+xml", bytes: new Uint8Array([1]) });
    for (const id of ["file_1", "file_2"]) {
      const response = await get(`/files/${id}`, {});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "application/octet-stream");
      assert.match(response.headers.get("content-disposition")!, /^attachment/);
      assert.equal(response.headers.get("x"), null);
    }
  });

  it("are refused when the terminal doesn't ask for them", async () => {
    const { files: store, kept } = files();
    const { handle, link, get, terminals } = await site(FORM, { config: { files: store }, maxFileBytes: 1000 });
    const send = (body: BodyInit, to = link) => handle(new Request(`${to}/files`, { method: "POST", body, headers: { origin: "https://ada.example" } }));
    assert.equal((await send(form(new File(["x"], "run.exe", { type: "application/x-msdownload" })))).status, 400);
    assert.equal((await send(form(new File(["x".repeat(2000)], "big.png", { type: "image/png" })))).status, 413);
    assert.equal((await send(new FormData())).status, 400);
    const other = await opened(terminals, BUSES);
    assert.equal((await send(form(new File(["x"], "a.png", { type: "image/png" })), `https://ada.example/t/${other.token}`)).status, 400);
    assert.equal(kept.length, 0);
    assert.equal((await get("/files/file_7", {})).status, 404);
  });
});
