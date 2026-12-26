// What every store has to do. Give `storeContract` a way to make an empty store
// and run the file with `node --test`. It isn't part of what is published, so
// import it by its path, or copy it next to your adapter:
//
//   import { storeContract } from "../../glove-caches/tests/store-contract.js";
//   storeContract("PostgresCacheStore", { create: async () => { await clear(pool); return new PostgresCacheStore(pool); } });

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createCaches,
  type CacheChanged, type CacheCommit, type CacheDefinition, type CacheReceipt, type CacheStore,
} from "../src/index.js";

export interface StoreUnderTest {
  /** An empty store, apart from every other one. */
  create(): CacheStore | Promise<CacheStore>;
  /** Another store object on the same data, as another process would have. Leave it out when that can't be. */
  again?(store: CacheStore): CacheStore | Promise<CacheStore>;
  /** Called when a test is done with its store. */
  close?(store: CacheStore): void | Promise<void>;
}

const DAY = 24 * 60 * 60 * 1000;

const definition: CacheDefinition = {
  cache: "shop",
  version: 1,
  about: "Shop",
  tables: {
    items: { key: "id", fields: { id: { type: "text" }, count: { type: "integer" }, note: { type: "json", optional: true } } },
    tags: { key: "nr", fields: { nr: { type: "integer" }, name: { type: "text" } } },
  },
  queries: { all: { sql: "select id, count from items order by id", args: {} } },
};

const item = (id: string, count: number, note: unknown = null) => ({ id, count, note });
const time = (minutes: number) => new Date(Date.parse("2026-12-26T09:00:00Z") + minutes * 60_000).toISOString();

const first: CacheCommit = {
  agent: "a", cache: "shop", from: null, revision: 1, at: time(0), put: [], remove: [], definition,
  tables: { items: [item("one", 1), item("two", 2)], tags: [] },
};

const next = (from: number, more: Partial<CacheCommit> = {}): CacheCommit =>
  ({ agent: "a", cache: "shop", from, revision: from + 1, at: time(from), put: [], remove: [], ...more });

const event = (revision: number, more: Partial<CacheChanged> = {}): CacheChanged => ({
  kind: "cache.changed", id: `shop:${revision}`, cache: "shop", revision, changes: [{ table: "items", op: "update", id: "one", fields: ["count"] }],
  cause: { kind: "event", source: "till" }, chain: ["event:1"], at: time(revision), ...more,
});

const receipt = (key: string, minutes: number): CacheReceipt => ({ key, at: time(minutes), reply: { ok: true, revision: 2, changes: [{ table: "items", op: "insert", id: "x" }] } });

export function storeContract(name: string, { create, again, close }: StoreUnderTest): void {
  const test = (title: string, body: (store: CacheStore) => Promise<void>) => it(title, async () => {
    const store = await create();
    try {
      await body(store);
    } finally {
      await close?.(store);
    }
  });

  describe(`${name} keeps caches`, () => {
    test("gives back what it was given", async (store) => {
      assert.ok(store.identifier);
      assert.equal(await store.load("a", "shop"), null);
      assert.deepEqual(await store.list(), []);
      assert.equal(await store.commit(first), true);
      assert.deepEqual(await store.load("a", "shop"), {
        agent: "a", cache: "shop", definition, revision: 1, created: time(0), updated: time(0),
        tables: { items: [item("one", 1), item("two", 2)], tags: [] },
      });
      // `select *` gives the fields in this order.
      assert.deepEqual(Object.keys((await store.load("a", "shop"))!.definition.tables.items.fields), ["id", "count", "note"]);
    });

    test("lists caches with the number of their records, and without the records", async (store) => {
      await store.commit(first);
      await store.commit({ ...first, agent: "b" });
      const info = { agent: "a", cache: "shop", definition, revision: 1, records: { items: 2, tags: 0 }, created: time(0), updated: time(0) };
      assert.deepEqual(await store.list("a"), [info]);
      assert.deepEqual((await store.list()).map((one) => one.agent).sort(), ["a", "b"]);
      assert.deepEqual(await store.list("nobody"), []);
      if (store.info) {
        assert.deepEqual(await store.info("a", "shop"), info);
        assert.equal(await store.info("a", "other"), null);
      }
    });

    test("puts records in, changes them in their place, and takes them away", async (store) => {
      await store.commit(first);
      assert.equal(await store.commit(next(1, {
        put: [{ table: "items", id: "three", record: item("three", 3) }, { table: "items", id: "one", record: item("one", 10) }, { table: "tags", id: "7", record: { nr: 7, name: "red" } }],
      })), true);
      assert.equal(await store.commit(next(2, {
        put: [{ table: "items", id: "four", record: item("four", 4) }],
        remove: [{ table: "items", id: "two" }],
      })), true);
      const stored = (await store.load("a", "shop"))!;
      assert.deepEqual(stored.tables, { items: [item("one", 10), item("three", 3), item("four", 4)], tags: [{ nr: 7, name: "red" }] });
      assert.deepEqual([stored.revision, stored.created, stored.updated], [3, time(0), time(2)]);
      assert.deepEqual((await store.list("a"))[0].records, { items: 3, tags: 1 });
    });

    test("a new design takes the place of the one before, with all its records", async (store) => {
      await store.commit(first);
      const changed: CacheDefinition = { ...definition, version: 2, tables: { things: { key: "id", fields: { id: { type: "text" }, size: { type: "number" } } } }, queries: {} };
      assert.equal(await store.commit(next(1, { definition: changed, tables: { things: [{ id: "one", size: 1.5 }] } })), true);
      const stored = (await store.load("a", "shop"))!;
      assert.deepEqual([stored.definition, stored.tables, stored.revision, stored.created], [changed, { things: [{ id: "one", size: 1.5 }] }, 2, time(0)]);
      assert.deepEqual((await store.list("a"))[0].records, { things: 1 });
    });

    test("keeps every value as it is", async (store) => {
      const odd = ["", " ", "'; drop table items; --", "line\nbreak", "\"quotes\" and \\", "Ünïcödé 🧾", "null", "2026-12-26"];
      const notes = [0, 0.1, -1e21, true, false, "text", "", [], {}, [null, [1]], { "a.b": { "": 1 }, constructor: "x" }, JSON.parse('{"__proto__":{"a":1}}')];
      const items = [...odd.map((id, index) => item(id, index)), ...notes.map((note, index) => item(`note-${index}`, Number.MAX_SAFE_INTEGER, note))];
      await store.commit({ ...first, tables: { items, tags: [] } });
      await store.commit(next(1, { put: items.map((record) => ({ table: "items", id: record.id, record })) }));
      const kept = (await store.load("a", "shop"))!.tables.items;
      assert.equal(JSON.stringify(kept), JSON.stringify(items));
    });

    test("what it gave and what it was given can change without changing what is kept", async (store) => {
      const record = item("three", 3, { list: [1] });
      await store.commit(first);
      await store.commit(next(1, { put: [{ table: "items", id: "three", record }] }));
      record.count = 99;
      (record.note as { list: number[] }).list.push(2);
      const given = (await store.load("a", "shop"))!;
      (given.tables.items[2] as { note: { list: number[] } }).note.list.push(3);
      assert.deepEqual((await store.load("a", "shop"))!.tables.items[2], item("three", 3, { list: [1] }));
    });
  });

  describe(`${name} commits whole or not at all`, () => {
    test("only from the revision the commit names", async (store) => {
      assert.equal(await store.commit(next(1)), false, "there is no cache yet");
      assert.equal(await store.load("a", "shop"), null);
      await store.commit(first);
      assert.equal(await store.commit(first), false, "there is one already");
      const late = next(1, { put: [{ table: "items", id: "late", record: item("late", 0) }], receipt: receipt("late", 1), event: event(2) });
      assert.equal(await store.commit(next(1)), true);
      assert.equal(await store.commit(late), false, "another commit was faster");
      const stored = (await store.load("a", "shop"))!;
      assert.deepEqual([stored.revision, stored.tables.items.length], [2, 2]);
      assert.equal(await store.receipt("a", "shop", "late"), null);
      assert.deepEqual(await store.events("a"), []);
    });

    test("one of many at once goes in", async (store) => {
      const creating = await Promise.all(Array.from({ length: 6 }, () => store.commit(first)));
      assert.equal(creating.filter(Boolean).length, 1);
      const writing = await Promise.all(Array.from({ length: 6 }, (_, index) => store.commit(next(1, { put: [{ table: "items", id: `n${index}`, record: item(`n${index}`, index) }] }))));
      assert.equal(writing.filter(Boolean).length, 1);
      const stored = (await store.load("a", "shop"))!;
      assert.deepEqual([stored.revision, stored.tables.items.length, stored.tables.items[2].id], [2, 3, `n${writing.indexOf(true)}`]);
    });

    test("a key is kept with its reply, and goes in once", async (store) => {
      await store.commit(first);
      assert.equal(await store.receipt("a", "shop", "k"), null);
      assert.equal(await store.commit(next(1, { receipt: receipt("k", 1) })), true);
      assert.deepEqual(await store.receipt("a", "shop", "k"), receipt("k", 1));
      assert.equal(await store.receipt("a", "shop", "constructor"), null);
      assert.equal(await store.commit(next(2, { receipt: receipt("k", 2), put: [{ table: "items", id: "x", record: item("x", 0) }] })), false, "the key was used");
      const stored = (await store.load("a", "shop"))!;
      assert.deepEqual([stored.revision, stored.tables.items.length], [2, 2]);
    });

    test("a write that changed nothing keeps its key and the revision stays", async (store) => {
      await store.commit(first);
      assert.equal(await store.commit(next(1, { revision: 1, receipt: receipt("quiet", 5), at: time(5) })), true);
      assert.deepEqual(await store.receipt("a", "shop", "quiet"), receipt("quiet", 5));
      assert.equal((await store.load("a", "shop"))!.revision, 1);
      // The revision doesn't say that something was kept in between, so the key has to.
      assert.equal(await store.commit(next(1, { revision: 1, receipt: receipt("quiet", 6), at: time(6) })), false);
    });

    test("a key is kept for 30 days at least, whatever is written after it", async (store) => {
      await store.commit(first);
      await store.commit(next(1, { receipt: receipt("k", 1) }));
      await store.commit(next(2, { at: new Date(Date.parse(time(1)) + 30 * DAY).toISOString() }));
      assert.deepEqual(await store.receipt("a", "shop", "k"), receipt("k", 1));
    });
  });

  describe(`${name} keeps agents and caches apart`, () => {
    test("the same names are other caches for another agent", async (store) => {
      for (const agent of ["a", "A", "b", "../a", "a/b", "ünï", " "]) assert.equal(await store.commit({ ...first, agent }), true, agent);
      await store.commit(next(1, { receipt: receipt("k", 1), event: event(2), put: [{ table: "items", id: "x", record: item("x", 0) }] }));
      assert.equal((await store.load("A", "shop"))!.revision, 1);
      assert.equal(await store.receipt("A", "shop", "k"), null);
      assert.deepEqual(await store.events("A"), []);
      assert.equal(await store.remove("b", "shop"), true);
      assert.equal(await store.load("b", "shop"), null);
      assert.equal((await store.list()).length, 6);
    });

    test("one agent has many caches, and a key belongs to one of them", async (store) => {
      for (const cache of ["shop", "shop-2", "shop_2", "con"]) {
        assert.equal(await store.commit({ ...first, cache, definition: { ...definition, cache } }), true, cache);
      }
      await store.commit(next(1, { receipt: receipt("k", 1) }));
      assert.equal(await store.receipt("a", "shop-2", "k"), null);
      assert.deepEqual((await store.list("a")).map((one) => one.cache).sort(), ["con", "shop", "shop-2", "shop_2"]);
      assert.equal((await store.load("a", "con"))!.cache, "con");
    });

    test("a name that is no name finds nothing", async (store) => {
      await store.commit(first);
      for (const cache of ["", "../shop", "shop.json", "a/shop", "SHOP", "__proto__"]) {
        assert.equal(await store.load("a", cache), null, cache);
        assert.equal(await store.receipt("a", cache, "k"), null, cache);
        assert.equal(await store.remove("a", cache), false, cache);
      }
      assert.equal((await store.load("a", "shop"))!.revision, 1);
    });

    test("a cache that was removed takes its keys and events along", async (store) => {
      await store.commit(first);
      await store.commit(next(1, { receipt: receipt("k", 1), event: event(2) }));
      assert.equal(await store.remove("a", "shop"), true);
      assert.equal(await store.remove("a", "shop"), false);
      assert.deepEqual([await store.load("a", "shop"), await store.receipt("a", "shop", "k"), await store.events(), await store.list()], [null, null, [], []]);
      assert.equal(await store.commit(first), true);
      assert.equal(await store.receipt("a", "shop", "k"), null);
    });
  });

  describe(`${name} keeps events until they are handed on`, () => {
    test("oldest first, and each until it is settled", async (store) => {
      const other = { ...first, cache: "stock", definition: { ...definition, cache: "stock" } };
      await store.commit(first);
      await store.commit(other);
      await store.commit({ ...first, agent: "b" });
      await store.commit(next(1, { event: event(2) }));
      await store.commit(next(1, { cache: "stock", event: event(2, { id: "stock:2", cache: "stock", at: time(1) }) }));
      await store.commit(next(1, { agent: "b", event: event(2, { at: time(4) }) }));
      await store.commit(next(2, { event: event(3) }));
      const ids = async (agent?: string) => (await store.events(agent)).map((one) => `${one.agent} ${one.event.id}`);
      assert.deepEqual(await ids(), ["a stock:2", "a shop:2", "a shop:3", "b shop:2"]);
      assert.deepEqual((await store.events("b"))[0], { agent: "b", event: event(2, { at: time(4) }) });

      await store.settle("a", "shop:2");
      await store.settle("a", "shop:2");
      await store.settle("a", "shop:99");
      await store.settle("nobody", "shop:3");
      await store.settle("a", "no such event");
      assert.deepEqual(await ids("a"), ["a stock:2", "a shop:3"]);
      assert.deepEqual(await ids("b"), ["b shop:2"]);
      assert.equal((await store.load("a", "shop"))!.revision, 3);
    });

    test("oldest by the time they say, however that is written", async (store) => {
      const at = ["2026-12-26T09:00:30Z", "2026-12-26T09:00:30.500Z", "2026-12-26T09:00:31Z"];
      // As text, `30.500Z` would come before `30Z`.
      for (const [index, cache] of ["b", "a", "c"].entries()) {
        await store.commit({ ...first, cache, definition: { ...definition, cache } });
        await store.commit(next(1, { cache, at: at[index], event: event(2, { id: `${cache}:2`, cache, at: at[index] }) }));
      }
      assert.deepEqual((await store.events()).map((one) => one.event.at), at);
    });

    test("an event stays while later writes come and go", async (store) => {
      await store.commit(first);
      await store.commit(next(1, { event: event(2) }));
      await store.commit(next(2, { at: new Date(Date.parse(time(1)) + 60 * DAY).toISOString() }));
      assert.deepEqual((await store.events("a")).map((one) => one.event), [event(2)]);
    });
  });

  describe(`${name} under createCaches`, () => {
    test("writes from many sides at once are all kept", async (store) => {
      const sides = [store, again ? await again(store) : store].map((side) => createCaches({ store: side, agent: "till", keepEvents: true }));
      const made = await Promise.all(sides.map((caches) => caches.define({ cache: "sales", version: 1, tables: { sales: { fields: { id: "text", amount: "integer" } }, totals: { fields: { id: "text", amount: "integer" } } } })));
      assert.deepEqual(made.map((reply) => reply.ok), [true, true]);
      assert.equal(made.filter((reply) => reply.ok && reply.created).length, 1);
      const writes = Array.from({ length: 16 }, (_, index) => ({ cache: "sales", key: `sale-${index}`, write: [{ op: "insert", table: "sales", row: { id: `s${index}`, amount: index } }] }));
      // Each is sent from both sides, as an event that arrives twice would be.
      const replies = await Promise.all(sides.flatMap((caches) => writes.map((write) => caches.write(write))));
      assert.deepEqual(replies.filter((reply) => !reply.ok), []);
      assert.equal(replies.filter((reply) => reply.ok && reply.repeated).length, 16);
      const sum = await sides[1].query({ cache: "sales", sql: "select count(*) as n, sum(amount) as total from sales" });
      assert.ok(sum.ok);
      assert.deepEqual([sum.rows, sum.revision], [[{ n: 16, total: 120 }], 17]);
      const events = await store.events("till");
      assert.deepEqual(events.map(({ event: { revision } }) => revision), Array.from({ length: 16 }, (_, index) => index + 2));
    });

    if (again) {
      test("another process finds everything", async (store) => {
        await store.commit(first);
        await store.commit(next(1, { receipt: receipt("k", 1), event: event(2), put: [{ table: "items", id: "x", record: item("x", 9) }] }));
        const other = await again(store);
        assert.deepEqual(await other.load("a", "shop"), await store.load("a", "shop"));
        assert.deepEqual(await other.receipt("a", "shop", "k"), receipt("k", 1));
        assert.deepEqual(await other.events(), [{ agent: "a", event: event(2) }]);
        await other.settle("a", "shop:2");
        assert.deepEqual(await store.events(), []);
      });
    }
  });
}
