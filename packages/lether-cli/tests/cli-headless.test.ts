import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { ModelAdapter, ModelPromptResult } from "glove-core";
import { decodeEvent, reduceAll, type LetherEvent } from "lether";
import type { HeadlessResult } from "../src/run.js";
import { ScriptedModel, checkedProject, editScript, plainProject, run, tempHome, tempProject } from "./cli-helpers.js";

const EDIT = ["-p", "Change one to two in a.txt.", "--mode", "accept-edits", "--no-semantic", "--no-watch"];

test("-p text: the reply on stdout, progress on stderr, exit 0, the file changed", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const out = await run(EDIT, { cwd, home, model: editScript() });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stdout, /^Changed a\.txt\./);
  assert.doesNotMatch(out.stdout, /edit:/, "progress stays off stdout");
  assert.match(out.stderr, /edit: /);
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "two\n");
});

test("-p json: one object with the result, the session, usage and the calls", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const out = await run([...EDIT, "--output-format", "json"], { cwd, home, model: editScript(), modelLabel: "scripted" });
  assert.equal(out.code, 0, out.stderr);
  const lines = out.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  const result = JSON.parse(lines[0]!) as HeadlessResult;
  assert.equal(result.type, "result");
  assert.equal(result.result, "Changed a.txt.");
  assert.equal(result.complete, true);
  assert.equal(result.exitCode, 0);
  assert.equal(result.model, "scripted");
  assert.match(result.sessionId ?? "", /^s_/);
  assert.ok(Object.values(result.usage).some((usage) => usage.tokensIn > 0), "usage per thread");
  assert.equal(result.calls.byTool.edit?.count, 1);
  assert.equal(result.calls.denied, 0);
  assert.equal(typeof result.durationMs, "number");
});

test("-p stream-json: every line but the last decodes, folds to an ended view, and the last is the result", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const out = await run([...EDIT, "--output-format", "stream-json"], { cwd, home, model: editScript() });
  assert.equal(out.code, 0, out.stderr);
  const lines = out.stdout.trim().split("\n");
  const last = JSON.parse(lines.pop()!) as HeadlessResult;
  assert.equal(last.type, "result");
  assert.equal(last.complete, true);
  const events: LetherEvent[] = lines.map((line) => decodeEvent(line));
  const raw = lines.map((line) => JSON.parse(line) as LetherEvent);
  assert.deepEqual(events.map((event) => event.seq), events.map((_, index) => index + 1), "no gaps and nothing dropped");
  assert.equal(events[0]?.type, "session.started");
  assert.equal(events.at(-1)?.type, "session.disposed");
  for (const type of ["turn.started", "tool.finished", "turn.finished"]) assert.ok(events.some((event) => event.type === type), `saw ${type}`);
  const view = reduceAll(events);
  assert.deepEqual(view, reduceAll(raw), "decoding changes nothing the reducer sees");
  assert.equal(view.status, "ended");
  assert.equal(view.partial, false);
  assert.equal(view.lastSeq, events.length);
});

test("-p exits 1 when the completion gate is not satisfied", async () => {
  const cwd = checkedProject();
  const home = tempHome();
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/sum.js" } },
      { call: "edit", input: { path: "src/sum.js", old: "a - b", new: "a + b" } },
      { say: "Fixed." }, { say: "Fixed, I promise." }, { say: "Still fixed." }, { say: "Done." }, { say: "Done." },
    ],
  });
  const out = await run(["-p", "Fix sum.", "--mode", "accept-edits", "--no-semantic", "--no-watch", "--output-format", "json"], { cwd, home, model });
  assert.equal(out.code, 1, out.stderr);
  const result = JSON.parse(out.stdout) as HeadlessResult;
  assert.equal(result.complete, false);
  assert.ok(result.rounds > 0, "the gate sent the turn back");
  assert.equal(result.exitCode, 1);
});

test("-p in default mode: an edit is denied at once, with a reason; the file is untouched", async () => {
  const cwd = plainProject();
  const home = tempHome();
  let refusal = "";
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "a.txt" } },
      { call: "edit", input: { path: "a.txt", old: "one", new: "two" } },
      (view) => { refusal = view.lastResult; return { say: "I was not allowed to edit a.txt." }; },
    ],
  });
  const started = Date.now();
  const out = await run(["-p", "Change one to two.", "--no-semantic", "--no-watch", "--output-format", "json"], { cwd, home, model });
  assert.ok(Date.now() - started < 60_000, "nothing waited for a person");
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "one\n");
  assert.match(refusal, /Not run/);
  const result = JSON.parse(out.stdout) as HeadlessResult;
  assert.equal(result.denied.length, 1);
  assert.equal(result.denied[0]!.allowWith, "edit(a.txt)");
  assert.match(result.denied[0]!.reason, /headless run.*--allow "edit\(a\.txt\)"/);
  assert.equal(result.calls.denied, 1);
});

test("-p --approve-kinds edit lets an edit through in default mode", async () => {
  const cwd = plainProject();
  const out = await run(["-p", "Change it.", "--no-semantic", "--no-watch", "--approve-kinds", "edit"], { cwd, home: tempHome(), model: editScript() });
  assert.equal(out.code, 0, out.stderr);
  assert.match(out.stderr, /approved: Change a\.txt/);
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "two\n");
});

test("-p --allow lets a shell command through; another command is still denied", async () => {
  const cwd = plainProject();
  let first = "";
  let second = "";
  const model = new ScriptedModel({
    root: [
      { call: "shell", input: { command: "printf allowed-output" } },
      (view) => { first = view.lastResult; return { call: "shell", input: { command: "printf other" } }; },
      (view) => { second = view.lastResult; return { say: "Ran it." }; },
    ],
  });
  const out = await run(["-p", "Run printf.", "--no-semantic", "--no-watch", "--allow", "shell(printf allowed-output)", "--output-format", "json"], { cwd, home: tempHome(), model });
  assert.equal(out.code, 0, out.stderr);
  assert.match(first, /allowed-output/);
  assert.match(second, /Not run/);
  const result = JSON.parse(out.stdout) as HeadlessResult;
  assert.equal(result.calls.byTool.shell?.count, 2);
  assert.equal(result.calls.byTool.shell?.denied, 1);
});

test("-p: a question from the ask tool gets no answer, and that is reported", async () => {
  const cwd = plainProject();
  let answer = "";
  const model = new ScriptedModel({
    root: [
      { call: "ask", input: { question: "Which file should I change?" } },
      (view) => { answer = view.lastResult; return { say: "Nobody answered, so I changed nothing." }; },
    ],
  });
  const out = await run(["-p", "Change something.", "--no-semantic", "--no-watch"], { cwd, home: tempHome(), model });
  assert.match(out.stderr, /question left unanswered \(headless\): Which file/);
  assert.ok(answer.length > 0);
  assert.match(out.stdout, /Nobody answered/);
});

test("--continue: the second run sees the first run's conversation", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const first = new ScriptedModel({ root: [{ say: "Noted: the codeword is PELICAN." }] });
  const one = await run(["-p", "Remember the codeword PELICAN.", "--no-semantic", "--no-watch", "--output-format", "json"], { cwd, home, model: first });
  assert.equal(one.code, 0, one.stderr);
  const firstId = (JSON.parse(one.stdout) as HeadlessResult).sessionId;
  const second = new ScriptedModel({ root: [{ say: "The codeword was PELICAN." }] });
  const two = await run(["-p", "What was the codeword?", "--continue", "--no-semantic", "--no-watch", "--output-format", "json"], { cwd, home, model: second });
  assert.equal(two.code, 0, two.stderr);
  assert.equal((JSON.parse(two.stdout) as HeadlessResult).sessionId, firstId);
  assert.match(second.requests[0]!.transcript, /Remember the codeword PELICAN/);
  assert.match(second.requests[0]!.transcript, /Noted: the codeword is PELICAN/);

  const fresh = new ScriptedModel({ root: [{ say: "No idea." }] });
  await run(["-p", "What was the codeword?", "--no-semantic", "--no-watch"], { cwd, home, model: fresh });
  assert.doesNotMatch(fresh.requests[0]!.transcript, /PELICAN/, "without --continue a new session starts");

  const resumed = new ScriptedModel({ root: [{ say: "PELICAN." }] });
  const three = await run(["-p", "Again?", "--resume", firstId!, "--no-semantic", "--no-watch"], { cwd, home, model: resumed });
  assert.equal(three.code, 0, three.stderr);
  assert.match(resumed.requests[0]!.transcript, /What was the codeword\?/);
});

test("--resume of an unknown session is a configuration error", async () => {
  const out = await run(["-p", "x", "--resume", "s_nope", "--no-semantic", "--no-watch"], { cwd: plainProject(), home: tempHome(), model: editScript() });
  assert.equal(out.code, 2);
  assert.match(out.stderr, /no session s_nope/);
});

test("-p reads the prompt from stdin when none is given", async () => {
  const model = new ScriptedModel({ root: [{ say: "Hello from stdin." }] });
  const out = await run(["-p", "--no-semantic", "--no-watch", "--no-persist"], { cwd: plainProject(), home: tempHome(), model, input: "Say hello.\n" });
  assert.equal(out.code, 0, out.stderr);
  assert.match(model.requests[0]!.transcript, /Say hello\./);
});

test("a slash command is expanded before the run; an unknown one is a usage error", async () => {
  const cwd = tempProject({
    "a.txt": "one\n",
    ".claude/commands/greet.md": "---\ndescription: Greet someone\nargument-hint: <name> <topic>\n---\n\nSay hello to $1 and talk about $2.\n",
  });
  const home = tempHome();
  const model = new ScriptedModel({ root: [{ say: "Hello Ada." }] });
  const out = await run(["-p", "/greet Ada \"the weather\"", "--no-semantic", "--no-watch", "--no-persist"], { cwd, home, model });
  assert.equal(out.code, 0, out.stderr);
  assert.match(model.requests[0]!.transcript, /Say hello to Ada and talk about the weather\./);

  const unknown = await run(["-p", "/nope", "--no-semantic", "--no-watch", "--no-persist"], { cwd, home, model: new ScriptedModel({ root: [] }) });
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /\/nope is not a command here\. Known: .*\/greet/);
});

test("an untrusted project: a one-line note on stderr says what was withheld; --trust trusts it for the run", async () => {
  const cwd = tempProject({ "a.txt": "one\n", ".mcp.json": JSON.stringify({ mcpServers: { notes: { command: "definitely-not-a-binary-xyz" } } }) });
  const home = tempHome();
  const out = await run(["-p", "Hi.", "--no-semantic", "--no-watch", "--no-persist"], { cwd, home, model: new ScriptedModel({ root: [{ say: "Hi." }] }) });
  assert.equal(out.code, 0, out.stderr);
  const note = out.stderr.split("\n").find((line) => line.includes("not trusted"));
  assert.ok(note, out.stderr);
  assert.match(note!, /withheld: 1 MCP server\. .*lether trust grant.*--trust/);

  const trusted = await run(["-p", "Hi.", "--trust", "--no-semantic", "--no-watch", "--no-persist"], { cwd, home, model: new ScriptedModel({ root: [{ say: "Hi." }] }) });
  assert.doesNotMatch(trusted.stderr, /not trusted/);
  const again = await run(["trust", "--json"], { cwd, home });
  assert.equal(JSON.parse(again.stdout).state, "untrusted", "--trust wrote nothing");
});

test("a turn that fails exits 1 and says why", async () => {
  const failing: ModelAdapter = {
    name: "failing",
    setSystemPrompt() { /* unused */ },
    async prompt(): Promise<ModelPromptResult> { throw new Error("the provider is down"); },
  };
  const out = await run(["-p", "Hi.", "--no-semantic", "--no-watch", "--no-persist"], { cwd: plainProject(), home: tempHome(), model: failing });
  assert.equal(out.code, 1);
  assert.match(out.stderr, /the provider is down/);
});

test("SIGINT: the run is aborted through the signal, the surface closes, and main resolves 130", async () => {
  const controller = new AbortController();
  const slow: ModelAdapter = {
    name: "slow",
    setSystemPrompt() { /* unused */ },
    prompt(_request, _notify, signal): Promise<ModelPromptResult> {
      setTimeout(() => controller.abort(new Error("SIGINT")), 50);
      return new Promise((_, reject) => {
        if (signal?.aborted) return reject(new Error("aborted"));
        signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  };
  const cwd = plainProject();
  const home = tempHome();
  const out = await run(["-p", "Take your time.", "--no-semantic", "--no-watch", "--output-format", "json"], { cwd, home, model: slow, signal: controller.signal });
  assert.equal(out.code, 130, out.stderr);
  const result = JSON.parse(out.stdout) as HeadlessResult;
  assert.equal(result.interrupted, true);
  // The session was released: it can be continued at once.
  const next = await run(["-p", "Go on.", "--continue", "--no-semantic", "--no-watch"], { cwd, home, model: new ScriptedModel({ root: [{ say: "Going on." }] }) });
  assert.equal(next.code, 0, next.stderr);
});

test("the model comes from flags or the environment; with none, exit 2 names the variables", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const none = await run(["-p", "Hi."], { cwd, home });
  assert.equal(none.code, 2);
  assert.match(none.stderr, /LETHER_PROVIDER/);
  assert.match(none.stderr, /LETHER_MODEL/);
  assert.equal(none.stdout, "");

  const noKey = await run(["-p", "Hi.", "--provider", "openrouter", "--model", "x/y"], { cwd, home });
  assert.equal(noKey.code, 2);
  assert.match(noKey.stderr, /OPENROUTER_API_KEY/);

  const unknown = await run(["-p", "Hi."], { cwd, home, env: { LETHER_PROVIDER: "nowhere", HOME: home } });
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown provider "nowhere"/);

  const bare = await run(["-p", "Hi.", "--model", "gpt-9"], { cwd, home });
  assert.equal(bare.code, 2);
  assert.match(bare.stderr, /names no provider/);

  mkdirSync(join(home, ".lether"), { recursive: true });
  writeFileSync(join(home, ".lether", "settings.json"), JSON.stringify({ models: { lead: "small" } }));
  const alias = await run(["-p", "Hi."], { cwd, home });
  assert.equal(alias.code, 2);
  assert.match(alias.stderr, /models\.lead.*LETHER_MODEL_SMALL/);
});
