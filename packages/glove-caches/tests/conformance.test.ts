// "A host with caches", from the conformance checklist of the specification.
// Each test is one line of it, on a small host that has terminals open and
// playbooks that listen. The rules themselves are tested one by one elsewhere.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkCacheWrite, createCaches, extendChain, MemoryCacheStore, type CacheEvent, type Caches, type CacheStore } from "../src/index.js";
import { accepted, bill, invoice, markAsPaid, NOW, openShop, PAYMENT, places, records, refused, said, SHOP } from "./support.js";

/** A terminal that is open: the query whose records fill it, and what it shows now. */
interface Terminal {
  readonly title: string;
  readonly cache: string;
  readonly query: string;
  readonly args?: Record<string, unknown>;
  rows: unknown;
  revision: number;
}

/** What a host does with terminals: it fills them, keeps them up to date, and won't let a new design break them. */
class Screens {
  readonly open: Terminal[] = [];
  readonly checkDesign = async (next: { queries: Readonly<Record<string, unknown>>; cache: string }) =>
    this.open.filter(({ cache, query }) => cache === next.cache && !next.queries[query]).map(({ title, query }) => `The terminal "${title}" is open and shows the query "${query}".`);

  async show(caches: Caches, title: string, query: string, args?: Record<string, unknown>): Promise<Terminal> {
    const terminal: Terminal = { title, cache: "shop", query, ...(args ? { args } : {}), rows: undefined, revision: 0 };
    this.open.push(terminal);
    await this.fill(caches, terminal);
    return terminal;
  }

  async fill(caches: Caches, terminal: Terminal): Promise<void> {
    const { cache, query, args } = terminal;
    const { rows } = accepted(await caches.query({ cache, query, ...(args ? { args } : {}) }));
    if (JSON.stringify(rows) === JSON.stringify(terminal.rows)) return;
    terminal.rows = rows;
    terminal.revision++;
  }

  follow(caches: Caches): void {
    caches.watch(async (event) => {
      for (const terminal of this.open) if (terminal.cache === event.cache) await this.fill(caches, terminal);
    });
  }
}

/** The playbook of the specification, `payment-received`, as it is written down. */
const PAYMENT_RECEIVED = {
  playbook: "payment-received",
  match: { event: "received" },
  caches: [{
    cache: "shop",
    write: [
      { op: "insert", table: "payments", row: { id: "{{$event.id}}", invoice: "{{$event.reference}}", amount: "{{$event.amount}}", at: "{{$event.at}}" } },
      { op: "update", table: "invoices", id: "{{$event.reference}}", set: { status: "paid", paid_at: "{{$event.at}}" }, if: { status: "unpaid" } },
    ],
  }],
};

/** Put the values of an event where a playbook has holes for them. */
function filled(template: unknown, event: Record<string, unknown>): unknown {
  if (typeof template === "string") return /^\{\{\$event\.(\w+)\}\}$/.test(template) ? event[template.slice(9, -2)] : template;
  if (Array.isArray(template)) return template.map((entry) => filled(entry, event));
  if (template && typeof template === "object") return Object.fromEntries(Object.entries(template).map(([name, value]) => [name, filled(value, event)]));
  return template;
}

describe("a host with caches", () => {
  it("a write happens whole or not at all, and the same key writes once", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-204"));
    const before = await store.load("kiosk", "shop");
    // The payment fits and the invoice isn't there, so neither is written.
    refused(await caches.write({ ...PAYMENT, write: [PAYMENT.write[0], { ...PAYMENT.write[1], id: "INV-999" }] }));
    assert.deepEqual(await store.load("kiosk", "shop"), before);

    const [first, second] = await Promise.all([caches.write(PAYMENT), createCaches({ store, agent: "kiosk" }).write(PAYMENT)]);
    assert.deepEqual([accepted(first).repeated, accepted(second).repeated], [undefined, true]);
    assert.deepEqual(accepted(first).changes, accepted(second).changes);
    assert.equal((await records(caches, "payments")).length, 1);
  });

  it("a record that doesn't fit its table is refused, with the record and the field", async () => {
    const { caches } = await openShop();
    const { problems } = refused(await caches.write({ cache: "shop", write: [{ op: "insert", table: "invoices", row: invoice("INV-1", { total: "a lot", colour: "red" }) }] }));
    assert.deepEqual(problems.map(({ table, id, field }) => [table, id, field]), [["invoices", "INV-1", "colour"], ["invoices", "INV-1", "total"]]);
    assert.deepEqual(await records(caches, "invoices"), []);
  });

  it("queries only read, and their arguments are passed as values", async () => {
    const { caches } = await openShop();
    await bill(caches, invoice("INV-1"));
    assert.deepEqual(places(await caches.query({ cache: "shop", sql: "delete from invoices" })), ["sql"]);
    assert.deepEqual(places(await caches.define({ ...SHOP, version: 2, queries: { wipe: { sql: "delete from invoices" } } })), ["queries.wipe.sql"]);
    assert.deepEqual(accepted(await caches.query({ cache: "shop", sql: "select id from invoices where customer = :who", args: { who: "Ann' or '1'='1" } })).rows, []);
    assert.deepEqual(places(await caches.query({ cache: "shop", query: "due_by", args: { day: "2099-01-01' or '1'='1" } })), ["args.day"]);
    assert.equal((await records(caches, "invoices")).length, 1);
  });

  it("open terminals follow the records they show", async () => {
    const screens = new Screens();
    const { caches } = await openShop({ checkDesign: screens.checkDesign });
    screens.follow(caches);
    await bill(caches, invoice("INV-204", { due: "2026-12-30" }), invoice("INV-205", { customer: "Ben", total: 80, due: "2027-02-01" }));
    const unpaid = await screens.show(caches, "Unpaid invoices", "unpaid");
    const soon = await screens.show(caches, "Due this year", "due_by", { day: "2026-12-31" });

    // The button on the first screen changes both, and the write is done once they show it.
    accepted(await caches.write(markAsPaid("INV-204"), { cause: { kind: "tap", terminal: "trm_4Kq9" }, chain: ["tap:trm_4Kq9:01JG2M8Q4T"] }));
    assert.deepEqual([unpaid.rows, unpaid.revision], [[{ id: "INV-205", customer: "Ben", total: "KES 80", due: "2027-02-01" }], 2]);
    assert.deepEqual([soon.rows, soon.revision], [[], 2]);
    // A change to what neither shows leaves both as they are.
    accepted(await caches.write({ cache: "shop", write: [PAYMENT.write[0]] }));
    assert.deepEqual([unpaid.revision, soon.revision], [2, 2]);

    // A design that would stop them is refused while they are open, and one that changes what they show is shown.
    const { unpaid: _, ...others } = SHOP.queries;
    assert.deepEqual(said(refused(await caches.define({ ...SHOP, version: 2, queries: others })).problems), [`definition: The terminal "Unpaid invoices" is open and shows the query "unpaid".`]);
    accepted(await caches.define({ ...SHOP, version: 2, queries: { ...SHOP.queries, unpaid: { sql: "select id from invoices where status = 'unpaid'" } } }));
    assert.deepEqual([unpaid.rows, unpaid.revision, soon.revision], [[{ id: "INV-205" }], 3, 2]);
  });

  it("no playbook runs twice in one chain", async () => {
    const { store, caches } = await openShop({ keepEvents: true });
    await bill(caches, invoice("INV-204"));
    await settleAll(store);
    const ran: string[] = [];

    /** One playbook answers a payment from outside. The other answers every change to the cache, with a change. */
    const playbooks: Record<string, (event: Record<string, unknown>) => unknown> = {
      "payment-received": (event) => event.event === "received" ? filled(PAYMENT_RECEIVED.caches[0], event) : undefined,
      "add-a-copy": (event) => event.event === "changed" ? { cache: "shop", write: [{ op: "insert", table: "invoices", row: invoice(`copy of ${event.id}`) }] } : undefined,
    };
    /** Run what matches, with a key of the event and the playbook, and never one that the chain has already. */
    const dispatch = async (event: Record<string, unknown>, chain: ReadonlyArray<string>): Promise<void> => {
      for (const [name, writes] of Object.entries(playbooks)) {
        const write = writes(event);
        const longer = write ? extendChain(chain, `playbook:${name}`) : undefined;
        if (!longer) continue;
        ran.push(name);
        accepted(await caches.write({ ...write as object, key: `cache:${event.id}:${name}` }, { cause: { kind: "playbook", name }, chain: longer }));
      }
    };
    /** Hand the kept changes on as events, as a host does that hears of them from the store. */
    const handOn = async (): Promise<void> => {
      for (let kept = await store.events("kiosk"); kept.length; kept = await store.events("kiosk")) {
        for (const { event } of kept) {
          await dispatch({ event: "changed", id: event.id }, event.chain);
          await store.settle("kiosk", event.id);
        }
      }
    };

    const payment = { event: "received", id: "P-8842", reference: "INV-204", amount: "4200", at: "2026-12-26T12:12:00+03:00" };
    await dispatch(payment, [`event:${payment.id}`]);
    await handOn();
    assert.deepEqual(ran, ["payment-received", "add-a-copy"]);
    assert.deepEqual(await records(caches, "payments"), [{ id: "P-8842", invoice: "INV-204", amount: 4200, at: "2026-12-26T09:12:00Z" }]);

    // The same event arriving again writes nothing, so nothing follows from it.
    const heard: CacheEvent[] = [];
    caches.watch((event) => void heard.push(event));
    await dispatch(payment, [`event:${payment.id}`]);
    await handOn();
    assert.deepEqual([ran.length, heard], [3, []]);
  });

  it("a change of design that could lose records is refused without its step", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-204"));
    const before = await store.load("kiosk", "shop");
    const { payments: _, ...withoutPayments } = SHOP.tables;
    const { paid_at: __, ...withoutPaidAt } = SHOP.tables.invoices.fields;
    for (const tables of [withoutPayments, { ...SHOP.tables, invoices: { fields: withoutPaidAt } }, { ...SHOP.tables, invoices: { fields: { ...SHOP.tables.invoices.fields, total: "integer" } } }]) {
      refused(await caches.define({ ...SHOP, version: 2, tables }));
      assert.deepEqual(await store.load("kiosk", "shop"), before);
    }
    accepted(await caches.define({ ...SHOP, version: 2, tables: withoutPayments, steps: [{ op: "drop", table: "payments" }] }));
  });
});

it("a playbook and a button can be checked before they are kept", async () => {
  const { caches } = await openShop();
  const definition = (await caches.definition("shop"))!;
  assert.deepEqual(checkCacheWrite(definition, PAYMENT_RECEIVED.caches[0]), []);
  assert.deepEqual(checkCacheWrite(definition, markAsPaid("{{$item.id}}")), []);
  const [problem] = checkCacheWrite(definition, { cache: "shop", write: [{ op: "update", table: "invoices", id: "{{$item.id}}", set: { state: "paid" } }] });
  assert.equal(problem.at, "write[0].set.state");
});

it("a playbook whose write is refused says why, so the host can start an agent with it", async () => {
  const { caches } = await openShop({ now: () => new Date(NOW) });
  const event = { id: "P-1", reference: "INV-404", amount: "4200", at: "yesterday" };
  const reply = refused(await caches.write(filled(PAYMENT_RECEIVED.caches[0], event)));
  assert.deepEqual([reply.reason, said(reply.problems)], ["invalid", [
    `write[0].row.at: Give a moment with its zone, such as 2026-12-26T09:12:00Z. This is "yesterday".`,
    `write[1].id: There is no record "INV-404" in "invoices". Use insert or upsert to add one.`,
    `write[1].set.paid_at: Give a moment with its zone, such as 2026-12-26T09:12:00Z. This is "yesterday".`,
  ]]);
  assert.deepEqual(await records(caches, "payments"), []);
});

async function settleAll(store: CacheStore): Promise<void> {
  for (const { agent, event } of await store.events()) await store.settle(agent, event.id);
}

it("the memory store is one a host has to ask for", () => {
  assert.throws(() => createCaches({ agent: "kiosk" } as never), /needs a store/);
  assert.match(new MemoryCacheStore().identifier, /memory/);
});
