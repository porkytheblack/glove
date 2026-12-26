import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TerminalFilter, TerminalStore } from "../src/store";
import type { StoredTerminal } from "../src/terminal";
import { BUSES, stored } from "./helpers";

/** What every store of terminals has to do. Give it a function that makes an empty one. */
export function storeContract(name: string, make: () => Promise<TerminalStore> | TerminalStore): void {
  describe(`a store of terminals (${name})`, () => {
    const terminal = stored(BUSES);

    it("takes an id once, and gives back what it was given", async () => {
      const store = await make();
      assert.deepEqual(await store.list(), []);
      assert.equal(await store.get("trm_test"), null);
      assert.equal(await store.create(terminal), true);
      assert.equal(await store.create({ ...terminal, agent: "bo" }), false);
      assert.deepEqual(await store.get("trm_test"), terminal);
    });

    it("swaps a version only for the one it was made from", async () => {
      const store = await make();
      await store.create(terminal);
      const results = await Promise.all(Array.from({ length: 12 }, (_, index) => store.replace({ ...terminal, revision: 2, template: `t${index}` }, 1)));
      assert.equal(results.filter(Boolean).length, 1);
      assert.equal((await store.get("trm_test"))!.template, `t${results.indexOf(true)}`);
      assert.equal(await store.replace({ ...terminal, id: "trm_none", revision: 2 }, 1), false);
      assert.equal(await store.get("trm_none"), null);
    });

    const ids = async (store: TerminalStore, filter?: TerminalFilter) => (await store.list(filter)).map((one) => one.id).sort();

    it("lists by agent and status, as they are now", async () => {
      const store = await make();
      await store.create(terminal);
      await store.create({ ...terminal, id: "trm_b", agent: "bo" });
      assert.deepEqual(await ids(store), ["trm_b", "trm_test"]);
      assert.deepEqual(await ids(store, { agent: "ada" }), ["trm_test"]);
      await store.replace({ ...terminal, status: "cancelled", revision: 2 }, 1);
      assert.deepEqual(await ids(store, { agent: "ada", status: "open" }), []);
      assert.deepEqual(await ids(store, { agent: "ada", status: "cancelled" }), ["trm_test"]);
      // What a caller does with a listed terminal is its own business.
      Object.assign((await store.list({ agent: "bo" }))[0]!, { agent: "changed" });
      assert.deepEqual(await ids(store, { agent: "bo" }), ["trm_b"]);
    });

    it("lists the ones something is still to be done for", async () => {
      const store = await make();
      const at = "2026-12-26T09:00:00Z";
      const by = { outside: false };
      const answer = { tab: "early", button: "pick", label: "Pick", inputs: {}, by, via: "tap" as const, at };
      const claim = { until: at, by, request: "r", act: 0, last: true, cache: "shop", write: [], state: {}, stack: [], raised: [] };
      const left: Record<string, Partial<StoredTerminal>> = {
        trm_untold: { status: "resolved", answers: [answer], wake: { state: "pending", at, attempts: 0 } },
        trm_calling: { answers: [{ ...answer, action: { state: "running" } }] },
        trm_writing: { claim },
        trm_raised: { raised: [{ event: "more", by, at }] },
      };
      const done: Record<string, Partial<StoredTerminal>> = {
        trm_told: { status: "resolved", answers: [{ ...answer, action: { state: "done" } }], wake: { state: "done", at, attempts: 1 } },
        trm_quiet: { raised: [] },
      };
      for (const [id, fields] of Object.entries({ ...left, ...done })) await store.create({ ...terminal, id, ...fields });
      assert.deepEqual(await ids(store, { work: true }), Object.keys(left).sort());
      assert.deepEqual(await ids(store, { work: true, agent: "bo" }), []);
      // Once it is done, it isn't listed any more.
      await store.replace({ ...terminal, id: "trm_raised", revision: 2 }, 1);
      assert.deepEqual(await ids(store, { work: true, status: "open" }), ["trm_calling", "trm_writing"]);
    });
  });
}
