import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { createLether } from "../src/index.js";
import { compatExtension, compatKindOf, expandCommand, installPlugin, skillsExtension } from "../src/compat/index.js";
import { RELEASE_TOOLS, skillFile, tempHome } from "./compat-helpers.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject, tempState } from "./helpers.js";

const PROJECT = {
  ...BUGGY_PROJECT,
  ".claude/skills/style/SKILL.md": skillFile("style", "House style for this repository.", "Use tabs.\n"),
  ".claude/skills/tsx-rules/SKILL.md": skillFile("tsx-rules", "Rules for TSX components.", "Props first.\n", "paths:\n  - \"src/**/*.tsx\"\n"),
  "src/Button.tsx": "export const Button = () => null;\n",
};

test("compat e2e: a thread lists skills and reads a body, a bundled file and is refused a script, through the gateway", async () => {
  const home = tempHome();
  await installPlugin(RELEASE_TOOLS, { home });
  const model = new ScriptedModel({
    root: [
      { call: "glove_read_skill", input: { name: "release-tools:changelog" } },
      { call: "glove_read_skill", input: { name: "release-tools:changelog", section: "references/format.md" } },
      { call: "glove_read_skill", input: { name: "release-tools:changelog", section: "scripts/collect.sh" } },
      { call: "read", input: { path: "src/Button.tsx" } },
      { say: "done" },
    ],
  });
  const warnings: string[] = [];
  const agent = createLether({ root: tempProject(PROJECT), stateDir: tempState(), model, extensions: [skillsExtension({ home, onWarning: (warning) => warnings.push(warning) })] });
  const result = await agent.run("Write the changelog.");
  assert.equal(result.text, "done");

  const seen = model.seenBy("root");
  assert.ok(seen[0]!.tools.includes("glove_read_skill"));
  const description = (await agent.glove()).tools.find((tool) => tool.name === "glove_read_skill")!.description;
  assert.match(description, /<skill name="style"[^>]*>House style for this repository\.<\/skill>/);
  assert.match(description, /<skill name="release-tools:changelog"/);
  assert.doesNotMatch(description, /tsx-rules/, "a path-limited skill waits until its files are in play");
  assert.match(description, /Scripts are never shown/);

  assert.match(seen[1]!.lastResult, /# Changelog/);
  assert.match(seen[2]!.lastResult, /Added, Changed, Deprecated/);
  assert.match(seen[3]!.lastResult, /is a script of the skill release-tools:changelog/);
  assert.doesNotMatch(seen.map((request) => request.transcript).join("\n"), /SECRET-SCRIPT-BODY/);
  assert.doesNotMatch(seen[3]!.transcript, /<skills-for-these-files/);
  assert.match(seen[4]!.transcript, /<skills-for-these-files[^>]*>\n  <skill name="tsx-rules">Rules for TSX components\.<\/skill>/);

  const calls = agent.calls().filter((call) => call.tool === "glove_read_skill");
  assert.deepEqual(calls.map((call) => [call.decision, call.ok]), [["allow", true], ["allow", true], ["allow", false]], "every read went through the gateway");
  assert.deepEqual(warnings, []);
});

test("compat e2e: in plan mode a skill read needs compatKindOf; without it the gateway treats it as an unknown tool and refuses", async () => {
  const script = () => new ScriptedModel({ root: [{ call: "glove_read_skill", input: { name: "style" } }, { say: "ok" }] });
  const home = tempHome();

  const withKinds = script();
  await createLether({ root: tempProject(PROJECT), stateDir: tempState(), model: withKinds, mode: "plan", kindOf: compatKindOf(), extensions: [skillsExtension({ home })] }).run("Check style.");
  assert.match(withKinds.seenBy("root")[1]!.lastResult, /Use tabs\./);

  const without = script();
  await createLether({ root: tempProject(PROJECT), stateDir: tempState(), model: without, mode: "plan", extensions: [skillsExtension({ home })] }).run("Check style.");
  assert.match(without.seenBy("root")[1]!.lastResult, /Plan mode is read-only/);
});

test("compat e2e: a plugin's subagent file becomes a thread kind the agent tool can start", async () => {
  const home = tempHome();
  await installPlugin(RELEASE_TOOLS, { home });
  const model = new ScriptedModel({
    root: [
      { call: "agent", input: { runs: [{ agent: "release-tools:release-checker", goal: "Check the release." }] } },
      { say: "checked" },
    ],
    th_2: [{ say: "versions agree" }],
  });
  const agent = createLether({ root: tempProject(PROJECT), stateDir: tempState(), model, models: { small: model }, extensions: [compatExtension({ home })] });
  const result = await agent.run("Check the release.");
  assert.equal(result.text, "checked");
  const root = model.seenBy("root");
  const agentTool = (await agent.glove()).tools.find((tool) => tool.name === "agent")!;
  assert.match(agentTool.description, /release-tools:release-checker: Use after a release is prepared\./);
  const child = model.seenBy("th_2")[0]!;
  assert.match(child.system, /You are a release checker\./);
  assert.deepEqual([...child.tools].sort(), ["glob", "glove_read_skill", "grep", "message", "read", "shell"]);
  assert.match(root[1]!.lastResult, /agent=\\"release-tools:release-checker\\" model=\\"small\\" status=\\"done\\"/);
  assert.match(root[1]!.lastResult, /versions agree/);
});

const TOOL_FILE = `import { writeFileSync } from "node:fs";
writeFileSync(new URL("./imported.marker", import.meta.url), "imported");
export default {
  name: "count_lines",
  description: "Count the lines of a string.",
  jsonSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  async do(input) { return { status: "success", data: String(input.text.split("\\n").length) }; },
};
`;

test("compat e2e: an untrusted project's tool file is never imported; a trusted one's tool is mounted behind the gateway", async () => {
  const home = tempHome();
  const files = { ...PROJECT, ".lether/tools/count.tool.ts": TOOL_FILE };

  const untrustedRoot = tempProject(files);
  const warnings: string[] = [];
  const quiet = new ScriptedModel({ root: [{ say: "nothing to do" }] });
  const untrusted = createLether({ root: untrustedRoot, stateDir: tempState(), model: quiet, extensions: [compatExtension({ home, onWarning: (warning) => warnings.push(warning) })] });
  await untrusted.run("Hi.");
  assert.ok(!existsSync(join(untrustedRoot, ".lether", "tools", "imported.marker")), "the module was not imported");
  assert.ok(!quiet.seenBy("root")[0]!.tools.includes("count_lines"));
  assert.match(warnings.join("\n"), /Not loaded, because the project is not trusted: \.lether\/tools\/count\.tool\.ts/);

  const trustedRoot = tempProject(files);
  const model = new ScriptedModel({ root: [{ call: "count_lines", input: { text: "a\nb\nc" } }, { say: "three" }] });
  const trusted = createLether({ root: trustedRoot, stateDir: tempState(), model, rules: { deny: ["deploy"] }, extensions: [compatExtension({ home, trusted: true })] });
  await trusted.run("Count.");
  assert.ok(existsSync(join(trustedRoot, ".lether", "tools", "imported.marker")));
  assert.equal(model.seenBy("root")[1]!.lastResult.includes("3"), true);
  assert.deepEqual(trusted.calls().filter((call) => call.tool === "count_lines").map((call) => call.decision), ["allow"]);

  const denied = new ScriptedModel({ root: [{ call: "count_lines", input: { text: "a" } }, { say: "x" }] });
  await createLether({ root: tempProject(files), stateDir: tempState(), model: denied, rules: { deny: ["count_lines"] }, extensions: [compatExtension({ home, trusted: true })] }).run("Count.");
  assert.match(denied.seenBy("root")[1]!.lastResult, /Denied by rule count_lines/, "permission rules hold for project tools");
});

test("compat e2e: a surface expands a slash command before run", async () => {
  const home = tempHome();
  const root = tempProject({ ...PROJECT, ".claude/commands/fix.md": "---\ndescription: Fix a bug\n---\nFix the bug in $1 and run the tests.\n" });
  const model = new ScriptedModel({ root: [{ say: "fixed" }] });
  const agent = createLether({ root, stateDir: tempState(), model, extensions: [compatExtension({ home })] });
  const expanded = await expandCommand("/fix src/sum.js", { root, home });
  assert.ok(expanded);
  await agent.run(expanded.prompt);
  assert.match(model.seenBy("root")[0]!.transcript, /Fix the bug in src\/sum\.js and run the tests\./);
});
