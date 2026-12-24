import assert from "node:assert/strict";
import test from "node:test";
import { editTool, readTool, tasksTool, verifyTool, type SessionOptions } from "../src/index.js";
import { bench, text } from "./core-helpers.js";
import { BUGGY_PROJECT } from "./helpers.js";

const CHECKED: Partial<SessionOptions> = { checks: { test: "node --test" } };

/** A bench whose tasks tool can run checks through the gateway, as the host does. */
function withHost(options: Partial<SessionOptions> = CHECKED) {
  const b = bench(BUGGY_PROJECT, options);
  const tasks = tasksTool(b.session, b.thread, { runChecks: (input) => b.gateway.runHost(verifyTool(b.session, b.thread), input) });
  return { ...b, tasks };
}

async function fixSum(b: ReturnType<typeof bench>): Promise<void> {
  await b.call(readTool(b.session, b.thread), { path: "src/sum.js" });
  await b.call(editTool(b.session, b.thread), { path: "src/sum.js", old: "a - b", new: "a + b" });
}

test("task ids may be written as T1, 1 or \"1\"", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tasks = tasksTool(session, thread);
  await call(tasks, { revision: 0, ops: [{ op: "add", title: "One" }, { op: "add", title: "Two" }] });
  const started = await call(tasks, { revision: 1, ops: [{ op: "start", id: 1 as never }] });
  assert.equal(started.status, "success", text(started));
  assert.match(text(started), /T1 in_progress/);
  const noted = await call(tasks, { revision: 2, ops: [{ op: "note", id: "2", note: "later" }] });
  assert.equal(noted.status, "success", text(noted));
  assert.equal(session.ledger.get("T2")?.notes.at(-1), "later");
});

test("a task added in the same call can be started, depended on and reordered", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tasks = tasksTool(session, thread);
  const result = await call(tasks, {
    revision: 0,
    ops: [
      { op: "add", title: "Parser", start: true },
      { op: "add", title: "Printer", dependsOn: ["1"] },
      { op: "add", title: "Docs" },
      { op: "reorder", order: ["T3"] },
    ],
  });
  assert.equal(result.status, "success", text(result));
  assert.equal(session.ledger.get("T1")?.status, "in_progress");
  assert.deepEqual(session.ledger.get("T2")?.dependsOn, ["T1"]);
  assert.deepEqual(session.ledger.tasks.map((task) => task.id), ["T3", "T1", "T2"]);
});

test("a bare number that could name two tasks is refused with both readings", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tasks = tasksTool(session, thread);
  await call(tasks, { revision: 0, ops: [{ op: "add", title: "Old" }, { op: "add", title: "Older" }] });
  const result = await call(tasks, { revision: 1, ops: [{ op: "add", title: "New" }, { op: "add", title: "Newer", dependsOn: ["1"] }] });
  assert.equal(result.status, "error");
  assert.match(text(result), /op 2 \(add\), dependsOn: "1" could mean T1 or the 1st task added in this call \(T3\)/);
  assert.match(text(result), /Nothing was changed/);
});

test("operations sent as a JSON string or a single object are accepted", async () => {
  const { session, gateway, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tool = gateway.fold(tasksTool(session, thread));
  const asString = await tool.do({ revision: "0", ops: JSON.stringify([{ op: "add", title: "One" }]) } as never, undefined as never, undefined as never);
  assert.equal(asString.status, "success", text(asString));
  const single = await tool.do({ revision: 1, ops: { title: "Two" } } as never, undefined as never, undefined as never);
  assert.equal(single.status, "success", text(single));
  assert.deepEqual(session.ledger.tasks.map((task) => task.title), ["One", "Two"]);
});

test("nonsense is refused: too many adds, duplicate titles, long titles", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tasks = tasksTool(session, thread);
  const many = await call(tasks, { revision: 0, ops: Array.from({ length: 9 }, (_, i) => ({ op: "add" as const, title: `Task ${i}` })) });
  assert.equal(many.status, "error");
  assert.match(text(many), /9 tasks in one call is too many \(at most 8\)/);

  await call(tasks, { revision: 0, ops: [{ op: "add", title: "Fix the parser" }] });
  const again = await call(tasks, { revision: 1, ops: [{ op: "add", title: "fix the parser" }] });
  assert.equal(again.status, "error");
  assert.match(text(again), /op 1 \(add[^)]*\).*Use T1 instead/s);

  const twice = await call(tasks, { revision: 1, ops: [{ op: "add", title: "Same" }, { op: "add", title: "Same" }] });
  assert.equal(twice.status, "error");
  assert.match(text(twice), /^op 2 \(add/);

  const long = await call(tasks, { revision: 1, ops: [{ op: "add", title: "x".repeat(250) }] });
  assert.equal(long.status, "error");
  assert.match(text(long), /keep it under 200 and put the rest in detail/);
  assert.equal(session.ledger.tasks.length, 1);
});

test("open tasks per owner are capped", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tasks = tasksTool(session, thread);
  for (let batch = 0; batch < 3; batch++) {
    const ops = Array.from({ length: batch < 2 ? 8 : 4 }, (_, i) => ({ op: "add" as const, title: `Task ${batch}.${i}` }));
    assert.equal((await call(tasks, { revision: batch, ops })).status, "success");
  }
  const over = await call(tasks, { revision: 3, ops: [{ op: "add", title: "One more" }] });
  assert.equal(over.status, "error");
  assert.match(text(over), /already has 20 open tasks/);
});

test("a validation error names the operation and the field", async () => {
  const { session, gateway, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tool = gateway.fold(tasksTool(session, thread));
  const result = await tool.do({ revision: 0, ops: [{ op: "add", title: "ok" }, { op: "block", id: "T1" }] } as never, undefined as never, undefined as never);
  assert.equal(result.status, "error");
  const message = text(result);
  assert.match(message, /Invalid input for tasks; nothing was run/);
  assert.match(message, /ops\[1\]\.reason: .*expected string/);
  assert.match(message, /Expected: \{"revision":0,"ops":/);
});

test("a command acceptance that runs a configured check becomes that check", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tasks = tasksTool(session, thread);
  const result = await call(tasks, { revision: 0, ops: [{ op: "add", title: "Fix", accept: [{ kind: "command", command: "npm test" }] }] });
  assert.equal(result.status, "success", text(result));
  assert.deepEqual(session.ledger.get("T1")?.accept, [{ kind: "check", check: "test" }]);
});

test("a command acceptance the rules would never let run is refused at add time", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, { ...CHECKED, mode: "default" });
  const tasks = tasksTool(session, thread);
  const result = await call(tasks, { revision: 0, ops: [{ op: "add", title: "Fix", accept: [{ kind: "command", command: "curl https://example.invalid" }] }] });
  assert.equal(result.status, "error");
  assert.match(text(result), /op 1 \(add "Fix"\), accept\[0\]: the command `curl https:\/\/example.invalid` could never run here/);
  assert.match(text(result), /"kind":"check","check":"test"/);
  assert.equal(session.ledger.tasks.length, 0);
});

test("without a host to run checks, the refusal names the exact verify call", async () => {
  const { session, call, thread } = bench(BUGGY_PROJECT, CHECKED);
  const tasks = tasksTool(session, thread);
  await call(tasks, { revision: 0, ops: [{ op: "add", title: "Fix sum", start: true }] });
  const early = await call(tasks, { revision: 1, ops: [{ op: "complete", id: "T1" }] });
  assert.equal(early.status, "error");
  assert.match(text(early), /verify \{"checks":\["test"\]\}/);
});

test("complete runs a missing check through the host and records it", async () => {
  const b = withHost();
  await b.call(b.tasks, { revision: 0, ops: [{ op: "add", title: "Fix sum", start: true }] });
  await fixSum(b);
  const done = await b.call(b.tasks, { revision: 1, ops: [{ op: "complete", id: "T1" }] });
  assert.equal(done.status, "success", text(done));
  assert.match(text(done), /T1 completed: Fix sum/);
  const host = b.gateway.records.filter((record) => record.host);
  assert.equal(host.length, 1);
  assert.equal(host[0]?.tool, "verify");
});

test("complete reports a failing check run by the host and changes nothing", async () => {
  const b = withHost();
  await b.call(b.tasks, { revision: 0, ops: [{ op: "add", title: "Fix sum", start: true }] });
  const done = await b.call(b.tasks, { revision: 1, ops: [{ op: "complete", id: "T1" }] });
  assert.equal(done.status, "error");
  assert.match(text(done), /T1 was not completed: the host ran its check and it did not pass/);
  assert.equal(b.session.ledger.get("T1")?.status, "in_progress");
});
