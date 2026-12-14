import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { LetherEvent } from "lether";
import { connect, LetherdError } from "../src/client.js";
import { daemonFile } from "../src/daemon-file.js";
import { collect, EDIT_SCRIPT, eventually, modelQueue, raw, ScriptedModel, tempProject, testDaemon } from "./helpers.js";

test("a full session over HTTP: create, prompt, stream events, answer the approval, result, close", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(new ScriptedModel({ root: EDIT_SCRIPT })) });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted", label: "full" });
    assert.equal(session.status, "idle");
    assert.equal(session.root, root);
    assert.deepEqual((await client.listSessions()).map((item) => item.id), [session.id]);
    assert.deepEqual((await client.listSessions({ label: "full" })).map((item) => item.id), [session.id]);
    assert.deepEqual(await client.listSessions({ label: "other" }), []);

    const answered: string[] = [];
    const watching = collect(client.events(session.id), (event) => {
      if (event.type === "approval.requested") {
        answered.push(event.id);
        void (async () => {
          const pending = await client.pending(session.id);
          assert.equal(pending.length, 1);
          assert.equal(pending[0]!.kind, "approval");
          assert.ok(!("call" in pending[0]!), "the raw call descriptor stays in the daemon");
          await client.respond(session.id, event.id, { decision: "allow" });
        })();
      }
      return event.type === "turn.finished" && event.thread === session.rootThread;
    });
    const started = await client.prompt(session.id, "Change one to two in a.txt.");
    assert.deepEqual(started, { turn: 1, queued: false });
    const events = await watching;
    const types = events.map((event) => event.type);
    for (const type of ["session.started", "turn.started", "tool.finished", "approval.requested", "approval.resolved", "turn.finished"]) {
      assert.ok(types.includes(type as never), `saw ${type}`);
    }
    const seqs = events.map((event) => event.seq);
    assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b), "in seq order");
    assert.equal(new Set(seqs).size, seqs.length, "no duplicates");
    assert.equal(answered.length, 1);
    const outcome = await client.turn(session.id, 1);
    assert.equal(outcome.status, "completed");
    assert.match(outcome.text, /Changed a\.txt/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n");
    const info = await client.getSession(session.id);
    assert.equal(info.status, "idle");
    assert.equal(info.lastResult?.turn, 1);
    assert.equal(info.pending, 0);

    // Answering again is a clean 404, not a crash.
    await assert.rejects(client.respond(session.id, answered[0]!, { decision: "allow" }), (error: LetherdError) => error.status === 404);
    await assert.rejects(client.respond(session.id, "approval_999", { answer: "x" }), (error: LetherdError) => error.status === 404);

    await client.closeSession(session.id);
    await assert.rejects(client.getSession(session.id), (error: LetherdError) => error.status === 404);
  } finally {
    await daemon.close();
  }
});

test("events: reconnecting with after replays only newer events, and a dropped marker covers what is no longer held", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({
    roots: [root],
    resolveModel: modelQueue(new ScriptedModel({ root: [{ call: "read", input: { path: "a.txt" } }, { say: "Read it." }, { say: "Second." }] })),
    surface: { events: { historySize: 6 } },
  });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    const outcome = await client.run(session.id, "Read a.txt.");
    assert.equal(outcome.status, "completed");
    const lastSeq = (await client.getSession(session.id)).lastSeq;
    assert.ok(lastSeq > 8, `enough events to overflow the history (${lastSeq})`);

    // From 0: the daemon no longer holds the oldest, and says so first.
    const all = await collect(client.events(session.id), (event) => event.seq >= lastSeq);
    assert.equal(all[0]!.type, "dropped");
    const marker = all[0] as Extract<LetherEvent, { type: "dropped" }>;
    assert.equal(marker.from, 1);
    assert.equal(marker.to, all[1]!.seq - 1);
    assert.equal(all.at(-1)!.seq, lastSeq);

    // Reconnect after a seq still held: exactly the newer events, then live ones.
    const after = lastSeq - 3;
    const tailIterator = client.events(session.id, { after });
    const newer = collect(tailIterator, (event) => event.type === "turn.finished" && event.seq > lastSeq);
    await client.prompt(session.id, "Again.");
    const seen = await newer;
    assert.deepEqual(seen.slice(0, 3).map((event) => event.seq), [after + 1, after + 2, after + 3]);
    assert.ok(seen.every((event) => event.type !== "dropped"));

    // SSE gives the same events with ids for Last-Event-ID.
    const sse = await new Promise<string>((resolveText, reject) => {
      const controller = new AbortController();
      void fetch(`${client.url}/sessions/${session.id}/events?after=${lastSeq + 1}`, { headers: { authorization: `Bearer ${daemon.token}`, accept: "text/event-stream" }, signal: controller.signal })
        .then(async (response) => {
          assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
          const reader = response.body!.getReader();
          const { value } = await reader.read();
          controller.abort();
          resolveText(new TextDecoder().decode(value));
        }, reject);
    });
    assert.match(sse, new RegExp(`^id: ${lastSeq + 2}\\ndata: \\{`));
  } finally {
    await daemon.close();
  }
});

test("the client's event iterator reconnects with after= when the connection drops", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(new ScriptedModel({ root: [{ say: "One." }, { say: "Two." }] })) });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    // A fetch that cuts the first event stream after its first chunk, as a network drop would.
    const requested: string[] = [];
    let cut = false;
    const flaky: typeof fetch = async (input, init) => {
      const url = String(input);
      requested.push(url);
      const response = await fetch(input, init);
      if (!url.includes("/events") || cut) return response;
      cut = true;
      const reader = response.body!.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      // Only the first two whole lines get through before the "drop".
      const lines = new TextDecoder().decode(value).split("\n").slice(0, 2).join("\n") + "\n";
      return new Response(new ReadableStream({ start(controller) { controller.enqueue(new TextEncoder().encode(lines)); controller.close(); } }), { status: 200 });
    };
    const flakyClient = new (client.constructor as typeof import("../src/client.js").LetherdClient)({ url: client.url, token: daemon.token, fetch: flaky });
    await client.run(session.id, "First.");
    const events = await collect(flakyClient.events(session.id, { backoffMs: 10 }), (event) => event.type === "turn.finished");
    const eventRequests = requested.filter((url) => url.includes("/events"));
    assert.ok(eventRequests.length >= 2, "it reconnected");
    assert.match(eventRequests[1]!, /after=2&/, "from the last seq it had");
    const seqs = events.map((event) => event.seq);
    assert.deepEqual(seqs, Array.from({ length: seqs.length }, (_, index) => index + 1), "every event once, in order, across the reconnect");
  } finally {
    await daemon.close();
  }
});

test("interrupt stops a turn waiting on an approval; a second prompt is 409 unless queued", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({
    roots: [root],
    resolveModel: modelQueue(new ScriptedModel({ root: [...EDIT_SCRIPT.slice(0, 2), { say: "never" }, { say: "Queued turn done." }] })),
  });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    await client.prompt(session.id, "Change one to two.");
    await eventually(async () => (await client.pending(session.id)).length === 1, "the approval");
    await assert.rejects(client.prompt(session.id, "Another."), (error: LetherdError) => error.status === 409);
    const queued = await client.prompt(session.id, "Queued.", { queue: true });
    assert.deepEqual(queued, { turn: 2, queued: true });
    assert.equal((await client.getSession(session.id)).queued, 1);

    const stopped = await client.interrupt(session.id);
    assert.deepEqual(stopped, { interrupted: true, dropped: 1 });
    const first = await client.turn(session.id, 1);
    assert.equal(first.status, "interrupted");
    const second = await client.turn(session.id, 2);
    assert.equal(second.status, "interrupted", "the queue was dropped");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n", "the edit never ran");
    assert.deepEqual(await client.pending(session.id), []);
    assert.equal((await client.getSession(session.id)).status, "idle");
    assert.deepEqual(await client.interrupt(session.id), { interrupted: false, dropped: 0 });
  } finally {
    await daemon.close();
  }
});

test("two sessions at once, on two projects, each with its own model", async () => {
  const one = tempProject({ "a.txt": "one\n" });
  const two = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({
    roots: [one, two],
    resolveModel: modelQueue(new ScriptedModel({ root: EDIT_SCRIPT }), new ScriptedModel({ root: [{ call: "read", input: { path: "a.txt" } }, { say: "Only read." }] })),
  });
  try {
    const client = connect({ home: daemon.home });
    const first = await client.createSession({ root: one, trust: "trusted" });
    const second = await client.createSession({ root: two, trust: "trusted" });
    const firstRun = client.run(first.id, "Edit.");
    // The first waits on its approval while the second runs to the end.
    await eventually(async () => (await client.pending(first.id)).length === 1, "the first session's approval");
    const secondOutcome = await client.run(second.id, "Read.");
    assert.match(secondOutcome.text, /Only read/);
    assert.equal((await client.getSession(first.id)).status, "running");
    const [approval] = await client.pending(first.id);
    await client.respond(first.id, approval!.id, { decision: "deny", note: "not now" });
    const firstOutcome = await firstRun;
    assert.equal(firstOutcome.status, "completed");
    assert.equal(readFileSync(join(one, "a.txt"), "utf8"), "one\n", "denied");
    assert.equal((await client.listSessions()).length, 2);
  } finally {
    await daemon.close();
  }
});

test("idle sessions are closed; a cap limits open sessions", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], idleMs: 400, maxSessions: 1, resolveModel: modelQueue(new ScriptedModel({ root: [{ say: "hi" }] })) });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    await assert.rejects(client.createSession({ root, trust: "trusted" }), (error: LetherdError) => error.status === 429);
    await eventually(async () => (await client.listSessions()).length === 0, "the idle session to close", 20_000);
    await assert.rejects(client.getSession(session.id), (error: LetherdError) => error.status === 404);
    const again = await client.createSession({ root, trust: "trusted" });
    assert.ok(again.id);
  } finally {
    await daemon.close();
  }
});

test("an open event stream keeps a session from idling out", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], idleMs: 300, resolveModel: modelQueue(new ScriptedModel({ root: [{ say: "hi" }] })) });
  try {
    const client = connect({ home: daemon.home });
    const session = await client.createSession({ root, trust: "trusted" });
    const controller = new AbortController();
    const reading = (async () => { for await (const _ of client.events(session.id, { signal: controller.signal })) { /* hold the stream open */ } })().catch(() => undefined);
    await new Promise((resolveWait) => setTimeout(resolveWait, 1200));
    assert.equal((await client.getSession(session.id)).status, "idle", "still open");
    controller.abort();
    await reading;
    await eventually(async () => (await client.listSessions()).length === 0, "the session to close once the stream ended", 20_000);
  } finally {
    await daemon.close();
  }
});

test("shutdown closes every session, ends their streams and removes daemon.json", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const daemon = await testDaemon({ roots: [root], resolveModel: modelQueue(new ScriptedModel({ root: EDIT_SCRIPT })) });
  const client = connect({ home: daemon.home });
  const session = await client.createSession({ root, trust: "trusted" });
  const surface = daemon.sessions.surface(session.id);
  await client.prompt(session.id, "Edit.");
  await eventually(async () => (await client.pending(session.id)).length === 1, "the approval");
  const streaming = collect(client.events(session.id, { maxReconnects: 0 }), (event) => event.type === "session.disposed").catch((error: unknown) => error);
  await daemon.close();
  assert.equal(daemon.sessions.size, 0);
  assert.equal(surface.events.history().at(-1)?.type, "session.disposed", "the session was disposed");
  assert.ok(!existsSync(daemonFile(daemon.home)));
  await streaming;
  await assert.rejects(raw(daemon.port, { path: "/health" }));
});

test("a saved session is resumed by id in a new daemon session", async () => {
  const root = tempProject({ "a.txt": "one\n" });
  const model = new ScriptedModel({ root: [{ say: "First answer." }, (view) => ({ say: view.transcript.includes("First answer.") ? "I remember the first turn." : "Fresh start." })] });
  const daemon = await testDaemon({ roots: [root], persist: true, resolveModel: modelQueue(model) });
  try {
    const client = connect({ home: daemon.home });
    const first = await client.createSession({ root, trust: "trusted" });
    assert.ok(first.letherSessionId);
    assert.equal((await client.run(first.id, "Hello.")).text, "First answer.");
    await client.closeSession(first.id);
    const resumed = await client.createSession({ root, trust: "trusted", resume: first.letherSessionId! });
    assert.equal(resumed.letherSessionId, first.letherSessionId);
    assert.equal((await client.run(resumed.id, "Again.")).text, "I remember the first turn.");
    // The saved session is locked while open: a second daemon session on it is refused.
    await assert.rejects(client.createSession({ root, trust: "trusted", resume: first.letherSessionId! }), (error: LetherdError) => error.status === 409);
  } finally {
    await daemon.close();
  }
});
