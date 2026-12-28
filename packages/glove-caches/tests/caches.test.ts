import assert from "node:assert/strict";
import { describe, it, mock } from "node:test";
import {
  createCaches, extendChain, MemoryCacheStore,
  type CacheChanged, type CacheCommit, type CacheEvent, type CacheStore, type Caches,
} from "../src/index.js";
import { accepted, bill, invoice, markAsPaid, NOW, openShop, PAYMENT, places, records, refused, rows, said, SHOP } from "./support.js";

/** A store that passes everything on, with some of it done in another way. */
function around(store: CacheStore, changed: Partial<CacheStore>): CacheStore {
  return {
    identifier: store.identifier,
    list: (agent) => store.list(agent),
    load: (agent, cache) => store.load(agent, cache),
    receipt: (agent, cache, key) => store.receipt(agent, cache, key),
    commit: (commit) => store.commit(commit),
    remove: (agent, cache) => store.remove(agent, cache),
    events: (agent) => store.events(agent),
    settle: (agent, id) => store.settle(agent, id),
    ...changed,
  };
}

function heardBy(caches: Caches): CacheEvent[] {
  const heard: CacheEvent[] = [];
  caches.watch((event) => void heard.push(event));
  return heard;
}

const upsert = (id: string, more: Record<string, unknown> = {}) => ({ cache: "shop", write: [{ op: "upsert", table: "invoices", row: invoice(id, more) }] });

describe("the event of a change", () => {
  it("is what the specification shows", async () => {
    const { caches } = await openShop();
    await bill(caches, invoice("INV-204"));
    for (let revision = 3; revision <= 11; revision++) accepted(await caches.write(upsert(`INV-${revision}`)));
    const heard = heardBy(caches);
    accepted(await caches.write(markAsPaid("INV-204"), { cause: { kind: "tap", terminal: "trm_4Kq9" }, chain: ["tap:trm_4Kq9:01JG2M8Q4T"] }));
    assert.deepEqual(heard, [{
      kind: "cache.changed",
      id: "shop:12",
      cache: "shop",
      revision: 12,
      changes: [{ table: "invoices", op: "update", id: "INV-204", fields: ["status"] }],
      cause: { kind: "tap", terminal: "trm_4Kq9" },
      chain: ["tap:trm_4Kq9:01JG2M8Q4T"],
      at: "2026-12-26T09:12:01Z",
    }]);
  });

  it("says which fields changed and never what they hold", async () => {
    const { caches } = await openShop();
    const heard = heardBy(caches);
    await bill(caches, invoice("INV-1", { customer: "a secret name" }));
    accepted(await caches.write(upsert("INV-1", { customer: "another secret" })));
    accepted(await caches.write({ cache: "shop", write: [{ op: "delete", table: "invoices", id: "INV-1" }] }));
    assert.deepEqual(heard.map((event) => (event as CacheChanged).changes), [
      [{ table: "invoices", op: "insert", id: "INV-1" }], [{ table: "invoices", op: "update", id: "INV-1", fields: ["customer"] }], [{ table: "invoices", op: "delete", id: "INV-1" }],
    ]);
    assert.doesNotMatch(JSON.stringify(heard), /secret/);
    assert.deepEqual(heard.map((event) => [(event as CacheChanged).cause, (event as CacheChanged).chain]), Array(3).fill([{ kind: "host" }, []]));
  });

  it("comes once for each write that changed something, after it is stored and in order", async () => {
    const { store, caches } = await openShop();
    const stored: Array<[number, number]> = [];
    caches.watch(async (event) => void stored.push([event.revision, (await store.load("kiosk", "shop"))!.revision]));
    const heard = heardBy(caches);
    await Promise.all(Array.from({ length: 10 }, (_, index) => caches.write({ ...upsert(`INV-${index}`), key: `k${index % 5}` })));
    refused(await caches.write(markAsPaid("INV-99")));
    accepted(await caches.write(upsert("INV-0")));
    assert.deepEqual(heard.map((event) => event.revision), [2, 3, 4, 5, 6]);
    for (const [revision, then] of stored) assert.ok(then >= revision, `${revision} was announced while the store was at ${then}`);
  });

  it("of a new design is another kind", async () => {
    const { store, caches } = await openShop({ keepEvents: true });
    const heard = heardBy(caches);
    accepted(await caches.define({ ...SHOP, version: 2, queries: {} }));
    accepted(await caches.define({ ...SHOP, version: 2, queries: {} }));
    refused(await caches.define({ ...SHOP, version: 4 }));
    assert.deepEqual(heard, [{ kind: "cache.designed", id: "shop:2", cache: "shop", revision: 2, version: 2, at: NOW }]);
    assert.deepEqual(await store.events(), [], "playbooks don't see it");
  });
});

describe("watching", () => {
  it("hears what every part of this process does to these caches through one store, and nothing of others", async () => {
    const { store, caches } = await openShop();
    const heard = heardBy(caches);
    const [sameAgent, otherAgent, otherStore] = [createCaches({ store, agent: "kiosk" }), createCaches({ store, agent: "other" }), (await openShop()).caches];
    accepted(await otherAgent.define(SHOP));
    for (const one of [sameAgent, otherAgent, otherStore]) accepted(await one.write(upsert("INV-1")));
    assert.deepEqual(heard.map((event) => event.id), ["shop:2"]);
  });

  it("ends when it is told to", async () => {
    const { caches } = await openShop();
    const heard: string[] = [];
    const listener = (event: CacheEvent) => void heard.push(event.id);
    const stops = [caches.watch(listener), caches.watch(listener)];
    accepted(await caches.write(upsert("INV-1")));
    stops[0]();
    stops[0]();
    accepted(await caches.write(upsert("INV-2")));
    stops[1]();
    accepted(await caches.write(upsert("INV-3")));
    assert.deepEqual(heard, ["shop:2", "shop:2", "shop:3"]);
  });

  it("is done when the write answers, and a listener that fails undoes nothing", async () => {
    const { caches } = await openShop();
    const warned = mock.method(console, "warn", () => {});
    try {
      let done = false;
      caches.watch(() => { throw new Error("no"); });
      caches.watch(async () => { throw new Error("no, later"); });
      caches.watch(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        done = true;
      });
      const reply = accepted(await caches.write(upsert("INV-1")));
      assert.deepEqual([reply.revision, done], [2, true]);
      assert.equal((await records(caches, "invoices")).length, 1);
      assert.deepEqual(warned.mock.calls.map((call) => call.arguments[0]), Array(2).fill("[glove-caches] a listener failed on cache.changed shop:2:"));
    } finally {
      warned.mock.restore();
    }
  });

  it("a listener can write, to this cache too, and wait for it", async () => {
    const { caches } = await openShop();
    caches.watch(async (event) => {
      if (event.kind !== "cache.changed" || event.changes[0].table !== "payments") return;
      const [payment] = await rows(caches, "select invoice from payments where id = :id", { id: event.changes[0].id });
      accepted(await caches.write(markAsPaid(String(payment.invoice))));
    });
    await bill(caches, invoice("INV-204"));
    accepted(await caches.write({ cache: "shop", write: [PAYMENT.write[0]] }));
    assert.equal((await records(caches, "invoices"))[0].status, "paid");
  });
});

describe("a chain", () => {
  it("takes each link once", () => {
    const tap = ["tap:trm_4Kq9:01JG2M8Q4T"];
    const once = extendChain(tap, "playbook:thank");
    assert.deepEqual(once, ["tap:trm_4Kq9:01JG2M8Q4T", "playbook:thank"]);
    assert.equal(extendChain(once!, "playbook:thank"), undefined);
    assert.deepEqual(extendChain(once!, "playbook:other"), [...once!, "playbook:other"]);
    assert.deepEqual(tap.length, 1);
  });

  it("stops two playbooks that set each other off", async () => {
    const { caches } = await openShop();
    await bill(caches, invoice("INV-1"));
    for (const name of ["a", "b"]) {
      // Each answers every change with a change of its own, and would go on for ever.
      caches.watch(async (event) => {
        if (event.kind !== "cache.changed") return;
        const chain = extendChain(event.chain, `playbook:${name}`);
        if (!chain) return;
        accepted(await caches.write(
          { cache: "shop", write: [{ op: "insert", table: "payments", row: { id: chain.join(" > "), invoice: "INV-1", amount: 1, at: NOW } }] },
          { cause: { kind: "playbook", name }, chain },
        ));
      });
    }
    accepted(await caches.write(markAsPaid("INV-1"), { cause: { kind: "tap" }, chain: ["tap:1"] }));
    assert.deepEqual((await records(caches, "payments")).map((record) => record.id), [
      "tap:1 > playbook:a", "tap:1 > playbook:a > playbook:b", "tap:1 > playbook:b", "tap:1 > playbook:b > playbook:a",
    ]);
  });
});

describe("events that are kept", () => {
  it("stay in the store until they are settled", async () => {
    const { store, caches } = await openShop({ keepEvents: true });
    const heard = heardBy(caches);
    accepted(await caches.write({ ...PAYMENT, write: [PAYMENT.write[0]] }, { cause: { kind: "event", id: "e1" }, chain: ["event:e1"] }));
    await bill(caches, invoice("INV-204"));
    accepted(await caches.write({ ...PAYMENT, write: [PAYMENT.write[0]] }));
    assert.deepEqual((await store.events("kiosk")).map(({ event }) => event), heard);
    await store.settle("kiosk", "shop:2");
    assert.deepEqual((await store.events()).map(({ agent, event }) => [agent, event.id]), [["kiosk", "shop:3"]]);
  });

  it("aren't when nobody asked for it", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-204"));
    assert.deepEqual(await store.events(), []);
  });
});

describe("when something goes wrong", () => {
  it("a crash before the commit leaves everything as it was, and the same key goes through afterwards", async () => {
    const memory = new MemoryCacheStore();
    let crash: "before" | "after" | undefined;
    const store = around(memory, {
      async commit(commit) {
        if (crash === "before") throw new Error("the power went out");
        const done = await memory.commit(commit);
        if (crash === "after") throw new Error("the line went dead");
        return done;
      },
    });
    const { caches } = await openShop({ store });
    await bill(caches, invoice("INV-204"));
    const heard = heardBy(caches);
    const before = await memory.load("kiosk", "shop");

    crash = "before";
    await assert.rejects(caches.write(PAYMENT), /the power went out/);
    await assert.rejects(caches.define({ ...SHOP, version: 2, queries: {} }), /the power went out/);
    assert.deepEqual([await memory.load("kiosk", "shop"), heard], [before, []]);
    assert.deepEqual(await records(caches, "payments"), []);

    // It was kept, and only the answer was lost. Sent again, it does nothing twice.
    crash = "after";
    await assert.rejects(caches.write(PAYMENT), /the line went dead/);
    crash = undefined;
    const again = accepted(await caches.write(PAYMENT));
    assert.deepEqual([again.repeated, again.revision], [true, 3]);
    assert.equal((await records(caches, "payments")).length, 1);
    accepted(await caches.write(upsert("INV-205")));
  });

  it("another process that keeps getting in first is waited for, up to a point", async () => {
    const memory = new MemoryCacheStore();
    let rounds = 0;
    const store = around(memory, {
      async commit(commit) {
        if (rounds > 0) {
          rounds--;
          const current = (await memory.load("kiosk", "shop"))!;
          await memory.commit({ agent: "kiosk", cache: "shop", from: current.revision, revision: current.revision + 1, at: commit.at, put: [{ table: "payments", id: `P-${rounds}`, record: { id: `P-${rounds}`, invoice: "x", amount: 1, at: NOW } }], remove: [] });
        }
        return memory.commit(commit);
      },
    });
    const { caches } = await openShop({ store });
    await bill(caches, invoice("INV-204"));

    rounds = 5;
    assert.deepEqual(accepted(await caches.write(markAsPaid("INV-204"))).revision, 8);
    assert.equal((await records(caches, "payments")).length, 5);

    rounds = 1000;
    const busy = refused(await caches.write(upsert("INV-9")));
    assert.deepEqual([busy.reason, said(busy.problems)], ["invalid", [`cache: The cache "shop" is busy: other writes kept getting in first, 20 times over. Nothing was written. Send it again.`]]);
    assert.deepEqual(places(await caches.define({ ...SHOP, version: 2, queries: {} })), ["cache"]);
    rounds = 0;
    assert.equal((await records(caches, "invoices")).length, 1);
    accepted(await caches.write(upsert("INV-9")));
  });

  it("what another process did in between is seen, and an `if` holds against it", async () => {
    const memory = new MemoryCacheStore();
    const elsewhere = createCaches({ store: around(memory, {}), agent: "kiosk" });
    let once = false;
    const store = around(memory, {
      async commit(commit) {
        if (once) {
          once = false;
          accepted(await elsewhere.write(markAsPaid("INV-204")));
        }
        return memory.commit(commit);
      },
    });
    const { caches } = await openShop({ store });
    await bill(caches, invoice("INV-204"));
    once = true;
    const late = refused(await caches.write(markAsPaid("INV-204")));
    assert.deepEqual([late.reason, places(late)], ["condition", ["write[0].if.status"]]);
  });

  it("many writes at once wait for each other, so none is worked out twice", async () => {
    const memory = new MemoryCacheStore();
    let commits = 0;
    const { caches } = await openShop({ store: around(memory, { commit: (commit) => { commits++; return memory.commit(commit); } }) });
    commits = 0;
    const replies = await Promise.all(Array.from({ length: 100 }, (_, index) => caches.write(upsert(`INV-${index}`))));
    assert.deepEqual(replies.map((reply) => reply.ok && reply.revision), Array.from({ length: 100 }, (_, index) => index + 2));
    assert.equal(commits, 100);
  });

  it("a write that fails doesn't hold up the next one", async () => {
    const memory = new MemoryCacheStore();
    let fail = true;
    const store = around(memory, {
      async commit(commit) {
        if (fail && commit.put.length) {
          fail = false;
          throw new Error("once");
        }
        return memory.commit(commit);
      },
    });
    const { caches } = await openShop({ store });
    const [first, second] = await Promise.allSettled([caches.write(upsert("INV-1")), caches.write(upsert("INV-2"))]);
    assert.deepEqual([first.status, second.status], ["rejected", "fulfilled"]);
    assert.deepEqual((await records(caches, "invoices")).map((record) => record.id), ["INV-2"]);
  });
});

describe("the caches of an agent", () => {
  it("are listed by name with their design and how much is in them, and without the records", async () => {
    let now = Date.parse(NOW);
    const { caches } = await openShop({ now: () => new Date(now) });
    accepted(await caches.define({ cache: "books", version: 3, tables: { books: { fields: { id: "text" } } } }));
    now += 60_000;
    await bill(caches, invoice("INV-1"), invoice("INV-2"));
    const list = await caches.list();
    assert.deepEqual(list.map(({ cache, revision, records, created, updated }) => ({ cache, revision, records, created, updated })), [
      { cache: "books", revision: 1, records: { books: 0 }, created: "2026-12-26T09:12:01Z", updated: "2026-12-26T09:12:01Z" },
      { cache: "shop", revision: 2, records: { invoices: 2, payments: 0 }, created: "2026-12-26T09:12:01Z", updated: "2026-12-26T09:13:01Z" },
    ]);
    assert.deepEqual(list[1].definition, await caches.definition("shop"));
    assert.equal(await caches.definition("nope"), undefined);
    assert.equal(await caches.definition("../shop"), undefined);
  });

  it("are nobody else's", async () => {
    const { store, caches } = await openShop();
    await bill(caches, invoice("INV-1"));
    const other = createCaches({ store, agent: "other" });
    assert.deepEqual([other.agent, await other.list(), await other.definition("shop")], ["other", [], undefined]);
    for (const reply of [await other.query({ cache: "shop", query: "unpaid" }), await other.write(upsert("INV-1"))]) assert.deepEqual(places(reply), ["cache"]);
    accepted(await other.define({ cache: "shop", version: 1, tables: { t: { fields: { id: "text" } } } }));
    assert.equal((await records(caches, "invoices")).length, 1);
  });

  it("need a store and an agent", () => {
    assert.throws(() => createCaches({ agent: "a" } as never), /createCaches needs a store/);
    assert.throws(() => createCaches({ store: new MemoryCacheStore(), agent: "" }), /needs the id of the agent/);
  });

  it("follow the clock forwards only", async () => {
    let now = Date.parse(NOW);
    const { caches } = await openShop({ now: () => new Date(now) });
    const heard = heardBy(caches);
    now -= 3_600_000;
    accepted(await caches.write(upsert("INV-1")));
    assert.equal(heard[0].at, NOW);
  });
});

describe("reading", () => {
  /** The shop with ten invoices, in a store that counts what is loaded. */
  async function counted(withInfo: boolean): Promise<{ caches: Caches; loads(): number; memory: MemoryCacheStore }> {
    const memory = new MemoryCacheStore();
    let loads = 0;
    const store = around(memory, {
      load: (agent, cache) => { loads++; return memory.load(agent, cache); },
      ...(withInfo ? { info: (agent: string, cache: string) => memory.info(agent, cache) } : {}),
    });
    const { caches } = await openShop({ store });
    await bill(caches, ...Array.from({ length: 10 }, (_, index) => invoice(`INV-${index}`)));
    loads = 0;
    return { caches, loads: () => loads, memory };
  }

  it("the same revision again loads nothing, when the store can tell that it is the same", async () => {
    const { caches, loads } = await counted(true);
    for (let index = 0; index < 5; index++) accepted(await caches.query({ cache: "shop", query: "unpaid" }));
    accepted(await caches.write(upsert("INV-0", { total: 1 })));
    assert.equal((await rows(caches, "select total from invoices where id = 'INV-0'"))[0].total, 1);
    assert.equal(loads(), 0);
    const plain = await counted(false);
    for (let index = 0; index < 5; index++) accepted(await plain.caches.query({ cache: "shop", query: "unpaid" }));
    assert.equal(plain.loads(), 5);
  });

  it("sees what another process wrote, and a cache that was removed and made again", async () => {
    for (const withInfo of [true, false]) {
      const { caches, memory } = await counted(withInfo);
      accepted(await caches.query({ cache: "shop", query: "unpaid" }));
      const elsewhere = createCaches({ store: around(memory, {}), agent: "kiosk", now: () => new Date("2026-12-27T00:00:00Z") });
      accepted(await elsewhere.write(upsert("INV-0", { total: 7 })));
      assert.equal((await rows(caches, "select total from invoices where id = 'INV-0'"))[0].total, 7);
      await memory.remove("kiosk", "shop");
      assert.deepEqual(places(await caches.query({ cache: "shop", query: "unpaid" })), ["cache"]);
    }
  });

  it("isn't fooled by another cache of the same name and at the same revision", async () => {
    for (const withInfo of [true, false]) {
      const { caches, memory } = await counted(withInfo);
      assert.equal((await records(caches, "invoices")).length, 10);
      await memory.remove("kiosk", "shop");
      const elsewhere = createCaches({ store: around(memory, {}), agent: "kiosk", now: () => new Date("2026-12-27T00:00:00Z") });
      accepted(await elsewhere.define(SHOP));
      accepted(await elsewhere.write(upsert("NEW-1")));
      assert.equal(accepted(await caches.query({ cache: "shop", query: "unpaid" })).revision, 2);
      assert.deepEqual((await records(caches, "invoices")).map((record) => record.id), ["NEW-1"]);
    }
  });

  it("a write that failed leaves no trace in what is read", async () => {
    const { caches } = await counted(true);
    refused(await caches.write({ cache: "shop", write: [{ op: "update", table: "invoices", id: "INV-0", set: { total: 1 } }, { op: "delete", table: "invoices", id: "nope" }] }));
    assert.deepEqual(await rows(caches, "select count(*) as n from invoices where total = 1"), [{ n: 0 }]);
  });
});

it("a commit says which rows changed, and not the whole cache", async () => {
  const memory = new MemoryCacheStore();
  const commits: CacheCommit[] = [];
  const { caches } = await openShop({ store: around(memory, { commit: (commit) => { commits.push(commit); return memory.commit(commit); } }), keepEvents: true });
  await bill(caches, invoice("INV-1"), invoice("INV-2"));
  commits.length = 0;
  const cause = { kind: "turn" };
  accepted(await caches.write({ cache: "shop", key: "k", write: [{ op: "update", table: "invoices", id: "INV-1", set: { total: 5 } }, { op: "delete", table: "invoices", id: "INV-2" }] }, { cause, chain: ["turn:1"] }));
  const changes = [{ table: "invoices", op: "update", id: "INV-1", fields: ["total"] }, { table: "invoices", op: "delete", id: "INV-2" }];
  assert.deepEqual(commits, [{
    agent: "kiosk", cache: "shop", from: 2, revision: 3, at: NOW,
    put: [{ table: "invoices", id: "INV-1", record: { id: "INV-1", customer: "Ann", total: 5, due: "2026-12-30", status: "unpaid", paid_at: null } }],
    remove: [{ table: "invoices", id: "INV-2" }],
    receipt: { key: "k", at: NOW, reply: { ok: true, revision: 3, changes } },
    event: { kind: "cache.changed", id: "shop:3", cache: "shop", revision: 3, changes, cause, chain: ["turn:1"], at: NOW },
  }]);
});
