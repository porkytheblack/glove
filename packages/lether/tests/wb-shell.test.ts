import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import test from "node:test";
import type { ToolResultData } from "glove-core";
import { Gateway, Session, shellTool, type LetherTool } from "../src/index.js";
import { HostWorkbench, ShellEnvironment } from "../src/workbench/index.js";
import { tempProject, tempState } from "./helpers.js";
import { groupMembers, sleep, until } from "./wb-helpers.js";

function bench(): HostWorkbench {
  return new HostWorkbench({ root: tempProject({ "a.txt": "a\n", "sub/b.txt": "b\n" }, { git: false }), stateDir: tempState() });
}

test("exported variables carry over between commands, and unset ones go", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  await wb.exec("export WB_FOO=1");
  assert.equal((await wb.exec("echo \"[$WB_FOO]\"")).output.trim(), "[1]");
  const shelled = await wb.shell("echo \"[$WB_FOO]\"; export WB_BAR=two");
  assert.ok(!shelled.background);
  assert.equal(shelled.result.output.trim(), "[1]");
  assert.equal((await wb.exec("echo \"$WB_BAR\"")).output.trim(), "two");
  await wb.exec("unset WB_FOO");
  assert.equal((await wb.exec("echo \"[${WB_FOO-unset}]\"")).output.trim(), "[unset]");
  assert.deepEqual(wb.shellEnv.names(), ["WB_BAR"]);
  // A plain shell variable is not exported and does not carry over, as in a terminal.
  await wb.exec("WB_LOCAL=1");
  assert.equal((await wb.exec("echo \"[${WB_LOCAL-}]\"")).output.trim(), "[]");
});

test("a value is never read as shell when it is replayed", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const marker = join(wb.root, "pwned");
  // Single quotes: the export itself stores the text literally.
  await wb.exec(`export WB_EVIL='$(touch ${marker})\`touch ${marker}\`; touch ${marker}'`);
  await wb.exec("export WB_NL=$'line1\\nline2=x'");
  const echoed = await wb.exec("printf '%s|' \"$WB_EVIL\" \"$WB_NL\"");
  assert.equal(existsSync(marker), false, "nothing in a value ran");
  assert.equal(echoed.output, `$(touch ${marker})\`touch ${marker}\`; touch ${marker}|line1\nline2=x|`);
});

test("startup code and Lether's own variables are never captured or replayed", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const hook = join(wb.root, "hook.sh");
  writeFileSync(hook, `touch ${join(wb.root, "ran")}\n`);
  await wb.exec(`export BASH_ENV=${hook} LD_PRELOAD=/nonexistent.so GIT_INDEX_FILE=/tmp/x WB_OK=1; f() { touch ${join(wb.root, "fn")}; }; export -f f`);
  const next = await wb.exec("echo \"[${BASH_ENV-}][${LD_PRELOAD-}][${GIT_INDEX_FILE-}][$WB_OK]\"; type f >/dev/null 2>&1 && echo has-f || echo no-f");
  assert.equal(next.output.trim(), "[][][][1]\nno-f");
  assert.equal(existsSync(join(wb.root, "ran")), false, "BASH_ENV did not run in the next shell");
  assert.deepEqual(wb.shellEnv.names(), ["WB_OK"]);
});

test("the session environment drops credentials from what may be saved", () => {
  const env = new ShellEnvironment(() => ({}));
  env.absorb(new Map([["NODE_ENV", "test"], ["GITHUB_TOKEN", "x"], ["WB_URL", "postgres://u:hunter22@db/x"]]));
  assert.deepEqual(env.persistable(), { NODE_ENV: "test" });
  const restored = new ShellEnvironment(() => ({}));
  restored.restore({ NODE_ENV: "test", BASH_ENV: "/x", "BAD NAME": "y" });
  assert.deepEqual(restored.names(), ["NODE_ENV"]);
});

test("a background command returns a handle at once; reads return new output; it reports its exit", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const started = Date.now();
  const outcome = await wb.shell("echo first; sleep 1; echo second; exit 3", { background: true });
  assert.ok(outcome.background && outcome.reason === "requested");
  assert.ok(Date.now() - started < 5000, "it returned without waiting");
  const handle = outcome.job.handle;
  assert.ok(await until(async () => readFileSync(outcome.job.log, "utf8").includes("first")));
  const first = await wb.readBackground(handle);
  assert.equal(first.running, true);
  assert.match(first.output, /first/);
  assert.ok(await until(() => wb.backgroundJobs().find((job) => job.handle === handle)!.status !== "running", 20_000));
  const last = await wb.readBackground(handle);
  assert.equal(last.running, false);
  assert.equal(last.exit, 3);
  assert.equal(last.output.trim(), "second", "only what came since the last read");
  assert.match(readFileSync(last.log, "utf8"), /first\nsecond/, "the full log is on disk");
});

test("a foreground command past its time limit moves to the background instead of being killed", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const outcome = await wb.shell("echo early; sleep 2; echo late", { timeoutMs: 400 });
  assert.ok(outcome.background);
  assert.equal(outcome.reason, "time limit");
  assert.match(outcome.job.output, /early/);
  assert.ok(await until(async () => !(await wb.readBackground(outcome.job.handle)).running || false, 20_000));
  const done = wb.backgroundJobs().find((job) => job.handle === outcome.job.handle)!;
  assert.equal(done.exit, 0);
  assert.match(readFileSync(done.log, "utf8"), /early\nlate/);
});

test("background output is bounded on read and whole on disk", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const outcome = await wb.shell("for i in $(seq 1 5000); do echo line-$i; done", { background: true });
  assert.ok(outcome.background);
  assert.ok(await until(() => wb.backgroundJobs()[0]!.status !== "running"));
  const read = await wb.readBackground(outcome.job.handle, { maxOutput: 300 });
  assert.equal(read.truncated, true);
  assert.ok(read.output.length < 400);
  assert.match(read.output, /line-5000/);
  assert.equal(readFileSync(read.log, "utf8").split("\n").filter(Boolean).length, 5000);
});

test("kill stops the whole process group", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const outcome = await wb.shell("sleep 300 & sleep 300 & wait", { background: true });
  assert.ok(outcome.background);
  const pid = wb.backgroundJobs()[0]!.pid!;
  assert.ok(await until(() => (groupMembers(pid)?.length ?? 3) >= 3), "the children started");
  const killed = await wb.killBackground(outcome.job.handle);
  assert.equal(killed.running, false);
  assert.equal(killed.status, "killed");
  assert.ok(await until(() => (groupMembers(pid) ?? []).length === 0), "nothing of the group is left");
});

test("dispose kills every background command and service, and nothing is left running", async () => {
  const wb = bench();
  const a = await wb.shell("sleep 300 & sleep 300; wait", { background: true });
  const b = await wb.shell("trap '' TERM; sleep 300", { background: true });
  const c = await wb.shell("sleep 300", { timeoutMs: 1000 });
  const service = await wb.startService({ name: "svc", command: "echo up; sleep 300" , readyPattern: "up" });
  assert.ok(a.background && b.background && c.background && service.ready);
  const groups = wb.backgroundJobs().map((job) => job.pid!);
  assert.equal(groups.length, 4);
  assert.ok(await until(() => groups.every((pid) => (groupMembers(pid) ?? [1]).length > 0)));
  await wb.dispose();
  assert.ok(wb.backgroundJobs().every((job) => job.status !== "running"));
  assert.ok(await until(() => groups.every((pid) => (groupMembers(pid) ?? []).length === 0), 10_000), "every process group is gone, TERM-ignoring ones included");
  await assert.rejects(wb.shell("echo late", { background: true }), /disposed/);
});

test("dispose also kills what a finished background command left running in its group", async () => {
  const wb = bench();
  const outcome = await wb.shell("sleep 300 >/dev/null 2>&1 &", { background: true });
  assert.ok(outcome.background);
  const pid = wb.backgroundJobs()[0]!.pid!;
  assert.ok(await until(() => wb.backgroundJobs()[0]!.status === "exited"), "the leader ended at once");
  assert.ok(await until(() => (groupMembers(pid) ?? [1]).length === 1), "its sleep lives on in the group");
  await wb.dispose();
  assert.ok(await until(() => (groupMembers(pid) ?? []).length === 0), "and is gone after dispose");
});

test("a service waits for its ready pattern, is listed, and stops", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const started = await wb.startService({ name: "web", command: "echo booting; sleep 0.5; echo 'listening on 3000'; sleep 300", readyPattern: "listening on \\d+" });
  assert.equal(started.ready, true);
  assert.match(started.output, /listening on 3000/);
  assert.deepEqual(wb.services().map((job) => [job.service, job.status]), [["web", "running"]]);
  await assert.rejects(wb.startService({ name: "web", command: "true" }), /already running/);
  const stopped = await wb.stopService("web");
  assert.equal(stopped.running, false);
  assert.deepEqual(wb.services().map((job) => job.status), ["killed"]);
});

test("a service can wait for a port; one that never gets ready is stopped and reported", async (t) => {
  const wb = bench();
  t.after(() => wb.dispose());
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  const script = `require("node:net").createServer().listen(${port}, "127.0.0.1", () => console.log("bound"))`;
  const up = await wb.startService({ name: "tcp", command: `sleep 0.3; exec node -e '${script}'`, port, timeoutMs: 30_000 });
  assert.equal(up.ready, true, up.output);
  const never = await wb.startService({ name: "never", command: "sleep 300", readyPattern: "ready", timeoutMs: 600 });
  assert.equal(never.ready, false);
  assert.match(never.reason!, /not ready after 600 ms, so it was stopped/);
  const crashed = await wb.startService({ name: "crash", command: "echo boom; exit 2", readyPattern: "ready" });
  assert.equal(crashed.ready, false);
  assert.equal(crashed.exit, 2);
  assert.match(crashed.reason!, /exited with 2/);
  await assert.rejects(wb.startService({ name: "bad", command: "true", readyPattern: "(" }), /not a valid regular expression/);
});

test("the shell tool: background, handle reads and kill, services, and failures as results", async (t) => {
  const root = tempProject({ "a.txt": "a\n" });
  const session = new Session({ root, stateDir: tempState(), mode: "auto" });
  t.after(() => session.workbench.dispose());
  const gateway = new Gateway(session, session.root);
  const tool = shellTool(session, session.root);
  const call = (input: Parameters<typeof tool.run>[0]): Promise<ToolResultData> =>
    gateway.fold(tool as LetherTool<typeof input>).do(input, undefined as never, undefined as never);

  const exported = await call({ command: "export WB_X=7; cd sub 2>/dev/null; echo ok" });
  assert.equal(exported.status, "success");
  assert.match(String((await call({ command: "echo $WB_X" })).data), /^7\n/);

  const moved = String((await call({ command: "echo started; sleep 2; echo finished", timeoutMs: 1000 })).data);
  assert.match(moved, /started/);
  const handle = /as (bg_\d+)/.exec(moved)![1]!;
  assert.match(moved, /moved to the background/);
  await sleep(2500);
  const read = String((await call({ handle })).data);
  assert.match(read, /finished/);
  assert.match(read, /exited 0/);

  const bg = String((await call({ command: "sleep 300", background: true })).data);
  const bgHandle = /as (bg_\d+)/.exec(bg)![1]!;
  assert.match(String((await call({ handle: bgHandle, kill: true })).data), /stopped/);

  const unknown = await call({ handle: "bg_99" });
  assert.equal(unknown.status, "error");
  assert.match(unknown.message!, /There is no background command bg_99/);
  const empty = await call({});
  assert.equal(empty.status, "error");
  assert.match(empty.message!, /Give a command/);

  const service = await call({ service: "dev", command: "echo ready; sleep 300", readyPattern: "ready" });
  assert.equal(service.status, "success");
  assert.match(String(service.data), /service dev is ready/);
  assert.match(String((await call({ service: "dev" })).data), /service dev \(bg_\d+\): still running/);
  assert.match(String((await call({ service: "dev", kill: true })).data), /stopped/);
  const failed = await call({ service: "dev2", command: "exit 4", readyPattern: "x" });
  assert.equal(failed.status, "error");
  assert.match(String(failed.data), /did not start: it exited with 4/);
});

test("reading or killing a handle is governed by the rules for the command that started it", async (t) => {
  const root = tempProject({ "a.txt": "a\n" });
  const session = new Session({ root, stateDir: tempState(), mode: "default", rules: { allow: ["shell(sleep *)"], deny: ["shell(rm *)"] } });
  t.after(() => session.workbench.dispose());
  const gateway = new Gateway(session, session.root);
  const tool = shellTool(session, session.root);
  const call = (input: Parameters<typeof tool.run>[0]) => gateway.fold(tool as LetherTool<typeof input>).do(input, undefined as never, undefined as never);
  const bg = String((await call({ command: "sleep 300", background: true })).data);
  const handle = /as (bg_\d+)/.exec(bg)![1]!;
  assert.equal((await call({ handle })).status, "success");
  assert.equal((await call({ handle, kill: true })).status, "success");
  // A denied command cannot be started in the background either.
  assert.match((await call({ command: "rm -rf x", background: true })).message!, /Denied by rule/);
});
