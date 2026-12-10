import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TuiOptions } from "../src/contract.js";
import type { HeadlessResult } from "../src/run.js";
import { ScriptedModel, editScript, plainProject, run, tempHome, tempProject } from "./cli-helpers.js";

const QUIET = ["--no-semantic", "--no-watch"];

async function sessionRun(cwd: string, home: string, prompt = "Change one to two in a.txt."): Promise<HeadlessResult> {
  const out = await run(["-p", prompt, "--mode", "accept-edits", ...QUIET, "--output-format", "json"], { cwd, home, model: editScript() });
  assert.equal(out.code, 0, out.stderr);
  return JSON.parse(out.stdout) as HeadlessResult;
}

test("sessions: list (text and json) and show; an unknown id is an error", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const empty = await run(["sessions"], { cwd, home });
  assert.equal(empty.code, 0);
  assert.match(empty.stdout, /No saved sessions/);

  const { sessionId } = await sessionRun(cwd, home);
  const listed = await run(["sessions", "--json"], { cwd, home });
  assert.equal(listed.code, 0, listed.stderr);
  const sessions = JSON.parse(listed.stdout) as Array<{ id: string; title: string; interrupted: boolean }>;
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.id, sessionId);
  assert.match(sessions[0]!.title, /Change one to two/);
  assert.equal(sessions[0]!.interrupted, false);

  const text = await run(["sessions"], { cwd, home });
  assert.match(text.stdout, new RegExp(`${sessionId}\\s+\\d+s ago\\s+Change one to two`));

  const shown = await run(["sessions", "show", sessionId!, "--json"], { cwd, home });
  assert.equal(shown.code, 0, shown.stderr);
  const detail = JSON.parse(shown.stdout) as { id: string; conversation: Array<{ from: string; text: string }>; checkpoints: Array<{ id: string }> };
  assert.equal(detail.id, sessionId);
  assert.ok(detail.conversation.some((entry) => entry.from === "agent" && /Changed a\.txt/.test(entry.text)));
  assert.equal(detail.checkpoints[0]?.id, "C1");
  const shownText = await run(["sessions", "show", sessionId!], { cwd, home });
  assert.match(shownText.stdout, /lether: Changed a\.txt\./);

  const missing = await run(["sessions", "show", "s_missing"], { cwd, home });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /no session s_missing/);
  const bad = await run(["sessions", "frobnicate"], { cwd, home });
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /lether sessions show <id>/, "the command's help");
});

test("trust: status shows what the project wants to run; grant and revoke change it", async () => {
  const cwd = tempProject({ ".mcp.json": JSON.stringify({ mcpServers: { notes: { command: "node", args: ["server.js"] } } }) });
  const home = tempHome();
  const status = await run(["trust"], { cwd, home });
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /wants to run code or widen permissions/);
  assert.match(status.stdout, /notes/);
  assert.match(status.stdout, /lether trust grant/);

  const granted = await run(["trust", "grant"], { cwd, home });
  assert.equal(granted.code, 0, granted.stderr);
  assert.match(granted.stdout, /Trusted /);
  assert.equal(JSON.parse((await run(["trust", "status", "--json"], { cwd, home })).stdout).state, "trusted");

  // A session sees the same fingerprint `lether trust` stored: no note about trust.
  const session = await run(["-p", "Hi.", ...QUIET, "--no-persist"], { cwd, home, model: new ScriptedModel({ root: [{ say: "Hi." }] }) });
  assert.doesNotMatch(session.stderr, /not trusted/);

  const revoked = await run(["trust", "revoke"], { cwd, home });
  assert.equal(revoked.code, 0);
  assert.equal(JSON.parse((await run(["trust", "--json"], { cwd, home })).stdout).state, "untrusted");

  const bad = await run(["trust", "maybe"], { cwd, home });
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /Unknown trust action maybe/);
});

test("doctor: the assembled report, the model configuration and versions; arguments are a usage error", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const out = await run(["doctor", "--no-semantic"], { cwd, home, model: editScript(), modelLabel: "scripted" });
  assert.match(out.stdout, /^Project\n/);
  assert.match(out.stdout, /Trust\n/);
  assert.match(out.stdout, /Model configuration\n\s+lead\s+scripted \(from injected\)/);
  assert.match(out.stdout, /Versions\n\s+lether-cli\s+0\.0\.1/);
  const found = /(\d+) problems? found:/.exec(out.stdout);
  assert.equal(out.code, found ? 1 : 0, out.stdout);

  const unconfigured = await run(["doctor", "--no-semantic"], { cwd, home });
  assert.equal(unconfigured.code, 1, "no model is a problem doctor reports");
  assert.match(unconfigured.stdout, /lead\s+not configured/);
  assert.match(unconfigured.stdout, /No model is configured: a run would exit 2\./);

  const extra = await run(["doctor", "now"], { cwd, home });
  assert.equal(extra.code, 2);
});

test("plugin: install, list, disable, enable, doctor, uninstall; uninstalling a missing one fails", async () => {
  const home = tempHome();
  const cwd = plainProject();
  const source = mkdtempSync(join(tmpdir(), "lether-cli-plugin-"));
  mkdirSync(join(source, ".claude-plugin"), { recursive: true });
  writeFileSync(join(source, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "kit", version: "1.2.0", description: "A test kit." }));
  mkdirSync(join(source, "commands"));
  writeFileSync(join(source, "commands", "summarise.md"), "---\ndescription: Summarise\n---\n\nSummarise $ARGUMENTS.\n");

  const installed = await run(["plugin", "install", source], { cwd, home });
  assert.equal(installed.code, 0, installed.stderr);
  assert.match(installed.stdout, /Installed kit 1\.2\.0\s+enabled/);

  const listed = JSON.parse((await run(["plugin", "list", "--json"], { cwd, home })).stdout) as Array<{ name: string; enabled: boolean }>;
  assert.deepEqual(listed.map((plugin) => [plugin.name, plugin.enabled]), [["kit", true]]);

  assert.equal((await run(["plugin", "disable", "kit"], { cwd, home })).code, 0);
  assert.equal(JSON.parse((await run(["plugin", "list", "--json"], { cwd, home })).stdout)[0].enabled, false);
  assert.equal((await run(["plugin", "enable", "kit"], { cwd, home })).code, 0);

  const doctor = await run(["plugin", "doctor", "--json"], { cwd, home });
  assert.equal(doctor.code, 0, doctor.stdout);
  const report = JSON.parse(doctor.stdout) as { plugins: Array<{ name: string; contributes: { commands: string[] } }> };
  assert.deepEqual(report.plugins[0]?.contributes.commands, ["/kit:summarise"]);

  const uninstalled = await run(["plugin", "uninstall", "kit"], { cwd, home });
  assert.equal(uninstalled.code, 0);
  assert.match((await run(["plugin", "list"], { cwd, home })).stdout, /No plugins are installed/);

  const missing = await run(["plugin", "uninstall", "kit"], { cwd, home });
  assert.equal(missing.code, 1);
  assert.match(missing.stderr, /no plugin named kit/);
  const noSource = await run(["plugin", "install"], { cwd, home });
  assert.equal(noSource.code, 2);
});

test("mcp: list shows a project server waiting for trust; logout of an unknown server says so; login refuses a stdio server", async () => {
  const cwd = tempProject({ ".mcp.json": JSON.stringify({ mcpServers: { notes: { command: "node", args: ["server.js"] }, remote: { type: "http", url: "https://mcp.example.invalid/mcp", oauth: true } } }) });
  const home = tempHome();
  const listed = await run(["mcp", "list", "--json"], { cwd, home });
  assert.equal(listed.code, 0, listed.stderr);
  const servers = (JSON.parse(listed.stdout) as { servers: Array<{ name: string; approval: string; transport: string }> }).servers;
  assert.deepEqual(servers.map((server) => [server.name, server.transport, server.approval]).sort(), [["notes", "stdio", "unapproved"], ["remote", "http", "unapproved"]]);
  const text = await run(["mcp"], { cwd, home });
  assert.match(text.stdout, /notes\s+stdio project .*not approved/);

  await run(["trust", "grant"], { cwd, home });
  const approved = JSON.parse((await run(["mcp", "status", "--json"], { cwd, home })).stdout) as { servers: Array<{ approval: string }> };
  assert.ok(approved.servers.every((server) => server.approval === "approved"), "trusting the project approves its servers");

  const logout = await run(["mcp", "logout", "remote"], { cwd, home });
  assert.equal(logout.code, 0);
  assert.match(logout.stdout, /No tokens were stored for remote/);

  const stdio = await run(["mcp", "login", "notes"], { cwd, home });
  assert.equal(stdio.code, 1);
  assert.match(stdio.stderr, /stdio server; only HTTP servers sign in/);
  const unknown = await run(["mcp", "status", "ghost"], { cwd, home });
  assert.equal(unknown.code, 1);
  assert.match(unknown.stdout, /no MCP server named ghost/);
});

test("rewind: lists a session's checkpoints and puts the files back; an unknown checkpoint fails", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const none = await run(["rewind"], { cwd, home });
  assert.equal(none.code, 1);
  assert.match(none.stderr, /no saved sessions/);

  const { sessionId } = await sessionRun(cwd, home);
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "two\n");
  const listed = await run(["rewind", "--list", "--json"], { cwd, home });
  assert.equal(listed.code, 0, listed.stderr);
  const parsed = JSON.parse(listed.stdout) as { session: string; checkpoints: Array<{ id: string; tool: string }> };
  assert.equal(parsed.session, sessionId);
  assert.deepEqual(parsed.checkpoints.map((checkpoint) => [checkpoint.id, checkpoint.tool]), [["C1", "edit"]]);

  const dry = await run(["rewind", "--to", "C1", "--dry-run"], { cwd, home });
  assert.equal(dry.code, 0, dry.stderr);
  assert.match(dry.stdout, /would change:\n\s+M a\.txt/);
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "two\n");

  const done = await run(["rewind", "--to", "C1", "--session", sessionId!], { cwd, home });
  assert.equal(done.code, 0, done.stderr);
  assert.match(done.stdout, /changed:\n\s+M a\.txt/);
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "one\n");
  // The files as they were are kept, and a later command can put them back.
  assert.match(done.stdout, /kept as C2: lether rewind --to C2 undoes this\./);
  const undone = await run(["rewind", "--to", "C2", "--session", sessionId!], { cwd, home });
  assert.equal(undone.code, 0, undone.stderr);
  assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "two\n");

  const unknown = await run(["rewind", "--to", "C9"], { cwd, home });
  assert.equal(unknown.code, 1);
  assert.match(unknown.stderr, /no checkpoint C9/);
});

test("no -p with a terminal: the interface gets the surface and a first prompt; the surface is closed after", async () => {
  const cwd = plainProject();
  const home = tempHome();
  let seen: TuiOptions | undefined;
  const out = await run(["Hello there", ...QUIET, "--no-persist"], {
    cwd, home, isTTY: true, model: editScript(), modelLabel: "scripted",
    runTui: async (options) => { seen = options; return 0; },
  });
  assert.equal(out.code, 0, out.stderr);
  assert.equal(seen?.initialPrompt, "Hello there");
  assert.equal(seen?.modelLabel, "scripted");
  assert.equal(seen?.surface.events.history().at(-1)?.type, "session.disposed", "main closed the surface");
});

test("usage errors exit 2 with help on stderr", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const cases: Array<[string[], RegExp]> = [
    [["--frobnicate"], /Unknown option '--frobnicate'/],
    [["-p", "x", "--output-format", "xml"], /--output-format xml/],
    [["-p", "x", "--mode", "bypass"], /--mode bypass: use one of plan, default, accept-edits, auto/],
    [["-p", "x", "--approve-kinds", "edit,everything"], /everything is not a kind/],
    [["-p", "x", "--continue", "--resume", "s_1"], /not both/],
    [["-p", "x", "--continue", "--no-persist"], /--no-persist cannot continue/],
    [["-p", "x", "--allow", "shell(npm test"], /is not a rule/],
    [["-p", "x", "--cwd", "/definitely/not/here"], /is not a directory/],
    [["-p"], /-p needs a prompt/],
    [[], /Standard input is not a terminal/],
    [["help", "nothing"], /There is no command nothing/],
  ];
  for (const [argv, pattern] of cases) {
    const out = await run(argv, { cwd, home, model: new ScriptedModel({ root: [] }), input: "" });
    assert.equal(out.code, 2, `${argv.join(" ")}: ${out.stderr}`);
    assert.match(out.stderr, pattern, argv.join(" "));
    assert.match(out.stderr, /Usage\n/, `help follows for ${argv.join(" ")}`);
    assert.equal(out.stdout, "");
  }
});

test("--help, help <command> and --version print to stdout and exit 0", async () => {
  const cwd = plainProject();
  const home = tempHome();
  const help = await run(["--help"], { cwd, home });
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Exit codes\n\s+0 /);
  assert.match(help.stdout, /130\s+interrupted/);
  const command = await run(["help", "rewind"], { cwd, home });
  assert.match(command.stdout, /lether rewind/);
  const flag = await run(["plugin", "--help"], { cwd, home });
  assert.match(flag.stdout, /lether plugin install/);
  const version = await run(["--version"], { cwd, home });
  assert.match(version.stdout, /^lether 0\.0\.1 \(lether 0\.0\.1, glove-core \S+, node \S+\)\n$/);
});
