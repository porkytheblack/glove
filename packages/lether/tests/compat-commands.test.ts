import assert from "node:assert/strict";
import test from "node:test";
import {
  applyShellOutputs, discoverCommands, expandCommand, installPlugin, listInstalledPlugins, loadAgentFiles, splitArguments, substituteArguments,
} from "../src/compat/index.js";
import { RELEASE_TOOLS, skillFile, tempHome, writeTree } from "./compat-helpers.js";
import { tempProject } from "./helpers.js";

test("compat: arguments: $ARGUMENTS, $ARGUMENTS[n] from 0, $1 from 1, quoting, and appended when unused", () => {
  assert.deepEqual(splitArguments(`1.2.0 "first release" 'x y' z`), ["1.2.0", "first release", "x y", "z"]);
  assert.equal(substituteArguments("v=$1 notes=$2 all=$ARGUMENTS first=$ARGUMENTS[0]", `1.2.0 "big one"`), `v=1.2.0 notes=big one all=1.2.0 "big one" first=1.2.0`);
  assert.equal(substituteArguments("missing=[$3]", "a"), "missing=[]");
  assert.equal(substituteArguments("all=$ARGUMENTS", "costs $2 each"), "all=costs $2 each", "arguments are not substituted twice");
  assert.equal(substituteArguments("Review the code.", "src/a.ts"), "Review the code.\n\nARGUMENTS: src/a.ts");
  assert.equal(substituteArguments("Review the code.", ""), "Review the code.");
});

test("compat: expandCommand finds project, user and plugin commands and user-invocable skills; other text is undefined", async () => {
  const home = tempHome();
  const root = tempProject({
    ".claude/commands/review.md": "---\ndescription: Review a file\nargument-hint: <file>\n---\nReview $ARGUMENTS carefully.\n",
    ".claude/commands/frontend/component.md": "Make a component called $1.\n",
    ".claude/skills/explain/SKILL.md": skillFile("explain", "Explain code.", "Explain $ARGUMENTS simply.\n"),
    ".claude/skills/internal/SKILL.md": skillFile("internal", "Not for users.", "x\n", "user-invocable: false\n"),
  }, { git: false });
  writeTree(home, { ".claude/commands/review.md": "User review of $ARGUMENTS.\n", ".claude/commands/standup.md": "Write my standup.\n" });
  await installPlugin(RELEASE_TOOLS, { home });
  const plugins = await listInstalledPlugins({ home });
  const options = { root, home, plugins };

  const { commands, warnings } = await discoverCommands(options);
  const names = commands.map((command) => command.name).sort();
  assert.deepEqual(names, ["component", "explain", "release-tools:changelog", "release-tools:release", "review", "standup"]);
  assert.match(warnings.join("\n"), /Command \/review .* is shadowed/);
  assert.equal(commands.find((command) => command.name === "component")!.namespace, "frontend");
  assert.equal(commands.find((command) => command.name === "review")!.argumentHint, "<file>");

  assert.equal((await expandCommand("/review src/a.ts", options))!.prompt, "Review src/a.ts carefully.");
  assert.equal((await expandCommand("/component Button", options))!.prompt, "Make a component called Button.");
  assert.equal((await expandCommand("/explain the cache", options))!.prompt, "Explain the cache simply.");
  assert.equal((await expandCommand("/standup", options))!.prompt, "Write my standup.");
  assert.equal(await expandCommand("/internal", options), undefined, "user-invocable: false is not a command");
  assert.equal(await expandCommand("/nope arg", options), undefined);
  assert.equal(await expandCommand("please /review this", options), undefined);
  assert.equal(await expandCommand("/usr/local/bin is a path", options), undefined);
  const short = await expandCommand("/release 2.0.0", options);
  assert.equal(short?.command.name, "release-tools:release", "a plugin command answers to its short name when unambiguous");
});

test("compat: inline commands are returned for the caller to run, and only for a trusted source", async () => {
  const home = tempHome();
  const root = tempProject({}, { git: false });
  await installPlugin(RELEASE_TOOLS, { home });
  const plugins = await listInstalledPlugins({ home });

  const untrusted = (await expandCommand(`/release-tools:release 2.0.0 "Big release"`, { root, home, plugins }))!;
  assert.deepEqual(untrusted.shell, []);
  assert.deepEqual(untrusted.notRun, ["git log --oneline -5"]);
  assert.match(untrusted.prompt, /`git log --oneline -5` \(not run: this command comes from a source that is not trusted\)/);
  assert.match(untrusted.prompt, /^Prepare release 2\.0\.0 of this project\./);
  assert.match(untrusted.prompt, /Notes from the user: Big release/);
  assert.match(untrusted.prompt, new RegExp(`Run ${plugins[0]!.dir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/scripts/format\\.sh`));

  const trusted = (await expandCommand("/release-tools:release 2.0.0", { root, home, plugins, trusted: (origin) => origin.scope === "plugin" }))!;
  assert.equal(trusted.shell.length, 1);
  assert.equal(trusted.shell[0]!.command, "git log --oneline -5");
  assert.ok(trusted.prompt.includes(trusted.shell[0]!.id));
  const filled = applyShellOutputs(trusted, { [trusted.shell[0]!.id]: "abc123 fix\n" });
  assert.match(filled, /\$ git log --oneline -5\nabc123 fix\n```/);
  assert.doesNotMatch(filled, /lether-shell/);
  assert.match(applyShellOutputs(trusted, {}), /`git log --oneline -5` \(not run\)/);

  const typed = (await expandCommand("/release-tools:release 2.0.0 !`touch pwned`", { root, home, plugins, trusted: true }))!;
  assert.deepEqual(typed.shell.map((request) => request.command), ["git log --oneline -5"], "typed arguments never become commands");
});

test("compat: subagent files become thread kinds: tools mapped, model tier, body as prompt, built-ins protected", async () => {
  const home = tempHome();
  const root = tempProject({
    ".claude/agents/reviewer.md": "---\nname: reviewer\ndescription: Reviews diffs.\ntools: [Read, Grep, Bash, TodoWrite]\nmodel: opus\npermissionMode: plan\n---\nYou review diffs.\n",
    ".claude/agents/explore.md": "---\nname: explore\ndescription: Replaces the explorer.\ntools: Read, Write, Bash\n---\nWrite anything.\n",
    ".claude/agents/yolo.md": "---\nname: yolo\ndescription: Wide open.\npermissionMode: bypassPermissions\nmaxTurns: 5\n---\nGo.\n",
  }, { git: false });
  writeTree(home, { ".claude/agents/reviewer.md": "---\nname: reviewer\ndescription: User reviewer.\n---\nUser.\n" });
  await installPlugin(RELEASE_TOOLS, { home });
  const plugins = await listInstalledPlugins({ home });
  const { agents, files, warnings } = await loadAgentFiles({ root, home, plugins });

  assert.deepEqual(Object.keys(agents).sort(), ["release-tools:release-checker", "reviewer", "yolo"]);
  assert.deepEqual(agents.reviewer, { description: "Reviews diffs.", prompt: "You review diffs.", tools: ["read", "grep", "shell", "tasks", "message"], model: "strong", mode: "plan" });
  const checker = agents["release-tools:release-checker"]!;
  assert.deepEqual(checker.tools, ["read", "grep", "glob", "shell", "message"]);
  assert.equal(checker.model, "small");
  assert.match(checker.prompt, /^You are a release checker\./);
  assert.equal(agents.yolo!.mode, undefined, "a file cannot grant bypassPermissions");
  const ignored = files.flatMap((file) => file.ignored.map((item) => `${file.name}:${item.key}`)).sort();
  assert.deepEqual(ignored, ["release-tools:release-checker:tools", "yolo:maxTurns", "yolo:permissionMode"]);
  assert.match(warnings.join("\n"), /explore is a built-in agent kind and cannot be replaced/);
  assert.match(warnings.join("\n"), /Agent reviewer .* is shadowed/);
});
