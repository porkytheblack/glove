import assert from "node:assert/strict";
import test from "node:test";
import { Ledger, type Acceptance } from "../src/index.js";

test("operations apply together and bump the revision once", async () => {
  const ledger = new Ledger();
  const result = await ledger.apply([{ op: "add", title: "One" }, { op: "add", title: "Two", dependsOn: ["T1"] }], 0, "th_1");
  assert.equal(result.ok, true);
  assert.deepEqual(result.added, ["T1", "T2"]);
  assert.equal(ledger.revision, 1);
  assert.equal(ledger.tasks.length, 2);
});

test("a stale revision is refused and nothing changes", async () => {
  const ledger = new Ledger();
  await ledger.apply([{ op: "add", title: "One" }], 0, "th_1");
  const result = await ledger.apply([{ op: "add", title: "Two" }], 0, "th_1");
  assert.equal(result.ok, false);
  assert.match(result.error!, /revision/i);
  assert.equal(ledger.tasks.length, 1);
});

test("a batch with one bad operation changes nothing", async () => {
  const ledger = new Ledger();
  await ledger.apply([{ op: "add", title: "One" }], 0, "th_1");
  const result = await ledger.apply([{ op: "add", title: "Two" }, { op: "start", id: "T9" }], 1, "th_1");
  assert.equal(result.ok, false);
  assert.equal(ledger.tasks.length, 1);
  assert.equal(ledger.revision, 1);
});

test("one task in progress per owner, and dependencies come first", async () => {
  const ledger = new Ledger();
  await ledger.apply([{ op: "add", title: "One" }, { op: "add", title: "Two" }, { op: "add", title: "Three", dependsOn: ["T1"] }], 0, "th_1");
  assert.equal((await ledger.apply([{ op: "start", id: "T3" }], 1, "th_1")).ok, false);
  assert.equal((await ledger.apply([{ op: "start", id: "T1" }], 1, "th_1")).ok, true);
  const second = await ledger.apply([{ op: "start", id: "T2" }], 2, "th_1");
  assert.equal(second.ok, false);
  assert.match(second.error!, /in progress/i);
});

test("completing needs fresh evidence for machine-checkable acceptance", async () => {
  let evidence: string | undefined;
  const ledger = new Ledger({ evidenceFor: () => evidence });
  const accept: Acceptance[] = [{ kind: "check", check: "test" }];
  await ledger.apply([{ op: "add", title: "Fix", accept }, { op: "start", id: "T1" }], 0, "th_1");
  const refused = await ledger.apply([{ op: "complete", id: "T1" }], 1, "th_1");
  assert.equal(refused.ok, false);
  assert.match(refused.error!, /test/);
  evidence = "E1";
  const done = await ledger.apply([{ op: "complete", id: "T1" }], 1, "th_1");
  assert.equal(done.ok, true);
  assert.deepEqual(ledger.get("T1")!.evidence, ["E1"]);
  // The tree moved on: the completed task is stale again.
  evidence = undefined;
  assert.deepEqual((await ledger.stale()).map((task) => task.id), ["T1"]);
});

test("stated acceptance completes without evidence; block and cancel need a reason", async () => {
  const ledger = new Ledger({ evidenceFor: () => undefined });
  await ledger.apply([{ op: "add", title: "Write docs", accept: [{ kind: "stated", statement: "README explains the flag" }] }, { op: "start", id: "T1" }], 0, "th_1");
  assert.equal((await ledger.apply([{ op: "complete", id: "T1" }], 1, "th_1")).ok, true);
  await ledger.apply([{ op: "add", title: "Other" }], 2, "th_1");
  assert.equal((await ledger.apply([{ op: "block", id: "T2", reason: "" }], 3, "th_1")).ok, false);
  assert.equal((await ledger.apply([{ op: "block", id: "T2", reason: "needs a key", question: "Which key?" }], 3, "th_1")).ok, true);
});

test("a thread cannot act on another thread's task unless it may act for it", async () => {
  const ledger = new Ledger({ mayActFor: (actor, owner) => actor === owner || actor === "th_1" });
  await ledger.apply([{ op: "add", title: "Child's" }], 0, "th_2");
  assert.equal((await ledger.apply([{ op: "start", id: "T1" }], 1, "th_3")).ok, false);
  assert.equal((await ledger.apply([{ op: "cancel", id: "T1", reason: "no longer needed" }], 1, "th_1")).ok, true);
});

test("render shows the revision, what each open task still needs, and survives a round trip", async () => {
  const ledger = new Ledger({ evidenceFor: () => undefined });
  await ledger.apply([{ op: "add", title: "Fix parser", accept: [{ kind: "check", check: "test" }] }], 0, "th_1");
  const text = await ledger.render();
  assert.match(text, /^<tasks revision="1">/);
  assert.match(text, /T1 pending: Fix parser \[th_1\] \(needs: test\)/);
  const copy = Ledger.from(JSON.parse(JSON.stringify(ledger.toJSON())), { evidenceFor: () => undefined });
  assert.equal(await copy.render(), text);
  assert.equal((await copy.apply([{ op: "add", title: "Next" }], 1, "th_1")).added![0], "T2");
});
