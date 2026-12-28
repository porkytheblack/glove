import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { contentHtml, createTerminalClient, readTerminal, type TabView, type TerminalClient, type TerminalClientOptions, type TerminalView, type TextInputView } from "../src/client/index";
import { drawDraft } from "../src/draft";
import type { StoredFile, TerminalsConfig } from "../src/host";
import { createTerminalHandler, type TerminalAccessDecision, type TerminalHandlerOptions } from "../src/http";
import { OBJECT_TYPE, type StoredTerminal, type TerminalObject } from "../src/terminal";
import { BUSES, LISBON, yaml } from "./helpers";
import { opened, press, service, tap } from "./service";

const ORDER = yaml`
  title: Your order
  tabs:
    - id: order
      label: Your order
      facts: [{name: Shop, value: "https://shop.example/tea", kind: link}]
      inputs:
        - {id: name, kind: text, label: Name, required: true}
        - {id: count, kind: number, label: How many, initial: 2}
        - {id: size, kind: choice, label: Size, options: [{id: s, label: Small}, {id: l, label: Large}], initial: s}
        - {id: extras, kind: choice, label: Extras, multiple: true, options: [{id: milk, label: Milk}, {id: honey, label: Honey}]}
        - {id: slip, kind: file, label: A slip}
        - {id: where, kind: location, label: Where}
      buttons:
        - {id: buy, label: Buy, style: primary}
        - {id: drop, label: Drop it, style: danger, confirm: Really drop it?, skip_inputs: true}
`;

interface Site {
  readonly fetch: typeof fetch;
  readonly link: string;
  readonly terminal: StoredTerminal;
  readonly terminals: ReturnType<typeof service>["terminals"];
  readonly asked: Array<{ readonly method: string; readonly path: string; readonly body?: unknown }>;
}

async function site(text: string, options: Partial<TerminalHandlerOptions> & { config?: Partial<TerminalsConfig> } = {}): Promise<Site> {
  const { config, ...rest } = options;
  const kept: StoredFile[] = [];
  const { terminals } = service({ files: { keep: async (file) => `file_${kept.push(file)}`, read: async () => null }, ...config });
  const terminal = await opened(terminals, text);
  const handle = createTerminalHandler({ terminals, access: () => ({ access: "full", by: { id: "jo", name: "Jo", outside: false } }), ...rest });
  const asked: Site["asked"][number][] = [];
  return {
    terminals, terminal, asked, link: `https://ada.example/t/${terminal.token}`,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      asked.push({ method: request.method, path: new URL(request.url).pathname.split("/").slice(3).join("/"), ...(typeof init?.body === "string" ? { body: JSON.parse(init.body) } : {}) });
      return handle(request);
    },
  };
}

const withAccess = (decision: TerminalAccessDecision) => ({ access: () => decision });

/** Wait until the view is as it should be. */
async function until(client: TerminalClient, holds: (view: TerminalView) => boolean): Promise<TerminalView> {
  for (let tries = 0; tries < 400; tries++) {
    const view = client.getSnapshot();
    if (holds(view)) return view;
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  }
  assert.fail(`It never came to that: ${JSON.stringify(client.getSnapshot())}`);
}

/** A client somebody listens to until the test ends. */
async function shown(t: TestContext, options: TerminalClientOptions): Promise<TerminalClient> {
  const client = createTerminalClient(options);
  t.after(client.subscribe(() => undefined));
  await until(client, ({ state }) => state !== "loading" && state !== "draft");
  return client;
}

const tab = (client: TerminalClient, id?: string): TabView => client.getSnapshot().tabs.find((one) => id === undefined || one.id === id)!;
const button = (client: TerminalClient, id: string, of?: string) => tab(client, of).buttons.find((one) => one.id === id)!;
function input<K extends "choice" | "file" | "location" | "text">(client: TerminalClient, id: string, kind: K) {
  const found = tab(client).inputs.find((one) => one.id === id)!;
  assert.ok(kind === "text" ? "value" in found : found.kind === kind);
  return found as K extends "text" ? TextInputView : Extract<typeof found, { kind: K }>;
}

describe("Reading a terminal from its link", () => {
  it("gets the data, and a full screen as a card", async () => {
    const buses = await site(BUSES);
    assert.equal((await readTerminal(buses.link, buses))?.document.tabs?.length, 2);
    const lisbon = await site(LISBON);
    const card = await readTerminal(lisbon.link, lisbon);
    assert.ok(card?.document.tabs);
    assert.equal(card.document.layers, undefined);
  });

  it("finds it through the head of a page, as a link preview does", async () => {
    const { link, fetch } = await site(BUSES);
    const page = await (await fetch(link, { headers: { accept: "text/html" } })).text();
    const elsewhere: typeof globalThis.fetch = async (address, init) => address === "https://short.example/b"
      ? new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }) : fetch(address, init);
    assert.equal((await readTerminal("https://short.example/b", { fetch: elsewhere }))?.document.title, "Which bus?");
  });

  it("says that any other link has none, and doesn't guess when the host is down", async () => {
    const answers = (body: string, type: string, status = 200) => ({ fetch: async () => new Response(body, { status, headers: { "content-type": type } }) });
    assert.equal(await readTerminal("https://news.example", answers("<head><title>News</title></head>", "text/html")), undefined);
    assert.equal(await readTerminal("https://news.example", answers("{\"title\":\"x\"}", "application/json")), undefined);
    assert.equal(await readTerminal("https://news.example", answers("null", "application/json")), undefined);
    assert.equal(await readTerminal("https://news.example", answers("", "text/plain", 404)), undefined);
    await assert.rejects(readTerminal("https://news.example", answers("", "text/plain", 503)), /503/);
  });

  it("doesn't let a terminal send the app anywhere but back to its own host", async () => {
    const { link, fetch } = await site(ORDER);
    const object = await (await fetch(link, { headers: { accept: OBJECT_TYPE } })).json() as TerminalObject;
    const links = { acts: "https://app.example/account/delete", stream: `${link}/stream`, files: "/t/x/files" };
    const read = await readTerminal(link, { fetch: async () => new Response(JSON.stringify({ ...object, links })) });
    assert.deepEqual(read?.links, { stream: links.stream, files: links.files });
  });
});

describe("What there is to draw", () => {
  it("is loading at first, and the same object until something changes", async (t) => {
    const { link: url, fetch } = await site(BUSES);
    const client = createTerminalClient({ url, fetch });
    assert.equal(client.getSnapshot().state, "loading");
    assert.equal(client.getSnapshot(), client.getSnapshot());
    t.after(client.subscribe(() => undefined));
    const view = await until(client, ({ state }) => state === "open");
    assert.equal(client.getSnapshot(), view);
    assert.deepEqual([view.title, view.layout, view.tabs.length, view.shown.map(({ id }) => id)], ["Which bus?", "tabs", 2, ["early"]]);
    assert.match(view.until!, /^Open until /);
    tab(client, "late").choose();
    assert.deepEqual(client.getSnapshot().shown.map(({ id }) => id), ["late"]);
    assert.notEqual(client.getSnapshot(), view);
  });

  it("starts from a terminal that was read before, without asking again", async () => {
    const { link: url, fetch, asked } = await site(BUSES);
    const terminal = (await readTerminal(url, { fetch }))!;
    asked.length = 0;
    assert.equal(createTerminalClient({ url, terminal, fetch }).getSnapshot().state, "open");
    assert.deepEqual(asked, []);
  });

  it("draws a draft in which nothing can be done, and then the terminal in its place", async (t) => {
    const { link: url, fetch, asked } = await site(BUSES);
    const draft = drawDraft(BUSES, "yaml")!;
    const client = createTerminalClient({ url, draft, fetch });
    assert.equal(client.getSnapshot().state, "draft");
    assert.equal(button(client, "pick").disabled, true);
    button(client, "pick").press();
    input(client, "seats", "text").set("4");
    assert.equal(input(client, "seats", "text").value, "1");
    assert.deepEqual(asked, []);
    t.after(client.subscribe(() => undefined));
    await until(client, ({ state }) => state === "open");
    assert.equal(button(client, "pick").disabled, false);
  });

  it("asks to sign in, and shows nothing where there is nothing", async (t) => {
    const closed = await site(BUSES, withAccess({ access: "sign_in", signInUrl: "https://ada.example/login" }));
    const { state, notice, tabs } = (await shown(t, { url: closed.link, fetch: closed.fetch })).getSnapshot();
    assert.deepEqual([state, tabs, notice?.link], ["sign_in", [], { href: "https://ada.example/login", label: "Sign in" }]);
    const gone = await shown(t, { url: "https://ada.example/t/nothing", fetch: closed.fetch });
    assert.equal(gone.getSnapshot().state, "missing");
  });

  it("offers to try again when the host doesn't answer", async (t) => {
    const { link: url, fetch } = await site(BUSES);
    let down = true;
    const client = await shown(t, { url, fetch: async (...asked) => { if (down) throw new TypeError("offline"); return fetch(...asked); } });
    assert.equal(client.getSnapshot().state, "failed");
    down = false;
    client.getSnapshot().notice!.retry!.press();
    await until(client, ({ state }) => state === "open");
  });

  it("gives the link for what it doesn't know how to draw", async (t) => {
    const { link: url, fetch } = await site(ORDER);
    const terminal = (await readTerminal(url, { fetch }))!;
    const newer = structuredClone(terminal) as { document: { tabs: Array<{ inputs: Array<{ kind: string }> }> } };
    newer.document.tabs[0]!.inputs[0]!.kind = "signature";
    for (const object of [{ ...terminal, version: 2 }, newer]) {
      const client = createTerminalClient({ url, terminal: object as unknown as TerminalObject, fetch, follow: false });
      t.after(client.subscribe(() => undefined));
      assert.deepEqual([client.getSnapshot().state, client.getSnapshot().tabs, client.getSnapshot().notice?.link?.href], ["elsewhere", [], url]);
    }
  });

  it("never gives an address that could run something", async () => {
    const { link: url, fetch } = await site(ORDER);
    const terminal = (await readTerminal(url, { fetch }))!;
    const [first] = terminal.document.tabs!;
    const bad = "javascript:alert(1)";
    const document = { ...terminal.document, tabs: [{ ...first!, images: [{ url: bad }], files: [{ file: "a", url: bad }], facts: [{ value: bad, kind: "link" as const }], source: { url: bad, name: "Bank" }, list: { items: [{ id: 1, image: bad }] } }] };
    const signIn = createTerminalClient({ url, fetch, terminal: { ...terminal, access: "sign_in", sign_in_url: bad } }).getSnapshot();
    const view = createTerminalClient({ url, fetch, terminal: { ...terminal, document } }).getSnapshot();
    assert.equal(signIn.notice?.link, undefined);
    assert.deepEqual([view.tabs[0]!.images, view.tabs[0]!.files, view.tabs[0]!.facts[0]!.href, view.tabs[0]!.source!.href, view.tabs[0]!.groups[0]!.items[0]!.image], [[], [], undefined, undefined, undefined]);
    assert.doesNotMatch(contentHtml("<img onerror=x> [a](javascript:alert(1))"), /<img|<a /);
  });
});

describe("What a person does", () => {
  it("sends what was put in, and shows the answer", async (t) => {
    const { link: url, fetch, asked } = await site(ORDER);
    const client = await shown(t, { url, fetch });
    input(client, "name", "text").set("Jo");
    input(client, "count", "text").set("3");
    input(client, "size", "choice").options[1]!.choose();
    input(client, "extras", "choice").options[0]!.choose();
    input(client, "extras", "choice").options[1]!.choose();
    input(client, "extras", "choice").options[0]!.choose();
    input(client, "where", "location").set({ lat: -1.29207, lng: 36.82195, accuracy_m: 8 });
    button(client, "buy").press();
    assert.equal(client.getSnapshot().busy, true);
    assert.equal(button(client, "buy").busy, true);
    button(client, "buy").press();
    const { tabs: [order], state } = await until(client, ({ busy }) => !busy);
    assert.equal(state, "resolved");
    assert.deepEqual([order!.answer!.label, order!.inputs, order!.buttons], ["Buy", [], []]);
    assert.match(order!.answer!.by, /^Jo, /);
    assert.deepEqual(order!.answer!.given.slice(0, 4).map(({ value }) => value), ["Jo", "3", "Large", "Honey"]);
    const sent = asked.filter(({ method }) => method === "POST");
    assert.equal(sent.length, 1);
    assert.deepEqual((sent[0]!.body as { acts: [{ inputs: unknown }] }).acts[0].inputs, {
      name: "Jo", count: 3, size: "l", extras: ["honey"], slip: null, where: { lat: -1.29, lng: 36.82, accuracy_m: 1000 },
    });
  });

  it("shows what is wrong beside its input until it is put right", async (t) => {
    const { link: url, fetch } = await site(ORDER);
    const client = await shown(t, { url, fetch });
    input(client, "count", "text").set("many");
    button(client, "buy").press();
    await until(client, ({ busy }) => !busy);
    assert.ok(input(client, "name", "text").problem);
    assert.equal(input(client, "count", "text").problem, "This takes a number.");
    assert.equal(input(client, "count", "text").value, "many");
    assert.equal(tab(client).notice!.wrong, true);
    input(client, "count", "text").set("4");
    assert.equal(input(client, "count", "text").problem, undefined);
    assert.ok(input(client, "name", "text").problem);
    assert.ok(tab(client).notice);
    input(client, "name", "text").set("Jo");
    assert.equal(tab(client).notice, undefined);
  });

  it("takes two taps for a button that asks, and not one finger's", async (t) => {
    const { link: url, fetch, asked } = await site(ORDER);
    const client = await shown(t, { url, fetch });
    button(client, "drop").press();
    button(client, "drop").asking!.no();
    assert.equal(button(client, "drop").asking, undefined);
    button(client, "drop").press();
    assert.equal(button(client, "drop").asking!.question, "Really drop it?");
    button(client, "drop").asking!.yes();
    assert.equal(asked.some(({ method }) => method === "POST"), false);
    await new Promise((resolve) => { setTimeout(resolve, 360); });
    button(client, "drop").asking!.yes();
    assert.equal((await until(client, ({ busy }) => !busy)).tabs[0]!.answer!.label, "Drop it");
  });

  it("sends files to the host and their ids with the answer", async (t) => {
    const { link: url, fetch, asked } = await site(ORDER);
    const client = await shown(t, { url, fetch });
    input(client, "name", "text").set("Jo");
    input(client, "slip", "file").add!([new File(["one"], "one.txt", { type: "text/plain" }), new File(["two"], "two.txt", { type: "text/plain" })]);
    await until(client, () => input(client, "slip", "file").files[0]?.name === "two.txt");
    assert.equal(input(client, "slip", "file").files.length, 1);
    button(client, "buy").press();
    await until(client, ({ busy }) => !busy);
    assert.deepEqual((asked.find(({ path }) => path === "acts")!.body as { acts: [{ inputs: { slip: unknown } }] }).acts[0].inputs.slip, ["file_2"]);
  });

  it("keeps trying one request when the connection drops, and it counts once", async (t) => {
    const { link: url, fetch, asked } = await site(BUSES);
    let drops = 1;
    const client = await shown(t, { url, fetch: async (address, init) => {
      const response = await fetch(address, init);
      if (init?.method === "POST" && drops-- > 0) throw new TypeError("cut off");
      return response;
    } });
    button(client, "pick").press();
    const { tabs } = await until(client, ({ busy }) => !busy);
    assert.equal(tabs[0]!.answer!.label, "Pick this one");
    const keys = asked.filter(({ method }) => method === "POST").map(({ body }) => (body as { key: string }).key);
    assert.deepEqual([keys.length, new Set(keys).size], [2, 1]);
  });

  it("taps the items of a list, and shows only the look of it to somebody who may not answer", async (t) => {
    const open = await site(LISBON);
    const client = await shown(t, { url: open.link, fetch: open.fetch });
    const items = client.getSnapshot().tabs.flatMap(({ groups }) => groups.flatMap((group) => group.items));
    assert.deepEqual(items.map(({ title }) => title), ["Alfama loft", "Baixa studio"]);
    items[1]!.press!();
    await until(client, ({ tabs, busy }) => !busy && tabs.some(({ groups }) => groups.some((group) => group.items[1]?.selected)));

    const reduced = await site(ORDER, withAccess({ access: "reduced" }));
    const view = (await shown(t, { url: reduced.link, fetch: reduced.fetch })).getSnapshot();
    assert.deepEqual([view.state, view.tabs[0]!.inputs, view.tabs[0]!.buttons], ["open", [], []]);
  });
});

describe("Keeping up", () => {
  it("shows what others do while somebody listens, and keeps what was put in", async (t) => {
    const { link: url, fetch, terminals, terminal } = await site(BUSES.replace("tabs:", "mode: multi\ntabs:"));
    const client = await shown(t, { url, fetch });
    input(client, "seats", "text").set("3");
    await press(terminals, terminal, tap("late", "pick"));
    await until(client, ({ tabs }) => tabs[1]!.answer !== undefined);
    assert.equal(input(client, "seats", "text").value, "3");
    await press(terminals, (await terminals.find(terminal.token))!.terminal, tap("early", "pick"));
    assert.equal((await until(client, ({ state }) => state !== "open")).state, "resolved");
  });

  it("says that it was too late by showing the answer", async (t) => {
    const { link: url, fetch, terminals, terminal } = await site(BUSES);
    const client = await shown(t, { url, fetch, follow: false });
    await press(terminals, terminal, tap("late", "pick"));
    assert.equal(client.getSnapshot().state, "open");
    button(client, "pick").press();
    const view = await until(client, ({ busy }) => !busy);
    assert.deepEqual([view.state, view.shown.map(({ id, notice }) => [id, notice])], ["resolved", [["late", undefined]]]);
  });

  it("stops when nobody listens any more", async () => {
    const { link: url, fetch, terminals, terminal, asked } = await site(BUSES);
    const client = createTerminalClient({ url, fetch });
    let told = 0;
    const stop = client.subscribe(() => { told++; });
    await until(client, ({ state }) => state === "open");
    await until(client, () => asked.some(({ path }) => path === "stream"));
    stop();
    const before = told;
    await press(terminals, terminal, tap("late", "pick"));
    await new Promise((resolve) => { setTimeout(resolve, 60); });
    assert.deepEqual([told, client.getSnapshot().state], [before, "open"]);
    await client.refresh();
    assert.equal(client.getSnapshot().state, "resolved");
  });
});
