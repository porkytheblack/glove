import assert from "node:assert/strict";
import { symlinkSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { renderSkillListing } from "glove-core";
import { LetherSkillReader, discoverSkills, installPlugin, listInstalledPlugins, parseFrontmatter, pathSkillsBlock } from "../src/compat/index.js";
import { matchPath } from "../src/permissions.js";
import { RELEASE_TOOLS, skillFile, tempHome, writeTree } from "./compat-helpers.js";
import { tempProject } from "./helpers.js";

test("compat: frontmatter is real YAML: folded strings, lists, nested maps, and a bad block is reported", () => {
  const parsed = parseFrontmatter("---\nname: a\ndescription: >-\n  one\n  two\npaths:\n  - src/**\nmetadata:\n  k: v\n---\n\nBody\n");
  assert.equal(parsed.data.description, "one two");
  assert.deepEqual(parsed.data.paths, ["src/**"]);
  assert.deepEqual(parsed.data.metadata, { k: "v" });
  assert.equal(parsed.body, "Body\n");
  const bad = parseFrontmatter("---\nname: [unclosed\n---\nBody");
  assert.ok(bad.error);
  assert.equal(bad.body, "Body");
  assert.deepEqual(parseFrontmatter("no frontmatter").data, {});
});

test("compat: the nearest scope wins a name clash, with a warning; plugin skills are namespaced", async () => {
  const home = tempHome();
  const root = tempProject({
    ".claude/skills/deploy/SKILL.md": skillFile("deploy", "Project deploy (claude)."),
    ".lether/skills/deploy/SKILL.md": skillFile("deploy", "Project deploy (lether)."),
    ".agents/skills/lint/SKILL.md": skillFile("lint", "Project lint."),
  }, { git: false });
  writeTree(home, {
    ".claude/skills/deploy/SKILL.md": skillFile("deploy", "User deploy."),
    ".claude/skills/notes/SKILL.md": skillFile("notes", "User notes."),
  });
  await installPlugin(RELEASE_TOOLS, { home });
  const plugins = await listInstalledPlugins({ home });
  const { skills, warnings } = await discoverSkills({ root, home, plugins });
  const byName = Object.fromEntries(skills.map((skill) => [skill.name, skill]));
  assert.deepEqual(Object.keys(byName).sort(), ["deploy", "lint", "notes", "release-tools:changelog"]);
  assert.equal(byName.deploy!.description, "Project deploy (lether).");
  assert.equal(byName.deploy!.origin.scope, "project");
  assert.equal(byName.notes!.origin.scope, "user");
  assert.equal(byName["release-tools:changelog"]!.origin.plugin, "release-tools");
  assert.equal(warnings.filter((warning) => /Skill deploy .* is shadowed/.test(warning)).length, 2);
  assert.match(warnings.join("\n"), /project wins over user/);
});

test("compat: Claude Code keys: disable-model-invocation hides, paths limit the listing, unknown keys are recorded", async () => {
  const home = tempHome();
  const root = tempProject({
    ".claude/skills/secret/SKILL.md": skillFile("secret", "Only when asked.", undefined, "disable-model-invocation: true\n"),
    ".claude/skills/react/SKILL.md": skillFile("react", "React component rules.", undefined, "paths:\n  - \"src/**/*.tsx\"\n"),
    ".claude/skills/plain/SKILL.md": skillFile("plain", "Always listed.", undefined, "allowed-tools: Read Grep\nmodel: opus\nfoo: bar\n"),
  }, { git: false });
  const { skills } = await discoverSkills({ root, home });
  const reader = new LetherSkillReader(skills, root);
  const listing = renderSkillListing(await reader.list());
  assert.match(listing, /name="plain"/);
  assert.doesNotMatch(listing, /name="secret"/);
  assert.doesNotMatch(listing, /name="react"/);
  assert.ok(await reader.read("secret"), "a hidden skill is still readable by name");
  const plain = skills.find((skill) => skill.name === "plain")!;
  assert.deepEqual(plain.ignored.map((item) => item.key).sort(), ["allowed-tools", "foo", "model"]);
  assert.equal(pathSkillsBlock(skills, ["README.md"], matchPath), undefined);
  assert.match(pathSkillsBlock(skills, ["src/ui/Button.tsx"], matchPath)!, /<skill name="react">React component rules\.<\/skill>/);
});

test("compat: progressive disclosure: body on read, bundled files by path, scripts never loaded, nothing outside the skill", async () => {
  const home = tempHome();
  const root = tempProject({ "secret.txt": "TOP SECRET\n" }, { git: false });
  await installPlugin(RELEASE_TOOLS, { home });
  const plugins = await listInstalledPlugins({ home });
  const skillDir = join(plugins[0]!.dir, "skills", "changelog");
  symlinkSync(join(root, "secret.txt"), join(skillDir, "references", "leak.md"));
  const { skills } = await discoverSkills({ root, home, plugins });
  const reader = new LetherSkillReader(skills, root);

  const summary = (await reader.list()).find((skill) => skill.name === "release-tools:changelog")!;
  assert.match(summary.description, /Keep a Changelog format/);
  assert.equal(summary.path, skillDir, "a skill outside the project is shown by its absolute path");

  const main = (await reader.read("release-tools:changelog"))!;
  assert.match(main.content, /# Changelog/);
  assert.doesNotMatch(main.content, /^---/m, "frontmatter is not part of the body");
  assert.match(main.content, new RegExp(`The skill lives in ${skillDir.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\.`));
  assert.doesNotMatch(main.content, /SECRET-SCRIPT-BODY/);
  assert.match(main.content, /Scripts in this skill are not shown\. Run them with the shell tool from .*: scripts\/collect\.sh\./);
  assert.match(main.content, /They were not run\. Run any you need with the shell tool\./);
  assert.doesNotMatch(main.content, /!`git branch/);
  assert.ok(main.available_sections?.includes("references/format.md"));
  assert.ok(!main.available_sections?.some((file) => file.startsWith("scripts/")));

  const section = (await reader.read("release-tools:changelog", "references/format.md"))!;
  assert.match(section.content, /Added, Changed, Deprecated/);
  assert.equal((await reader.read("release-tools:changelog", "references/format"))!.content, section.content, "the extension may be left off");
  await assert.rejects(reader.read("release-tools:changelog", "scripts/collect.sh"), /is a script .* run it with the shell tool/);
  await assert.rejects(reader.read("release-tools:changelog", "../../../../../../etc/passwd"), /outside the skill/);
  assert.equal(await reader.read("release-tools:changelog", "references/leak.md"), null, "a link out of the skill is not followed");
  assert.equal(await reader.read("release-tools:changelog", "references/missing.md"), null);
  assert.equal(await reader.read("nope"), null);
});

test("compat: context fork tells the agent how to run the skill in a thread; the listing keeps to its budget", async () => {
  const home = tempHome();
  const files: Record<string, string> = {
    ".claude/skills/audit/SKILL.md": skillFile("audit", "Audit dependencies.", "Audit.\n", "context: fork\nagent: explore\n"),
  };
  for (let i = 0; i < 40; i++) files[`.claude/skills/s${i}/SKILL.md`] = skillFile(`s${i}`, `Skill number ${i} with a fairly long description that takes room. `.repeat(3));
  const root = tempProject(files, { git: false });
  const { skills } = await discoverSkills({ root, home });
  const reader = new LetherSkillReader(skills, root);
  assert.match((await reader.read("audit"))!.content, /agent: "explore", context: "fork"/);
  const listing = renderSkillListing(await reader.list(), 300);
  assert.ok(listing.length <= 300 * 4 + 200, `listing is ${listing.length} characters`);
  assert.match(listing, /omitted|name="s\d+" \/>/);
});
