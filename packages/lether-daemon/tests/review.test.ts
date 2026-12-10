import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { connect, LetherdError } from "../src/client.js";
import { collect, modelQueue, ScriptedModel, tempProject, testDaemon } from "./helpers.js";

const EDIT = { call: "edit", input: { path: "a.txt", old: "one", new: "two" } } as const;

test("an approval nobody is attached to answer is cancelled after the unattended limit, and the model is told why", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(model), unattendedMs: 300 });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    // A client that watched, then went away while the approval waited.
    const watching = new AbortController();
    const stream = collect(client.events(session.id, { signal: watching.signal }), (event) => event.type === "approval.requested");
    await client.prompt(session.id, "Change one to two.");
    await stream;
    watching.abort();
    // turn() waits for the outcome; it does not hold an event stream, so the session stays unattended.
    const outcome = await client.turn(session.id, 1);
    assert.equal(outcome.status, "completed");
    assert.match(refusal, /cancelled before anyone answered \(no client was attached to this letherd session/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
  } finally {
    await daemon.close();
  }
});

test("an attached stream keeps the approval waiting past the unattended limit; a deny with a note reaches the model", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  let refusal = "";
  const model = new ScriptedModel({ root: [EDIT, (view) => { refusal = view.lastResult; return { say: "Left it." }; }] });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(model), unattendedMs: 200 });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    const events = collect(client.events(session.id), (event, seen) => {
      if (event.type === "approval.requested") {
        void (async () => {
          await new Promise((resolve) => setTimeout(resolve, 800));
          await client.respond(session.id, event.id, { decision: "deny", note: "keep a.txt as it is" });
        })();
      }
      return event.type === "turn.finished" && seen.some((earlier) => earlier.type === "approval.resolved");
    });
    await client.prompt(session.id, "Change one to two.");
    await events;
    assert.match(refusal, /The user declined this call: keep a\.txt as it is/);
  } finally {
    await daemon.close();
  }
});

test("maxTurns: set where the session is created, shown in its info, bounded, and it ends a long turn", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const reads = Array.from({ length: 6 }, () => ({ call: "read", input: { path: "a.txt" } }));
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(new ScriptedModel({ root: [...reads, { say: "Done." }] })) });
  try {
    const client = connect({ home: daemon.home });
    await assert.rejects(client.createSession({ root, maxTurns: 0 }), (error: LetherdError) => error.status === 400);
    await assert.rejects(client.createSession({ root, maxTurns: 1.5 }), (error: LetherdError) => error.status === 400);
    const session = await client.createSession({ root, trust: "trusted", maxTurns: 2 });
    assert.equal(session.maxTurns, 2);
    const outcome = await client.run(session.id, "Read a.txt a lot.");
    assert.equal(outcome.status, "completed");
    assert.match(outcome.text, /maximum number of turns \(2\)/);
  } finally {
    await daemon.close();
  }
});
