// Standing permissions: who can make one, what each kind covers, and what
// ends it.

import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { z } from "zod";
import { vaultTool, type Grant, type Release, type VaultCall, type VaultCallReply } from "../src/index.js";
import { createDeviceKey, createVaultKeys, newRecoveryCode, type ItemLabels, type SealedItem } from "../src/keyholder.js";
import { makeGrant } from "../src/grants.js";
import { generateSigningPair } from "../src/signatures.js";
import { AGENT, nextUid, OWNER, until, world, type World } from "./support/world.js";

const send = vaultTool({
  name: "send", description: "Send", inputSchema: z.object({ token: z.string() }),
  accepts: { token: { kinds: ["secret", "login"], destination: "tool" } }, handler: new URL("./support/handlers/send.mjs", import.meta.url),
});
const labels: ItemLabels = { kind: "login", title: "Airline", binds: { origins: [], tools: ["send"] } };
const values = { password: "made-up-password-91", totp: "JBSWY3DPEHPK3PXP" };
const by = { id: "jo", via: "tap" };

interface Asking extends World {
  readonly item: SealedItem;
  /** Make the call. Returns the release when the person was asked, and the reply when a grant answered. */
  ask(more?: Partial<VaultCall> & { readonly field?: string }): Promise<{ readonly release?: Release; readonly reply: Promise<VaultCallReply> }>;
}

async function asking(t: TestContext): Promise<Asking> {
  const made = await world(t, { ways: ["phone", "service"], executor: { tools: [send] } });
  const item = await made.save(labels, values);
  return {
    ...made, item,
    async ask({ field, ...more } = {}) {
      const uid = nextUid();
      const reply = made.call("send", { token: { $vault: item.id, ...(field ? { field } : {}) } }, { uid, ownerStarted: true, ...more });
      let over = false;
      void reply.then(() => { over = true; });
      // Whichever comes first. A call that a grant answers asks nobody.
      const release = await until(() => {
        const asked = made.events.find((event) => event.type === "release.ask" && event.release.call === (more.uid ?? uid));
        return asked?.type === "release.ask" ? asked.release : over ? null : undefined;
      }, "a prompt or an answer");
      return { ...(release ? { release } : {}), reply };
    },
  };
}

describe("a grant", () => {
  it("made for always covers the same agent, item, field and destination, until it is removed", async (t) => {
    const { vault, ask, heard, item } = await asking(t);
    const first = await ask();
    await vault.decide(first.release!.id, { allow: "always" }, by);
    assert.ok((await first.reply).ok);
    const [grant] = await vault.grants();
    const service = (await vault.keyService())!.id;
    assert.deepEqual({ ...grant!, id: 0, created_at: 0, signature: 0 }, {
      id: 0, agent: AGENT.id, item: item.id, field: "password", destinations: ["tool:send"], task: null, created_by: service, created_at: 0, signature: 0,
    });
    assert.deepEqual((await vault.list(AGENT.id)).map((label) => label.automatic), [true]);
    assert.deepEqual((await vault.list("agt_other")).map((label) => label.automatic), [false]);

    const covered = await ask();
    assert.equal(covered.release, undefined);
    assert.ok((await covered.reply).ok);
    const line = (await vault.log()).find((entry) => entry.what === "release.allowed")!;
    assert.deepEqual([line.who, line.how, line.grant], [service, "grant", grant!.id]);

    for (const other of [{ agent: { id: "agt_other" } }, { field: "totp" }]) {
      const { release } = await ask(other);
      assert.ok(release, JSON.stringify(other));
      await vault.decide(release.id, { decline: true }, by);
    }
    await vault.deleteGrant(grant!.id);
    assert.equal((await heard("grant.changed", (event) => event.deleted)).id, grant!.id);
    const after = await ask();
    assert.ok(after.release, "a grant that was removed counts for the next release no more");
    await vault.decide(after.release.id, { decline: true }, by);
    assert.deepEqual((await vault.list(AGENT.id)).map((label) => label.automatic), [false]);
    await assert.rejects(vault.deleteGrant(grant!.id), { code: "bad_grant" });
  });

  it("counts for nothing in work the owner did not start", async (t) => {
    const { vault, ask } = await asking(t);
    const first = await ask();
    await vault.decide(first.release!.id, { allow: "always" }, by);
    await first.reply;
    const woken = await ask({ ownerStarted: false });
    assert.ok(woken.release);
    assert.equal(woken.release.owner_started, false);
    await vault.decide(woken.release.id, { decline: true }, by);
    assert.equal((await woken.reply).ok, false);
  });

  it("made for a task ends with the task, and the task can't be granted anything again", async (t) => {
    const { vault, ask, heard } = await asking(t);
    const without = await ask();
    await assert.rejects(vault.decide(without.release!.id, { allow: "task" }, by), { code: "no_task" });
    await vault.decide(without.release!.id, { decline: true }, by);

    const first = await ask({ task: "tsk_77" });
    await vault.decide(first.release!.id, { allow: "task" }, by);
    assert.ok((await first.reply).ok);
    const [grant] = await vault.grants();
    assert.equal(grant!.task, "tsk_77");
    assert.equal((await ask({ task: "tsk_77" })).release, undefined);
    // Not what "without asking" on a label means: it asks again in every other task.
    assert.deepEqual((await vault.list(AGENT.id)).map((label) => label.automatic), [false]);
    const elsewhere = await ask({ task: "tsk_78" });
    assert.ok(elsewhere.release);

    const open = await ask({ task: "tsk_77", field: "totp" });
    await vault.endTask("tsk_77");
    assert.equal((await heard("grant.changed", (event) => event.deleted)).id, grant!.id);
    const withdrawn = await open.reply;
    assert.ok(!withdrawn.ok);
    assert.equal(withdrawn.code, "expired");
    assert.deepEqual(await vault.grants(), []);
    assert.equal((await vault.release(elsewhere.release.id)).state, "pending", "another task goes on");
    const again = await ask({ task: "tsk_77" });
    assert.ok(again.release);
    // The person says "for this task" to a task that is over. The use is allowed, and nothing is remembered.
    await vault.decide(again.release.id, { allow: "task" }, by);
    assert.ok((await again.reply).ok);
    assert.deepEqual(await vault.grants(), []);
    const ended = (await vault.log()).find((entry) => entry.what === "grant.ended")!;
    assert.deepEqual([ended.grant, ended.task, ended.how], [grant!.id, "tsk_77", "the task ended"]);
    await vault.decide(elsewhere.release.id, { decline: true }, by);
  });

  it("ends with its item", async (t) => {
    const { vault, ask, item } = await asking(t);
    const first = await ask();
    await vault.decide(first.release!.id, { allow: "always" }, by);
    await first.reply;
    await vault.deleteItem(item.id);
    assert.deepEqual(await vault.grants(), []);
    assert.equal((await vault.log()).find((entry) => entry.what === "grant.ended")!.how, "the item was deleted");
  });

  it("can only be made by a keyholder, and only as it was signed", async (t) => {
    const { vault, open, item, ask, problems, store } = await asking(t);
    const waiting = await ask();
    const { answer, grant } = await open.allow(waiting.release!, item, { via: "face", remember: "always" });
    const stranger = await createVaultKeys(OWNER, [{ device: await createDeviceKey("Stranger") }, { recovery: await newRecoveryCode() }], { executors: [await vault.executorKey()], testing: true });
    const forged = (change: Partial<Grant>) => vault.putGrant({ ...grant!, ...change });
    await assert.rejects(forged({ agent: "agt_other" }), { code: "bad_grant" });
    await assert.rejects(forged({ destinations: ["tool:send", "https://example.com"] }), { code: "bad_grant" });
    await assert.rejects(forged({ created_by: stranger.keyholders[0]!.id }), { code: "bad_grant" });
    await assert.rejects(vault.putGrant({} as Grant), { code: "bad_grant" });
    assert.deepEqual(await vault.grants(), []);

    await vault.putGrant(grant!);
    await vault.putGrant(grant!);
    assert.equal((await vault.grants()).length, 1);
    await vault.answer(answer);
    assert.ok((await waiting.reply).ok);

    // Somebody writes one straight into the store. It is there, and it answers nothing.
    await store.update(OWNER, (state) => {
      const other = { ...grant!, id: "grn_writtenin", field: "totp" };
      return { next: { ...state!, grants: { ...state!.grants, [other.id]: other } }, result: undefined };
    });
    const asked = await ask({ field: "totp" });
    assert.ok(asked.release);
    await vault.decide(asked.release.id, { decline: true }, by);
    assert.deepEqual(problems, []);
  });

  it("lets a device answer by itself, and the device checks the grant again", async (t) => {
    const { vault, ask, heard, open, item } = await asking(t);
    // Without the key service among the keyholders, the phone is told which grant covers the release.
    const service = (await vault.keyService())!.id;
    const { removal, vault: next } = await open.removeKeyholder({ remove: [service], keyholders: await vault.keyholders(), items: await vault.items(), add: [{ recovery: await newRecoveryCode() }] });
    await vault.removeKeyholder(removal);
    const locked = await vault.item(item.id);
    const keyholders = await vault.keyholders();

    const first = await ask();
    const { answer, grant } = await next.allow(first.release!, locked, { via: "face", remember: "always" });
    await vault.putGrant(grant!);
    await vault.answer(answer);
    assert.ok((await first.reply).ok);

    const uid = nextUid();
    const second = ask({ uid });
    const event = await heard("release.ask", ({ release }) => release.call === uid);
    assert.equal(event.grant?.id, grant!.id);
    const silent = await next.allowByGrant(event.release, locked, event.grant!, keyholders);
    await vault.answer(silent);
    assert.ok((await (await second).reply).ok);
    assert.equal((await vault.log()).find((entry) => entry.what === "release.allowed")!.how, "grant");

    const other = await ask({ field: "totp" });
    await assert.rejects(next.allowByGrant(other.release!, locked, grant!, keyholders), { code: "bad_grant" });
    const woken = await ask({ ownerStarted: false });
    await assert.rejects(next.allowByGrant(woken.release!, locked, grant!, keyholders), { code: "bad_grant" });
    await assert.rejects(next.allowByGrant({ ...woken.release!, owner_started: true }, locked, grant!, keyholders), { code: "unknown_executor" });
    // A grant the server made up, with a keyholder it made up to go with it.
    const spy = await createVaultKeys(OWNER, [{ device: await createDeviceKey("Phone") }, { recovery: await newRecoveryCode() }], { executors: [event.release.executor], testing: true });
    const later = await ask();
    const forged = await makeGrant({ id: spy.keyholders[0]!.id, key: (await generateSigningPair()).privateKey }, { ...grant!, task: null });
    await assert.rejects(next.allowByGrant(later.release!, locked, forged, [...keyholders, ...spy.keyholders]), { code: "bad_grant" });
    await assert.rejects(next.allowByGrant(later.release!, locked, forged, keyholders), { code: "bad_grant" });
    assert.ok(await next.allowByGrant(later.release!, locked, grant!, [...spy.keyholders, ...keyholders]));
    for (const { release } of [other, woken, later]) await vault.answer(await next.decline(release!, "tap"));
  });

  it("made while a release already waits is offered to the devices for that one", async (t) => {
    const { vault, ask, heard, open, item } = await asking(t);
    const [one, two] = [await ask(), await ask()];
    const { answer, grant } = await open.allow(one.release!, item, { via: "face", remember: "always" });
    await vault.putGrant(grant!);
    const offered = await heard("release.ask", (event) => event.grant !== undefined && event.release.id === two.release!.id);
    assert.equal(offered.grant!.id, grant!.id);
    await vault.answer(answer);
    assert.ok((await one.reply).ok);
    await vault.answer(await open.allow(two.release!, item, { via: "face" }).then((said) => said.answer));
    assert.ok((await two.reply).ok);
  });
});
