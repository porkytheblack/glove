// What an agent was told to wait for, and who tells it how it ended: the vault
// keeps that until somebody says they did, whatever happens to the processes.

import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, it } from "node:test";
import { FileVaultStore } from "../src/file.js";
import { createVault, type Untold, type VaultEvent } from "../src/index.js";
import type { ItemLabels } from "../src/keyholder.js";
import { withEvents } from "../src/state.js";
import { startSite, type Site } from "./support/site.js";
import { AGENT, callOn, nextUid, OWNER, until, world, type World } from "./support/world.js";

const TOKEN = "made-up-token-5512";
const by = { id: "jo", via: "tap" };
const labels = (site: Site): ItemLabels => ({ kind: "secret", title: "Maps", binds: { origins: [site.origin], tools: [] } });
const ask = (site: Site, item: string) => ({ url: site.origin, headers: { "x-key": { $vault: item } } });
const http = (site: Site) => ({ executor: { http: { privateOrigins: [site.origin] } } });
const context = { conversation: "c-1", since: ["a", null, 1.5] };

/** A second program over the same files. It has no calls of its own. */
const another = ({ folder, executor }: World) => createVault({ owner: OWNER, store: new FileVaultStore(join(folder, "vault")), executor, testing: true });

describe("a call its agent was told to wait for", () => {
  it("is kept with its context until somebody says that they told", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, http(site));
    const item = await jo.save(labels(site), { value: TOKEN });
    const uid = nextUid();
    const reply = await jo.call("glove_http_request", ask(site, item.id), { uid, context, waitMs: 20 });
    assert.ok(!reply.ok && reply.code === "release_pending");
    const { release, context: asked } = await jo.heard("release.ask");
    assert.deepEqual(asked, context, "the prompt says where it belongs");
    assert.deepEqual(await jo.vault.untold(), [], "it isn't over");
    assert.deepEqual(await jo.vault.awaited(), [{ about: "call", id: uid, context }]);
    await jo.vault.told(uid);

    await jo.vault.decide(release.id, { allow: "once" }, by);
    const settled = await jo.heard("call.settled");
    assert.equal(settled.late, true);
    const expected: Untold[] = [{ about: "call", id: uid, tool: "glove_http_request", agent: AGENT.id, reply: settled.reply, context }];
    assert.ok(settled.reply.ok);
    assert.deepEqual(await jo.vault.untold(), expected);
    const other = another(jo);
    assert.deepEqual(await other.untold(), expected, "another program finds it too");
    assert.deepEqual(await other.awaited(), [], "nothing is left to wait for");
    await other.told(uid);
    await other.told(uid);
    await other.told("call_that_never_was");
    assert.deepEqual(await jo.vault.untold(), []);
    assert.deepEqual(await jo.vault.outcome(uid), settled.reply, "its outcome is still known");
  });

  it("isn't kept when the agent got its answer in time, or the host said nothing of where it belongs", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, http(site));
    const item = await jo.save(labels(site), { value: TOKEN });

    const inTime = jo.call("glove_http_request", ask(site, item.id), { context });
    const first = await jo.heard("release.ask");
    await jo.vault.decide(first.release.id, { decline: true }, by);
    assert.ok(!(await inTime).ok);

    const uid = nextUid();
    await jo.call("glove_http_request", ask(site, item.id), { uid, waitMs: 20 });
    const second = await jo.heard("release.ask", ({ release }) => release.id !== first.release.id);
    assert.ok(!("context" in second));
    assert.ok((await jo.store.read(OWNER))!.waiting[uid]);
    assert.deepEqual(await jo.vault.awaited(), [], "a call without a context is its own agent's to follow");
    await jo.vault.decide(second.release.id, { decline: true }, by);
    await jo.heard("call.settled", (event) => event.uid === uid && event.late);
    assert.deepEqual(await jo.vault.untold(), []);
    assert.deepEqual((await jo.store.read(OWNER))!.waiting, {});
  });

  it("is either answered or kept, never both, when it ends just as its agent stops waiting", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, http(site));
    const answered: string[] = [];
    const waited: string[] = [];
    const uids = Array.from({ length: 60 }, nextUid);
    for (const [at, uid] of uids.entries()) {
      const reply = await jo.call("glove_http_request", { url: site.origin }, { uid, context, waitMs: at % 12 });
      (reply.ok ? answered : waited).push(uid);
    }
    await until(async () => (await jo.vault.untold()).length === waited.length || undefined, "every other call to end");
    assert.deepEqual((await jo.vault.untold()).map(({ id }) => id).sort(), waited.sort());
    assert.ok(waited.length > 0 && answered.length > 0, `${waited.length} waited, ${answered.length} answered`);
    for (const uid of waited) await jo.vault.told(uid);
    assert.deepEqual((await jo.store.read(OWNER))!.waiting, {});
  });

  it("is kept once when two of them wait, here and in another program", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, http(site));
    const item = await jo.save(labels(site), { value: TOKEN });
    const uid = nextUid();
    const other = another(jo);
    const replies = [];
    for (const vault of [jo.vault, jo.vault, other]) replies.push(await callOn(vault, "glove_http_request", ask(site, item.id), { uid, context }, { waitMs: 20 }));
    assert.deepEqual(replies.map((reply) => !reply.ok && reply.code), ["release_pending", "release_pending", "release_pending"]);
    const { release } = await jo.heard("release.ask");
    await jo.vault.decide(release.id, { allow: "once" }, by);
    await jo.heard("call.settled");
    assert.equal((await other.untold()).length, 1);
    await jo.vault.told(uid);
    // The other program looks every half second whether it is over. It must not bring it back.
    await new Promise((done) => setTimeout(done, 700));
    assert.deepEqual(await other.untold(), []);
    assert.equal(jo.events.filter((event) => event.type === "call.settled").length, 1);
  });

  it("can't be made with a context that would come back changed, and the agent isn't told why", async (t) => {
    const jo = await world(t);
    for (const wrong of [new Date(), { at: undefined }, () => 1, "x".repeat(10_001), { n: Number.NaN }]) {
      const reply = await jo.call("glove_http_request", { url: "https://example.com" }, { context: wrong });
      assert.deepEqual(reply, { ok: false, code: "failed", message: "The call could not be made. Nothing was used." });
      await assert.rejects(jo.vault.requestSave({ agent: "agt_1", kind: "secret", title: "Maps", origins: ["https://example.com"], context: wrong }), { code: "not_set_up" });
    }
    assert.equal(jo.problems.length, 5);
    assert.match(String(jo.problems[0]), /A context is plain JSON/);
  });
});

describe("a save an agent asked for", () => {
  it("is kept with everywhere it was asked for, whatever the person said", async (t) => {
    const jo = await world(t);
    const wanted = { agent: "agt_1", kind: "secret", title: "Maps", origins: ["https://maps.example"] } as const;
    const { id } = await jo.vault.requestSave({ ...wanted, context: "c-1" });
    assert.equal((await jo.vault.requestSave({ ...wanted, context: "c-2" })).id, id);
    assert.equal((await jo.vault.requestSave({ ...wanted, context: "c-1" })).id, id);
    assert.equal((await jo.vault.requestSave(wanted)).id, id);
    assert.deepEqual((await jo.vault.saves()).map(({ contexts }) => contexts), [["c-1", "c-2"]]);
    assert.deepEqual(await jo.vault.awaited(), [{ about: "save", id, contexts: ["c-1", "c-2"] }]);
    await jo.vault.putItem(await jo.open.sealItem({ id, labels: { kind: "secret", title: "Maps", binds: { origins: ["https://maps.example"], tools: [] } }, values: { value: TOKEN } }));

    const declined = await jo.vault.requestSave({ ...wanted, title: "Post", context: "c-3" });
    await jo.vault.declineSave(declined.id);
    const quiet = await jo.vault.requestSave({ ...wanted, title: "Quiet" });
    assert.deepEqual(await jo.vault.awaited(), []);
    await jo.vault.declineSave(quiet.id);

    assert.deepEqual(await jo.vault.untold(), [
      { about: "save", id, title: "Maps", agent: "agt_1", saved: true, contexts: ["c-1", "c-2"] },
      { about: "save", id: declined.id, title: "Post", agent: "agt_1", saved: false, contexts: ["c-3"] },
    ]);
    await jo.vault.told(id);
    assert.deepEqual((await jo.vault.untold()).map((entry) => entry.id), [declined.id]);
  });
});

describe("a listener that wants to know what is open", () => {
  it("hears that first, and then what comes", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, { ways: ["phone"], ...http(site) });
    const item = await jo.save(labels(site), { value: TOKEN });
    const uid = nextUid();
    await jo.call("glove_http_request", ask(site, item.id), { uid, context, ownerStarted: true, waitMs: 20 });
    const { release } = await jo.heard("release.ask");
    const { id } = await jo.vault.requestSave({ agent: "agt_1", kind: "secret", title: "Post", origins: ["https://post.example"] });

    const heard: VaultEvent[] = [];
    t.after(jo.vault.watch((event) => { heard.push(event); }, { open: true }));
    const [first] = await until(() => heard.length ? heard : undefined, "the first event");
    assert.ok(first!.type === "open");
    assert.deepEqual(first.asks, [{ release, context }]);
    assert.deepEqual(first.saves.map((save) => save.id), [id]);

    // A grant for what waits already is offered with it, and so it is to whoever comes later.
    const { answer, grant } = await jo.open.allow(release, item, { via: "tap", remember: "always" });
    await jo.vault.putGrant(grant!);
    await until(() => heard.find((event) => event.type === "release.ask"), "the release to be offered with its grant");
    const later: VaultEvent[] = [];
    t.after(jo.vault.watch((event) => { later.push(event); }, { open: true }));
    const [now] = await until(() => later.length ? later : undefined, "the first event of the second listener");
    assert.ok(now!.type === "open");
    assert.deepEqual(now.asks, [{ release, grant, context }]);

    await jo.vault.answer(answer);
    await until(() => later.find((event) => event.type === "call.settled"), "the end of the call");
    assert.deepEqual(later.map((event) => event.type), ["open", "release.changed", "release.changed", "call.settled"]);
    assert.deepEqual(heard.map((event) => event.type), ["open", "grant.changed", "release.ask", "release.changed", "release.changed", "call.settled"]);

    const after: VaultEvent[] = [];
    t.after(jo.vault.watch((event) => { after.push(event); }, { open: true }));
    const [nothing] = await until(() => after.length ? after : undefined, "the first event of the third listener");
    assert.ok(nothing!.type === "open");
    assert.deepEqual([nothing.asks, nothing.saves.length], [[], 1]);
  });

  it("isn't shown what the key service is answering by itself", async (t) => {
    let arrived!: () => void;
    const there = new Promise<void>((done) => { arrived = done; });
    let answer!: () => void;
    const site = await startSite(t, (_, response) => { arrived(); answer = () => void response.end("ok"); });
    const jo = await world(t, http(site));
    const item = await jo.save(labels(site), { value: TOKEN });
    const first = jo.call("glove_http_request", ask(site, item.id), { ownerStarted: true });
    const { release } = await jo.heard("release.ask");
    await jo.vault.decide(release.id, { allow: "always" }, by);
    await there;
    answer();
    assert.ok((await first).ok);

    const second = jo.call("glove_http_request", ask(site, item.id), { ownerStarted: true });
    const heard: VaultEvent[] = [];
    t.after(jo.vault.watch((event) => { heard.push(event); }, { open: true }));
    const [open] = await until(() => heard.length ? heard : undefined, "the first event");
    assert.ok(open!.type === "open");
    assert.deepEqual(open.asks, []);
    await until(async () => site.received.length === 2 || undefined, "the second request");
    answer();
    assert.ok((await second).ok);
    assert.ok(!heard.some((event) => event.type === "release.ask"));
  });

  it("hears it again when more happened than is kept", async (t) => {
    const jo = await world(t);
    const heard: VaultEvent[] = [];
    const plain: VaultEvent[] = [];
    t.after(jo.vault.watch((event) => { heard.push(event); }, { open: true }));
    t.after(jo.vault.watch((event) => { plain.push(event); }));
    await until(() => heard.length || undefined, "the first event");
    const { id } = await jo.vault.requestSave({ agent: "agt_1", kind: "secret", title: "Maps", origins: ["https://maps.example"] });
    await until(() => heard.length > 1 || undefined, "the save");
    // Another program did all this between two looks of this one.
    await new FileVaultStore(join(jo.folder, "vault")).update(OWNER, (state) => ({
      next: withEvents(state!, ...Array.from({ length: 150 }, (_, at) => ({ type: "item.changed", id: `vlt_${at}`, deleted: true }) as const)), result: undefined,
    }));
    await until(() => heard.filter((event) => event.type === "open").length === 2 || undefined, "what is open now");
    const again = heard.at(-1)!;
    assert.ok(again.type === "open");
    assert.deepEqual(again.saves.map((save) => save.id), [id]);
    assert.deepEqual(heard.map((event) => event.type), ["open", "save.asked", "open"], "nothing that is older than that");
    await until(() => plain.length === 101 || undefined, "the last hundred, for whoever listens to events alone");
  });

  it("gets it as soon as the store can be read again", async (t) => {
    const jo = await world(t);
    const store = new FileVaultStore(join(jo.folder, "vault"));
    let broken = true;
    const problems: unknown[] = [];
    const read = store.read.bind(store);
    store.read = (owner) => broken ? Promise.reject(new Error("The disk is away.")) : read(owner);
    const vault = createVault({ owner: OWNER, store, executor: jo.executor, testing: true, onError: (error) => problems.push(error) });
    const heard: VaultEvent[] = [];
    t.after(vault.watch((event) => { heard.push(event); }, { open: true }));
    await until(() => problems.length || undefined, "the problem");
    broken = false;
    await until(() => heard.length || undefined, "the first event");
    assert.equal(heard[0]!.type, "open");
  });

  it("hears it again when something that happened couldn't be read", async (t) => {
    const site = await startSite(t);
    const jo = await world(t, http(site));
    const item = await jo.save(labels(site), { value: TOKEN });
    const store = new FileVaultStore(join(jo.folder, "vault"));
    const getCall = store.getCall.bind(store);
    let broken = true;
    store.getCall = async (owner, uid) => {
      if (!broken) return getCall(owner, uid);
      broken = false;
      throw new Error("The disk is away.");
    };
    const problems: unknown[] = [];
    const vault = createVault({ owner: OWNER, store, executor: jo.executor, testing: true, onError: (error) => problems.push(error) });
    const heard: VaultEvent[] = [];
    t.after(vault.watch((event) => { heard.push(event); }, { open: true }));
    await until(() => heard.length || undefined, "the first event");
    await jo.call("glove_http_request", ask(site, item.id), { context, waitMs: 20 });
    const { release } = await jo.heard("release.ask");
    const again = await until(() => heard[1], "what is open now");
    assert.ok(again.type === "open");
    assert.deepEqual([again.asks, problems.length], [[{ release, context }], 1]);
  });
});
