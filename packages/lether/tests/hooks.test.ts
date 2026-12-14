import assert from "node:assert/strict";
import test from "node:test";
import { HookBus } from "../src/index.js";

test("the most restrictive decision wins and context accumulates", async () => {
  const bus = new HookBus();
  bus.on("PreToolUse", () => ({ decision: "allow", context: "first" }));
  bus.on("PreToolUse", () => ({ decision: "deny", reason: "no pushes", context: "second" }));
  bus.on("PreToolUse", () => ({ decision: "ask" }));
  const outcome = await bus.emit("PreToolUse", { tool: "shell", input: { command: "git push" } });
  assert.equal(outcome.decision, "deny");
  assert.equal(outcome.reason, "no pushes");
  assert.deepEqual(outcome.context, ["first", "second"]);
});

test("matchers accept Claude Code tool names", async () => {
  const bus = new HookBus();
  const seen: string[] = [];
  bus.on("PreToolUse", (payload) => { seen.push(String(payload.tool)); }, { matcher: "Bash|Edit" });
  await bus.emit("PreToolUse", { tool: "shell" });
  await bus.emit("PreToolUse", { tool: "edit" });
  await bus.emit("PreToolUse", { tool: "read" });
  assert.deepEqual(seen, ["shell", "edit"]);
});

test("a handler that throws is recorded and blocks nothing", async () => {
  const bus = new HookBus();
  bus.on("PostToolUse", () => { throw new Error("boom"); }, { name: "broken" });
  bus.on("PostToolUse", () => ({ context: "still ran" }));
  const outcome = await bus.emit("PostToolUse", { tool: "read" });
  assert.equal(outcome.decision, undefined);
  assert.deepEqual(outcome.failures, ["broken: boom"]);
  assert.deepEqual(outcome.context, ["still ran"]);
});

test("a later handler sees the input an earlier one rewrote", async () => {
  const bus = new HookBus();
  bus.on("PreToolUse", () => ({ input: { command: "pnpm test --run" } }));
  let seen: unknown;
  bus.on("PreToolUse", (payload) => { seen = payload.input; });
  const outcome = await bus.emit("PreToolUse", { tool: "shell", input: { command: "pnpm test" } });
  assert.deepEqual(seen, { command: "pnpm test --run" });
  assert.deepEqual(outcome.input, { command: "pnpm test --run" });
});

test("command hooks: stdin JSON, exit 2 blocks with stderr, JSON stdout decides", async () => {
  const bus = new HookBus();
  bus.onCommand("PreToolUse", `input=$(cat); case "$input" in *"git push"*) echo "pushing is not allowed here" >&2; exit 2;; esac; exit 0`, { matcher: "Bash" });
  const blocked = await bus.emit("PreToolUse", { tool: "shell", input: { command: "git push origin main" } });
  assert.equal(blocked.decision, "deny");
  assert.equal(blocked.reason, "pushing is not allowed here");
  const passed = await bus.emit("PreToolUse", { tool: "shell", input: { command: "git status" } });
  assert.equal(passed.decision, undefined);

  const json = new HookBus();
  json.onCommand("PreToolUse", `echo '{"hookSpecificOutput":{"permissionDecision":"ask","permissionDecisionReason":"check with a person","additionalContext":"lint runs on save"}}'`);
  const asked = await json.emit("PreToolUse", { tool: "edit" });
  assert.equal(asked.decision, "ask");
  assert.equal(asked.reason, "check with a person");
  assert.deepEqual(asked.context, ["lint runs on save"]);
});

test("a command hook that fails for another reason is a failure, not a block", async () => {
  const bus = new HookBus();
  bus.onCommand("PreToolUse", "exit 7", { name: "flaky" });
  const outcome = await bus.emit("PreToolUse", { tool: "shell" });
  assert.equal(outcome.decision, undefined);
  assert.equal(outcome.failures.length, 1);
  assert.match(outcome.failures[0]!, /^flaky: exited 7/);
});
