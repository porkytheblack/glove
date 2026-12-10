import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assemble } from "../src/index.js";
import { codeService } from "../src/code/service.js";
import { descendants, fakeLanguageServer, options, sessionProject, tempDir, until } from "./assemble-helpers.js";
import { ScriptedModel } from "./helpers.js";

test("expand: a skill, a command file with arguments, and an MCP prompt", async () => {
  const { root, home } = await sessionProject();
  const assembled = await assemble(options(root, home, new ScriptedModel({}), { persist: false, semantic: false }));
  try {
    const commands = assembled.commands();
    const kinds = Object.fromEntries(commands.map((command) => [command.name, command.kind]));
    assert.equal(kinds.fixing, "skill");
    assert.equal(kinds.greet, "command");
    assert.equal(kinds["kit:summarise"], "command");
    assert.equal(kinds["notes:review"], "mcp-prompt");
    assert.equal(commands.find((command) => command.name === "notes:review")?.argumentHint, "<topic>");

    const skill = await assembled.expand("/fixing the parser");
    assert.match(skill?.prompt ?? "", /FIXING-BODY/);
    assert.match(skill?.prompt ?? "", /the parser/);

    const greet = await assembled.expand("/greet Ada \"the weather\"");
    assert.equal(greet?.prompt, "Say hello to Ada and talk about the weather.");
    assert.deepEqual(greet?.notRun, []);

    const plugin = await assembled.expand("/summarise releases");
    assert.equal(plugin?.prompt, "Summarise releases for the team.", "a plugin command by its short name");

    const prompt = await assembled.expand("/notes:review the sums module");
    assert.equal(prompt?.prompt, "user: Review the sums module.");
    const missing = await assembled.expand("/notes:review");
    assert.equal(missing?.prompt, "");
    assert.match(missing?.error ?? "", /needs topic/);

    assert.equal(await assembled.expand("just text"), undefined);
    assert.equal(await assembled.expand("/no-such-command"), undefined);
  } finally {
    await assembled.dispose();
  }
});

test("alwaysAllow writes the local file, applies at once, and leaves the project trusted", async () => {
  const { root, home } = await sessionProject();
  const assembled = await assemble(options(root, home, new ScriptedModel({}), { persist: false, semantic: false, approve: async () => false }));
  try {
    const policy = assembled.lether.session.policy;
    const call = { tool: "shell", kind: "shell" as const, command: "npm run build" };
    assert.equal(policy.decide(call).decision, "ask");
    assert.deepEqual(assembled.alwaysAllow("Bash(npm run build)"), { ok: true });
    assert.equal(policy.decide(call).decision, "allow", "the running session sees it");
    assert.equal(policy.withMode("default").decide(call).decision, "allow", "and so does a thread in another mode");
    const local = JSON.parse(readFileSync(join(root, ".lether", "settings.local.json"), "utf8")) as { permissions: { allow: string[] } };
    assert.deepEqual(local.permissions.allow, ["Bash(npm run build)"]);
    const refused = assembled.alwaysAllow("not a rule (");
    assert.equal(refused.ok, false);
    assert.match(refused.error ?? "", /is not a rule/);
  } finally {
    await assembled.dispose();
  }

  const again = await assemble(options(root, home, new ScriptedModel({}), {
    persist: false, semantic: false,
    onTrust: async () => { throw new Error("the project should still be trusted"); },
  }));
  try {
    assert.equal(again.trust.state, "trusted");
    assert.equal(again.lether.session.policy.decide({ tool: "shell", kind: "shell", command: "git status" }).decision, "allow");
  } finally {
    await again.dispose();
  }
});

test("doctor reports every section", async () => {
  const { root, home } = await sessionProject();
  const assembled = await assemble(options(root, home, new ScriptedModel({}), { semantic: false }));
  try {
    const report = await assembled.doctor();
    for (const section of ["Project", "Trust", "Settings", "Instructions", "Models", "Plugins", "Skills and commands", "MCP servers", "Code index", "Language servers", "Session", "Problems"]) {
      assert.match(report, new RegExp(`^${section}\\n`, "m"), `${section} is there`);
    }
    assert.match(report, /AGENTS\.md/);
    assert.match(report, /explore\s+small/);
    assert.match(report, /notes\s+ready/);
    assert.match(report, /plugin_kit_notes\s+ready/);
    assert.match(report, /kit 1\.0\.0 \(enabled\)/);
    assert.match(report, /\/greet <name> <topic>\s+\(command, project\)/);
    assert.match(report, new RegExp(`id\\s+${assembled.sessionId}`));
    assert.match(report, /models\.plan names mystery/);
  } finally {
    await assembled.dispose();
  }
});

test("dispose stops every process the session started, and can be called twice", async (t) => {
  const { root, home } = await sessionProject();
  writeFileSync(join(root, "src", "tool.py"), "x = ERROR(bad)\n");
  writeFileSync(join(root, ".lether", "settings.local.json"), JSON.stringify({ permissions: { allow: ["shell(sleep 30)"] } }));
  const bin = tempDir("bin");
  fakeLanguageServer(join(bin, "pyright-langserver"));
  const model = new ScriptedModel({
    root: [
      { call: "notes__lookup", input: { query: "x" } },
      { call: "shell", input: { command: "sleep 30", background: true } },
      { say: "Started." },
    ],
  });
  const before = descendants();
  if (!before) {
    t.skip("ps is not available, so the processes cannot be listed");
    return;
  }
  const assembled = await assemble(options(root, home, model, { env: { ...process.env, PATH: bin } }));
  let disposed = false;
  try {
    await assembled.lether.run("Start a background sleep.");
    const diagnostics = await codeService(assembled.lether.session).semantic!.diagnostics(["src/tool.py"]);
    assert.equal(diagnostics.length, 1, "the language server answered");
    const running = descendants()!.filter((pid) => !before.includes(pid));
    // The MCP server, the language server, and the background shell with its sleep.
    assert.ok(running.length >= 3, `processes are running: ${running.join(", ")}`);
    await assembled.dispose();
    await assembled.dispose();
    disposed = true;
    assert.ok(await until(() => descendants()!.filter((pid) => !before.includes(pid)).length === 0), `left running: ${descendants()!.join(", ")}`);
  } finally {
    if (!disposed) await assembled.dispose();
  }
});

test("persist: false saves nothing and semantic: false starts no language service", async () => {
  const { root, home } = await sessionProject();
  const model = new ScriptedModel({ root: [{ call: "read", input: { path: "src/sum.js" } }, { say: "Read it." }] });
  const assembled = await assemble(options(root, home, model, { persist: false, semantic: false }));
  try {
    assert.equal(assembled.sessionId, undefined);
    assert.equal(codeService(assembled.lether.session).semantic, undefined);
    const result = await assembled.lether.run("Read sum.js.");
    assert.equal(result.text, "Read it.");
    const report = await assembled.doctor();
    assert.match(report, /not saved \(persist: false\)/);
    assert.match(report, /off \(semantic: false\)/);
    assert.equal(existsSync(join(home, ".lether", "projects")), false, "no session database was written");
  } finally {
    await assembled.dispose();
  }
});
