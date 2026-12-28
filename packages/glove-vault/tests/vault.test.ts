// The vault in the host's process, with a store in files and a real executor.

import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { z } from "zod";
import { startKeyService } from "../src/executor.js";
import { FileVaultStore } from "../src/file.js";
import { createVault, markTool, MemoryVaultStore, sentenceFor, textToSign, vaultTool, type Release, type VaultCallReply, type VaultErrorCode, type VaultStore } from "../src/index.js";
import { createVaultKeys, newRecoveryCode, newSigningKey, sealSave, type ItemLabels } from "../src/keyholder.js";
import { startSite } from "./support/site.js";
import { AGENT, callOn, nextUid, OWNER, until, world } from "./support/world.js";

const handler = (name: string) => new URL(`./support/handlers/${name}.mjs`, import.meta.url);
const send = vaultTool({
  name: "send", description: "Send", inputSchema: z.object({ token: z.string(), mode: z.string().optional() }),
  accepts: { token: { kinds: ["secret", "login"], destination: "tool" } }, handler: handler("send"),
});
const TOKEN = "made-up-token-7741";
const forTool = (title = "Maps"): ItemLabels => ({ kind: "secret", title, binds: { origins: [], tools: ["send"] } });
const forSite = (origin: string, title = "Maps"): ItemLabels => ({ kind: "secret", title, binds: { origins: [origin], tools: [] } });
const code = (reply: VaultCallReply) => reply.ok ? "ok" : reply.code;
const by = { id: "jo", via: "tap" };

describe("one call from start to end", () => {
  it("asks the person with everything a prompt must show, and uses the value once", async (t) => {
    const { vault, save, call, heard, events, open } = await world(t, { executor: { tools: [send] } });
    const item = await save(forTool(), { value: TOKEN });
    const waiting = call("send", { token: { $vault: item.id }, mode: "repeat" }, { purpose: "Find the\nway\u202e", task: "tsk_77" });
    const { release, grant } = await heard("release.ask");
    assert.equal(grant, undefined);
    assert.deepEqual(
      { ...release, id: 0, executor_key: 0, executor: 0, created_at: 0, expires_at: 0, signature: 0 },
      {
        id: 0, owner: OWNER, item: item.id, field: "value", title: "Maps", agent: AGENT.id, agent_name: "Kara", task: "tsk_77", tool: "send", call: release.call,
        owner_started: false, destination: { kind: "tool", tool: "send" }, purpose: "Find the way", executor_key: 0, executor: 0, created_at: 0, expires_at: 0,
        state: "pending", signature: 0,
      },
    );
    // Three minutes, the protocol's own window.
    assert.equal(Date.parse(release.expires_at) - Date.parse(release.created_at), 180_000);
    assert.deepEqual(await vault.releases({ open: true }), [release]);
    assert.equal((await open.review(release, item)).agent, "Kara");

    assert.equal((await vault.decide(release.id, { allow: "once" }, by)).state, "sealed");
    assert.deepEqual(await waiting, { ok: true, result: { said: "You sent ‹Maps value›", list: ["‹Maps value›", { "‹Maps value›": 1 }], text: "" } });
    assert.equal((await vault.release(release.id)).state, "used");
    assert.deepEqual(await vault.releases({ open: true }), []);
    await assert.rejects(vault.decide(release.id, { allow: "once" }, by), { code: "release_over" });
    assert.deepEqual(await vault.grants(), []);

    const settled = await heard("call.settled");
    assert.deepEqual([settled.uid, settled.tool, settled.agent, settled.late, settled.reply.ok], [release.call, "send", AGENT.id, false, true]);
    assert.deepEqual(events.filter((event) => event.type === "release.changed").map((event) => event.release.state), ["sealed", "used"]);
    const log = [...await vault.log()].reverse();
    assert.deepEqual(log.map(({ what, who, how, where }) => [what, who, how, where]).slice(-3), [
      ["release.asked", AGENT.id, undefined, "tool:send"], ["release.allowed", "jo", "tap", "tool:send"], ["release.used", AGENT.id, undefined, "tool:send"],
    ]);
    assert.ok(!JSON.stringify([events, log]).includes(TOKEN));
  });

  it("shows a purpose on one line, and cuts a long one between two characters", async (t) => {
    const { save, call, heard } = await world(t, { executor: { tools: [send] } });
    const item = await save(forTool(), { value: TOKEN });
    const cases = [
      [`${"a".repeat(499)}🔑 and more`, `${"a".repeat(499)}…`],
      ["Half a character: \ud83d", "Half a character:"],
      ["Pay\r\n\u2028 10\u061c\u00ad\u{e0041} coins", "Pay  10 coins"],
    ] as const;
    for (const [purpose, shown] of cases) {
      const reply = await call("send", { token: { $vault: item.id } }, { purpose, waitMs: 0 });
      assert.equal(code(reply), "release_pending", purpose);
      await heard("release.ask", ({ release }) => release.purpose === shown);
    }
  });

  it("runs a call without a reference at once, and asks nobody", async (t) => {
    const site = await startSite(t);
    const { vault, call, events } = await world(t, { executor: { http: { privateOrigins: [site.origin] } }, empty: true });
    const reply = await call("glove_http_request", { url: `${site.origin}/open` });
    assert.ok(reply.ok);
    assert.equal(site.received.length, 1);
    assert.deepEqual(await vault.releases(), []);
    assert.deepEqual(events, []);
    assert.deepEqual(await vault.log(), []);
  });

  it("never uses a secret twice for one uid, however often and wherever it is sent", async (t) => {
    const site = await startSite(t);
    const { vault, save, heard, folder, executor } = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await save(forSite(site.origin), { value: TOKEN });
    const uid = nextUid();
    const ask = (on = vault) => callOn(on, "glove_http_request", { url: site.origin, headers: { "x-key": { $vault: item.id } } }, { uid });
    const both = [ask(), ask()];
    const { release } = await heard("release.ask");
    await vault.decide(release.id, { allow: "once" }, by);
    const [one, two] = await Promise.all(both);
    assert.ok(one!.ok);
    assert.deepEqual(one, two);
    assert.deepEqual(await ask(), one);
    // Another host of the same owner, and this one after a restart, find the outcome in the store.
    const other = createVault({ owner: OWNER, store: new FileVaultStore(join(folder, "vault")), executor, testing: true });
    assert.deepEqual(await ask(other), one);
    assert.deepEqual(await other.outcome(uid), one);
    assert.equal(await other.outcome("call_never_made"), undefined);
    assert.equal(site.received.length, 1);
    assert.equal(site.received[0]!.headers["x-key"], TOKEN);
    assert.equal((await vault.releases()).length, 1);
  });

  it("answers release_pending in time, and brings the outcome later", async (t) => {
    const { vault, save, call, heard } = await world(t, { executor: { tools: [send] } });
    const item = await save(forTool(), { value: TOKEN });
    const uid = nextUid();
    const reply = await call("send", { token: { $vault: item.id } }, { uid, waitMs: 50 });
    assert.ok(!reply.ok);
    const { release } = await heard("release.ask");
    assert.deepEqual(reply, { ok: false, code: "release_pending", message: sentenceFor("release_pending"), release: release.id });
    await vault.decide(release.id, { allow: "once" }, by);
    const settled = await heard("call.settled");
    assert.equal(settled.late, true);
    assert.deepEqual(settled.reply, { ok: true, result: { sent: true, length_known: false, agent: AGENT, uid } });
    assert.deepEqual(await call("send", { token: { $vault: item.id } }, { uid }), settled.reply);
  });

  it("puts all the secrets of one call in one prompt, and runs when every one is allowed", async (t) => {
    const site = await startSite(t);
    const { vault, save, call, events, heard } = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const login = await save({ kind: "login", title: "Airline", username: "jo@example.com", binds: { origins: [site.origin], tools: [] } }, { password: "made-up-password-91", totp: "JBSWY3DPEHPK3PXP" });
    const key = await save(forSite(site.origin), { value: TOKEN });
    const waiting = call("glove_http_request", {
      url: site.origin, method: "POST", headers: { authorization: { $vaultText: ["Bearer ", { $vault: key.id }] } },
      body: { user: "jo@example.com", password: { $vault: login.id }, again: `vault://${login.id}/password`, code: { $vault: login.id, field: "totp" } },
    });
    await heard("release.ask");
    const { call: uid } = (await vault.releases())[0]!;
    const releases = await vault.releases({ call: uid, open: true });
    assert.deepEqual(releases.map((release) => `${release.title} ${release.field}`).sort(), ["Airline password", "Airline totp", "Maps value"]);
    assert.equal(events.filter((event) => event.type === "release.ask").length, 3);
    await vault.decide(releases[0]!.id, { allow: "once" }, by);
    await vault.decide(releases[1]!.id, { allow: "once" }, by);
    // Nothing is opened before the last yes, so that a one-time code is not old by the time it is used.
    assert.deepEqual((await vault.releases({ call: uid })).map((release) => release.state), ["pending", "pending", "pending"]);
    assert.equal(site.received.length, 0);
    await vault.decide(releases[2]!.id, { allow: "once" }, by);
    assert.ok((await waiting).ok);
    const body = JSON.parse(site.received[0]!.body) as Record<string, string>;
    assert.equal(site.received[0]!.headers.authorization, `Bearer ${TOKEN}`);
    assert.deepEqual([body.password, body.again], ["made-up-password-91", "made-up-password-91"]);
    assert.match(body.code!, /^\d{6}$/);
  });

  it("withdraws a call that was stopped while it waited, and says so of one that ran", async (t) => {
    const { vault, save, call, heard } = await world(t, { executor: { tools: [send] } });
    const item = await save(forTool(), { value: TOKEN });
    const early = new AbortController();
    const waiting = call("send", { token: { $vault: item.id } }, { signal: early.signal });
    const { release } = await heard("release.ask");
    early.abort();
    assert.equal(code(await waiting), "expired");
    assert.equal((await vault.release(release.id)).state, "expired");
    await assert.rejects(vault.decide(release.id, { allow: "once" }, by), { code: "release_over" });

    const late = new AbortController();
    const running = call("send", { token: { $vault: item.id }, mode: "hang" }, { signal: late.signal });
    const second = await heard("release.ask", (event) => event.release.id !== release.id);
    await vault.decide(second.release.id, { allow: "once" }, by);
    await heard("release.changed", (event) => event.release.id === second.release.id && event.release.state === "used");
    late.abort();
    const reply = await running;
    assert.ok(!reply.ok);
    assert.equal(reply.code, "failed");
    assert.match(reply.message, /stopped.*may or may not have gone through/);

    const before = new AbortController();
    before.abort();
    assert.equal(code(await call("send", { token: { $vault: item.id } }, { signal: before.signal })), "expired");
  });
});

describe("what an agent is told", () => {
  it("has a code and one plain sentence for everything that can go wrong", async (t) => {
    const site = await startSite(t);
    const { vault, save, call, heard, open, executor } = await world(t, { ways: ["phone", "service"], executor: { tools: [send], http: { privateOrigins: [site.origin] }, windowMs: 1500 } });
    const item = await save(forSite(site.origin), { value: TOKEN });
    const card = await open.sealItem({ labels: { kind: "card", title: "Visa", last4: "4832", binds: { origins: [], tools: [] } }, values: { number: "4000 0000 0000 4832" } });
    await vault.putItem(card);
    const http = (reference: unknown, url = site.origin) => call("glove_http_request", { url, headers: { "x-key": reference } });
    const told = async (reply: Promise<VaultCallReply>, expected: VaultErrorCode, words: RegExp) => {
      const got = await reply;
      assert.ok(!got.ok);
      assert.equal(got.code, expected);
      assert.match(got.message, words);
      assert.ok(!got.message.includes(TOKEN));
    };
    await told(http({ $vault: item.id }, "https://example.com"), "wrong_destination", /saved for another site/);
    await told(http({ $vault: item.id, field: "password" }), "wrong_field", /field the item has/);
    await told(call("send", { mode: { $vault: item.id } }), "not_accepted", /doesn't take references/);
    await told(call("nothing_like_it", { any: { $vault: item.id } }), "not_accepted", /doesn't take references/);
    await told(http({ $vault: card.id }), "pay_only", /only be used to pay in a browser/);
    await told(call("send", { mode: { $vault: card.id } }), "pay_only", /only be used to pay in a browser/);
    await told(http({ $vault: "vlt_someoneelses" }), "no_such_item", /List the items again/);
    await told(http({ $vault: item.id, note: "please" }), "malformed", /"note"/);
    await told(http({ $vault: item.id }, "not an address"), "malformed", /full web address/);
    await told(call("glove_http_request", { url: site.origin, headers: { "x-key": { $vault: item.id } } }, { uid: "" }), "malformed", /isn't complete/);

    const declined = http({ $vault: item.id });
    const first = await heard("release.ask");
    await vault.decide(first.release.id, { decline: true }, by);
    await told(declined, "declined", /said no/);
    await told(http({ $vault: item.id }), "expired", /Nobody answered in time/);

    // Nobody who could say yes: the key service is gone from the vault and only a recovery code is left with it.
    const empty = createVault({ owner: "sam", store: new MemoryVaultStore(), executor, testing: true, onError: () => {} });
    const { keyholders, vault: codes } = await createVaultKeys("sam", [{ recovery: await newRecoveryCode() }, { recovery: await newRecoveryCode() }]);
    await empty.addKeyholder(keyholders);
    await empty.putItem(await codes.sealItem({ id: item.id, labels: forTool(), values: { value: TOKEN } }));
    await told(callOn(empty, "send", { token: { $vault: item.id } }), "no_keyholder", /No device or key service/);
    // The Browser profile's code has a sentence, and nothing here ever answers with it.
    assert.match(sentenceFor("screen_dark"), /blank/);
  });
});

describe("items and saves", () => {
  it("takes a secret the person typed, sealed to the key service on their device", async (t) => {
    const { vault, heard, call, events } = await world(t, { executor: { tools: [send] } });
    const asked = await vault.requestSave({ agent: AGENT.id, kind: "secret", title: "Maps", tools: ["send"] });
    assert.equal(asked.state, "asked");
    const again = await vault.requestSave({ agent: AGENT.id, kind: "secret", title: "Maps", tools: ["send"] });
    assert.equal(again.id, asked.id, "the same request twice is one request");
    const [save] = await vault.saves();
    assert.deepEqual(save, (await heard("save.asked")).save);
    assert.deepEqual({ ...save!, created_at: 0 }, {
      id: asked.id, owner: OWNER, agent: AGENT.id, labels: { kind: "secret", title: "Maps", binds: { origins: [], tools: ["send"] } }, state: "asked", created_at: 0,
    });
    assert.deepEqual(await vault.list(AGENT.id), []);

    const card = (await vault.keyService())!;
    // The person sees the labels while typing, and corrects the title.
    const sealed = await sealSave({ id: save!.id, labels: { ...save!.labels, title: "Maps API" }, values: { value: TOKEN } }, card);
    assert.ok(!JSON.stringify(sealed).includes(TOKEN));
    await assert.rejects(vault.completeSave({ ...sealed, labels: { ...sealed.labels, binds: { origins: ["https://evil.example"], tools: [] } } }), { code: "bad_item" });
    await assert.rejects(vault.completeSave({ ...sealed, sealed_fields: { value: TOKEN } } as never), { code: "bad_item", message: /isn't sealed/ });
    const item = await vault.completeSave(sealed);
    assert.deepEqual([item.id, item.version], [asked.id, 1]);
    assert.equal((await heard("save.closed")).saved, true);
    assert.deepEqual(await vault.saves(), []);
    assert.deepEqual((await vault.list(AGENT.id)).map(({ id, title, fields }) => ({ id, title, fields })), [{ id: asked.id, title: "Maps API", fields: ["value"] }]);

    const waiting = call("send", { token: { $vault: asked.id }, mode: "repeat" });
    const { release } = await heard("release.ask");
    await vault.decide(release.id, { allow: "once" }, by);
    const reply = await waiting;
    assert.ok(reply.ok);
    assert.match(JSON.stringify(reply.result), /‹Maps API value›/);

    // A new value for the same item: a version of its own.
    const changed = await vault.completeSave(await sealSave({ id: item.id, labels: item.labels, values: { value: "made-up-token-7742" } }, card));
    assert.equal(changed.version, 2);
    // And one nobody asked for.
    const own = await vault.completeSave(await sealSave({ labels: { kind: "login", title: "Airline", binds: { origins: ["https://airline.example"], tools: [] } }, values: { password: "made-up-password-91" } }, card));
    assert.equal((await vault.item(own.id)).labels.title, "Airline");
    assert.deepEqual((await vault.log()).map(({ what }) => what).filter((what) => /item|save/.test(what)), ["item.saved", "item.changed", "item.saved", "save.asked"]);
    assert.ok(!JSON.stringify([events, await vault.items(), await vault.log()]).includes("made-up-"));
  });

  it("refuses to ask for what can't be used, and for too much at once", async (t) => {
    const { vault, heard } = await world(t);
    const ask = (input: object) => vault.requestSave({ agent: AGENT.id, kind: "secret", title: "Maps", origins: ["https://maps.example"], ...input } as never);
    await assert.rejects(ask({ kind: "card" }), { code: "pay_only" });
    await assert.rejects(ask({ kind: "passkey" }), { code: "not_accepted" });
    await assert.rejects(ask({ origins: [] }), { code: "bad_item" });
    await assert.rejects(ask({ origins: ["https://co.uk"] }), { code: "bad_site" });
    await assert.rejects(ask({ origins: ["http://maps.example"] }), { code: "bad_site" });
    await assert.rejects(ask({ kind: "diary" }), { code: "bad_item" });
    const { id } = await ask({});
    await vault.declineSave(id);
    assert.equal((await heard("save.closed", (event) => event.id === id)).saved, false);
    await assert.rejects(vault.declineSave(id), { code: "no_such_save" });
    for (let at = 0; at < 20; at++) await ask({ title: `Number ${at}` });
    await assert.rejects(ask({ title: "One too many" }), { code: "failed", message: /many saves/ });
    assert.equal((await vault.saves()).length, 20);
  });

  it("changes an item only from the version it was read at, and deletes it with what waits for it", async (t) => {
    const { vault, open, save, call, heard } = await world(t, { executor: { tools: [send] } });
    const item = await save(forTool(), { value: TOKEN });
    await assert.rejects(vault.putItem(item), { code: "vault_changed" });
    await assert.rejects(vault.putItem(await open.sealItem({ id: item.id, version: 3, labels: forTool(), values: { value: TOKEN } })), { code: "vault_changed" });
    await vault.putItem(await open.sealItem({ id: item.id, version: 2, labels: forTool("New name"), values: { value: TOKEN } }));
    assert.equal((await vault.item(item.id)).labels.title, "New name");
    await assert.rejects(vault.putItem({ ...item, version: 3, sealed_fields: { value: "not sealed" } } as never), { code: "bad_item" });

    const waiting = call("send", { token: { $vault: item.id } });
    const { release } = await heard("release.ask");
    await vault.deleteItem(item.id);
    const reply = await waiting;
    assert.ok(!reply.ok);
    assert.equal(reply.code, "no_such_item");
    assert.equal((await vault.release(release.id)).state, "expired");
    await assert.rejects(vault.item(item.id), { code: "no_such_item" });
    await assert.rejects(vault.deleteItem(item.id), { code: "no_such_item" });
    assert.equal((await heard("item.changed", (event) => event.deleted)).id, item.id);
    // The same answer for an item that was deleted and for one that never was.
    assert.deepEqual(await call("send", { token: { $vault: item.id } }), await call("send", { token: { $vault: "vlt_neverthere" } }));
  });

  it("signs with a key that never leaves the key service", async (t) => {
    const { vault, open, call, heard } = await world(t);
    // The person sees what would hide, and what is signed is still the exact text.
    const data = "deploy version 12\nto \u202egnigats";
    const shown = "deploy version 12\nto ⟨U+202E⟩gnigats";
    for (const algorithm of ["Ed25519", "ES256"] as const) {
      const { privateKey, publicKey } = await newSigningKey(algorithm);
      const item = await open.sealItem({ labels: { kind: "key", title: `Deploy ${algorithm}`, binds: { origins: [], tools: ["glove_vault_sign"] } }, values: { private_key: privateKey } });
      await vault.putItem(item);
      const waiting = call("glove_vault_sign", { key: { $vault: item.id }, data });
      const { release } = await heard("release.ask", (event) => event.release.item === item.id);
      assert.equal(release.field, "signature");
      assert.deepEqual([(await open.review(release, item)).signs, textToSign(release)], [shown, shown]);
      await vault.decide(release.id, { allow: "once" }, by);
      const reply = await waiting;
      assert.ok(reply.ok);
      const result = reply.result as { signature: string; public_key: string; algorithm: string; signed_bytes: number };
      assert.deepEqual([result.public_key, result.algorithm, result.signed_bytes], [publicKey, algorithm, Buffer.byteLength(data)]);
      const kind = algorithm === "Ed25519" ? { name: "Ed25519" } : { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
      const key = await crypto.subtle.importKey("raw", Buffer.from(publicKey, "base64url"), kind, false, ["verify"]);
      assert.ok(await crypto.subtle.verify(kind, key, Buffer.from(result.signature, "base64url"), Buffer.from(data)));
    }
  });
});

describe("the application's side", () => {
  it("says at once what is missing", async (t) => {
    const { executor, store } = await world(t, { empty: true });
    const options = { owner: OWNER, store, executor };
    assert.throws(() => createVault({ ...options, store: undefined as never }), { code: "not_set_up", message: /FileVaultStore/ });
    assert.throws(() => createVault({ ...options, executor: undefined as never }), { code: "not_set_up" });
    assert.throws(() => createVault({ ...options, owner: " " }), { code: "not_set_up" });
  });

  it("knows no release that was never there", async (t) => {
    const { vault, open } = await world(t, { ways: ["phone", "service"] });
    const nothing = { code: "no_such_release" };
    await assert.rejects(vault.release("rel_none"), nothing);
    await assert.rejects(vault.decide("rel_none", { allow: "once" }, by), nothing);
    await assert.rejects(vault.answer(await open.decline({ id: "rel_none" } as Release, "tap")), nothing);
  });

  it("reads the log a page at a time, and has nothing that changes it", async (t) => {
    const { vault, save, store } = await world(t);
    for (const title of ["One", "Two", "Three"]) await save(forTool(title), { value: TOKEN });
    const all = await vault.log();
    assert.deepEqual(all.slice(0, 3).map(({ title }) => title), ["Three", "Two", "One"]);
    const first = await vault.log({ limit: 2 });
    assert.deepEqual([...first, ...await vault.log({ before: first[1]!.id })], all);
    const names = Object.getOwnPropertyNames(Object.getPrototypeOf(store)).filter((name) => /log/i.test(name));
    assert.deepEqual(names, ["readLog"]);
  });

  it("tells listeners in order, until they stop", async (t) => {
    const { vault, save } = await world(t);
    const [seen, short]: [string[], string[]] = [[], []];
    vault.watch(() => { throw new Error("A listener that fails must not keep the others from hearing."); });
    const stop = vault.watch((event) => { short.push(event.type); });
    t.after(vault.watch((event) => { seen.push(event.type === "item.changed" ? event.id : event.type); }));
    const one = await save(forTool("One"), { value: TOKEN });
    await until(() => short.length ? true : undefined, "the first event");
    stop();
    const two = await save(forTool("Two"), { value: TOKEN });
    await until(() => seen.length === 2 ? true : undefined, "the second event");
    assert.deepEqual(seen, [one.id, two.id]);
    assert.deepEqual(short, ["item.changed"]);
  });

  it("names the server of a tool it doesn't control, in the prompt and in the grant", async (t) => {
    const lookup = markTool({ name: "lookup", server: "maps.example over MCP", accepts: { token: { kinds: ["secret"], destination: "tool" } }, handler: handler("send") });
    const { vault, open, call, heard } = await world(t, { executor: { tools: [lookup] } });
    const item = await open.sealItem({ labels: { kind: "secret", title: "Maps", binds: { origins: [], tools: ["lookup"] } }, values: { value: TOKEN } });
    await vault.putItem(item);
    const waiting = call("lookup", { token: { $vault: item.id } }, { marks: lookup.marks });
    const { release } = await heard("release.ask");
    assert.equal((await open.review(release, item)).where, "lookup on maps.example over MCP");
    await vault.decide(release.id, { allow: "always" }, by);
    assert.ok((await waiting).ok);
    assert.deepEqual((await vault.grants())[0]!.destinations, ["tool:lookup@maps.example over MCP"]);
  });

  it("hears of problems an agent only gets the outline of", async (t) => {
    const { executor, open, store: files } = await world(t, { executor: { tools: [send] } });
    const problems: unknown[] = [];
    let full = false;
    const store: VaultStore = new Proxy(files, {
      get: (target, name) => {
        const value = Reflect.get(target, name) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (full && ["update", "keepCall"].includes(String(name))) return Promise.reject(new Error("The disk is full."));
          return (value as (...args: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    const vault = createVault({ owner: OWNER, store, executor, testing: true, onError: (error) => problems.push(error) });
    const item = await open.sealItem({ labels: forTool(), values: { value: TOKEN } });
    await vault.putItem(item);
    full = true;
    const reply = await callOn(vault, "send", { token: { $vault: item.id } });
    assert.deepEqual(reply, { ok: false, code: "failed", message: "The call could not be made. Nothing was used." });
    assert.match(String(problems[0]), /The disk is full/);
  });

  it("withdraws what is open when it closes", async (t) => {
    const { vault, save, call, heard } = await world(t, { executor: { tools: [send] } });
    const item = await save(forTool(), { value: TOKEN });
    const waiting = call("send", { token: { $vault: item.id } });
    const { release } = await heard("release.ask");
    await vault.close();
    assert.equal(code(await waiting), "expired");
    assert.equal((await vault.release(release.id)).state, "expired");
  });
});

describe("when a process goes wrong", () => {
  it("the executor killed while the person decides: nothing is used, and a yes comes too late", async (t) => {
    const site = await startSite(t);
    const { vault, save, call, heard, executor } = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await save(forSite(site.origin), { value: TOKEN });
    const args = { url: site.origin, headers: { "x-key": { $vault: item.id } } };
    const uid = nextUid();
    const waiting = call("glove_http_request", args, { uid });
    const { release } = await heard("release.ask");
    process.kill(executor.pid!, "SIGKILL");
    assert.equal(code(await waiting), "expired");
    assert.equal((await vault.release(release.id)).state, "expired");
    await assert.rejects(vault.decide(release.id, { allow: "once" }, by), { code: "release_over" });
    assert.equal(code(await call("glove_http_request", args, { uid })), "expired", "the same call is not made after all");
    // Another call starts the executor again.
    const next = call("glove_http_request", args);
    const second = await heard("release.ask", (event) => event.release.id !== release.id);
    await vault.decide(second.release.id, { allow: "once" }, by);
    assert.ok((await next).ok);
    assert.equal(site.received.length, 1);
  });

  it("a key service in a process of its own can stop, and a device answers instead", async (t) => {
    const { executor, folder, open, phone, call: _, ...rest } = await world(t, { ways: ["phone"], empty: true, executor: { tools: [send], keyService: false } });
    assert.equal(await rest.vault.keyService(), undefined);
    const service = await startKeyService({ folder: join(folder, "keys"), executors: [executor.publicKey], testing: true });
    t.after(() => service.close());
    const problems: unknown[] = [];
    const vault = createVault({ owner: OWNER, store: new FileVaultStore(join(folder, "second")), executor, keyService: service, testing: true, onError: (error) => problems.push(error) });
    const made = await createVaultKeys(OWNER, [{ device: phone }, { service: (await vault.keyService())! }], { executors: [executor.publicKey], testing: true });
    await vault.addKeyholder(made.keyholders);
    const item = await made.vault.sealItem({ labels: forTool(), values: { value: TOKEN } });
    await vault.putItem(item);
    const ask = async () => {
      const uid = nextUid();
      const reply = callOn(vault, "send", { token: { $vault: item.id } }, { uid });
      return { reply, release: await until(async () => (await vault.releases({ open: true, call: uid }))[0], "the release") };
    };
    const first = await ask();
    await vault.decide(first.release.id, { allow: "once" }, by);
    assert.ok((await first.reply).ok);
    assert.deepEqual(problems, []);

    await service.close();
    const second = await ask();
    await vault.decide(second.release.id, { allow: "once" }, by);
    assert.equal(code(await second.reply), "no_keyholder");
    const third = await ask();
    await vault.answer((await made.vault.allow(third.release, item, { via: "face" })).answer);
    assert.ok((await third.reply).ok);
    assert.ok(problems.length > 0, "the application hears that its key service is gone");
    open.close();
  });
});
