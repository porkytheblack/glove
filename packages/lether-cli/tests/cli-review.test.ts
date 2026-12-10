import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import test from "node:test";
import type { HeadlessResult } from "../src/run.js";
import { ScriptedModel, plainProject, run, tempHome } from "./cli-helpers.js";

const BASE = ["--no-semantic", "--no-watch"];

test("-p: the model is told nobody is present and which flags would allow the call", async () => {
  const cwd = plainProject();
  const home = tempHome();
  let refusal = "";
  const model = new ScriptedModel({
    root: [
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      (view) => { refusal = view.lastResult; return { say: "Not allowed." }; },
    ],
  });
  const out = await run(["-p", "Change one to two.", ...BASE], { cwd, home, model });
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "one\n");
  assert.match(refusal, /declined by the surface's policy: nobody is present to approve calls in this headless run \(lether -p\)/);
  assert.match(refusal, /--allow \\?"edit\(a\.txt\)\\?", --mode accept-edits or --approve-kinds edit/);
  assert.equal(out.code, 0, out.stderr);
});

test("--max-turns: a turn that reaches it ends with a note saying so", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const reads = Array.from({ length: 6 }, () => ({ call: "read", input: { path: "a.txt" } }));
  const model = new ScriptedModel({ root: [...reads, { say: "Done." }] });
  const out = await run(["-p", "Read a.txt a lot.", ...BASE, "--max-turns", "2", "--output-format", "json"], { cwd, home, model });
  const result = JSON.parse(out.stdout) as HeadlessResult;
  assert.match(result.result, /maximum number of turns \(2\)/);
  assert.ok(model.requests.filter((request) => request.thread === "root").length <= 3, "the model was not called past the limit");
});

test("--max-turns rejects what is not a whole number from 1 to 1000", async () => {
  const cwd = plainProject();
  const home = tempHome();
  for (const bad of ["0", "1001", "two", "1.5"]) {
    const out = await run(["-p", "Hi.", ...BASE, "--max-turns", bad], { cwd, home, model: new ScriptedModel({ root: [{ say: "Hi." }] }) });
    assert.equal(out.code, 2, `--max-turns ${bad}`);
    assert.match(out.stderr, /--max-turns .*whole number from 1 to 1000/);
  }
});

/** A stdout whose reader has gone: every write fails with EPIPE, as a pipe into `head` does. */
class BrokenPipe extends Writable {
  override _write(_chunk: unknown, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    callback(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  }
}

test("-p stream-json into a closed pipe: no crash, the run stops, exit 141, the session is saved", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "read", input: { path: "a.txt" } },
      { say: "Read it twice." },
    ],
  });
  const out = await run(["-p", "Read a.txt.", ...BASE, "--output-format", "stream-json"], { cwd, home, model, stdout: new BrokenPipe() });
  assert.equal(out.code, 141, out.stderr);
  assert.match(out.stderr, /standard output was closed; the run was stopped and the session saved/);
  const next = await run(["-p", "And now?", ...BASE, "--continue", "--output-format", "json"], { cwd, home, model: new ScriptedModel({ root: [{ say: "Continued." }] }) });
  assert.equal(next.code, 0, next.stderr);
  assert.equal((JSON.parse(next.stdout) as HeadlessResult).result, "Continued.");
});

test("the terminal interface refuses to start blank when CI is set, and says what to do", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const out = await run([], { cwd, home, isTTY: true, env: { PATH: process.env.PATH, HOME: home, CI: "true" }, model: new ScriptedModel({ root: [] }) });
  assert.equal(out.code, 2);
  assert.match(out.stderr, /CI is set, so the terminal interface would draw nothing.*env -u CI lether.*-p "<prompt>"/);
  const off = await run([], { cwd, home, isTTY: true, env: { PATH: process.env.PATH, HOME: home, CI: "false" }, model: new ScriptedModel({ root: [] }), runTui: async () => 0 });
  assert.equal(off.code, 0, off.stderr);
});
