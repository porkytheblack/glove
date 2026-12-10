import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  disablePlugin, doctorPlugins, enablePlugin, enabledPlugins, installFromMarketplace, installPlugin, listInstalledPlugins,
  parseMarketplace, pluginContributions, pluginsDir, projectPluginChoices, readMarketplace, renderPluginDoctor,
} from "../src/compat/index.js";
import { RELEASE_TOOLS, tempHome, writeTree } from "./compat-helpers.js";
import { tempProject } from "./helpers.js";

function hasGit(): boolean {
  try { execFileSync("git", ["--version"], { stdio: "pipe" }); return true; } catch { return false; }
}

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@localhost", ...args], { cwd, stdio: "pipe" });
}

test("compat: install from a local path copies the plugin into home, enabled; enable and disable write the state file", async () => {
  const home = tempHome();
  const installed = await installPlugin(RELEASE_TOOLS, { home });
  assert.equal(installed.name, "release-tools");
  assert.equal(installed.dir, join(pluginsDir(home), "release-tools"));
  assert.equal(installed.enabled, true);
  assert.equal(installed.manifest.version, "1.4.0");
  assert.ok(existsSync(join(installed.dir, "skills", "changelog", "SKILL.md")));
  await assert.rejects(installPlugin(RELEASE_TOOLS, { home }), /already installed\. Pass force/);
  await installPlugin(RELEASE_TOOLS, { home, force: true });

  await disablePlugin("release-tools", { home });
  const state = JSON.parse(readFileSync(join(pluginsDir(home), "state.json"), "utf8"));
  assert.equal(state.plugins["release-tools"].enabled, false);
  assert.equal(state.plugins["release-tools"].source, RELEASE_TOOLS);
  assert.deepEqual(await enabledPlugins({ home }), []);
  assert.deepEqual((await enabledPlugins({ home, project: { "release-tools@example-market": true } })).map((plugin) => plugin.name), ["release-tools"], "a project can enable an installed plugin");
  await enablePlugin("release-tools", { home });
  assert.deepEqual((await enabledPlugins({ home })).map((plugin) => plugin.name), ["release-tools"]);
  assert.deepEqual(await enabledPlugins({ home, project: { "release-tools": false } }), [], "and disable one for itself");
  assert.deepEqual(projectPluginChoices(["a@m", "b"]), { a: true, b: true });
  await assert.rejects(enablePlugin("missing", { home }), /No plugin named missing is installed/);
  await assert.rejects(enablePlugin("../escape", { home }), /not a plugin name/);
  await assert.rejects(installPlugin("--upload-pack=touch /tmp/x", { home }), /not a plugin source/);
});

test("compat: install from a git repository by cloning it, tested against a local bare repository", { skip: hasGit() ? false : "git is not installed" }, async () => {
  const home = tempHome();
  const work = mkdtempSync(join(tmpdir(), "lether-plugin-src-"));
  cpSync(RELEASE_TOOLS, work, { recursive: true });
  git(work, "init", "--quiet", "--initial-branch=main");
  git(work, "add", "-A");
  git(work, "commit", "--quiet", "-m", "plugin");
  const bare = join(mkdtempSync(join(tmpdir(), "lether-plugin-bare-")), "release-tools.git");
  git(work, "clone", "--quiet", "--bare", work, bare);

  const fromUrl = await installPlugin(`file://${bare}`, { home });
  assert.equal(fromUrl.name, "release-tools");
  assert.ok(existsSync(join(fromUrl.dir, "agents", "release-checker.md")));
  assert.ok(!existsSync(join(fromUrl.dir, ".git")), "the clone's history is not kept");
  const fromPath = await installPlugin(bare, { home, force: true });
  assert.equal(fromPath.source, bare, "a bare repository on disk is cloned too");
  await assert.rejects(installPlugin("ext::sh -c touch% /tmp/pwned", { home, force: true }), /neither a directory nor a git URL|failed/);
  assert.deepEqual((await listInstalledPlugins({ home })).map((plugin) => plugin.name), ["release-tools"]);
  assert.ok(!(await import("node:fs")).readdirSync(pluginsDir(home)).some((entry) => entry.startsWith(".staging-")), "staging is cleaned up");
});

test("compat: pluginContributions returns namespaced skills, commands, agents, hooks and MCP servers as data", async () => {
  const home = tempHome();
  const root = tempProject({}, { git: false });
  const installed = await installPlugin(RELEASE_TOOLS, { home });
  const found = await pluginContributions({ home, root });

  assert.deepEqual(found.plugins.map((plugin) => plugin.name), ["release-tools"]);
  assert.deepEqual(found.skillRoots, [{ plugin: "release-tools", dir: join(installed.dir, "skills") }]);
  assert.deepEqual(found.skills.map((skill) => skill.name), ["release-tools:changelog"]);
  assert.deepEqual(found.commands.map((command) => command.name).sort(), ["release-tools:changelog", "release-tools:release"]);
  assert.deepEqual(Object.keys(found.agents), ["release-tools:release-checker"]);

  assert.equal(found.hooks.length, 1);
  const hooks = found.hooks[0]!;
  assert.equal(hooks.plugin, "release-tools");
  assert.deepEqual(hooks.env, { CLAUDE_PLUGIN_ROOT: installed.dir });
  assert.deepEqual(hooks.hooks.PostToolUse, [{ matcher: "Write|Edit", hooks: [{ type: "command", command: `${installed.dir}/scripts/format.sh`, timeout: 30 }] }]);
  assert.deepEqual(hooks.hooks.SessionStart, [{ hooks: [{ type: "command", command: "echo release-tools loaded" }] }]);

  assert.deepEqual(Object.keys(found.mcpServers).sort(), ["release-tools:docs", "release-tools:tracker"]);
  assert.deepEqual(found.mcpServers["release-tools:tracker"], {
    command: `${installed.dir}/bin/tracker-server`, args: ["--config", `${installed.dir}/config.json`], env: { TRACKER_MODE: "read-only" },
    plugin: "release-tools", server: "tracker",
  });
  assert.equal(found.mcpServers["release-tools:docs"]!.url, "https://docs.example.com/mcp");

  await disablePlugin("release-tools", { home });
  const none = await pluginContributions({ home, root });
  assert.deepEqual([none.plugins.length, none.skills.length, none.hooks.length, Object.keys(none.mcpServers).length], [0, 0, 0, 0]);
});

test("compat: hooks and MCP servers named in the manifest, inline or by path; a path out of the plugin is refused", async () => {
  const home = tempHome();
  const src = writeTree(mkdtempSync(join(tmpdir(), "lether-plugin-")), {
    ".claude-plugin/plugin.json": JSON.stringify({
      name: "inline-bits",
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "${CLAUDE_PLUGIN_ROOT}/guard.sh" }] }], Stop: "not a list" },
      mcpServers: ["./config/servers.json", "../../outside.json"],
    }),
    "config/servers.json": JSON.stringify({ search: { command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/search.js"] }, broken: { args: [] } }),
  });
  const installed = await installPlugin(src, { home });
  const found = await pluginContributions({ home, root: home });
  assert.deepEqual(found.hooks[0]!.hooks, { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: `${installed.dir}/guard.sh` }] }] });
  assert.deepEqual(Object.keys(found.mcpServers), ["inline-bits:search"]);
  assert.deepEqual(found.mcpServers["inline-bits:search"]!.args, [`${installed.dir}/search.js`]);
  const warnings = found.warnings.join("\n");
  assert.match(warnings, /Stop should be a list/);
  assert.match(warnings, /broken has neither a command nor a url/);
  assert.match(warnings, /\.\.\/\.\.\/outside\.json is missing or outside the plugin/);
});

test("compat: a marketplace file lists plugins; relative sources install from beside it", async () => {
  const market = mkdtempSync(join(tmpdir(), "lether-market-"));
  cpSync(RELEASE_TOOLS, join(market, "plugins", "release-tools"), { recursive: true });
  writeTree(market, {
    ".claude-plugin/marketplace.json": JSON.stringify({
      name: "example-market",
      owner: { name: "Example" },
      metadata: { description: "Tools", pluginRoot: "./plugins" },
      plugins: [
        { name: "release-tools", source: "./plugins/release-tools", description: "Releases", version: "1.4.0", category: "productivity" },
        { name: "by-name", source: "release-tools" },
        { name: "remote", source: { source: "github", repo: "example/remote-plugin", ref: "v2" } },
        { name: "by-url", source: { source: "url", url: "https://git.example.com/p.git" } },
        { name: "sub", source: { source: "git-subdir", url: "https://git.example.com/mono.git", path: "plugins/sub" } },
        { name: "escape", source: "../../etc" },
        { source: "./x" },
        { name: "odd", source: { source: "npm", package: "x" } },
      ],
    }),
  });
  const parsed = await readMarketplace(join(market, ".claude-plugin", "marketplace.json"));
  assert.equal(parsed.name, "example-market");
  assert.equal(parsed.description, "Tools");
  assert.deepEqual(parsed.plugins.map((plugin) => [plugin.name, plugin.source]), [
    ["release-tools", { kind: "path", path: join(market, "plugins", "release-tools") }],
    ["by-name", { kind: "path", path: join(market, "plugins", "release-tools") }],
    ["remote", { kind: "git", url: "https://github.com/example/remote-plugin.git", ref: "v2" }],
    ["by-url", { kind: "git", url: "https://git.example.com/p.git" }],
    ["sub", { kind: "git", url: "https://git.example.com/mono.git", subdir: "plugins/sub" }],
  ]);
  assert.equal(parsed.problems.length, 3);
  assert.deepEqual(parseMarketplace({}, market).problems, ["The marketplace has no plugins list."]);

  const home = tempHome();
  const installed = await installFromMarketplace(parsed, "release-tools", { home });
  assert.equal(installed.name, "release-tools");
  await assert.rejects(installFromMarketplace(parsed, "nope", { home }), /has no plugin named nope/);
});

test("compat: doctor says what each plugin contributes and what was ignored and why", async () => {
  const home = tempHome();
  await installPlugin(RELEASE_TOOLS, { home });
  const report = await doctorPlugins({ home, root: home });
  assert.equal(report.plugins.length, 1);
  const entry = report.plugins[0]!;
  assert.equal(entry.enabled, true);
  assert.equal(entry.version, "1.4.0");
  assert.deepEqual(entry.contributes, {
    skills: ["release-tools:changelog"],
    commands: ["/release-tools:release"],
    agents: ["release-tools:release-checker"],
    hooks: ["PostToolUse(Write|Edit)", "SessionStart"],
    mcpServers: ["release-tools:tracker", "release-tools:docs"],
  });
  const ignored = entry.ignored.map((item) => item.what);
  for (const what of ["plugin.json outputStyles", "plugin.json telemetry", "output-styles/", "skill release-tools:changelog: allowed-tools", "command /release-tools:release: allowed-tools", "command /release-tools:release: model", "agent release-tools:release-checker: tools"]) {
    assert.ok(ignored.includes(what), `${what} in ${ignored.join(", ")}`);
  }
  assert.ok(!ignored.includes("agent release-tools:release-checker: color"), "color is cosmetic and known");
  const text = renderPluginDoctor(report);
  assert.match(text, /^release-tools 1\.4\.0 \(enabled\)/);
  assert.match(text, /hooks: PostToolUse\(Write\|Edit\), SessionStart/);
  assert.match(text, /plugin\.json outputStyles: Lether has no output styles/);
  assert.match(text, /plugin\.json telemetry: Unknown manifest key/);
  assert.equal(renderPluginDoctor(await doctorPlugins({ home: tempHome(), root: home })), "No plugins are installed.");
});
