import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { KEY, ScriptedModel, StreamingModel, frameHas, renderApp, testSurface, until } from "./tui-helpers.js";

test("a typed prompt runs: the prompt, the tool line and the final reply are shown", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { say: "The file says one." },
    ],
  });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("What does a.txt say?");
    assert.match(app.frame(), /› What does a\.txt say\?/);
    await app.enter();
    const frame = await frameHas(app, "The file says one.");
    assert.match(frame, /› What does a\.txt say\?/, "the prompt is in the transcript");
    assert.match(frame, /✓ read a\.txt/, "the tool call is one compact line");
    await frameHas(app, /Done\.|Not complete/);
    assert.equal(app.controller.isRunning(), false);
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("streamed text is drawn before the final message replaces it", async () => {
  const reply = "Streaming arrives in pieces and then the whole message lands.";
  const model = new StreamingModel({ root: [{ say: reply }] }, 6, 30);
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Say something long.");
    await app.enter();
    await frameHas(app, reply);
    await until(() => !app.controller.isRunning(), 60_000, "the turn to end");
    const frames = app.frames();
    const partial = frames.findIndex((frame) => frame.includes("Streaming arrives") && !frame.includes("message lands.") && frame.includes("▍"));
    const final = frames.findIndex((frame) => frame.includes(reply));
    assert.ok(partial >= 0, "a frame showed the reply part-way, with the streaming cursor");
    assert.ok(partial < final, "the partial frame came first");
    const last = app.frame();
    assert.equal(last.split(reply).length - 1, 1, "the reply is printed once, not once per delta");
    assert.ok(!last.includes("▍"), "no streaming cursor once the message is final");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("an edit in default mode asks; allow once lets it through and the file changes", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      { say: "Changed it." },
    ],
  });
  const { surface, root } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Change one to two.");
    await app.enter();
    const frame = await frameHas(app, "Allow once (y)");
    assert.match(frame, /Approval · main · edit/);
    assert.match(frame, /Change a\.txt \(edit\)/, "the exact path");
    assert.match(frame, /- one/);
    assert.match(frame, /\+ two/);
    assert.match(frame, /why: /, "the reason it asks");
    assert.match(frame, /Always allow \(a\): edit\(a\.txt\)/, "the rule always-allow would save");
    assert.match(frame, /Deny \(n\)/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n", "nothing changed while waiting");
    await app.write("y");
    await frameHas(app, "Changed it.");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n");
    assert.match(app.frame(), /✓ edit a\.txt/);
    assert.ok(!app.frame().includes("Allow once (y)"), "the dialog is gone");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("deny leaves the file alone and the model's next step is shown", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      { say: "Understood, I left a.txt alone." },
    ],
  });
  const { surface, root } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Change one to two.");
    await app.enter();
    await frameHas(app, "Deny (n)");
    await app.write("d");
    await frameHas(app, "Note to the model");
    await app.type("not now");
    await app.enter();
    const frame = await frameHas(app, "Understood, I left a.txt alone.");
    assert.match(frame, /⊘ edit a\.txt/, "the call is shown as denied");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
    const approvals = surface.events.history().filter((event) => event.type === "approval.resolved");
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0]!.type === "approval.resolved" && approvals[0]!.note, "not now", "the note reached the broker");
    assert.match(model.requests.at(-1)!.lastResult, /The user declined this call: not now/, "the model is told who declined and why");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("always allow answers allow-always and saves each offered rule with alwaysAllow", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      { say: "Done editing." },
    ],
  });
  const { surface, root } = await testSurface(model);
  const saved: string[] = [];
  const original = surface.assembled.alwaysAllow.bind(surface.assembled);
  surface.assembled.alwaysAllow = (rule: string) => { saved.push(rule); return original(rule); };
  const app = await renderApp(surface);
  try {
    await app.type("Change one to two.");
    await app.enter();
    await frameHas(app, "Always allow (a)");
    await app.write("a");
    await frameHas(app, "Done editing.");
    assert.deepEqual(saved, ["edit(a.txt)"]);
    assert.match(app.frame(), /Always allowed/);
    assert.match(readFileSync(join(root, ".lether/settings.local.json"), "utf8"), /edit\(a\.txt\)/);
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("a question from the ask tool is answered with typed text", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "ask", input: { question: "Which colour?", options: ["red", "blue"] } },
      (view) => ({ say: `You said ${/answered: (\w+)/.exec(view.lastResult)?.[1] ?? "nothing"}.` }),
    ],
  });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Ask me.");
    await app.enter();
    const frame = await frameHas(app, "Which colour?");
    assert.match(frame, /1\. red/);
    assert.match(frame, /2\. blue/);
    await app.type("green");
    assert.match(app.frame(), /answer › green/);
    await app.enter();
    await frameHas(app, "You said green.");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("a number picks a question's option", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "ask", input: { question: "Which colour?", options: ["red", "blue"] } },
      (view) => ({ say: `Picked ${/answered: (\w+)/.exec(view.lastResult)?.[1] ?? "nothing"}.` }),
    ],
  });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Ask me.");
    await app.enter();
    await frameHas(app, "Which colour?");
    await app.write("2");
    await frameHas(app, "Picked blue.");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("the ledger panel shows tasks with what they need", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Fix the sum", accept: [{ kind: "check", check: "test" }] }, { op: "add", title: "Write notes" }] } },
      { say: "Planned." },
    ],
  }, { say: "Still planned." });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Plan it.");
    await app.enter();
    await until(() => !app.controller.isRunning(), 60_000, "the turn to end");
    await app.type("/tasks");
    await app.enter();
    const frame = await frameHas(app, "Fix the sum");
    assert.match(frame, /Tasks \(revision/);
    assert.match(frame, /\[ \] T1 Fix the sum/);
    assert.match(frame, /needs .*test/);
    assert.match(frame, /Write notes/);
    await app.write(KEY.ctrlT);
    await until(() => !app.frame().includes("Tasks (revision"), 10_000, "the panel to close");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("/help, /cost and an unknown command render", async () => {
  const model = new ScriptedModel({ root: [{ say: "Hello." }] });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("hi");
    await app.enter();
    await frameHas(app, "Hello.");
    await until(() => !app.controller.isRunning(), 60_000, "the turn to end");

    await app.type("/he");
    assert.match(app.frame(), /\/help — Keys and commands/, "completion hint");
    await app.write(KEY.tab);
    assert.match(app.frame(), /^› \/help\s*$/m, "Tab completes");
    await app.enter();
    let frame = await frameHas(app, "Ctrl+C           interrupt");
    assert.match(frame, /\/rewind \[checkpoint\]/);

    await app.type("/cost");
    await app.enter();
    frame = await frameHas(app, "total:");
    assert.match(frame, /main: 10 in · 2 out · cache/);

    await app.type("/nosuchcommand");
    await app.enter();
    await frameHas(app, "Unknown command /nosuchcommand");

    await app.type("/mode auto");
    await app.enter();
    await frameHas(app, "The permission mode is auto now");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("Esc interrupts a slow turn and the prompt comes back; input typed meanwhile is queued and sent after", async () => {
  const model = new ScriptedModel({
    root: [
      { hang: 120_000 },
      { say: "Second prompt answered." },
    ],
  });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Take forever.");
    await app.enter();
    await until(() => app.controller.isRunning(), 30_000, "the turn to start");
    await frameHas(app, "thinking");
    await app.type("And then this.");
    await app.enter();
    let frame = await frameHas(app, "queued (1)");
    assert.match(frame, /1\. And then this\./);
    // On a slow machine Esc could land before the model is called at all; the queued
    // prompt would then take the hanging step and the test would wait it out.
    await until(() => model.requests.length >= 1, 30_000, "the model to be asked");
    await app.write(KEY.escape);
    frame = await frameHas(app, "Second prompt answered.", 60_000);
    assert.match(frame, /Interrupted\./);
    assert.ok(!frame.includes("queued ("), "the queue is empty");
    await until(() => !app.controller.isRunning(), 60_000, "the second turn to end");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("Ctrl+C interrupts a running turn, and a second Ctrl+C quits with 0", async () => {
  const model = new ScriptedModel({ root: [{ hang: 120_000 }] });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Take forever.");
    await app.enter();
    await until(() => app.controller.isRunning(), 30_000, "the turn to start");
    await app.write(KEY.ctrlC);
    await frameHas(app, "Press Ctrl+C again to quit");
    assert.deepEqual(app.exits, []);
    await app.write(KEY.ctrlC);
    await until(() => app.exits.length === 1, 10_000, "the app to exit");
    assert.deepEqual(app.exits, [0]);
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("/mode switches the live session's permission mode: an edit no longer asks; an unknown mode changes nothing", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      { say: "Edited without asking." },
    ],
  });
  const { surface, root } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("/mode sideways");
    await app.enter();
    await frameHas(app, "Unknown mode sideways");
    assert.equal(surface.lether.root.mode, "default");
    await app.type("/mode accept-edits");
    await app.enter();
    await frameHas(app, "The permission mode is accept-edits now (was default)");
    assert.equal(surface.lether.root.mode, "accept-edits");
    await app.type("Change one to two.");
    await app.enter();
    const frame = await frameHas(app, "Edited without asking.");
    assert.match(frame, /accept-edits/, "the status shows the live mode");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n");
    assert.equal(surface.events.history().filter((event) => event.type === "approval.requested").length, 0);
  } finally {
    app.unmount();
    await surface.close();
  }
});
