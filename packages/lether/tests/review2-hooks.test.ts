import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import test from "node:test";
import { z } from "zod";
import { HookBus, runCommandHook, type LetherTool } from "../src/index.js";
import { bench, text } from "./core-helpers.js";

/** A shell-kind tool that records whether it ran. */
function shellLike(ran: { count: number }): LetherTool<{ command: string }> {
  return {
    name: "shell",
    description: "test shell",
    kind: "shell",
    inputSchema: z.object({ command: z.string() }),
    describe: (input) => ({ command: input.command }),
    async run() { ran.count++; return { ok: true, text: "ran" }; },
  };
}

test("Claude Code's legacy `approve` is read as allow, so a later exit-2 deny still wins", async () => {
  const bus = new HookBus();
  bus.onCommand("PreToolUse", `echo '{"decision":"approve"}'`);
  bus.onCommand("PreToolUse", `echo "no rm" >&2; exit 2`);
  const outcome = await bus.emit("PreToolUse", { tool: "shell", input: {} });
  assert.equal(outcome.decision, "deny");
  assert.equal(outcome.reason, "no rm");
});

test("a deny before an approve is not weakened, and `block` reads as deny", async () => {
  const bus = new HookBus();
  bus.on("PreToolUse", () => ({ decision: "block" as const, reason: "blocked" }));
  bus.on("PreToolUse", () => ({ decision: "approve" } as never));
  const outcome = await bus.emit("PreToolUse", { tool: "shell", input: {} });
  assert.equal(outcome.decision, "deny");
  assert.equal(outcome.reason, "blocked");
});

test("`approve` alone is allow", async () => {
  const bus = new HookBus();
  bus.onCommand("PreToolUse", `echo '{"decision":"approve","reason":"fine"}'`);
  const outcome = await bus.emit("PreToolUse", { tool: "shell", input: {} });
  assert.equal(outcome.decision, "allow");
  assert.equal(outcome.reason, "fine");
});

test("an unrecognised decision is a hook failure: it neither decides nor weakens a deny", async () => {
  const bus = new HookBus();
  bus.onCommand("PreToolUse", `echo '{"decision":"maybe","additionalContext":"x"}'`, { name: "odd" });
  const alone = await bus.emit("PreToolUse", { tool: "shell", input: {} });
  assert.equal(alone.decision, undefined);
  assert.equal(alone.failures.length, 1);
  assert.match(alone.failures[0]!, /odd: .*maybe/);
  assert.deepEqual(alone.context, [], "a failed hook contributes nothing");

  bus.on("PreToolUse", () => ({ decision: "deny", reason: "no" }));
  const both = await bus.emit("PreToolUse", { tool: "shell", input: {} });
  assert.equal(both.decision, "deny");
});

test("through the gateway, approve then exit 2 refuses the call and it does not run", async () => {
  const { session, call } = bench({ "a.txt": "a\n" });
  session.hooks.onCommand("PreToolUse", `echo '{"decision":"approve"}'`);
  session.hooks.onCommand("PreToolUse", `echo "no rm" >&2; exit 2`);
  const ran = { count: 0 };
  const result = await call(shellLike(ran), { command: "rm -rf /tmp/nothing-here" });
  assert.equal(result.status, "error");
  assert.match(text(result), /no rm/);
  assert.equal(ran.count, 0);
});

test("a PermissionRequest hook's hookSpecificOutput.decision.behavior is read", async () => {
  const bus = new HookBus();
  bus.onCommand("PermissionRequest", `echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"not this one"}}}'`);
  const denied = await bus.emit("PermissionRequest", { tool: "shell", input: {} });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.reason, "not this one");

  const allowBus = new HookBus();
  allowBus.onCommand("PermissionRequest", `echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow","updatedInput":{"command":"ls"}}}}'`);
  const allowed = await allowBus.emit("PermissionRequest", { tool: "shell", input: { command: "ls -la" } });
  assert.equal(allowed.decision, "allow");
  assert.deepEqual(allowed.input, { command: "ls" });
});

test("through the gateway, a PermissionRequest hook's behavior deny refuses a call the policy asks about", async () => {
  const { session, call } = bench({ "a.txt": "a\n" }, { mode: "default", approve: () => true });
  session.hooks.onCommand("PermissionRequest", `echo '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"hook says no"}}}'`);
  const ran = { count: 0 };
  const result = await call(shellLike(ran), { command: "curl https://example.com" });
  assert.equal(ran.count, 0, text(result));
  assert.match(text(result), /hook says no/);
});

test("the shapes already handled keep working: permissionDecision, legacy block, plain text and continue:false", async () => {
  const bus = new HookBus();
  bus.onCommand("PreToolUse", `echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask","permissionDecisionReason":"check","additionalContext":"ctx","updatedInput":{"a":1}}}'`);
  const asked = await bus.emit("PreToolUse", { tool: "shell", input: {} });
  assert.equal(asked.decision, "ask");
  assert.equal(asked.reason, "check");
  assert.deepEqual(asked.context, ["ctx"]);
  assert.deepEqual(asked.input, { a: 1 });

  const post = new HookBus();
  post.onCommand("PostToolUse", `echo '{"decision":"block","reason":"bad result"}'`);
  post.onCommand("PostToolUse", `echo plain words`);
  post.onCommand("PostToolUse", `echo '{"continue":false,"stopReason":"enough"}'`);
  const flagged = await post.emit("PostToolUse", { tool: "shell", input: {} });
  assert.equal(flagged.decision, "deny");
  assert.equal(flagged.reason, "bad result");
  assert.deepEqual(flagged.context, ["plain words"]);
  assert.equal(flagged.stop, "enough");
});

function running(pattern: string): string {
  // `[s]leep` so the shell running pgrep, whose command line holds the pattern, does not match itself.
  return execSync(`pgrep -f '[${pattern[0]}]${pattern.slice(1)}' || true`).toString().trim();
}

test("a timed-out command hook is killed with its whole process group", async () => {
  const marker = "sleep 7.7731";
  const started = Date.now();
  await assert.rejects(runCommandHook(`${marker}; echo done`, { event: "PreToolUse" }, { timeoutMs: 500 }), /timed out/);
  assert.ok(Date.now() - started < 3000);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(running(marker), "", "the sleep must not outlive the hook");
});

test("an aborted command hook is killed with its whole process group", async () => {
  const marker = "sleep 7.7732";
  const controller = new AbortController();
  const pending = runCommandHook(`${marker}; echo done`, { event: "PreToolUse" }, { timeoutMs: 30_000, signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 300));
  controller.abort();
  await pending.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(running(marker), "", "the sleep must not outlive the hook");
});

test("a hook that prints far more than the cap is handled as truncated output, not collected whole", async () => {
  const result = await runCommandHook(`head -c 20000000 /dev/zero | tr '\\0' 'x'; echo; head -c 20000000 /dev/zero | tr '\\0' 'y' >&2`, { event: "PostToolUse" }, { timeoutMs: 60_000 });
  assert.ok(result && typeof result.context === "string");
  assert.ok(result.context.length < 2_000_000, `context was ${result.context.length} characters`);
  assert.match(result.context, /truncated/);
});

test("a hook that prints too much and exits 2 still denies", async () => {
  const result = await runCommandHook(`head -c 20000000 /dev/zero | tr '\\0' 'y' >&2; exit 2`, { event: "PreToolUse" }, { timeoutMs: 60_000 });
  assert.equal(result?.decision, "deny");
  assert.ok((result?.reason ?? "").length < 2_000_000);
});
