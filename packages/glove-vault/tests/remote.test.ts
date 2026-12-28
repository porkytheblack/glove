// The owner's part of a vault over HTTP: the handler on a server, and the same
// methods again for whoever is somewhere else.

import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { describe, it, type TestContext } from "node:test";
import { createVaultClient, createVaultHandler, type VaultHandlerOptions } from "../src/http.js";
import type { OwnerAccess, VaultEvent } from "../src/index.js";
import { createDeviceKey, newRecoveryCode, sealSave, unlockVault, type ItemLabels } from "../src/keyholder.js";
import { startSite, type Site } from "./support/site.js";
import { nextUid, OWNER, until, world, type World } from "./support/world.js";

const TOKEN = "made-up-token-9073";
const labels = (site: Site): ItemLabels => ({ kind: "secret", title: "Maps", binds: { origins: [site.origin], tools: [] } });
const ask = (site: Site, item: string) => ({ url: site.origin, headers: { "x-key": { $vault: item } } });
const at = "http://app.test/api/vault";

interface Reply { readonly status: number; readonly headers: Headers; readonly said: { readonly result?: unknown; readonly error?: { readonly code: string; readonly message: string } } }

/** The handler with somebody signed in, and a client that talks to it without a network. */
function over(vault: OwnerAccess, more: Partial<VaultHandlerOptions> = {}) {
  const handle = createVaultHandler({ access: () => ({ vault, by: { id: "jo@app" } }), ...more });
  const send = async (method: string, init: RequestInit = {}): Promise<Reply> => {
    const response = await handle(new Request(`${at}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", ...init }));
    return { status: response.status, headers: response.headers, said: await response.json() as Reply["said"] };
  };
  return { handle, send, client: createVaultClient({ url: `${at}/`, fetch: (url, init) => handle(new Request(url, init)) }) };
}

describe("the owner's methods over HTTP", () => {
  it("do what they do where the vault is", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, { ways: ["phone", "service"], executor: { http: { privateOrigins: [site.origin] } } });
    const { client } = over(jo.vault);
    assert.equal(await client.executorKey(), jo.executor.publicKey);
    assert.deepEqual(await client.keyService(), await jo.vault.keyService());
    assert.deepEqual(await client.keyholders(), await jo.vault.keyholders());

    // Saving: with the key service, and with a device that holds the vault open.
    const typed = await client.completeSave(await sealSave({ labels: labels(site), values: { value: TOKEN } }, (await client.keyService())!, { testing: true }));
    const sealed = await jo.open.sealItem({ labels: { ...labels(site), title: "Post" }, values: { value: TOKEN } });
    assert.equal(await client.putItem(sealed), undefined);
    assert.deepEqual(await client.items(), await jo.vault.items());
    assert.deepEqual(await client.item(typed.id), typed);
    const wanted = await jo.vault.requestSave({ agent: "agt_kara", kind: "secret", title: "Shop", origins: ["https://shop.example"], context: "c-1" });
    assert.deepEqual((await client.saves()).map(({ id }) => id), [wanted.id]);
    await client.declineSave(wanted.id);
    assert.deepEqual(await client.saves(), []);

    // Answering: in the application, where the server says who it was, and on the device.
    const uid = nextUid();
    const first = jo.call("glove_http_request", ask(site, typed.id), { uid, task: "t-1", ownerStarted: true });
    const { release } = await jo.heard("release.ask", (event) => event.release.call === uid);
    assert.deepEqual((await client.releases({ open: true })).map(({ id }) => id), [release.id]);
    assert.deepEqual(await client.releases({ agent: "nobody" }), []);
    assert.deepEqual(await client.release(release.id), release);
    assert.equal((await client.decide(release.id, { allow: "task" }, { id: "somebody else", via: "face" })).id, release.id);
    assert.ok((await first).ok);
    const [grant] = await client.grants();
    assert.equal(grant!.task, "t-1");

    const next = nextUid();
    const second = jo.call("glove_http_request", ask(site, sealed.id), { uid: next, ownerStarted: true });
    const other = await jo.heard("release.ask", (event) => event.release.call === next);
    const allowed = await jo.open.allow(other.release, sealed, { via: "tap", remember: "always" });
    await client.answer(allowed.answer);
    await client.putGrant(allowed.grant!);
    assert.ok((await second).ok);
    assert.equal((await client.grants()).length, 2);
    await client.deleteGrant(allowed.grant!.id);
    assert.deepEqual(await client.grants(), [grant]);

    const log = await client.log({ limit: 100 });
    assert.deepEqual(log, await jo.vault.log({ limit: 100 }));
    assert.deepEqual(log.filter(({ what }) => what === "release.allowed").map(({ who, how }) => [who, how]), [[jo.phone.id, "tap"], ["jo@app", "face"]]);
    assert.deepEqual(await client.log({ before: log[2]!.id, limit: 1 }), [log[3]]);

    await client.deleteItem(sealed.id);
    assert.deepEqual((await client.items()).map(({ id }) => id), [typed.id]);

    // A second device, and the first one gone.
    const tablet = await createDeviceKey("Tablet");
    const { open: _open, sign: _sign, ...card } = tablet;
    await client.addKeyholder(await jo.open.addKeyholder({ device: card }));
    const keyholders = await client.keyholders();
    const onTablet = await unlockVault(OWNER, keyholders.find(({ id }) => id === tablet.id)!, { device: tablet }, { executors: [await client.executorKey()], trusted: { [jo.phone.id]: jo.phone.signing_key }, testing: true });
    const { removal } = await onTablet.removeKeyholder({ remove: [jo.phone.id], add: [{ recovery: await newRecoveryCode() }], keyholders, items: await client.items() });
    await client.removeKeyholder(removal);
    assert.ok(!(await client.keyholders()).some(({ id }) => id === jo.phone.id));
    assert.ok(!JSON.stringify([await client.items(), await client.log({ limit: 1000 })]).includes(TOKEN));
  });

  it("fail with the same codes", async (t) => {
    const jo = await world(t);
    const { client, send } = over(jo.vault);
    await assert.rejects(client.item("vlt_nothing"), { name: "VaultError", code: "no_such_item", message: "There is no such item." });
    await assert.rejects(client.decide("rel_nothing", { decline: true }, { id: "jo", via: "tap" }), { code: "no_such_release" });
    await assert.rejects(client.putGrant({} as never), { code: "bad_grant" });
    assert.equal((await send("item", { body: JSON.stringify({ id: "vlt_nothing" }) })).status, 404);
    assert.equal((await send("putGrant", { body: JSON.stringify({ grant: {} }) })).status, 400);
    const item = await jo.save({ kind: "secret", title: "Maps", binds: { origins: ["https://maps.example"], tools: [] } }, { value: TOKEN });
    assert.deepEqual((await send("putItem", { body: JSON.stringify({ item }) })), { ...await send("putItem", { body: JSON.stringify({ item }) }), status: 409 });
  });

  it("say who decided: the server's word, and the request's own only when that is believed", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await jo.save(labels(site), { value: TOKEN });
    const decide = async (more: Partial<VaultHandlerOptions>, by: unknown) => {
      const uid = nextUid();
      const waiting = jo.call("glove_http_request", ask(site, item.id), { uid });
      const { release } = await jo.heard("release.ask", (event) => event.release.call === uid);
      const reply = await over(jo.vault, more).send("decide", { body: JSON.stringify({ release: release.id, decision: { decline: true }, by }) });
      if (reply.status !== 200) await jo.vault.decide(release.id, { decline: true }, { id: "test", via: "tap" });
      await waiting;
      const [entry] = await jo.vault.log({ limit: 1 });
      return [reply.status, entry!.who, entry!.how];
    };
    assert.deepEqual(await decide({}, { id: "mallory", via: "tap" }), [200, "jo@app", "tap"]);
    assert.deepEqual(await decide({}, undefined), [200, "jo@app", "app"]);
    assert.deepEqual(await decide({ access: () => ({ vault: jo.vault, by: { id: "jo@app", via: "web" } }) }, { id: "mallory", via: "face" }), [200, "jo@app", "web"]);
    assert.deepEqual(await decide({ access: () => ({ vault: jo.vault, by: "as sent" }) }, { id: "jo", via: "voice" }), [200, "jo", "voice"]);
    assert.deepEqual(await decide({ access: () => ({ vault: jo.vault, by: "as sent" }) }, undefined), [400, "test", "tap"]);
  });
});

describe("the handler", () => {
  it("answers nobody it wasn't told to, and nothing from another site", async (t) => {
    const jo = await world(t);
    const { send, handle } = over(jo.vault, { origins: ["https://other.example/app"] });
    const nobody = over(jo.vault, { access: () => undefined });
    assert.deepEqual([(await nobody.send("items")).status, (await nobody.send("items")).said], [401, { error: { code: "no_access", message: "Sign in first." } }]);
    assert.equal((await nobody.handle(new Request(`${at}/events`))).status, 401);
    await assert.rejects(nobody.client.items(), { code: "no_access" });

    const from = (headers: Record<string, string>) => ({ headers: { "content-type": "application/json", ...headers } });
    for (const [headers, status] of [
      [{ origin: "http://app.test" }, 200],
      [{ origin: "https://evil.example" }, 403],
      [{ origin: "null" }, 403],
      // Behind a proxy the request has another address than the page.
      [{ origin: "https://app.example", "sec-fetch-site": "same-origin" }, 200],
      [{ origin: "https://app.example", "sec-fetch-site": "same-site" }, 403],
      [{ origin: "http://app.test", "sec-fetch-site": "cross-site" }, 403],
      [{ "sec-fetch-site": "cross-site" }, 403],
      [{ origin: "https://other.example", "sec-fetch-site": "cross-site" }, 200],
      [{ "content-type": "text/plain" }, 415],
      [{ "content-type": "application/jsonp" }, 415],
      [{ "content-type": "application/json; charset=utf-8" }, 200],
    ] as ReadonlyArray<readonly [Record<string, string>, number]>) {
      const reply = await send("items", from(headers));
      assert.equal(reply.status, status, JSON.stringify(headers));
      const shared = headers.origin === "https://other.example";
      assert.equal(reply.headers.get("access-control-allow-origin"), shared ? "https://other.example" : null);
      assert.equal(reply.headers.get("cache-control"), "no-store");
    }
    const asked = await handle(new Request(`${at}/items`, { method: "OPTIONS", headers: { origin: "https://other.example" } }));
    assert.deepEqual([asked.status, asked.headers.get("access-control-allow-headers")], [204, "content-type, authorization"]);
    assert.equal((await handle(new Request(`${at}/items`, { method: "OPTIONS", headers: { origin: "https://evil.example" } }))).headers.get("access-control-allow-headers"), null);
    assert.throws(() => over(jo.vault, { origins: ["other.example"] }), TypeError);
  });

  it("knows the owner's methods and nothing else", async (t) => {
    const jo = await world(t);
    const { send, handle } = over(jo.vault, { maxBytes: 200 });
    // What an agent and its host do isn't among them, nor is what every object has.
    for (const method of ["list", "requestSave", "call", "outcome", "untold", "told", "endTask", "close", "owner", "watch", "constructor", "__proto__", "toString", ""]) {
      assert.equal((await send(method)).status, 404, method);
    }
    assert.equal((await handle(new Request(`${at}/items`))).status, 405);
    assert.equal((await send("events")).status, 405);
    for (const [method, body, status] of [
      ["item", "{}", 400], ["item", JSON.stringify({ id: 7 }), 400], ["item", "[]", 400], ["item", "null", 400], ["item", "{", 400],
      ["releases", JSON.stringify({ filter: "open" }), 400], ["releases", "", 200], ["log", JSON.stringify({ options: { limit: 1 } }), 200],
      ["addKeyholder", JSON.stringify({ keyholder: "phone" }), 400], ["addKeyholder", JSON.stringify({ keyholder: [] }), 400],
      ["putItem", JSON.stringify({ item: { title: "x".repeat(200) } }), 413],
    ] as const) assert.equal((await send(method, { body })).status, status, `${method} ${body.slice(0, 40)}`);
  });

  it("says nothing of what went wrong inside, and tells the application", async () => {
    const problems: unknown[] = [];
    const broken = { items: () => Promise.reject(new Error("disk at /private/vault is full")) } as unknown as OwnerAccess;
    const { client, send } = over(broken, { failed: (error) => problems.push(error) });
    assert.deepEqual((await send("items")).said, { error: { code: "failed", message: "Something went wrong here. Try again." } });
    await assert.rejects(client.items(), { code: "failed" });
    assert.match(String(problems[0]), /disk/);
    const away = createVaultClient({ url: at, fetch: () => Promise.reject(new TypeError("fetch failed")) });
    await assert.rejects(away.items(), { code: "unreachable", message: "The vault can't be reached now." });
    const proxy = createVaultClient({ url: at, fetch: async () => new Response("<h1>Bad gateway</h1>", { status: 502 }) });
    await assert.rejects(proxy.items(), { code: "unreachable" });
  });
});

describe("the events over HTTP", () => {
  /** A real server that can be stopped and started again at the same address. */
  async function serve(t: TestContext, jo: World) {
    const { handle } = over(jo.vault);
    let port = 0;
    let server: Server | undefined;
    let streams = 0;
    const start = async () => {
      server = createServer(async (incoming, outgoing) => {
        const left = new AbortController();
        outgoing.on("close", () => left.abort());
        if (incoming.url?.endsWith("/events")) streams++;
        const response = await handle(new Request(`http://localhost:${port}${incoming.url}`, {
          method: incoming.method!, headers: incoming.headers as Record<string, string>, signal: left.signal,
          ...(incoming.method === "POST" ? { body: Readable.toWeb(incoming) as ReadableStream, duplex: "half" } : {}),
        } as RequestInit));
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        await pipeline(Readable.fromWeb(response.body as never), outgoing).catch(() => {});
      });
      await new Promise<void>((done) => server!.listen(port, "localhost", done));
      port = (server.address() as AddressInfo).port;
    };
    const stop = async () => {
      const closed = new Promise((done) => server!.close(done));
      server!.closeAllConnections();
      await closed;
    };
    await start();
    t.after(stop);
    return { start, stop, client: createVaultClient({ url: `http://localhost:${port}/vault` }), streams: () => streams };
  }

  it("begin with what is open, go on after the server was away, and stop when nobody listens", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await jo.save(labels(site), { value: TOKEN });
    const server = await serve(t, jo);
    const { id } = await jo.vault.requestSave({ agent: "agt_kara", kind: "secret", title: "Shop", origins: ["https://shop.example"] });

    const heard: VaultEvent[] = [];
    const plain: VaultEvent[] = [];
    const stop = server.client.watch((event) => { heard.push(event); }, { open: true });
    const stopPlain = server.client.watch((event) => { plain.push(event); });
    t.after(stop);
    t.after(stopPlain);
    await until(() => heard.length || undefined, "the first event");
    assert.ok(heard[0]!.type === "open");
    assert.deepEqual(heard[0].saves.map((save) => save.id), [id]);

    const uid = nextUid();
    const call = jo.call("glove_http_request", ask(site, item.id), { uid, context: { conversation: "c-1" }, waitMs: 20 });
    const { release, context } = await until(() => heard.find((event) => event.type === "release.ask"), "the question");
    assert.deepEqual([release.call, context], [uid, { conversation: "c-1" }]);
    await call;

    await server.stop();
    await jo.vault.declineSave(id);
    await server.start();
    const again = await until(() => [...heard].reverse().find((event) => event.type === "open" && !event.saves.length), "what is open now");
    assert.ok(again.type === "open");
    assert.deepEqual(again.asks.map((asked) => [asked.release.id, asked.context]), [[release.id, { conversation: "c-1" }]]);
    await server.client.decide(release.id, { decline: true }, { id: "", via: "tap" });
    await until(() => heard.find((event) => event.type === "call.settled"), "the end of the call");
    await until(() => plain.find((event) => event.type === "call.settled"), "the same for whoever only wants what happens");
    assert.ok(!plain.some((event) => event.type === "open"));

    stop();
    stopPlain();
    const [before, streams] = [heard.length, server.streams()];
    await jo.vault.requestSave({ agent: "agt_kara", kind: "secret", title: "Post", origins: ["https://post.example"] });
    await new Promise((done) => setTimeout(done, 1500));
    assert.deepEqual([heard.length, server.streams()], [before, streams]);
  });

  it("let go of the vault when the listener leaves", async () => {
    let listeners = 0;
    const vault = { watch: () => { listeners++; return () => { listeners--; }; } } as unknown as OwnerAccess;
    const { handle } = over(vault);
    for (const leave of ["cancel", "abort"] as const) {
      const left = new AbortController();
      const response = await handle(new Request(`${at}/events`, { signal: left.signal }));
      assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
      const reader = response.body!.getReader();
      assert.equal(new TextDecoder().decode((await reader.read()).value), ": hello\n\n");
      assert.equal(listeners, 1);
      if (leave === "abort") left.abort();
      else await reader.cancel();
      assert.deepEqual(await reader.read(), { done: true, value: undefined });
      assert.equal(listeners, 0, leave);
    }
    const gone = AbortSignal.abort();
    const response = await handle(new Request(`${at}/events`, { signal: gone }));
    await response.text();
    assert.equal(listeners, 0);
  });
});
