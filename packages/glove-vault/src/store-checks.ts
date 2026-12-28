// What every store has to do, as checks that can be run against one of your
// own. They use nothing but the store, so any test runner will do:
//
//   for (const { name, run } of vaultStoreChecks) {
//     test(name, async () => run(await openMyStoreTwice()));
//   }

import type { VaultCallReply, VaultLogEntry } from "./protocol.js";
import { emptyState, type StoredCall, type VaultState, type VaultStore } from "./store.js";

export interface StoresUnderTest {
  /** A store with nothing in it. */
  readonly store: VaultStore;
  /** Another one over the same data, as a second process would have. */
  readonly other: VaultStore;
}

export interface VaultStoreCheck {
  readonly name: string;
  /** Rejects with what is wrong. */
  readonly run: (stores: StoresUnderTest) => Promise<void>;
}

const reply: VaultCallReply = { ok: true, result: { text: "«результат» \u2028 🔑", list: [1, null, true] } };
const call = (uid: string, claim: string): StoredCall => ({ uid, tool: "send", agent: "agt_1", host: "a", claim, at: "2026-01-01T00:00:00.000Z" });
const entry = (id: string): VaultLogEntry => ({ id, at: "2026-01-01T00:00:00.000Z", what: "item.saved", who: "jo", title: "«Ключ» \n 🔑" });
const withTask = (state: VaultState | undefined, task: string): VaultState => {
  const from = state ?? emptyState("jo");
  return { ...from, ended_tasks: [...from.ended_tasks, task] };
};

export const vaultStoreChecks: ReadonlyArray<VaultStoreCheck> = [
  {
    name: "has a name, and nothing about an owner it never heard of",
    async run({ store }) {
      expect(typeof store.identifier === "string" && store.identifier.length > 0, "The store has no identifier.");
      same(await store.read("jo"), undefined, "An unknown owner has a state.");
      same(await store.getCall("jo", "call_1"), undefined, "An unknown call was found.");
      same(await store.readLog("jo"), [], "An unknown owner has a log.");
    },
  },
  {
    name: "keeps a state exactly, for each owner, where another process sees it",
    async run({ store, other }) {
      const owners = ["jo", "Jo", "jo/../ann", "«Жо» 🔑", "ann"];
      for (const owner of owners) await store.update(owner, (state) => ({ next: { ...withTask(state, `task of ${owner} \u2028`), owner }, result: undefined }));
      for (const owner of owners) {
        const expected = { ...withTask(undefined, `task of ${owner} \u2028`), owner };
        same(await store.read(owner), expected, `The state of ${owner} came back changed.`);
        same(await other.read(owner), expected, `Another process reads another state of ${owner}.`);
      }
    },
  },
  {
    name: "gives back a copy, so that changing it changes nothing",
    async run({ store }) {
      await store.update("jo", (state) => ({ next: withTask(state, "a"), result: undefined }));
      const read = await store.read("jo");
      (read!.ended_tasks as string[]).push("b");
      same((await store.read("jo"))?.ended_tasks, ["a"], "A state that was read can be changed from outside.");
    },
  },
  {
    name: "changes a state in one step, and loses no change when many are made at once",
    async run({ store, other }) {
      const tasks = Array.from({ length: 20 }, (_, at) => `task ${at}`);
      const results = await Promise.all(tasks.map((task, at) => (at % 2 ? store : other).update("jo", (state) => ({ next: withTask(state, task), result: task }))));
      same(results, tasks, "`update` didn't return each change's own result.");
      same([...(await store.read("jo"))!.ended_tasks].sort(), [...tasks].sort(), "A change was lost.");
    },
  },
  {
    name: "changes nothing when the change throws, or gives no next state",
    async run({ store }) {
      await store.update("jo", (state) => ({ next: withTask(state, "a"), result: undefined }));
      const problem = new Error("no");
      let thrown: unknown;
      await store.update("jo", () => { throw problem; }).catch((error: unknown) => { thrown = error; });
      expect(thrown === problem, "`update` didn't pass on what the change threw.");
      same(await store.update("jo", (state) => ({ result: state?.ended_tasks.length })), 1, "A change without a next state got another result.");
      same((await store.read("jo"))?.ended_tasks, ["a"], "A change that failed was kept.");
      await store.update("jo", (state) => ({ next: withTask(state, "b"), result: undefined }));
    },
  },
  {
    name: "keeps a call once, whoever comes first",
    async run({ store, other }) {
      const kept = await Promise.all(["a", "b", "c", "d"].map((claim, at) => (at % 2 ? store : other).keepCall("jo", call("call_1", claim))));
      expect(kept.every((entry) => entry.claim === kept[0]!.claim), "Two attempts were both told that they are the first.");
      same(await other.getCall("jo", "call_1"), kept[0], "The call that is kept is another one.");
      same((await store.keepCall("ann", call("call_1", "of ann"))).claim, "of ann", "Two owners share a call.");
    },
  },
  {
    name: "keeps the first outcome of a call",
    async run({ store, other }) {
      await store.keepCall("jo", call("call/1", "a"));
      same((await store.settleCall("jo", "call/1", reply)).reply, reply, "The outcome came back changed.");
      const later: VaultCallReply = { ok: false, code: "failed", message: "later" };
      same((await other.settleCall("jo", "call/1", later)).reply, reply, "A later outcome took the place of the first.");
      same((await other.getCall("jo", "call/1"))?.reply, reply, "Another process reads another outcome.");
      let refused = false;
      await store.settleCall("jo", "call_2", reply).catch(() => { refused = true; });
      expect(refused, "A call that was never kept was settled.");
    },
  },
  {
    name: "adds to the log, and gives it back newest first and page by page",
    async run({ store, other }) {
      for (let at = 1; at <= 5; at++) await (at % 2 ? store : other).append("jo", entry(`log_${at}`));
      const ids = async (options?: { before?: string; limit?: number }) => (await store.readLog("jo", options)).map((line) => line.id);
      same(await ids(), ["log_5", "log_4", "log_3", "log_2", "log_1"], "The log is in another order.");
      same(await ids({ limit: 2 }), ["log_5", "log_4"], "`limit` gives another page.");
      same(await ids({ before: "log_4", limit: 2 }), ["log_3", "log_2"], "`before` gives another page.");
      same(await ids({ before: "log_9" }), [], "An entry that isn't there gives a page.");
      same((await store.readLog("jo", { limit: 1 }))[0], entry("log_5"), "An entry came back changed.");
      same(await store.readLog("ann"), [], "Two owners share a log.");
    },
  },
  {
    name: "loses no log entry when many are added at once",
    async run({ store, other }) {
      const ids = Array.from({ length: 20 }, (_, at) => `log_${at}`);
      await Promise.all(ids.map((id, at) => (at % 2 ? store : other).append("jo", entry(id))));
      same((await store.readLog("jo", { limit: 100 })).map((line) => line.id).sort(), [...ids].sort(), "An entry was lost.");
    },
  },
  {
    name: "tells of a change that another process made, until nobody listens",
    async run({ store, other }) {
      let told = 0;
      const stop = store.onChange("jo", () => { told++; });
      // A store that looks now and then has to have looked once.
      await until(async () => true, 50);
      await other.update("jo", (state) => ({ next: withTask(state, "a"), result: undefined }));
      expect(await until(async () => told > 0, 5000), "Nobody was told of a change.");
      stop();
      await until(async () => false, 50);
      told = 0;
      await other.update("jo", (state) => ({ next: withTask(state, "b"), result: undefined }));
      await until(async () => false, 1000);
      same(told, 0, "A listener was called after it was taken away.");
    },
  },
];

async function until(done: () => Promise<boolean>, within: number): Promise<boolean> {
  const end = Date.now() + within;
  for (;;) {
    await new Promise((next) => setTimeout(next, 20));
    if (await done()) return true;
    if (Date.now() > end) return false;
  }
}

function expect(good: boolean, otherwise: string): void {
  if (!good) throw new Error(otherwise);
}

function same(actual: unknown, expected: unknown, otherwise: string): void {
  const text = (value: unknown): string => JSON.stringify(value, (_, entry: unknown) =>
    entry && typeof entry === "object" && !Array.isArray(entry) ? Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a < b ? -1 : 1)) : entry) ?? "undefined";
  if (text(actual) !== text(expected)) throw new Error(`${otherwise} Expected ${text(expected)}, got ${text(actual)}.`);
}
