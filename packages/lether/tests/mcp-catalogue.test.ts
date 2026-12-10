import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { definitionHash, expandVariables, loadMcpCatalogue, redact, resolveServer } from "../src/mcp/index.js";
import { tempHome, writeUserConfig } from "./mcp-helpers.js";

function project(servers: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "lether-mcp-project-"));
  writeFileSync(join(root, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  return root;
}

test("expansion: ${VAR}, ${VAR:-default}, and a missing variable reported by name", () => {
  const missing = new Set<string>();
  assert.equal(expandVariables("a ${ONE} b ${TWO:-two} c ${EMPTY:-fallback}", { ONE: "1", EMPTY: "" }, missing), "a 1 b two c fallback");
  assert.deepEqual([...missing], []);
  expandVariables("${GONE}/${ALSO_GONE}", {}, missing);
  assert.deepEqual([...missing].sort(), ["ALSO_GONE", "GONE"]);
});

test("the catalogue merges project, user and plugin servers; the nearest definition wins", () => {
  const home = tempHome();
  writeUserConfig(home, {
    shared: { command: "user-shared" },
    mine: { type: "http", url: "https://example.test/${PATH_PART:-mcp}", headers: { Authorization: "Bearer ${TOKEN}" } },
  });
  const root = project({ shared: { command: "project-shared", args: ["--x"] }, local: { command: "node", args: ["server.js"] } });
  const catalogue = loadMcpCatalogue({
    root, home, env: { TOKEN: "t" },
    extraServers: [{ plugin: "acme-plugin", servers: { local: { command: "plugin-local" }, tracker: { url: "https://tracker.test/mcp" } } }],
  });
  const byName = Object.fromEntries(catalogue.entries.map((entry) => [entry.name, entry]));
  assert.deepEqual(Object.keys(byName).sort(), ["local", "mine", "shared", "tracker"]);
  assert.equal(byName.shared!.source, "project");
  assert.equal(byName.shared!.definition.command, "project-shared");
  assert.equal(byName.local!.source, "project");
  assert.equal(byName.mine!.source, "user");
  assert.equal(byName.mine!.transport, "http");
  assert.equal(byName.mine!.needsApproval, false, "the user's own servers need no approval");
  assert.equal(byName.tracker!.source, "plugin");
  assert.equal(byName.tracker!.origin, "acme-plugin");
  assert.equal(byName.tracker!.transport, "http", "a url with no command is http");
  assert.equal(byName.tracker!.needsApproval, true);
  assert.equal(byName.local!.needsApproval, true);
  assert.deepEqual(catalogue.shadowed.map((entry) => `${entry.name}:${entry.source}`).sort(), ["local:plugin", "shared:user"]);
});

test("a missing variable is an error on that entry, naming it; other entries are unaffected", () => {
  const home = tempHome();
  writeUserConfig(home, {
    broken: { command: "srv", env: { API_KEY: "${SERVICE_API_KEY}" } },
    fine: { command: "srv", env: { API_KEY: "${SERVICE_API_KEY:-none}" } },
  });
  const catalogue = loadMcpCatalogue({ root: project({}), home, env: {} });
  const broken = catalogue.entries.find((entry) => entry.name === "broken")!;
  assert.match(broken.error ?? "", /SERVICE_API_KEY/);
  assert.equal(catalogue.entries.find((entry) => entry.name === "fine")!.error, undefined);
  assert.throws(() => resolveServer(broken, {}, "/"), /SERVICE_API_KEY/);
});

test("the hash covers the definition as written: a rotated secret keeps it, an edit changes it", () => {
  const home = tempHome();
  const definition = { command: "srv", env: { API_KEY: "${KEY}" } };
  writeUserConfig(home, { svc: definition });
  const root = project({});
  const first = loadMcpCatalogue({ root, home, env: { KEY: "old-secret-value" } }).entries[0]!;
  const rotated = loadMcpCatalogue({ root, home, env: { KEY: "new-secret-value" } }).entries[0]!;
  assert.equal(first.hash, rotated.hash);
  assert.equal(first.hash, definitionHash("svc", definition));
  assert.doesNotMatch(JSON.stringify(first), /old-secret-value/, "an entry holds no resolved value");
  writeUserConfig(home, { svc: { ...definition, args: ["--more"] } });
  assert.notEqual(loadMcpCatalogue({ root, home, env: { KEY: "x" } }).entries[0]!.hash, first.hash);
  // Key order in the file does not matter.
  assert.equal(definitionHash("svc", { env: { API_KEY: "${KEY}" }, command: "srv" }), first.hash);
});

test("bad definitions and files are reported, not thrown", () => {
  const home = tempHome();
  writeUserConfig(home, {
    old: { type: "sse", url: "https://x.test/sse" },
    nothing: { type: "stdio" },
    "bad name!": { command: "x" },
    "a__b": { command: "x" },
    weird: { command: "x", args: [1] },
  });
  const root = mkdtempSync(join(tmpdir(), "lether-mcp-project-"));
  writeFileSync(join(root, ".mcp.json"), "{ not json");
  const catalogue = loadMcpCatalogue({ root, home, env: {} });
  const errors = Object.fromEntries(catalogue.entries.map((entry) => [entry.name, entry.error]));
  assert.match(errors.old ?? "", /SSE transport is not supported/);
  assert.match(errors.nothing ?? "", /needs a command/);
  assert.match(errors.weird ?? "", /args must be an array of strings/);
  assert.equal(catalogue.problems.length, 3, catalogue.problems.join("\n"));
  assert.ok(catalogue.problems.some((problem) => problem.includes(".mcp.json")));
  assert.ok(catalogue.problems.some((problem) => problem.includes("bad name!")));
  assert.ok(catalogue.problems.some((problem) => problem.includes("a__b")));
});

test("resolving expands commands, arguments, cwd, env, urls and headers, and lists the secrets", () => {
  const home = tempHome();
  writeUserConfig(home, {
    local: { command: "${BIN:-node}", args: ["--key", "${ARG_KEY}"], cwd: "tools", env: { TOKEN: "${TOKEN}" } },
    remote: { url: "https://${HOST}/mcp", headers: { Authorization: "Bearer ${TOKEN}" } },
  });
  const root = project({});
  const env = { ARG_KEY: "argument-secret", TOKEN: "token-secret-1234", HOST: "api.example.test" };
  const [local, remote] = loadMcpCatalogue({ root, home, env }).entries;
  const resolvedLocal = resolveServer(local!, env, root);
  assert.deepEqual(resolvedLocal.transport, { kind: "stdio", command: "node", args: ["--key", "argument-secret"], cwd: join(root, "tools"), env: { TOKEN: "token-secret-1234" } });
  assert.ok(resolvedLocal.secrets.includes("argument-secret"));
  assert.ok(resolvedLocal.secrets.includes("token-secret-1234"));
  const resolvedRemote = resolveServer(remote!, env, root);
  assert.deepEqual(resolvedRemote.transport, { kind: "http", url: "https://api.example.test/mcp", headers: { Authorization: "Bearer token-secret-1234" } });
  assert.equal(redact("got Bearer token-secret-1234 back", resolvedRemote.secrets), "got [redacted] back");
});
