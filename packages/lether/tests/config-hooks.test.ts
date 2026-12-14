import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { HookBus } from "../src/index.js";
import { listHookModules, registerHookModules, registerHooks } from "../src/config/index.js";
import { tempHome, writeFiles } from "./config-helpers.js";

test("Claude Code hook configuration runs on the bus with the payload Claude Code scripts read", async () => {
  const dir = tempHome();
  const seen = join(dir, "seen.json");
  const bus = new HookBus();
  const registered = registerHooks(bus, {
    PreToolUse: [
      { matcher: "Edit|Write", hooks: [{ type: "command", command: `cat > ${JSON.stringify(seen)}; echo "$CLAUDE_PROJECT_DIR|\${NODE_TEST_CONTEXT:-unset}|$GREETING" > ${JSON.stringify(join(dir, "env.txt"))}` }] },
      { matcher: "Bash", hooks: [{ type: "command", command: "echo 'no pushing' >&2; exit 2", timeout: 5 }] },
    ],
  }, { cwd: dir, source: "settings.json", env: { GREETING: "it's me" } });
  assert.equal(registered.count, 2);
  assert.deepEqual(registered.skipped, []);

  const edit = await bus.emit("PreToolUse", { thread: "th_1", tool: "edit", input: { path: "src/a.ts", old: "a", new: "b" } });
  assert.equal(edit.decision, undefined);
  const payload = JSON.parse(readFileSync(seen, "utf8")) as Record<string, unknown>;
  assert.equal(payload.hook_event_name, "PreToolUse");
  assert.equal(payload.tool_name, "Edit");
  assert.deepEqual(payload.tool_input, { file_path: "src/a.ts", old_string: "a", new_string: "b" });
  assert.equal(payload.cwd, dir);
  assert.equal(payload.session_id, "th_1");
  assert.equal(readFileSync(join(dir, "env.txt"), "utf8").trim(), `${dir}|unset|it's me`, "the project directory is exported and NODE_TEST_CONTEXT is not inherited");

  const shell = await bus.emit("PreToolUse", { tool: "shell", input: { command: "git push" } });
  assert.equal(shell.decision, "deny");
  assert.equal(shell.reason, "no pushing");

  registered.dispose();
  assert.equal(bus.has("PreToolUse"), false);
});

test("rewritten input in Claude Code field names comes back in Lether's", async () => {
  const bus = new HookBus();
  registerHooks(bus, {
    PreToolUse: [{ hooks: [{ type: "command", command: `echo '{"hookSpecificOutput":{"permissionDecision":"allow","updatedInput":{"file_path":"src/b.ts","content":"x"}}}'` }] }],
  }, { cwd: tempHome(), source: "test" });
  const outcome = await bus.emit("PreToolUse", { tool: "write", input: { path: "src/a.ts", content: "x" } });
  assert.equal(outcome.decision, "allow");
  assert.deepEqual(outcome.input, { path: "src/b.ts", content: "x" });
});

test("unknown events, unsupported handler types and matchers on non-tool events are reported, not fatal", async () => {
  const bus = new HookBus();
  const marker = join(tempHome(), "started");
  const registered = registerHooks(bus, {
    PreCompact: [{ hooks: [{ type: "command", command: "true" }] }],
    Stop: [{ hooks: [{ type: "prompt", prompt: "Is it done?" }, { type: "command" }] }],
    SessionStart: [{ matcher: "startup", hooks: [{ type: "command", command: `touch ${JSON.stringify(marker)}` }] }],
    PostToolUse: "nonsense",
  }, { cwd: tempHome(), source: "cfg" });
  assert.equal(registered.count, 1);
  const skipped = registered.skipped.join("\n");
  assert.match(skipped, /PreCompact is not an event Lether raises/);
  assert.match(skipped, /type "prompt" is not supported/);
  assert.match(skipped, /command handler has no command/);
  assert.match(skipped, /matcher "startup" on SessionStart is ignored/);
  assert.match(skipped, /PostToolUse must be a list/);
  await bus.emit("SessionStart", { thread: "th_1" });
  assert.ok(existsSync(marker), "the SessionStart hook still runs, without its matcher");
  assert.equal(registerHooks(bus, "x", { cwd: "/", source: "bad" }).skipped.length, 1);
});

test("module hooks: default or named exports, matchers, pinned to a content hash", async () => {
  const base = tempHome();
  writeFiles(base, {
    ".lether/hooks/guard.ts": [
      "type Payload = { tool?: string; input?: unknown };",
      "export default {",
      "  PreToolUse: { matcher: \"Bash\", handler: (payload: Payload) => ({ decision: \"deny\" as const, reason: `no ${payload.tool} here` }) },",
      "};",
      "export const PostToolUse = [(payload: Payload) => ({ context: `after ${payload.tool}` })];",
    ].join("\n"),
    ".lether/hooks/empty.mjs": "export const nothing = 1;\n",
    ".lether/hooks/types.d.ts": "export {};\n",
    ".lether/hooks/notes.txt": "not code",
  });
  const files = listHookModules(base);
  assert.deepEqual(files.map((file) => file.name), [".lether/hooks/empty.mjs", ".lether/hooks/guard.ts"]);

  const bus = new HookBus();
  const registered = await registerHookModules(bus, files, { source: "project" });
  assert.equal(registered.count, 2);
  assert.match(registered.skipped.join("\n"), /empty\.mjs exports no handler/);
  assert.deepEqual((await bus.emit("PreToolUse", { tool: "shell" })).reason, "no shell here");
  assert.equal((await bus.emit("PreToolUse", { tool: "read" })).decision, undefined);
  assert.deepEqual((await bus.emit("PostToolUse", { tool: "read" })).context, ["after read"]);

  const pinned = new Map(files.map((file) => [file.name, file.hash]));
  writeFileSync(join(base, ".lether/hooks/guard.ts"), "export const PreToolUse = () => ({ decision: \"allow\" });\n");
  const other = new HookBus();
  const after = await registerHookModules(other, listHookModules(base), { source: "project", expect: pinned });
  assert.equal(after.count, 0);
  assert.match(after.skipped.join("\n"), /guard\.ts changed since the project was trusted/);
});

test("a module that fails to import is reported and the rest load", async () => {
  const base = tempHome({ ".lether/hooks/a-broken.mjs": "export const PreToolUse = (;\n", ".lether/hooks/b-fine.mjs": "export const Stop = () => ({ context: 'ok' });\n" });
  const bus = new HookBus();
  const registered = await registerHookModules(bus, listHookModules(base), { source: "user" });
  assert.equal(registered.count, 1);
  assert.match(registered.skipped[0]!, /a-broken\.mjs failed to load/);
});
