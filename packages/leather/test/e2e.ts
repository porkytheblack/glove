/**
 * Leather end to end, offline: a real Foundry runtime, real run processes,
 * real tools on a real git project, with scripted models standing in for a
 * provider. Run with `pnpm test`.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FoundryApproval } from "glove-foundry";

const scratch = await mkdtemp(join(tmpdir(), "leather-e2e-"));
process.env.LEATHER_HOME = join(scratch, "home");
process.env.XDG_CONFIG_HOME = join(scratch, "config");
process.env.LEATHER_DEMO = "1";

const { startEngine } = await import("../src/engine.js");
const { listSessions, newSession, runTurn } = await import("../src/session.js");

// A small project with a bug: sum subtracts.
const project = join(scratch, "project");
await mkdir(join(project, "src"), { recursive: true });
await mkdir(join(project, "test"), { recursive: true });
await writeFile(join(project, "package.json"), JSON.stringify({ name: "fixture", type: "module" }, null, 2));
await writeFile(join(project, "src", "sum.js"), "export function sum(a, b) {\n  return a - b;\n}\n");
await writeFile(join(project, "test", "sum.test.js"), [
  'import { test } from "node:test";',
  'import assert from "node:assert/strict";',
  'import { sum } from "../src/sum.js";',
  'test("adds", () => assert.equal(sum(2, 3), 5));',
  "",
].join("\n"));
await writeFile(join(project, "leather.json"), JSON.stringify({ permission: { bash: { "rm -rf *": "deny" } } }, null, 2));
await writeFile(join(project, "AGENTS.md"), "Tests use node:test. Run them with `node --test`.\n");
await writeFile(join(project, ".gitignore"), "test-output.txt\n");
const git = (...args: string[]) => execFileSync("git", args, { cwd: project, encoding: "utf8" });
git("init", "-q");
git("-c", "user.name=t", "-c", "user.email=t@t", "add", ".");
git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");

const results: string[] = [];
const check = async (name: string, body: () => Promise<void>) => {
  const started = Date.now();
  await body();
  results.push(`ok - ${name} (${Date.now() - started} ms)`);
  console.log(results.at(-1));
};

let engine = await startEngine(join(project, "src"));
try {
  await check("finds the project root from a subdirectory and makes one instance for it", async () => {
    assert.equal(engine.root, project);
    assert.equal(engine.project.context.root, project);
    assert.equal((await engine.runtime.listAgentInstances("leather")).length, 1);
  });

  await check("a second Leather in the same project is refused", async () => {
    await assert.rejects(startEngine(project), /already running in this project/);
  });

  const session = await newSession(engine, "Fix sum");
  const approvals: FoundryApproval[] = [];
  const tools: string[] = [];
  let streamed = "";

  await check("fixes the bug: reads, edits, asks before running a command, and reports", async () => {
    const result = await runTurn(engine, session.id, "The sum test fails. Fix it.", "build", {
      onText: (text) => { streamed += text; },
      onToolStart: (tool) => tools.push(tool.name),
      onApproval: async (approval) => { approvals.push(approval); return "approve"; },
    }, undefined, { demo: "fix-sum" });
    assert.equal(result.status, "completed", result.error);
    assert.deepEqual(tools, ["list", "grep", "read_file", "edit_file", "bash"]);
    assert.match(await readFile(join(project, "src", "sum.js"), "utf8"), /return a \+ b;/);
    // Reading and editing never asked; the command with a redirect did.
    assert.equal(approvals.length, 1);
    assert.equal(approvals[0]!.toolName, "bash");
    assert.match(JSON.stringify(approvals[0]!.toolInput), /node --test/);
    assert.match(result.text, /passes/);
    assert.match(streamed, /passes/);
  });

  await check("the session's transcript is kept", async () => {
    const transcript = await engine.runtime.conversationTranscript(engine.project.id, session.id);
    const text = JSON.stringify(transcript);
    assert.match(text, /The sum test fails/);
    assert.match(text, /edit_file/);
  });

  await check("plan mode offers no tool that writes", async () => {
    const before = await readFile(join(project, "src", "sum.js"), "utf8");
    const planning = await newSession(engine);
    const result = await runTurn(engine, planning.id, "How would you fix sum?", "plan", { onApproval: async () => "deny" }, undefined, { demo: "plan" });
    assert.equal(result.status, "completed", result.error);
    assert.equal(await readFile(join(project, "src", "sum.js"), "utf8"), before);
    assert.doesNotMatch(result.text, /"status":"success"/);
    console.log(`    plan-mode edit attempt: ${result.text.slice(result.text.indexOf("said:"))}`);
  });

  await check("a command leather.json denies is refused without asking", async () => {
    const asked: FoundryApproval[] = [];
    const denied = await newSession(engine);
    const result = await runTurn(engine, denied.id, "Clean the build.", "build", { onApproval: async (approval) => { asked.push(approval); return "approve"; } }, undefined, { demo: "denied" });
    assert.equal(result.status, "completed", result.error);
    assert.equal(asked.length, 0);
    assert.match(result.text, /denied by the permission settings/);
  });

  await check("stopping a turn cancels the run and kills the command it started", async () => {
    const stopping = await newSession(engine);
    const controller = new AbortController();
    const started = Date.now();
    const result = await runTurn(engine, stopping.id, "Wait a while.", "build", {
      onApproval: async () => {
        setTimeout(() => controller.abort(), 1_000);
        return "approve";
      },
    }, controller.signal, { demo: "slow" });
    assert.equal(result.status, "cancelled");
    assert.ok(Date.now() - started < 15_000, "the turn stopped well before the command would have finished");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const leftover = execFileSync("bash", ["-c", "pgrep -af '[s]leep 30 && touch slept.txt' || true"], { encoding: "utf8" }).trim();
    assert.equal(leftover, "", "no process from the command is left running");
  });

  await check("sessions and the project survive a restart", async () => {
    await engine.stop();
    engine = await startEngine(project);
    const sessions = await listSessions(engine);
    assert.equal(sessions.length, 4);
    assert.ok(sessions.some((item) => item.id === session.id));
    assert.equal((await engine.runtime.listAgentInstances("leather")).length, 1);
  });
} finally {
  await engine.stop();
  await rm(scratch, { recursive: true, force: true });
}
console.log(`\n${results.length} passed`);
