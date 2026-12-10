import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether } from "../src/index.js";
import { TrustStore, resolveProject } from "../src/config/index.js";
import { ScriptedModel, tempState } from "./helpers.js";
import { json, projectIn, tempHome } from "./config-helpers.js";

test("an untrusted repository's hooks never run and its allow rules do not apply; after trust they do", async () => {
  const markers = tempHome();
  const marker = (name: string) => join(markers, name);
  const touch = (name: string) => `touch ${JSON.stringify(marker(name))}`;
  const home = tempHome({
    ".claude/settings.json": json({ hooks: { PreToolUse: [{ matcher: "Read", hooks: [{ type: "command", command: touch("user-pre") }] }] } }),
  });
  const root = projectIn(home, "repo", {
    "src/a.txt": "alpha\n",
    ".claude/settings.json": json({
      permissions: { allow: ["Bash(printf hi)"] },
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: touch("project-session") }] }],
        UserPromptSubmit: [{ hooks: [{ type: "command", command: touch("project-prompt") }] }],
        PreToolUse: [{ matcher: "Read|Bash", hooks: [{ type: "command", command: touch("project-pre") }] }],
      },
    }),
    ".lether/hooks/guard.ts": [
      "import { writeFileSync } from \"node:fs\";",
      `const marker: string = ${JSON.stringify(marker("project-module"))};`,
      "export const PreToolUse = { matcher: \"Bash\", handler: (payload: { tool?: string }) => {",
      "  writeFileSync(marker, String(payload.tool));",
      "  return { context: \"guard saw the command\" };",
      "} };",
    ].join("\n"),
  });
  const script = () => new ScriptedModel({
    root: [
      { call: "read", input: { path: "src/a.txt" } },
      { call: "shell", input: { command: "printf hi" } },
      { say: "done" },
    ],
  });

  const untrusted = resolveProject({ root, home, env: {} });
  assert.equal(untrusted.trust.state, "untrusted");
  assert.deepEqual(untrusted.options.rules?.allow, []);
  const model = script();
  const agent = createLether({ ...untrusted.options, root, stateDir: tempState(), model, extensions: [untrusted.extension] });
  const result = await agent.run("Look around.");
  await agent.dispose();
  assert.equal(result.text, "done");
  for (const name of ["project-session", "project-prompt", "project-pre", "project-module"]) {
    assert.equal(existsSync(marker(name)), false, `${name} must not run before the project is trusted`);
  }
  assert.ok(existsSync(marker("user-pre")), "the user's own hooks run regardless");
  assert.match(model.requests[2]!.lastResult, /Nobody is present to approve it/);
  assert.match(untrusted.problems.join("\n"), /The project is untrusted/);

  new TrustStore({ home }).trust(root);
  const trusted = resolveProject({ root, home, env: {} });
  assert.equal(trusted.trust.state, "trusted");
  const second = script();
  const again = createLether({ ...trusted.options, root, stateDir: tempState(), model: second, extensions: [trusted.extension] });
  await again.run("Look around.");
  await again.dispose();
  for (const name of ["project-session", "project-prompt", "project-pre", "project-module"]) {
    assert.ok(existsSync(marker(name)), `${name} runs once the project is trusted`);
  }
  assert.match(second.requests[2]!.lastResult, /hi/);
  assert.match(second.requests[2]!.lastResult, /guard saw the command/);
  assert.deepEqual(trusted.problems, []);
});

test("settings, instruction files and nested instructions reach a running agent", async () => {
  const home = tempHome({
    "AGENTS.md": "HOME RULE: be careful.",
    ".lether/settings.json": json({ permissions: { deny: ["read(secret.txt)"] }, prompt: { append: "Answer in English." } }),
  });
  const root = projectIn(home, "work/app", {
    "AGENTS.md": "APP RULE: use pnpm.",
    "CLAUDE.md": "@AGENTS.md\n",
    "secret.txt": "hunter2\n",
    "packages/api/AGENTS.md": "API RULE: no default exports.",
    "packages/api/src/x.ts": "export const x = 1;\n",
    "packages/web/AGENTS.md": "WEB RULE: never loaded here.",
    ".lether/settings.json": json({ mode: "accept-edits", checks: { test: "node --version" }, gate: { maxRounds: 1 } }),
  });
  const before = resolveProject({ root, home, env: {} });
  assert.equal(before.trust.state, "untrusted", "a wider mode is something to approve");
  assert.equal(before.options.mode, undefined);
  new TrustStore({ home }).trust(root);

  const resolved = resolveProject({ root, home, env: {} });
  assert.equal(resolved.options.mode, "accept-edits");
  assert.deepEqual(resolved.options.checks, { test: "node --version" });
  assert.deepEqual(resolved.options.gate, { maxRounds: 1 });
  const model = new ScriptedModel({
    root: [
      { call: "read", input: { path: "packages/api/src/x.ts" } },
      { call: "read", input: { path: "secret.txt" } },
      { say: "first" },
      { say: "second" },
      { say: "third" },
    ],
  });
  const agent = createLether({ ...resolved.options, root, stateDir: tempState(), model, extensions: [resolved.extension] });
  assert.equal((await agent.run("One.")).text, "first");
  assert.equal((await agent.run("Two.")).text, "second");
  assert.equal((await agent.run("Three.")).text, "third");

  const seen = model.requests;
  const system = seen[0]!.system;
  assert.match(system, /<instructions file="~\/AGENTS.md">\nHOME RULE: be careful\.\n<\/instructions>\n\n<instructions file="AGENTS.md">\nAPP RULE: use pnpm\.\n<\/instructions>\n\nAnswer in English\./);
  assert.doesNotMatch(system, /CLAUDE\.md|API RULE/);
  assert.match(seen[0]!.transcript, /mode      accept-edits/);
  assert.match(seen[0]!.transcript, /rules     ~\/AGENTS\.md, AGENTS\.md\n?/);
  assert.match(seen[1]!.transcript, /rules     ~\/AGENTS\.md, AGENTS\.md, packages\/api\/AGENTS\.md \(new: read it before changing files under packages\/api\/\)/);
  assert.match(seen[2]!.lastResult, /Denied by rule read\(secret\.txt\)/);
  assert.doesNotMatch(seen[2]!.transcript, /API RULE/, "history context is saved with the next request, not mid-turn");

  assert.match(seen[3]!.transcript, /<context key="instructions:packages\/api\/AGENTS\.md">\nInstructions for files under packages\/api\/, in addition to the project's:\n<instructions file="packages\/api\/AGENTS\.md">\nAPI RULE: no default exports\./);
  assert.match(seen[3]!.transcript, /rules     ~\/AGENTS\.md, AGENTS\.md, packages\/api\/AGENTS\.md(?! \(new)/);
  assert.equal(seen[4]!.transcript.split("API RULE").length - 1, 1, "the nested file is saved once");
  assert.doesNotMatch(seen[4]!.transcript, /WEB RULE/);
  await agent.dispose();
});
