import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { FileCacheStore } from "../src/file.js";
import { createCaches, MemoryCacheStore, type CacheStore } from "../src/index.js";
import { storeContract } from "./store-contract.js";
import { accepted, bill, invoice, openShop, PAYMENT, records, rows, SHOP } from "./support.js";

const newFolder = () => mkdtemp(join(tmpdir(), "glove-caches-"));

const folders = new WeakMap<CacheStore, string>();

storeContract("MemoryCacheStore", { create: () => new MemoryCacheStore() });

storeContract("FileCacheStore", {
  async create() {
    const directory = await newFolder();
    const store = new FileCacheStore({ directory });
    folders.set(store, directory);
    return store;
  },
  again: (store) => new FileCacheStore({ directory: folders.get(store)! }),
  close: (store) => rm(folders.get(store)!, { recursive: true, force: true }),
});

async function inFolder(body: (directory: string) => Promise<void>): Promise<void> {
  const directory = await newFolder();
  try {
    await body(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Every file in a folder and the folders in it. */
async function filesIn(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name).sort();
}

/** What each of two processes does: raise one number, and write what both of them were sent. */
const TILL = `
  import { FileCacheStore } from ${JSON.stringify(new URL("../src/file.ts", import.meta.url).href)};
  import { createCaches } from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)};
  const [directory, till, times] = process.argv.slice(2);
  const caches = createCaches({ store: new FileCacheStore({ directory }), agent: "kiosk" });
  const payment = (id) => ({ op: "insert", table: "payments", row: { id, invoice: till, amount: 1, at: new Date().toISOString() } });
  for (let index = 0; index < Number(times); index++) {
    for (;;) {
      const seen = await caches.query({ cache: "shop", sql: "select total from invoices where id = 'count'" });
      const total = seen.rows[0].total;
      const reply = await caches.write({ cache: "shop", write: [
        { op: "update", table: "invoices", id: "count", set: { total: total + 1 }, if: { total } },
        payment(till + index),
      ] });
      if (reply.ok) break;
      if (reply.reason !== "condition") throw new Error(JSON.stringify(reply));
    }
    const shared = await caches.write({ cache: "shop", key: "shared-" + index, write: [payment("shared-" + index)] });
    if (!shared.ok) throw new Error(JSON.stringify(shared));
  }`;

describe("FileCacheStore", () => {
  it("two processes that write at once never lose a write", async () => {
    await inFolder(async (directory) => {
      const kept = join(directory, "caches");
      const { caches } = await openShop({ store: new FileCacheStore({ directory: kept }) });
      await bill(caches, invoice("count", { total: 0 }));
      const script = join(directory, "till.mts");
      await writeFile(script, TILL);
      const times = 15;
      await Promise.all(["left-", "right-"].map((till) => new Promise<void>((resolve, reject) => {
        const child = fork(script, [kept, till, String(times)], { execArgv: ["--import", "tsx"], cwd: new URL("..", import.meta.url).pathname });
        child.once("error", reject);
        child.once("exit", (code, signal) => code === 0 ? resolve() : reject(new Error(`the ${till} process ended with ${signal ?? code}`)));
      })));

      // Each raised the number as often as it meant to, and saw what the other did in between.
      assert.deepEqual(await rows(caches, "select total from invoices where id = 'count'"), [{ total: times * 2 }]);
      const payments = await rows(caches, "select id, invoice from payments");
      assert.equal(payments.length, times * 3);
      assert.equal(payments.filter(({ id }) => String(id).startsWith("shared-")).length, times);
      // One revision for the design, one for the first invoice, and one for every write that went in.
      assert.equal(accepted(await caches.query({ cache: "shop", sql: "select 1 as one" })).revision, 2 + times * 3);
      assert.deepEqual(await filesIn(kept), ["shop.json"]);
    });
  });

  it("keeps one file for each cache, in a folder for each agent, for its owner only", async () => {
    await inFolder(async (directory) => {
      const store = new FileCacheStore({ directory: join(directory, "deep", "caches") });
      assert.deepEqual(await store.list(), []);
      for (const agent of ["user/42", "user 42", "../../out", "Ünï"]) accepted(await createCaches({ store, agent }).define(SHOP));
      const folders = await readdir(join(directory, "deep", "caches"));
      assert.equal(folders.length, 4);
      for (const folder of folders) assert.match(folder, /^[a-z0-9-]+-[0-9a-f]{16}$/);
      assert.equal((await stat(join(directory, "deep", "caches", folders[0], "shop.json"))).mode & 0o777, 0o600);
      assert.deepEqual((await store.list()).map((info) => info.agent).sort(), ["../../out", "user 42", "user/42", "Ünï"]);
      assert.deepEqual(await filesIn(directory), Array(4).fill("shop.json"));
    });
  });

  it("is not confused by what a process that stopped halfway left behind", async () => {
    await inFolder(async (directory) => {
      const store = new FileCacheStore({ directory });
      const { caches } = await openShop({ store });
      const [folder] = await readdir(directory);
      await writeFile(join(directory, folder, "shop.json.99999.half.tmp"), '{"agent":"kiosk","cache":"sh');
      await writeFile(join(directory, folder, "notes.txt"), "not a cache");
      await writeFile(join(directory, "README"), "not an agent");
      assert.deepEqual((await caches.list()).map((summary) => summary.cache), ["shop"]);
      assert.equal((await store.list()).length, 1);
      await bill(caches, invoice("INV-1"));
      assert.equal((await records(caches, "invoices")).length, 1);
    });
  });

  it("says which file can't be read, and writes nothing over it", async () => {
    await inFolder(async (directory) => {
      const { caches } = await openShop({ store: new FileCacheStore({ directory }) });
      const [folder] = await readdir(directory);
      await writeFile(join(directory, folder, "shop.json"), "{ broken");
      await assert.rejects(caches.list(), /shop\.json" does not hold readable JSON/);
      await assert.rejects(caches.write(PAYMENT), /shop\.json" does not hold readable JSON/);
      await assert.rejects(caches.define({ ...SHOP, version: 2 }), /shop\.json" does not hold readable JSON/);
    });
  });

  it("drops the keys of writes that are older than 30 days when it writes", async () => {
    await inFolder(async (directory) => {
      let now = Date.parse("2026-01-01T00:00:00Z");
      const store = new FileCacheStore({ directory });
      const { caches } = await openShop({ store, now: () => new Date(now) });
      const write = (key: string, id: string) => caches.write({ cache: "shop", key, write: [{ op: "upsert", table: "invoices", row: invoice(id) }] });
      accepted(await write("old", "INV-1"));
      now += 20 * 86_400_000;
      accepted(await write("newer", "INV-2"));
      now += 11 * 86_400_000;
      assert.equal(accepted(await write("old", "INV-1")).repeated, true, "still there until something is written");
      accepted(await write("newest", "INV-3"));
      assert.equal(await store.receipt("kiosk", "shop", "old"), null);
      assert.equal((await store.receipt("kiosk", "shop", "newer"))?.key, "newer");
    });
  });

  it("needs a directory", () => {
    assert.throws(() => new FileCacheStore({ directory: " " }), /needs the directory/);
    assert.throws(() => new FileCacheStore(undefined as unknown as { directory: string }), /needs the directory/);
  });
});
