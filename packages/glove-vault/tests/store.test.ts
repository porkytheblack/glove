import assert from "node:assert/strict";
import { appendFile, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { FileVaultStore } from "../src/file.js";
import { MemoryVaultStore, type StoredCall } from "../src/store.js";
import { vaultStoreChecks } from "../src/store-checks.js";
import { temporaryFolder } from "./support/folders.js";

describe("the store contract", () => {
  for (const { name, run } of vaultStoreChecks) {
    it(`file store: ${name}`, async (t) => {
      const folder = await temporaryFolder(t);
      await run({ store: new FileVaultStore(folder), other: new FileVaultStore(folder) });
    });
    it(`memory store: ${name}`, async () => {
      const store = new MemoryVaultStore();
      await run({ store, other: store });
    });
  }

  it("catches a store that lets an outcome be replaced", async () => {
    class Forgetful extends MemoryVaultStore {
      private readonly own = new Map<string, StoredCall>();
      override async keepCall(owner: string, call: StoredCall) { this.own.set(owner + call.uid, call); return call; }
      override async getCall(owner: string, uid: string) { return this.own.get(owner + uid); }
      override async settleCall(owner: string, uid: string, reply: NonNullable<StoredCall["reply"]>) {
        const next = { ...this.own.get(owner + uid)!, reply };
        this.own.set(owner + uid, next);
        return next;
      }
    }
    const failing: string[] = [];
    for (const { name, run } of vaultStoreChecks) {
      const store = new Forgetful();
      await run({ store, other: store }).catch(() => failing.push(name));
    }
    assert.deepEqual(failing, ["keeps a call once, whoever comes first", "keeps the first outcome of a call"]);
  });
});

describe("the file store", () => {
  it("makes files that only this user can open, and one line for each log entry", async (t) => {
    const folder = join(await temporaryFolder(t), "new", "vault");
    const store = new FileVaultStore(folder);
    await store.update("jo", (state) => ({ next: { ...state!, owner: "jo" } as never, result: undefined }));
    await store.keepCall("jo", { uid: "c", tool: "t", agent: "a", host: "h", claim: "1", at: new Date().toISOString() });
    await store.append("jo", { id: "log_1", at: "now", what: "item.saved", who: "jo", title: "two\nlines" });
    const paths = (await readdir(folder, { recursive: true, withFileTypes: true })).map((entry) => join(entry.parentPath, entry.name));
    assert.equal(paths.length, 5);
    for (const path of paths) {
      const { mode } = await stat(path);
      assert.equal(mode & 0o077, 0, path);
    }
    assert.equal((await readFile(join(folder, "jo", "log.jsonl"), "utf8")).split("\n").length, 2);
  });

  it("reads the log around a line that was cut off", async (t) => {
    const folder = await temporaryFolder(t);
    const store = new FileVaultStore(folder);
    const add = (id: string) => store.append("jo", { id, at: "now", what: "item.saved", who: "jo" });
    await add("log_1");
    await appendFile(join(folder, "jo", "log.jsonl"), '{"id":"log_2","at"');
    await add("log_3");
    assert.deepEqual((await store.readLog("jo")).map((entry) => entry.id), ["log_3", "log_1"]);
  });

  it("does not take a damaged state for an empty one", async (t) => {
    const folder = await temporaryFolder(t);
    const store = new FileVaultStore(folder);
    await store.update("jo", () => ({ next: { owner: "jo" } as never, result: undefined }));
    await writeFile(join(folder, "jo", "state.json"), "{");
    await assert.rejects(store.read("jo"), /readable JSON/);
    await assert.rejects(store.update("jo", () => ({ next: { owner: "jo" } as never, result: undefined })), /readable JSON/);
  });

  it("can leave out old results, and still never runs those calls again", async (t) => {
    const store = new FileVaultStore(await temporaryFolder(t));
    const call = (uid: string, at: string) => ({ uid, tool: "t", agent: "a", host: "h", claim: uid, at });
    await store.keepCall("jo", call("old", "2020-01-01T00:00:00Z"));
    await store.settleCall("jo", "old", { ok: true, result: "a long page" });
    await store.keepCall("jo", call("open", "2020-01-01T00:00:00Z"));
    await store.keepCall("jo", call("new", new Date().toISOString()));
    await store.settleCall("jo", "new", { ok: true, result: "a page" });
    assert.equal(await store.trimCalls("jo", new Date(Date.now() - 1000)), 1);
    assert.equal(await store.trimCalls("jo", new Date(Date.now() - 1000)), 0);
    const kept = await store.keepCall("jo", { ...call("old", "now"), claim: "again" });
    assert.equal(kept.claim, "old");
    assert.match(JSON.stringify(kept.reply), /not made again/);
    assert.deepEqual((await store.getCall("jo", "new"))?.reply, { ok: true, result: "a page" });
    assert.equal((await store.getCall("jo", "open"))?.reply, undefined);
    assert.equal(await store.trimCalls("nobody", new Date()), 0);
  });
});
