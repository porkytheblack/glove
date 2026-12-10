import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runTui } from "../src/tui/index.js";
import { KEY, ScriptedModel, frameHas, renderApp, testSurface, until } from "./tui-helpers.js";

test("a child thread is shown indented while it works, and its report after", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ goal: "Read a.txt and report what it says.", agent: "explore", name: "reader" }] } },
      { say: "The child read it." },
    ],
    th_2: [
      { call: "read", input: { path: "a.txt" } },
      { say: "a.txt says one." },
    ],
  }, { say: "Nothing more." });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Use a child.");
    await app.enter();
    const frame = await frameHas(app, "The child read it.");
    assert.match(frame, /✓ agent explore: Read a\.txt/);
    assert.ok(app.frames().some((one) => /↳ reader \(th_2\)/.test(one)), "the running child was shown under the turn");
    await app.type("/threads");
    await app.enter();
    const roster = await frameHas(app, "Threads");
    assert.match(roster, /main · /);
    assert.match(roster, / {2}reader \[explore\] · done/);
    await app.type("/focus reader");
    await app.enter();
    const focused = await frameHas(app, "Thread reader (th_2)");
    assert.match(focused, /✓ read a\.txt/);
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("multi-line input with Alt+Enter, and history with up and down", async () => {
  const model = new ScriptedModel({ root: [] }, { say: "ok." });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("first line");
    await app.write(KEY.altEnter);
    await app.type("second line");
    assert.match(app.frame(), /› first line\n {2}second line/);
    await app.enter();
    await until(() => !app.controller.isRunning() && app.controller.getState().lastSummary !== undefined, 60_000, "the turn to end");
    const turn = surface.events.history().find((event) => event.type === "turn.started");
    assert.equal(turn?.type === "turn.started" && turn.request, "first line\nsecond line");
    await app.type("draft");
    await app.write(KEY.up);
    assert.match(app.frame(), /second line/, "up recalls the previous prompt");
    await app.write(KEY.up);
    await app.write(KEY.up);
    await app.write(KEY.down);
    await app.write(KEY.down);
    await app.write(KEY.down);
    assert.match(app.frame(), /› draft/, "down past the newest returns to the draft");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("/rewind lists checkpoints, previews and restores on y", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      { say: "Edited." },
    ],
  });
  const { surface, root } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("Edit it.");
    await app.enter();
    await frameHas(app, "Allow once (y)");
    await app.write("y");
    await frameHas(app, "Edited.");
    await until(() => !app.controller.isRunning(), 60_000, "the turn to end");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "two\n");
    await app.type("/rewind");
    await app.enter();
    await frameHas(app, /C1 {2}before edit in main/);
    await app.type("/rewind C1");
    await app.enter();
    const frame = await frameHas(app, "Restore the files to C1?");
    assert.match(frame, /M a\.txt/);
    await app.write("y");
    await frameHas(app, "Files restored to C1");
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\n");
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("/doctor, /trust and /clear render without a turn", async () => {
  const model = new ScriptedModel({ root: [] });
  const { surface } = await testSurface(model);
  const app = await renderApp(surface);
  try {
    await app.type("/trust");
    await app.enter();
    await frameHas(app, /is trusted/);
    await app.type("/doctor");
    await app.enter();
    await frameHas(app, "Doctor");
    await app.type("/clear");
    await app.enter();
    await until(() => app.controller.getState().committed.length === 0, 10_000, "the transcript to clear");
    assert.equal(app.controller.getState().epoch, 1);
  } finally {
    app.unmount();
    await surface.close();
  }
});

test("at 40 columns and without colour, no line is wider than the terminal", async () => {
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/a/very/long/directory/name/that/goes/on/and/on/file.txt" } },
      { call: "edit", input: { path: "src/a/very/long/directory/name/that/goes/on/and/on/file.txt", old: "one", new: "a much longer replacement line that will not fit in forty columns at all" } },
      { say: "Edited the long file." },
    ],
  });
  const { surface } = await testSurface(model, { "src/a/very/long/directory/name/that/goes/on/and/on/file.txt": "one\n" });
  const app = await renderApp(surface, { columns: 40, color: false });
  try {
    await app.type("Edit the long file.");
    await app.enter();
    const frame = await frameHas(app, "Allow once (y)");
    // Wrapped text is fine; nothing may run past the edge.
    const widest = Math.max(...frame.split("\n").map((line) => [...line].length));
    assert.ok(widest <= 40, `widest line is ${widest}:\n${frame}`);
    assert.ok(!/\u001B\[3\dm/.test(app.frames().join("")), "no colour escapes");
    await app.write("y");
    const done = await frameHas(app, "Edited the long file.");
    const widestDone = Math.max(...done.split("\n").map((line) => [...line].length));
    assert.ok(widestDone <= 40, `widest line is ${widestDone}:\n${done}`);
  } finally {
    app.unmount();
    await surface.close();
  }
});

/** A terminal-like pair of streams, as ink-testing-library makes them, but not in debug mode. */
class FakeStdin extends EventEmitter {
  isTTY = true;
  private data: string | null = null;
  rawMode: boolean[] = [];
  write(data: string): void { this.data = data; this.emit("readable"); this.emit("data", data); }
  read(): string | null { const { data } = this; this.data = null; return data; }
  setEncoding(): void {}
  setRawMode(mode: boolean): void { this.rawMode.push(mode); }
  resume(): void {}
  pause(): void {}
  ref(): void {}
  unref(): void {}
}

class FakeStdout extends EventEmitter {
  isTTY = true;
  columns = 80;
  rows = 24;
  written = "";
  write(chunk: string): boolean { this.written += chunk; return true; }
}

test("runTui resolves 0 on /quit, turns raw mode off and leaves no handles", async () => {
  const model = new ScriptedModel({ root: [{ say: "Hi there." }] });
  const { surface } = await testSurface(model);
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  try {
    const done = runTui({ surface, stdin: stdin as never, stdout: stdout as never, modelLabel: "scripted/test", initialPrompt: "Say hi." });
    await until(() => stdout.written.includes("Hi there."), 60_000, "the initial prompt's reply");
    await new Promise((resolve) => setTimeout(resolve, 100));
    stdin.write("/quit");
    await new Promise((resolve) => setTimeout(resolve, 50));
    stdin.write("\r");
    assert.equal(await done, 0);
    assert.equal(stdin.rawMode.at(-1), false, "raw mode is off again");
    assert.equal(stdin.listenerCount("readable"), 0, "no input listener is left");
  } finally {
    await surface.close();
  }
});

test("runTui resolves 0 on Ctrl+C when idle", async () => {
  const model = new ScriptedModel({ root: [] });
  const { surface } = await testSurface(model);
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  try {
    const done = runTui({ surface, stdin: stdin as never, stdout: stdout as never, modelLabel: "scripted/test" });
    // Where CI is set, Ink writes frames only when it unmounts, so wait for
    // raw mode instead of a frame.
    await until(() => stdin.rawMode.at(-1) === true, 30_000, "the app to start reading keys");
    await new Promise((resolve) => setTimeout(resolve, 100));
    stdin.write(KEY.ctrlC);
    assert.equal(await done, 0);
  } finally {
    await surface.close();
  }
});

test("runTui: SIGINT (the signal) while an approval waits ends the interface with 130 and gives the terminal back", async () => {
  const model = new ScriptedModel({ root: [{ call: "edit", input: { path: "a.txt", old: "one", new: "two" } }, { say: "Stopped." }] });
  const { surface } = await testSurface(model);
  const stdin = new FakeStdin();
  const stdout = new FakeStdout();
  const interrupt = new AbortController();
  try {
    const done = runTui({ surface, stdin: stdin as never, stdout: stdout as never, modelLabel: "scripted/test", initialPrompt: "Edit.", signal: interrupt.signal });
    await until(() => surface.interactions.pending().length === 1, 60_000, "the approval");
    interrupt.abort();
    assert.equal(await done, 130);
    assert.equal(stdin.rawMode.at(-1), false, "raw mode is off again");
  } finally {
    await surface.close();
  }
});

test("runTui refuses a stdin that is not a terminal", async () => {
  const model = new ScriptedModel({ root: [] });
  const { surface } = await testSurface(model);
  const stdin = new FakeStdin();
  stdin.isTTY = false;
  const stdout = new FakeStdout();
  try {
    assert.equal(await runTui({ surface, stdin: stdin as never, stdout: stdout as never, modelLabel: "x" }), 2);
    assert.match(stdout.written, /needs an interactive terminal/);
  } finally {
    await surface.close();
  }
});
