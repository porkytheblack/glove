import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { getToolJsonSchema, type ModelPromptResult, type PromptRequest } from "glove-core";
import {
  HookBus, Ledger, PermissionPolicy, ThreadStore, assemble, codeExtension, createLether, detectCheckProfile, mcpExtension,
  openSession, registerHooks, runCommandHook, type LetherExtension,
} from "../src/index.js";
import { codeService } from "../src/code/service.js";
import { detectExtraChecks } from "../src/evidence.js";
import { mcpServer, tempDir, writeFiles } from "./assemble-helpers.js";
import { TS_WORKSPACE } from "./code-helpers.js";
import { ScriptedModel, tempProject, tempState, type Step } from "./helpers.js";
import { writeUserConfig } from "./mcp-helpers.js";

// ── hooks ────────────────────────────────────────────────────────────────

test("a hook command gets its env over the host's, and never NODE_TEST_CONTEXT", async () => {
  const had = process.env.NODE_TEST_CONTEXT;
  process.env.NODE_TEST_CONTEXT ??= "child";
  try {
    const out = join(tempDir("hook"), "out");
    await runCommandHook(`printf '%s|%s' "$HOOK_VALUE" "\${NODE_TEST_CONTEXT:-unset}" > '${out}'`, { event: "SessionStart" }, { timeoutMs: 20_000, env: { HOOK_VALUE: "given" } });
    assert.equal(readFileSync(out, "utf8"), "given|unset");
  } finally {
    if (had === undefined) delete process.env.NODE_TEST_CONTEXT;
  }
});

test("settings hooks receive variables through the environment, not spliced into the command", async () => {
  const root = tempProject({}, { git: false });
  const out = join(tempDir("hook"), "out");
  const bus = new HookBus();
  // A value a shell would run if it were pasted into the command text.
  const hostile = "it's $(touch pwned) `touch pwned2`";
  const registered = registerHooks(bus, { SessionStart: [{ hooks: [{ type: "command", command: `printf '%s|%s' "$CLAUDE_PROJECT_DIR" "$ODD" > '${out}'` }] }] }, { cwd: root, source: "test", env: { ODD: hostile } });
  assert.equal(registered.count, 1);
  await bus.emit("SessionStart", { thread: "th_1" });
  assert.equal(readFileSync(out, "utf8"), `${root}|${hostile}`);
  assert.equal(existsSync(join(root, "pwned")), false);
  assert.equal(existsSync(join(root, "pwned2")), false);
});

test("continue: false from a hook ends the request or the turn with its stopReason", async () => {
  const stop = (reason: string) => `printf '%s' '{"continue": false, "stopReason": "${reason}"}'`;

  const prompt = new HookBus();
  prompt.onCommand("UserPromptSubmit", stop("enough for today"));
  const unused = new ScriptedModel({ root: [] });
  const first = createLether({ root: tempProject({ "README.md": "A project.\n" }), stateDir: tempState(), model: unused, hooks: prompt });
  try {
    const result = await first.run("Do something.");
    assert.equal(result.complete, false);
    assert.match(result.problems.join("\n"), /enough for today/);
    assert.equal(unused.requests.length, 0, "the model was never asked");
  } finally {
    await first.dispose();
  }

  const tools = new HookBus();
  tools.onCommand("PreToolUse", stop("tool budget spent"), { matcher: "read" });
  const model = new ScriptedModel({ root: [{ call: "read", input: { path: "a.txt" } }, { say: "unreachable" }] });
  const second = createLether({ root: tempProject({ "a.txt": "a\n" }), stateDir: tempState(), model, hooks: tools });
  try {
    const result = await second.run("Read a.txt.");
    assert.match(result.stopped ?? "", /a hook ended the turn \(tool budget spent\)/);
    assert.equal(model.requests.length, 1, "no model call after the hook stopped the turn");
  } finally {
    await second.dispose();
  }
});

// ── turn lifecycle ───────────────────────────────────────────────────────

class FailingModel extends ScriptedModel {
  override async prompt(_request: PromptRequest): Promise<ModelPromptResult> {
    throw new Error("the model is down");
  }
}

test("extensions hear beforeTurn, and turnFailed instead of afterTurn when a turn throws", async () => {
  const events: string[] = [];
  const recorder: LetherExtension = {
    name: "recorder",
    beforeTurn: (_session, thread) => { events.push(`before ${thread.id}`); },
    afterTurn: (_session, thread) => { events.push(`after ${thread.id}`); },
    turnFailed: (_session, thread, error) => {
      events.push(`failed ${thread.id}: ${(error as Error).message}`);
      throw new Error("a broken listener does not hide the turn's error");
    },
  };
  const root = tempProject({ "README.md": "A project.\n" });
  const failing = createLether({ root, stateDir: tempState(), model: new FailingModel({}), extensions: [recorder] });
  try {
    await assert.rejects(failing.run("Hello."), /the model is down/);
    assert.deepEqual(events, ["before th_1", "failed th_1: the model is down"]);
  } finally {
    await failing.dispose();
  }
  events.length = 0;
  const working = createLether({ root, stateDir: tempState(), model: new ScriptedModel({ root: [{ say: "Hi." }] }), extensions: [recorder] });
  try {
    await working.run("Hello.");
    assert.deepEqual(events, ["before th_1", "after th_1"]);
  } finally {
    await working.dispose();
  }
});

test("a turn that throws leaves the saved session open, so the next run reports it interrupted", async () => {
  const root = tempProject({ "README.md": "A project.\n" });
  const home = tempDir("home");
  const opened = await openSession({ root, home });
  const lether = createLether({ root, stateDir: tempState(), model: new FailingModel({}), extensions: [opened.extension] });
  try {
    await assert.rejects(lether.run("Hello."), /the model is down/);
  } finally {
    await lether.dispose();
  }
  const again = await openSession({ root, home, session: opened.sessionId });
  try {
    assert.ok(again.interrupted, "the failed turn reads as interrupted");
  } finally {
    again.close();
  }
  const clean = await openSession({ root, home, session: opened.sessionId });
  try {
    assert.equal(clean.interrupted, undefined, "once repaired, it is not reported again");
  } finally {
    clean.close();
  }
});

// ── ledger, permissions, store ─────────────────────────────────────────

test("the ledger shows the newest note of tasks in progress or blocked, one short line each", async () => {
  const ledger = new Ledger();
  await ledger.apply([{ op: "add", title: "One" }, { op: "add", title: "Two" }, { op: "add", title: "Three" }], 0, "th_1");
  await ledger.apply([
    { op: "start", id: "T1" }, { op: "note", id: "T1", note: "old note" }, { op: "note", id: "T1", note: `newest\nnote ${"x".repeat(400)}` },
    { op: "note", id: "T3", note: "pending tasks keep their notes to themselves" },
  ], 1, "th_1");
  await ledger.apply([{ op: "block", id: "T2", reason: "needs a key" }, { op: "note", id: "T2", note: "asked the user" }], 2, "th_1");
  const text = await ledger.render();
  const notes = text.split("\n").filter((line) => line.startsWith("  note: "));
  assert.equal(notes.length, 2);
  assert.match(notes[0]!, /^ {2}note: newest note x+…$/);
  assert.ok(notes[0]!.length < 220, "one short line");
  assert.equal(notes[1], "  note: asked the user");
  assert.doesNotMatch(text, /old note|keep their notes/);
});

test("a whole-server rule such as mcp__github matches every tool of that server", () => {
  const policy = new PermissionPolicy({ rules: { deny: ["mcp__github"], allow: ["mcp__plugin_kit_notes"] } });
  assert.equal(policy.decide({ tool: "github__create_issue", kind: "external" }).decision, "deny");
  assert.equal(policy.decide({ tool: "github__search", kind: "read" }).decision, "deny");
  assert.equal(policy.decide({ tool: "githubber__search", kind: "external" }).decision, "ask", "another server is not covered");
  assert.equal(policy.decide({ tool: "plugin_kit_notes__create_note", kind: "external" }).decision, "allow");
});

test("ThreadStore keeps what a thread spent across compaction's counter reset", async () => {
  const store = new ThreadStore("th_1");
  await store.addTokens({ tokens_in: 100, tokens_out: 20 });
  await store.incrementTurn();
  await store.resetCounters();
  await store.addTokens({ tokens_in: 5, tokens_out: 1 });
  assert.equal(await store.getTurnCount(), 0);
  const spent = await store.getTokenConsumption();
  assert.equal(spent.tokens_in, 105);
  assert.equal(spent.tokens_out, 21);
});

// ── gateway ──────────────────────────────────────────────────────────────

class SchemaModel extends ScriptedModel {
  readonly schemas = new Map<string, unknown>();
  override async prompt(request: PromptRequest): Promise<ModelPromptResult> {
    for (const tool of request.tools ?? []) this.schemas.set(tool.name, getToolJsonSchema(tool));
    return super.prompt(request);
  }
}

test("an MCP tool reaches the model with the server's own JSON schema", async () => {
  const home = tempDir("home");
  writeUserConfig(home, { notes: mcpServer(join(tempDir("marker"), "m")) });
  const model = new SchemaModel({ root: [{ say: "Seen." }] });
  const lether = createLether({ root: tempProject({ "README.md": "A project.\n" }), stateDir: tempState(), model, extensions: [mcpExtension({ home, env: process.env })] });
  try {
    await lether.run("Look.");
    const schema = model.schemas.get("notes__lookup") as { type: string; properties: { query: { type: string; description: string } }; required: string[] };
    assert.equal(schema.type, "object");
    assert.deepEqual(schema.properties.query, { type: "string", description: "What to find." });
    assert.deepEqual(schema.required, ["query"]);
  } finally {
    await lether.dispose();
  }
});

test("reading or stopping a background command asks nothing more once it was approved", async () => {
  const asked: string[] = [];
  const handle = (text: string) => /bg_\d+/.exec(text)?.[0] ?? "missing";
  const steps: Step[] = [
    { call: "shell", input: { command: "sleep 20", background: true } },
    (view) => ({ call: "shell", input: { handle: handle(view.lastResult) } }),
    (view) => ({ call: "shell", input: { handle: handle(view.transcript), kill: true } }),
    { say: "Stopped it." },
  ];
  const model = new ScriptedModel({ root: steps });
  const lether = createLether({
    root: tempProject({ "README.md": "A project.\n" }), stateDir: tempState(), model,
    approve: ({ call }) => { asked.push(call.command ?? call.tool); return true; },
  });
  try {
    await lether.run("Run a sleep in the background, then stop it.");
    assert.deepEqual(asked, ["sleep 20"], "only the start was asked about");
    assert.match(model.seenBy("root")[3]!.lastResult, /stopped|killed/);
  } finally {
    await lether.dispose();
  }
});

test("an old failed result reaches the model as its short headline, not its full text", async () => {
  const long = "LONG".repeat(400);
  const model = new ScriptedModel({
    root: [
      { call: "shell", input: { command: `node -e "console.log('first line of the failure'); console.log('${long}'); process.exit(3)"` } },
      { say: "It failed." },
      { say: "Still failed." },
    ],
  });
  const lether = createLether({ root: tempProject({ "README.md": "A project.\n" }), stateDir: tempState(), model, mode: "auto" });
  try {
    await lether.run("Run it.");
    assert.ok(model.seenBy("root")[1]!.transcript.includes(long), "the fresh failure is shown whole");
    await lether.run("And now?");
    const later = model.seenBy("root")[2]!.transcript;
    assert.ok(!later.includes(long), "the old failure is no longer shown whole");
    assert.match(later, /first line of the failure/, "its headline stays");
  } finally {
    await lether.dispose();
  }
});

// ── session ──────────────────────────────────────────────────────────────

test("the shell environment is saved with the session and restored in a new Lether", async () => {
  const root = tempProject({ "README.md": "A project.\n" });
  const first = createLether({
    root, stateDir: tempState(), mode: "auto",
    model: new ScriptedModel({ root: [{ call: "shell", input: { command: "export LETHER_SAVED_VAR=kept-value" } }, { say: "Set." }] }),
  });
  let snapshot;
  try {
    await first.run("Set it.");
    snapshot = first.session.toJSON();
    assert.deepEqual(snapshot.shellEnv, { LETHER_SAVED_VAR: "kept-value" });
  } finally {
    await first.dispose();
  }
  const model = new ScriptedModel({ root: [{ call: "shell", input: { command: "printenv LETHER_SAVED_VAR" } }, { say: "Read." }] });
  const second = createLether({ root, stateDir: tempState(), mode: "auto", model, restore: JSON.parse(JSON.stringify(snapshot)) });
  try {
    await second.run("Read it.");
    assert.match(model.seenBy("root")[1]!.lastResult, /kept-value/);
  } finally {
    await second.dispose();
  }
});

// ── location and verify ──────────────────────────────────────────────────

test("<location> names the package with its own checks, and verify runs them where they must run", async () => {
  const root = tempProject({
    "package.json": JSON.stringify({ name: "outer", version: "1.0.0" }),
    "tools/gen/package.json": JSON.stringify({ name: "@acme/gen", version: "1.0.0", scripts: { test: "node -e \"require('fs').writeFileSync('ran-here.txt', 'yes')\"" } }),
    "tools/gen/index.js": "export const x = 1;\n",
  });
  const model = new ScriptedModel({
    root: [
      { call: "shell", input: { command: "cd tools/gen" } },
      { call: "verify", input: { scope: "tools/gen", checks: ["test"] } },
      { say: "Checked." },
    ],
  });
  const assembled = await assemble({ root, home: tempDir("home"), model, persist: false, semantic: false, watch: false, flags: { mode: "auto" } });
  try {
    await assembled.lether.run("Check the generator.");
    const seen = model.seenBy("root");
    assert.match(seen[1]!.transcript, /\npackage {3}@acme\/gen \(tools\/gen\) {3}test: npm test\n/);
    assert.equal(readFileSync(join(root, "tools/gen/ran-here.txt"), "utf8"), "yes", "the package's test ran in its directory");
    assert.equal(existsSync(join(root, "ran-here.txt")), false);
    assert.match(seen[2]!.lastResult, /test in tools\/gen: passed/, "verify reports the scope it ran in");
  } finally {
    await assembled.dispose();
  }
});

test("extra checks come from Cargo, Go, Python tools and Makefile targets", () => {
  const cargo = writeFiles(tempDir("cargo"), { "Cargo.toml": "[package]\nname = \"x\"\n" });
  assert.deepEqual(detectExtraChecks(cargo), { build: "cargo build", test: "cargo test", lint: "cargo clippy", typecheck: "cargo check" });
  const go = writeFiles(tempDir("go"), { "go.mod": "module x\n" });
  assert.equal(detectExtraChecks(go).lint, "go vet ./...");
  const uv = writeFiles(tempDir("uv"), { "pyproject.toml": "[tool.ruff]\nline-length = 100\n\n[tool.mypy]\nstrict = true\n", "uv.lock": "", "tests/test_x.py": "" });
  assert.deepEqual(detectExtraChecks(uv), { test: "uv run pytest", lint: "uv run ruff check .", typecheck: "uv run mypy ." });
  const poetry = writeFiles(tempDir("poetry"), { "pyproject.toml": "[tool.pyright]\n", "poetry.lock": "" });
  assert.equal(detectExtraChecks(poetry).typecheck, "poetry run pyright");
  const make = writeFiles(tempDir("make"), { "Makefile": "VAR := 1\ntest: build\n\tgo test\ncheck:\n\ttrue\nlint:\n\ttrue\n" });
  assert.deepEqual(detectExtraChecks(make), { test: "make test", typecheck: "make check", lint: "make lint" });
  const both = writeFiles(tempDir("both"), { "go.mod": "module x\n", "Makefile": "test:\n\ttrue\nbuild:\n\ttrue\n" });
  assert.equal(detectCheckProfile(both).test, "go test ./...", "a manifest's answer stands over a Makefile target");
});

// ── breadcrumbs ──────────────────────────────────────────────────────────

test("read and grep label what they return with the enclosing symbol", async () => {
  const root = tempProject(TS_WORKSPACE);
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "packages/api/src/refunds/service.ts", offset: 9, limit: 2 } },
      { call: "grep", input: { pattern: "validate\\(amount" } },
      { say: "Found it." },
    ],
  });
  const lether = createLether({ root, stateDir: tempState(), model, extensions: [codeExtension({ card: false })] });
  try {
    await lether.ready();
    await codeService(lether.session).index.warm();
    await lether.run("Where is the amount validated?");
    const seen = model.seenBy("root");
    assert.match(seen[1]!.lastResult, /lines 9-10 of \d+ in RefundService\.create/);
    assert.match(seen[2]!.lastResult, /packages\/api\/src\/refunds\/service\.ts:9:.*\(in RefundService\.create\)/);
  } finally {
    await lether.dispose();
  }
});

test("labelling never fails a read when no index answers", async () => {
  const model = new ScriptedModel({ root: [{ call: "read", input: { path: "a.ts", offset: 1, limit: 1 } }, { say: "Read." }] });
  const lether = createLether({ root: tempProject({ "a.ts": "const a = 1;\nconst b = 2;\n" }), stateDir: tempState(), model });
  try {
    lether.session.symbols = { enclosing: async () => { throw new Error("index broken"); } };
    await lether.run("Read a.ts.");
    assert.match(model.seenBy("root")[1]!.lastResult, /const a = 1;/);
    assert.doesNotMatch(model.seenBy("root")[1]!.lastResult, /index broken/);
  } finally {
    await lether.dispose();
  }
});

