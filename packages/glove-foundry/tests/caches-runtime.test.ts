import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { createCaches, type CacheOperation } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";
import { cacheChangePredicate, cacheChangedEvent, cacheTransmission } from "../src/cache-transmission.js";
import { definePlaybookAction } from "../src/playbook.js";
import type { FoundryRuntime } from "../src/runtime.js";
import { definePlaybookSubscription } from "../src/subscription.js";
import shopkeeper from "./fixtures/shop-agents/shopkeeper/agent.js";
import { paymentReceived, payments, paymentsRoute } from "./fixtures/shop.js";
import { ann, ask, DESIGN, ended, eventually, hire, logged, omar, open, playbook, requestOf, runsOf, said, withShop } from "./shop.js";

const look = definePlaybookAction({ id: "look" });

/** What a payment changes: it is noted, and its invoice is paid if it wasn't. */
const BOOK_PAYMENT: CacheOperation[] = [
  { op: "insert", table: "payments", row: { id: "{{$event.id}}", invoice: "{{$event.invoice}}", amount: "{{$event.amount}}" } },
  { op: "update", table: "invoices", id: "{{$event.invoice}}", set: { status: "paid", paid_at: "{{$event.at}}" }, if: { status: "unpaid" } },
];
const onPayment = { transmission: payments, match: { event: paymentReceived, routes: [paymentsRoute] }, caches: [{ cache: "shop", write: BOOK_PAYMENT }] };

/** Follows invoices that were paid. */
const onPaid = playbook({
  name: "thank-them", transmission: cacheTransmission,
  match: { event: cacheChangedEvent, predicate: { definition: cacheChangePredicate, parameters: { cache: "shop", table: "invoices", op: "update", field: "status" } } },
  directives: [{ action: look, instruction: "Thank the customer." }],
});

async function withInvoices(runtime: FoundryRuntime, id: string): Promise<void> {
  const made = await runtime.caches.define(id, DESIGN);
  assert.ok(made.ok, JSON.stringify(made));
  const reply = await runtime.caches.write(id, { cache: "shop", write: [
    { op: "insert", table: "invoices", row: { id: "INV-1", customer: "Amina", total: 4200 } },
    { op: "insert", table: "invoices", row: { id: "INV-2", customer: "Baraka", total: 900 } },
  ] });
  assert.equal(reply.ok, true);
}

const unpaid = async (runtime: FoundryRuntime, id: string) => {
  const reply = await runtime.caches.query(id, { cache: "shop", query: "unpaid" });
  assert.ok(reply.ok);
  return reply.rows.map((row) => row.id);
};

const pay = (runtime: FoundryRuntime, id: string, invoice: string) => runtime.dispatchInbound({
  routeId: paymentsRoute.id, eventId: id, threadKey: "mpesa", raw: { id, invoice, amount: 4200, at: "2026-12-26T09:12:00Z" },
});

const heardOfCache = (run: Parameters<typeof requestOf>[0]) => requestOf(run).source?.provider === "cache";

test("a playbook writes what an event says without starting anybody, once for each event", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann", { playbooks: [playbook({ name: "payment-received", ...onPayment })] });
    await withInvoices(runtime, "ann");
    assert.deepEqual(await pay(runtime, "PAY-1", "INV-1"), []);
    assert.deepEqual(await unpaid(runtime, "ann"), ["INV-2"]);
    await pay(runtime, "PAY-1", "INV-1");
    const kept = await runtime.caches.query("ann", { cache: "shop", sql: "SELECT id, amount FROM payments" });
    assert.deepEqual(kept.ok && kept.rows, [{ id: "PAY-1", amount: 4200 }]);
    assert.equal((await runsOf(runtime, "ann")).length, 0);
    assert.equal(logged(runtime, "playbook.cache-written").length, 1);
    assert.deepEqual(logged(runtime, "transmission.dispatched").map(({ deliveries }) => (deliveries as Array<{ runId?: string }>).map(({ runId }) => runId)), [[undefined]]);
  });
});

test("a write that is refused starts the agent with the event and the reason", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann", { playbooks: [playbook({ name: "payment-received", ...onPayment })] });
    await withInvoices(runtime, "ann");
    await pay(runtime, "PAY-1", "INV-1");
    // The same invoice again, by another payment.
    const [run] = await pay(runtime, "PAY-2", "INV-1");
    const done = await runtime.waitForRun(run!.id, { timeoutMs: 30_000 });
    assert.match(String(said(done!)), /PAY-2[\s\S]*<cache-writes [\s\S]*<write playbook="[^"]*payment-received[^"]*" cache="shop" status="refused">[^<]*status[^<]*<\/write>/);
    const kept = await runtime.caches.query("ann", { cache: "shop", sql: "SELECT id FROM payments" });
    assert.deepEqual(kept.ok && kept.rows, [{ id: "PAY-1" }], "nothing of a refused write is there");
    assert.equal(logged(runtime, "playbook.cache-refused").length, 1);
  });
});

test("a playbook with both writes first, and the agent finds it done", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann", { playbooks: [playbook({ name: "payment-received", ...onPayment, directives: [{ action: look, instruction: "Say thanks." }] })] });
    await withInvoices(runtime, "ann");
    const [run] = await pay(runtime, "PAY-1", "INV-1");
    assert.deepEqual(await unpaid(runtime, "ann"), ["INV-2"]);
    const done = await runtime.waitForRun(run!.id, { timeoutMs: 30_000 });
    assert.match(String(said(done!)), /Say thanks\.[\s\S]*cache="shop" status="done"\/>/);
    assert.equal(requestOf(done!).chain?.[0], "event:payments-inbound:PAY-1");
  });
});

test("changes in a cache come back as an event that playbooks follow, and never twice in one chain", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann", { playbooks: [playbook({ name: "payment-received", ...onPayment }), onPaid] });
    await withInvoices(runtime, "ann");
    await pay(runtime, "PAY-1", "INV-1");
    const thanks = await ended(runtime, "ann", heardOfCache, "the run that follows the payment");
    assert.match(String(said(thanks)), /Thank the customer\./);
    assert.match(String(said(thanks)), /INV-1/);
    const { chain, source } = requestOf(thanks);
    assert.equal(chain?.[0], "event:payments-inbound:PAY-1");
    assert.deepEqual(chain?.slice(1).map((link) => link.replace(/^playbook:ann:.*(payment-received|thank-them).*$/, "$1")), ["payment-received", "thank-them"]);
    assert.deepEqual([source?.kind, source?.id, source?.threadKey], ["transmission", "cache", "shop"]);
    assert.equal(thanks.conversationId, "transmission:cache:ann:shop");
    assert.equal((await runsOf(runtime, "ann")).length, 1, "new invoices and payments aren't what it follows");

    // Told of one, the agent settles the other. That is its own doing, so it isn't told of it.
    await runtime.send("ann", "ann-chat", '[[glove_cache_write {"cache": "shop", "write": [{"op": "update", "table": "invoices", "id": "INV-2", "set": {"status": "paid"}}]}]]');
    const second = await ended(runtime, "ann", (run) => heardOfCache(run) && run.id !== thanks.id, "the run that follows what a turn did");
    assert.match(requestOf(second).chain?.[0] ?? "", /^turn:/);
    assert.equal(requestOf(second).source?.outside, undefined);
  });
});

test("an agent that changes what it was told of doesn't set itself off again", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    const again = '[[glove_cache_write {"cache": "shop", "write": [{"op": "update", "table": "invoices", "id": "INV-2", "set": {"status": "paid"}}]}]]';
    await hire(runtime, "ann", { playbooks: [playbook({
      name: "tidy", transmission: cacheTransmission,
      match: { predicate: { definition: cacheChangePredicate, parameters: { op: "update" } } },
      directives: [{ action: look, instruction: again }],
    })] });
    await withInvoices(runtime, "ann");
    await runtime.caches.write("ann", { cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-1", set: { total: 4300 } }] });
    const tidied = await ended(runtime, "ann", heardOfCache, "the run that tidies");
    assert.match(String(said(tidied)), /^did: .*"success"/);
    const [stopped] = await eventually(() => { const events = logged(runtime, "playbook.chain-stopped"); return events.length ? events : null; }, "the chain to be stopped");
    assert.match(String(stopped!.playbookId), /tidy/);
    assert.equal((await runsOf(runtime, "ann")).length, 1);
    assert.deepEqual(await unpaid(runtime, "ann"), ["INV-1"]);
  });
});

test("a tap changes records without waking the agent, and terminals that show them follow", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann", { playbooks: [onPaid] });
    await withInvoices(runtime, "ann");
    const list = `
title: Unpaid invoices
rows:
  unpaid: {cache: shop, query: unpaid}
tabs:
  - id: unpaid
    label: Unpaid
    list:
      from: unpaid
      title: "{{$item.customer}}"
      buttons:
        - id: paid
          label: Mark as paid
          on_tap:
            - {op: write, cache: shop, write: [{op: update, table: invoices, id: "{{$item.id}}", set: {status: paid}, if: {status: unpaid}}]}
`;
    const terminal = await open(runtime, "ann", list);
    const other = await open(runtime, "ann", list);
    const customers = async (id: string) => (await runtime.terminals.read(id, ann)).document.tabs![0]!.list!.items!.map(({ title }) => title);
    assert.deepEqual(await customers(terminal.id), ["Amina", "Baraka"]);

    const reply = await runtime.terminals.act(terminal.id, { key: "tap-1", revision: terminal.revision, acts: [{ act: "tap", tab: "unpaid", button: "paid", item: "INV-1" }] }, omar);
    assert.equal(reply.outcome, "done");
    assert.deepEqual(await unpaid(runtime, "ann"), ["INV-2"]);
    await eventually(async () => (await customers(other.id)).join() === "Baraka", "the other terminal to follow");

    // Nobody was woken by the tap. The playbook that follows the invoices was, and it knows that somebody outside began it.
    const run = await ended(runtime, "ann", heardOfCache, "the run that follows the change");
    assert.equal(requestOf(run).source?.outside, true);
    assert.equal(requestOf(run).chain?.[0], `tap:${terminal.id}:tap-1`);
    assert.equal((await runsOf(runtime, "ann")).filter((item) => requestOf(item).source?.kind === "terminal").length, 0);
  });
});

test("changes that nobody heard of are followed after a restart", async () => {
  await withShop(async ({ directory, start }) => {
    const first = await start();
    await hire(first, "ann", { playbooks: [onPaid] });
    await withInvoices(first, "ann");
    await first.stop();
    const gone = createCaches({ store: new FileCacheStore({ directory: join(directory, "caches") }), agent: "ann", keepEvents: true });
    await gone.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-1", set: { status: "paid" } }] });

    const second = await start();
    const run = await ended(second, "ann", heardOfCache, "the run that follows it");
    assert.match(String(said(run)), /INV-1/);
    await second.stop();
    const third = await start();
    await new Promise((resolveWait) => setTimeout(resolveWait, 500));
    assert.equal((await runsOf(third, "ann")).length, 0, "and only once");
  });
});

test("a design that an open terminal couldn't live with is refused, in a run and here", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    await withInvoices(runtime, "ann");
    await open(runtime, "ann", `
title: Unpaid invoices
rows:
  unpaid: {cache: shop, query: unpaid}
tabs:
  - id: unpaid
    label: Unpaid
    list: {from: unpaid, title: "{{$item.customer}}"}
`);
    const next = { ...DESIGN, version: 2, queries: {} };
    const here = await runtime.caches.define("ann", next);
    assert.equal(here.ok, false);
    assert.match(JSON.stringify(here), /Unpaid invoices/);
    const run = await ask(runtime, "ann", `[[glove_cache_define ${JSON.stringify(next)}]]`);
    assert.match(String(said(run)), /"status":"error"[\s\S]*Unpaid invoices/);
    assert.equal((await runtime.caches.definition("ann", "shop"))?.version, 1);
  });
});

test("the application reads, changes and removes the caches of an agent", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann");
    await hire(runtime, "ben");
    await withInvoices(runtime, "ann");
    assert.deepEqual((await runtime.caches.list("ann")).map(({ cache }) => cache), ["shop"]);
    assert.deepEqual(await runtime.caches.list("ben"), [], "each agent has its own");
    await assert.rejects(runtime.caches.define("nobody", DESIGN), /"nobody" was not found/);
    assert.equal(await runtime.caches.remove("ann", "shop"), true);
    assert.equal(await runtime.caches.remove("ann", "shop"), false);
    assert.equal(await runtime.caches.definition("ann", "shop"), undefined);
  });
});

test("a run that stores its own instance keeps what its playbooks write", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    await hire(runtime, "ann", { playbooks: [playbook({ name: "payment-received", ...onPayment })] });
    await withInvoices(runtime, "ann");
    await ask(runtime, "ann", '[[rename_shop {"name": "Ann & Co"}]]');
    const [agent] = await runtime.listAgentInstances();
    assert.equal(agent!.name, "Ann & Co");
    assert.deepEqual(agent!.playbooks[0]?.caches, onPayment.caches);
    await pay(runtime, "PAY-1", "INV-1");
    assert.deepEqual(await unpaid(runtime, "ann"), ["INV-2"]);
  });
});

test("a playbook that could never work is refused when it is given", async () => {
  await withShop(async ({ start }) => {
    const runtime = await start();
    const follow = (parameters: Record<string, unknown>) => playbook({ name: "follow", transmission: cacheTransmission, match: { predicate: { definition: cacheChangePredicate, parameters } }, directives: [{ action: look, instruction: "Look." }] });
    await assert.rejects(hire(runtime, "ann", { playbooks: [follow({ tabel: "invoices" })] }), /There is no parameter "tabel"\. A change is chosen by cache, table, op, field\./);
    await assert.rejects(hire(runtime, "ann", { playbooks: [follow({ table: 3 })] }), /"table" has to be text/);
    await assert.rejects(hire(runtime, "ann", { playbooks: [{ ...onPaid, match: { routeIds: ["payments-inbound"] } }] }), /come by no route/);
    assert.throws(() => playbook({ name: "nothing", transmission: payments }), /must define an action directive, or a write to a cache/);
    assert.throws(() => playbook({ name: "odd", transmission: payments, caches: [{ cache: "shop", write: [{ op: "add" } as never] }] }), /must be a list of writes/);
    await assert.rejects(runtime.putPlaybookSubscription(definePlaybookSubscription({
      id: "everybody", workspaceId: "acme", playbook: onPaid, targets: [{ agent: shopkeeper, provisioning: { mode: "singleton" }, installations: [], context: {} }],
    })), /give the playbook to that agent/);
  });
});
