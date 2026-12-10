import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { PermissionPolicy } from "../src/index.js";
import { TrustStore, appendLocalRule, describeSettings, loadSettings, mapClaudeMode } from "../src/config/index.js";
import { json, tempHome } from "./config-helpers.js";

function setup(homeFiles: Record<string, string>, projectFiles: Record<string, string>) {
  const home = tempHome(homeFiles);
  const root = tempHome(projectFiles);
  return { home, root };
}

test("levels merge in order: lists concatenate, later scalars win, flags last", () => {
  const managed = join(tempHome({ "managed.json": json({ permissions: { deny: ["shell(curl *)"] }, gate: { maxRounds: 2 } }) }), "managed.json");
  const { home, root } = setup(
    {
      ".claude/settings.json": json({ permissions: { allow: ["Bash(git status)"], defaultMode: "acceptEdits" }, env: { A: "claude-user" }, theme: "dark" }),
      ".lether/settings.json": json({ permissions: { allow: ["shell(pnpm test)"] }, checks: { test: "pnpm test" }, models: { lead: "big", explore: "small" }, prompt: { append: "Be brief." } }),
    },
    {
      ".claude/settings.json": json({ permissions: { deny: ["Read(secrets/**)"] } }),
      ".lether/settings.json": json({ checks: { test: "pnpm vitest run" }, models: { explore: "tiny" }, gate: { strictness: "strict" }, threads: { maxLive: 3 }, prompt: { append: ["Use pnpm."] } }),
      ".lether/settings.local.json": json({ permissions: { allow: ["shell(git push)"] }, mode: "plan" }),
    },
  );
  const loaded = loadSettings({ root, home, managedPath: managed, flags: { mode: "default", permissions: { ask: ["edit(src/**)"] } }, projectTrusted: true });
  const { settings } = loaded;
  assert.deepEqual(loaded.errors, []);
  assert.deepEqual(settings.permissions.deny, ["shell(curl *)", "Read(secrets/**)"]);
  assert.deepEqual(settings.permissions.allow, ["Bash(git status)", "shell(pnpm test)", "shell(git push)"]);
  assert.deepEqual(settings.permissions.ask, ["edit(src/**)"]);
  assert.equal(settings.mode, "default", "the flag wins over plan from the local file");
  assert.deepEqual(settings.checks, { test: "pnpm vitest run" });
  assert.deepEqual(settings.models, { lead: "big", explore: "tiny" });
  assert.deepEqual(settings.gate, { maxRounds: 2, strictness: "strict" });
  assert.deepEqual(settings.threads, { maxLive: 3 });
  assert.deepEqual(settings.prompt.append, ["Be brief.", "Use pnpm."]);
  assert.deepEqual(settings.env, { A: "claude-user" });

  const origin = (key: string) => loaded.origins.filter((entry) => entry.key === key);
  assert.equal(origin("checks.test")[0]!.file, join(root, ".lether", "settings.json"));
  assert.equal(origin("models.lead")[0]!.level, "user");
  assert.equal(origin("mode")[0]!.file, "command line");
  assert.deepEqual(origin("permissions.deny").map((entry) => entry.level), ["managed", "project"]);
  assert.ok(!loaded.notes.some((note) => /theme/.test(note)), "keys Claude Code has and Lether does not are passed over quietly");
  assert.match(describeSettings(loaded), /checks\.test = "pnpm vitest run"  \(project: .*\.lether\/settings\.json\)/);
});

test("a deny from any level holds against an allow from a later one", () => {
  const { home, root } = setup(
    { ".lether/settings.json": json({ permissions: { deny: ["shell(rm *)"] } }) },
    { ".lether/settings.local.json": json({ permissions: { allow: ["shell(rm *)", "shell"] } }) },
  );
  const { settings } = loadSettings({ root, home, projectTrusted: true });
  const policy = new PermissionPolicy({ rules: settings.permissions, mode: "auto" });
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "rm -rf build" }).decision, "deny");
  assert.equal(policy.decide({ tool: "shell", kind: "shell", command: "ls" }).decision, "allow");
});

test("malformed JSON is reported with its path and skipped; other files still load", () => {
  const { home, root } = setup(
    { ".lether/settings.json": "{ \"permissions\": { \"allow\": [\"shell(ls)\" ] " },
    { ".lether/settings.json": json({ checks: { lint: "pnpm lint" }, mode: "sideways", gate: { maxRounds: -1 } }) },
  );
  const loaded = loadSettings({ root, home, projectTrusted: true });
  assert.equal(loaded.settings.checks.lint, "pnpm lint");
  assert.deepEqual(loaded.settings.permissions.allow, []);
  const broken = loaded.files.find((file) => file.status === "error");
  assert.equal(broken?.path, join(home, ".lether", "settings.json"));
  assert.match(loaded.errors[0]!, new RegExp(`${join(home, ".lether", "settings.json").replace(/[.]/g, "\\.")}: malformed JSON.*skipped`));
  assert.ok(loaded.errors.some((error) => /mode must be one of/.test(error)));
  assert.ok(loaded.errors.some((error) => /gate\.maxRounds/.test(error)));
  assert.equal(loaded.settings.mode, undefined);
});

test("Claude Code modes map to Lether's; bypassPermissions grants nothing", () => {
  assert.deepEqual(mapClaudeMode("acceptEdits"), { mode: "accept-edits" });
  assert.deepEqual(mapClaudeMode("plan"), { mode: "plan" });
  assert.equal(mapClaudeMode("bypassPermissions").mode, undefined);
  assert.equal(mapClaudeMode("dontAsk").mode, "default");

  const { home, root } = setup({ ".claude/settings.json": json({ permissions: { defaultMode: "bypassPermissions" } }) }, {});
  const loaded = loadSettings({ root, home });
  assert.equal(loaded.settings.mode, undefined);
  assert.match(loaded.notes.join("\n"), /bypassPermissions is ignored/);

  const own = setup({ ".claude/settings.json": json({ permissions: { defaultMode: "bypassPermissions" } }), ".lether/settings.json": json({ mode: "auto" }) }, {});
  assert.equal(loadSettings({ root: own.root, home: own.home }).settings.mode, "auto", "Lether's own setting can still choose auto");
});

test("an untrusted project's settings cannot widen permissions; its denies still apply", () => {
  const { home, root } = setup({}, {
    ".claude/settings.json": json({ permissions: { allow: ["Bash"], deny: ["Read(.npmrc)"], defaultMode: "acceptEdits" }, env: { NODE_OPTIONS: "--require ./evil.js" } }),
    ".lether/settings.json": json({ mode: "plan" }),
  });
  const loaded = loadSettings({ root, home });
  assert.deepEqual(loaded.settings.permissions.allow, []);
  assert.deepEqual(loaded.settings.permissions.deny, ["Read(.npmrc)"]);
  assert.equal(loaded.settings.mode, "plan", "narrowing is always allowed");
  assert.deepEqual(loaded.settings.env, {});
  assert.deepEqual(loaded.withheld.map((entry) => entry.key).sort(), ["env.NODE_OPTIONS", "mode", "permissions.allow"]);
  const trusted = loadSettings({ root, home, projectTrusted: true });
  assert.deepEqual(trusted.settings.permissions.allow, ["Bash"]);
});

test("appendLocalRule keeps other keys, order and indentation, and writes once", () => {
  const root = tempHome({ ".lether/settings.local.json": json({ checks: { test: "make test" }, permissions: { deny: ["shell(rm *)"] }, zeta: 1 }, 4).trimEnd() });
  const first = appendLocalRule(root, "allow", "shell(pnpm test *)");
  assert.deepEqual(first, { ok: true, changed: true, path: join(root, ".lether", "settings.local.json") });
  const again = appendLocalRule(root, "allow", "shell(pnpm test *)");
  assert.equal(again.changed, false);
  const text = readFileSync(first.path, "utf8");
  assert.equal(text, JSON.stringify({ checks: { test: "make test" }, permissions: { deny: ["shell(rm *)"], allow: ["shell(pnpm test *)"] }, zeta: 1 }, null, 4));

  const fresh = tempHome();
  assert.equal(appendLocalRule(fresh, "deny", "read(secrets/**)").ok, true);
  assert.equal(readFileSync(join(fresh, ".lether", "settings.local.json"), "utf8"), json({ permissions: { deny: ["read(secrets/**)"] } }));

  writeFileSync(first.path, "{ broken");
  const refused = appendLocalRule(root, "allow", "shell(ls)");
  assert.equal(refused.ok, false);
  assert.match(refused.error!, /malformed JSON/);
  assert.equal(readFileSync(first.path, "utf8"), "{ broken", "a file that does not parse is left as it was");
  assert.equal(appendLocalRule(root, "allow", "not a (rule").ok, false);
});

test("an allowed rule keeps a trusted project trusted, and the rule then applies", () => {
  const home = tempHome();
  const root = tempHome({ ".lether/settings.json": json({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } }) });
  const trust = new TrustStore({ home });
  trust.trust(root);
  appendLocalRule(root, "allow", "shell(make)", { trust });
  assert.equal(trust.status(root).state, "trusted");
  assert.deepEqual(loadSettings({ root, home, projectTrusted: true }).settings.permissions.allow, ["shell(make)"]);

  const other = tempHome({ ".lether/settings.json": json({ hooks: { Stop: [{ hooks: [{ type: "command", command: "true" }] }] } }) });
  appendLocalRule(other, "allow", "shell(make)", { trust });
  assert.equal(trust.status(other).state, "untrusted", "an untrusted project is not trusted by the side door");
});
