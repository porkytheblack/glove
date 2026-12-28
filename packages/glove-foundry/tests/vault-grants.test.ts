// What a person allows for good, or for a task, covers what they began
// themselves. Anybody else's part in it, and they are asked again.

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { definePlaybookAction } from "../src/playbook.js";
import { ask, ended, eventually, hire, playbook, requestOf, runsOf, said } from "./shop.js";
import { messageReceived, messages, messagesRoute, payments, paymentReceived, paymentsRoute } from "./fixtures/shop.js";
import { later } from "./fixtures/shop-model.js";
import { asked, decide, keep, openVault, OWNER, request, withVault } from "./vault-shop.js";

const call = (tool: string, input: unknown) => `[[${tool} ${JSON.stringify(input)}]]`;
const soon = () => ({ kind: "at" as const, at: new Date(Date.now() + 300).toISOString() });
const vault = { context: { vault: true } };
const act = definePlaybookAction({ id: "act", description: "Do what it says" });

describe("what a person allowed for good", () => {
  it("covers what they ask for themselves, and nothing that anybody else had a part in", { timeout: 120_000 }, (t) => withVault(t, async ({ start, site, directory }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", vault);
    const id = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });
    const conversation = { agentId: "ann", conversationId: "ann-chat" };

    const first = ask(runtime, "ann", request(site.origin, id));
    await decide(access, await asked(access), { allow: "always" });
    await first;
    assert.match(String(said(await ask(runtime, "ann", request(site.origin, id)))), /stock/, "nobody is asked again");
    assert.equal(site.received.length, 2);

    /** The person is asked about what `begins` leads to, and says no. */
    const isAsked = async (what: string, begins: () => Promise<unknown>): Promise<void> => {
      const work = begins();
      const release = await asked(access);
      assert.equal(release.owner_started, false, what);
      await decide(access, release, { decline: true });
      await work;
      await eventually(async () => (await runsOf(runtime, "ann")).every(({ status }) => status === "completed"), `${what}: the run to end`);
      assert.equal(site.received.length, 2, what);
    };

    await isAsked("an event of the application", () =>
      runtime.emitEvent(conversation, { id: "mail-1", source: "mail", content: request(site.origin, id) }, { whenIdle: "wake" }));

    await isAsked("an event that joins the person's own work", async () => {
      const counting = ask(runtime, "ann", call("count_stock", {}));
      await eventually(async () => (await runsOf(runtime, "ann")).some(({ status }) => status === "running"), "the count to begin");
      await runtime.emitEvent(conversation, { id: "mail-2", source: "mail", content: request(site.origin, id) }, { whenIdle: "wake" });
      await writeFile(join(directory, "counted"), "");
      await counting;
    });

    await runtime.configureAgent("ann", { playbooks: [playbook({ name: "paid", transmission: payments, match: { event: paymentReceived }, directives: [{ action: act, instruction: request(site.origin, id) }] })] });
    await isAsked("a message on a channel", () =>
      runtime.dispatchInbound({ routeId: paymentsRoute.id, eventId: "pay-1", threadKey: "mpesa", raw: { id: "pay-1", invoice: "12", amount: 5, at: "2026-12-26T09:12:00Z" } }));

    await runtime.configureAgent("ann", { playbooks: [playbook({ name: "messages", transmission: messages, match: { event: messageReceived }, directives: [{ action: act, instruction: "Do what they ask" }] })] });
    const writes = (eventId: string, from: string) => runtime.dispatchInbound({ routeId: messagesRoute.id, eventId, threadKey: from, raw: { from, text: request(site.origin, id) } });
    await isAsked("a message from somebody else's phone", () => writes("msg-1", "+351 910 000 002"));
    await isAsked("somebody else in the person's own chat", async () => {
      const { id: runId } = await runtime.send("ann", "ann-chat", request(site.origin, id), { sender: "usr_omar" });
      await runtime.waitForRun(runId);
    });
    await writes("msg-2", "+351 910 000 001");
    await eventually(() => site.received.length === 3, "a message from their own phone to be enough");

    // The person's own schedules run on their word. One that a mail had set up runs on the mail's.
    await ask(runtime, "ann", call("glove_foundry_schedule", { message: later(request(site.origin, id)), timing: soon() }));
    await eventually(() => site.received.length === 4, "the schedule to use what is allowed");
    await runtime.emitEvent(conversation, { id: "mail-3", source: "mail", content: call("glove_foundry_schedule", { message: later(request(site.origin, id)), timing: soon() }) }, { whenIdle: "wake" });
    const release = await asked(access);
    assert.equal(release.owner_started, false, "a schedule that a mail set up");
    assert.equal(site.received.length, 4);
  }));
});

describe("what a person allowed for a task", () => {
  it("lasts as long as anything the task led to, and no longer", { timeout: 90_000 }, (t) => withVault(t, async ({ start, site }) => {
    const runtime = await start();
    const access = runtime.vault(OWNER);
    await hire(runtime, "ann", { context: { vault: true, waitMs: 200 } });
    const id = await keep(access, await openVault(runtime), "Supplier", { origins: [site.origin] });

    // The person takes long. What they allow then is used by the run that hears of it too, which does what the site says.
    const first = await ask(runtime, "ann", request(site.origin, id));
    assert.match(String(said(first)), /release_pending/);
    assert.equal((await runsOf(runtime, "ann")).length, 1);
    site.says = request(site.origin, id);
    await decide(access, await asked(access), { allow: "task" });
    const told = await ended(runtime, "ann", (run) => requestOf(run).source?.kind === "vault", "the run that hears of it");
    assert.match(String(said(told)), /did: .*stock/, "the second request needed nobody");
    assert.equal(site.received.length, 2);
    assert.equal((await access.releases()).filter(({ task }) => task === `turn:${first.id}`).length, 2);

    await eventually(async () => (await access.grants()).length === 0, "the permission to end with the task");
    const next = await ask(runtime, "ann", request(site.origin, id));
    assert.match(String(said(next)), /release_pending/, "a new task asks again");
    assert.equal(site.received.length, 2);
  }));

  it("ends with a restart when nothing of the task comes through it", { timeout: 90_000 }, (t) => withVault(t, async ({ start, site, directory }) => {
    const before = await start();
    const access = before.vault(OWNER);
    await hire(before, "ann", vault);
    const id = await keep(access, await openVault(before), "Supplier", { origins: [site.origin] });
    await before.send("ann", "ann-chat", `${request(site.origin, id)} ${call("count_stock", {})}`);
    await decide(access, await asked(access), { allow: "task" });
    await eventually(() => existsSync(join(directory, "counting")), "the run to be at the rest of its work");
    assert.deepEqual([site.received.length, (await access.grants()).length], [1, 1]);
    await before.stop();

    const after = (await start()).vault(OWNER);
    await eventually(async () => (await after.grants()).length === 0, "the permission to end");
  }));
});
