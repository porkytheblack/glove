import assert from "node:assert/strict";
import test from "node:test";
import { Ledger } from "../src/index.js";

test("two applies from one revision: the ledger itself lets only one commit", async () => {
  // Completing waits for evidence, between reading the revision and writing the list.
  const ledger = new Ledger({ evidenceFor: async () => { await new Promise((resolve) => setTimeout(resolve, 20)); return "E1"; } });
  assert.equal((await ledger.apply([{ op: "add", title: "a", accept: [{ kind: "check", check: "test" }] }, { op: "add", title: "b", owner: "th_1" }], 0, "th_1")).ok, true);
  const [first, second] = await Promise.all([
    ledger.apply([{ op: "complete", id: "T1" }], 1, "th_1"),
    ledger.apply([{ op: "note", id: "T2", note: "seen" }], 1, "th_1"),
  ]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, false, "the second apply was based on a revision that no longer exists");
  assert.equal(ledger.revision, 2);
  assert.equal(ledger.get("T1")!.status, "completed", "the first apply's change was not lost");
});
