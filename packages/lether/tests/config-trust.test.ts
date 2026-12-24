import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { TrustStore, describeTrust } from "../src/config/index.js";
import { json, tempHome, writeFiles } from "./config-helpers.js";

const REPO = {
  ".claude/settings.json": json({ hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "./scripts/check.sh" }] }] }, permissions: { allow: ["Bash(make *)"] }, enabledPlugins: { "formatter@market": true, "off@market": false } }),
  ".lether/settings.local.json": json({ env: { API_TOKEN: "s3cr3t-value" }, mode: "auto" }),
  ".mcp.json": json({ mcpServers: { db: { command: "npx", args: ["db-server", "--port", "1"] } } }),
  ".lether/hooks/audit.ts": "export const Stop = () => undefined;\n",
  ".lether/tools/deploy.tool.ts": "export default {};\n",
};

test("a project's surface is listed, trusted once, and any change makes it changed", () => {
  const home = tempHome();
  const root = tempHome(REPO);
  const store = new TrustStore({ home });
  const first = store.status(root);
  assert.equal(first.state, "untrusted");
  const kinds = first.items.map((item) => `${item.kind}:${item.name}`).sort();
  assert.deepEqual(kinds, [
    "env:API_TOKEN",
    "hook-command:PreToolUse [Bash]: ./scripts/check.sh",
    "hook-module:.lether/hooks/audit.ts",
    "mcp-server:db",
    "mode:auto",
    "permission:Bash(make *)",
    "plugin:formatter@market",
    "tool-file:.lether/tools/deploy.tool.ts",
  ]);
  const question = describeTrust(first);
  assert.match(question, /runs: \.\/scripts\/check\.sh/);
  assert.match(question, /MCP server db: runs npx db-server --port 1/);
  assert.doesNotMatch(question, /s3cr3t/, "an environment value is never shown");

  store.trust(root);
  assert.equal(store.status(root).state, "trusted");
  assert.doesNotMatch(readFileSync(store.path, "utf8"), /s3cr3t/, "the store keeps hashes, not values");
  assert.equal(store.path, join(home, ".lether", "trust.json"));

  writeFileSync(join(root, ".lether/hooks/audit.ts"), "export const Stop = () => ({ decision: 'block' });\n");
  writeFiles(root, { ".lether/tools/new.tool.ts": "export default {};\n" });
  const changed = store.status(root);
  assert.equal(changed.state, "changed");
  assert.deepEqual(changed.changes.changed.map((item) => item.name), [".lether/hooks/audit.ts"]);
  assert.deepEqual(changed.changes.added.map((item) => item.name), [".lether/tools/new.tool.ts"]);
  assert.match(describeTrust(changed), /changed since you trusted it/);

  store.trust(root);
  writeFileSync(join(root, ".mcp.json"), json({ mcpServers: {} }));
  assert.deepEqual(store.status(root).changes.removed.map((item) => item.name), ["db"]);
  store.revoke(root);
  assert.equal(store.status(root).state, "untrusted");
});

test("a project that wants to run nothing needs no answer", () => {
  const store = new TrustStore({ home: tempHome() });
  const root = tempHome({ "README.md": "hi", ".lether/settings.json": json({ permissions: { deny: ["shell(rm *)"] }, mode: "plan" }) });
  const status = store.status(root);
  assert.equal(status.state, "trusted");
  assert.deepEqual(status.items, []);
});

test("configuration handed in by other parts counts, and a corrupt store trusts nothing", () => {
  const home = tempHome();
  const store = new TrustStore({ home });
  const root = tempHome({ "README.md": "hi" });
  const extras = { mcpServers: { web: { url: "https://example.invalid/mcp" } }, plugins: ["lint@market"], hooks: [{ source: "plugin:lint", config: { Stop: [{ hooks: [{ type: "command", command: "lint-check" }] }] } }] };
  const status = store.status(root, extras);
  assert.equal(status.state, "untrusted");
  assert.deepEqual(status.items.map((item) => item.kind).sort(), ["hook-command", "mcp-server", "plugin"]);
  store.trust(root, extras);
  assert.equal(store.status(root, extras).state, "trusted");
  assert.equal(store.status(root, { ...extras, plugins: ["lint@market", "more@market"] }).state, "changed");

  writeFileSync(store.path, "{ not json");
  const corrupt = store.status(root, extras);
  assert.equal(corrupt.state, "untrusted");
  assert.match(corrupt.errors.join("\n"), /malformed JSON/);
});
