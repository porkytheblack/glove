// Several hosts of one owner on one file store: an agent's process and the
// web server the person answers in, or one that crashed and its successor.

import assert from "node:assert/strict";
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { describe, it, type TestContext } from "node:test";
import { startExecutor } from "../src/executor.js";
import { FileVaultStore } from "../src/file.js";
import { createVault, type VaultCallReply, type VaultEvent } from "../src/index.js";
import type { ItemLabels } from "../src/keyholder.js";
import type { HostSays, HostTask } from "./support/host.js";
import { startSite, type Site } from "./support/site.js";
import { callOn, nextUid, OWNER, until, world, type World } from "./support/world.js";

const TOKEN = "made-up-token-7741";
const labels = (site: Site): ItemLabels => ({ kind: "secret", title: "Maps", binds: { origins: [site.origin], tools: [] } });
const by = { id: "jo", via: "tap" };
const ask = (site: Site, item: string) => ({ url: site.origin, headers: { "x-key": { $vault: item } } });

/** A second host in this process, with an executor and a store object of its own. */
async function secondHost(t: TestContext, { folder }: World, site: Site) {
  const executor = await startExecutor({ folder: join(folder, "executor"), testing: true, keyService: true, http: { privateOrigins: [site.origin] } });
  t.after(() => executor.close());
  const vault = createVault({ owner: OWNER, store: new FileVaultStore(join(folder, "vault")), executor, testing: true });
  t.after(() => vault.close());
  const events: VaultEvent[] = [];
  t.after(vault.watch((event) => { events.push(event); }));
  return { vault, events, executor };
}

describe("two hosts on one file store", () => {
  it("answer each other's prompts: with the key service, and with a device", async (t) => {
    const site = await startSite(t);
    const first = await world(t, { ways: ["phone", "service"], executor: { http: { privateOrigins: [site.origin] } } });
    const item = await first.save(labels(site), { value: TOKEN });
    const second = await secondHost(t, first, site);
    const heard = (uid: string) => until(() => second.events.find((event) => event.type === "release.ask" && event.release.call === uid), "the prompt in the other host");

    const uid = nextUid();
    const waiting = first.call("glove_http_request", ask(site, item.id), { uid });
    const asked = await heard(uid);
    assert.ok(asked.type === "release.ask");
    await second.vault.decide(asked.release.id, { allow: "once" }, by);
    await assert.rejects(second.vault.decide(asked.release.id, { allow: "once" }, by), { code: "release_over" });
    assert.ok((await waiting).ok);
    const settled = await until(() => second.events.find((event) => event.type === "call.settled" && event.uid === uid), "the outcome in the other host");
    assert.ok(settled.type === "call.settled" && settled.reply.ok);

    const next = nextUid();
    const other = first.call("glove_http_request", ask(site, item.id), { uid: next });
    const again = await heard(next);
    assert.ok(again.type === "release.ask");
    const { answer } = await first.open.allow(again.release, item, { via: "face" });
    // Somebody puts a wrong answer there first. It is thrown out, and the right one still counts.
    await first.store.update(OWNER, (state) => ({
      next: { ...state!, releases: { ...state!.releases, [again.release.id]: { ...state!.releases[again.release.id]!, answer: { ...answer, via: "tap" } } } }, result: undefined,
    }));
    await until(async () => (await second.vault.releases({ open: true })).some(({ id }) => id === again.release.id) || undefined, "the release to be open again");
    assert.equal(first.problems.length, 1);
    assert.equal((await second.vault.answer(answer)).state, "pending", "the host that holds the call takes it from the store");
    assert.ok((await other).ok);
    assert.equal(site.received.length, 2);
    assert.deepEqual((await second.vault.log()).filter(({ what }) => what === "release.used").length, 2);
  });

  it("make a call once that both were given", async (t) => {
    const site = await startSite(t);
    const first = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await first.save(labels(site), { value: TOKEN });
    const second = await secondHost(t, first, site);
    const uid = nextUid();
    const both = [first.vault, second.vault].map((vault) => callOn(vault, "glove_http_request", ask(site, item.id), { uid }));
    const { release } = await first.heard("release.ask");
    await first.vault.decide(release.id, { allow: "once" }, by);
    const [one, two] = await Promise.all(both);
    assert.ok(one!.ok);
    assert.deepEqual(one, two);
    assert.equal(site.received.length, 1);
    assert.equal((await first.vault.releases()).length, 1);
  });

  it("tell whoever waits elsewhere for a call that another host holds", async (t) => {
    const site = await startSite(t);
    const first = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await first.save(labels(site), { value: TOKEN });
    const second = await secondHost(t, first, site);
    const uid = nextUid();
    const waiting = first.call("glove_http_request", ask(site, item.id), { uid });
    const { release } = await first.heard("release.ask");
    const elsewhere = await callOn(second.vault, "glove_http_request", ask(site, item.id), { uid }, { waitMs: 20 });
    assert.ok(!elsewhere.ok);
    assert.deepEqual([elsewhere.code, elsewhere.release], ["release_pending", release.id]);
    await first.vault.decide(release.id, { decline: true }, by);
    const reply = await waiting;
    const late = await until(() => second.events.find((event) => event.type === "call.settled" && event.uid === uid && event.late), "the outcome");
    assert.ok(late.type === "call.settled");
    assert.deepEqual(late.reply, reply);
  });
});

describe("a host that is killed", () => {
  interface Killed {
    readonly world: World; readonly uid: string; readonly host: ChildProcess; readonly executor: number; readonly item: string;
    /** What the call was answered with, once it was. */
    readonly answered: Promise<VaultCallReply>;
  }

  /** Start a real second process that makes a call and waits for the person. */
  async function start(t: TestContext, site: Site, more: Pick<HostTask, "waitMs" | "context"> = {}): Promise<Killed> {
    const made = await world(t, { executor: { http: { privateOrigins: [site.origin] } } });
    const item = await made.save(labels(site), { value: TOKEN });
    const uid = nextUid();
    const host = fork(new URL("./support/host.ts", import.meta.url), [], { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
    t.after(() => host.kill("SIGKILL"));
    host.send({ folder: made.folder, uid, site: site.origin, item: item.id, ...more } satisfies HostTask);
    const [said] = await once(host, "message") as [HostSays];
    assert.ok("executor" in said);
    const answered = new Promise<VaultCallReply>((done) => host.on("message", (says: HostSays) => { if ("reply" in says) done(says.reply); }));
    return { world: made, uid, host, executor: said.executor, item: item.id, answered };
  }

  async function kill({ host, executor, world: { store } }: Killed): Promise<void> {
    const gone = once(host, "exit");
    host.kill("SIGKILL");
    await gone;
    await until(() => isRunning(executor) ? undefined : true, "the executor of the killed host to end by itself");
    // Fifteen seconds of silence, without the waiting.
    await store.update(OWNER, (state) => ({ next: { ...state!, hosts: Object.fromEntries(Object.keys(state!.hosts).map((name) => [name, "2020-01-01T00:00:00.000Z"])) }, result: undefined }));
  }

  it("while the person decides leaves releases that are over, and nothing was used", async (t) => {
    const site = await startSite(t);
    const killed = await start(t, site);
    const { vault, heard, events } = killed.world;
    const { release } = await heard("release.ask");
    assert.equal((await vault.releases({ open: true })).length, 1);
    await kill(killed);
    assert.deepEqual(await vault.releases({ open: true }), []);
    assert.equal((await vault.release(release.id)).state, "expired");
    await assert.rejects(vault.decide(release.id, { allow: "once" }, by), { code: "release_over" });
    const reply: VaultCallReply = {
      ok: false, code: "expired", message: "The program that made this call stopped before it was allowed. Nothing was used. You can make the same call again.",
    };
    assert.deepEqual(await vault.outcome(killed.uid), reply);
    const settled = await until(() => events.find((event) => event.type === "call.settled"), "the outcome");
    assert.deepEqual(settled, { type: "call.settled", uid: killed.uid, tool: "glove_http_request", agent: "agt_kara", late: true, reply });
    // The same call again, after the agent was started again: the same answer, and still no use.
    assert.deepEqual(await killed.world.call("glove_http_request", ask(site, killed.item), { uid: killed.uid }), reply);
    assert.equal(site.received.length, 0);
  });

  it("while the call runs leaves one that nobody knows the end of, and it is not made again", async (t) => {
    const site = await startSite(t, () => {});
    const killed = await start(t, site);
    const { vault, heard } = killed.world;
    const { release } = await heard("release.ask");
    await vault.decide(release.id, { allow: "once" }, by);
    await until(() => site.received.length ? true : undefined, "the request");
    await heard("release.changed", (event) => event.release.state === "used");
    await kill(killed);
    const reply = await killed.world.call("glove_http_request", ask(site, killed.item), { uid: killed.uid });
    assert.deepEqual(reply, { ok: false, code: "failed", message: "The program that made this call stopped. It may or may not have gone through." });
    assert.equal((await vault.release(release.id)).state, "used");
    assert.equal(site.received.length, 1);
  });

  it("after its agent was told to wait leaves what the agent still has to hear, whether the call ran or not", async (t) => {
    const site = await startSite(t, () => {});
    const context = { conversation: "c-1" };
    for (const ran of [false, true]) {
      const before = site.received.length;
      const killed = await start(t, site, { waitMs: 20, context });
      const { vault, heard } = killed.world;
      const { release } = await heard("release.ask");
      const reply = await killed.answered;
      assert.ok(!reply.ok && reply.code === "release_pending");
      if (ran) {
        await vault.decide(release.id, { allow: "once" }, by);
        await until(() => site.received.length > before ? true : undefined, "the request");
        await heard("release.changed", (event) => event.release.state === "used");
      }
      assert.deepEqual(await vault.untold(), [], "it isn't over while its program is there");
      await kill(killed);
      const message = ran
        ? "The program that made this call stopped. It may or may not have gone through."
        : "The program that made this call stopped before it was allowed. Nothing was used. You can make the same call again.";
      assert.deepEqual(await vault.untold(), [
        { about: "call", id: killed.uid, tool: "glove_http_request", agent: "agt_kara", reply: { ok: false, code: ran ? "failed" : "expired", message }, context },
      ]);
      await vault.told(killed.uid);
      assert.deepEqual(await vault.untold(), []);
    }
  });
});

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
