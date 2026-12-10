import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { installPlugin } from "../src/compat/index.js";
import type { AssembleOptions } from "../src/index.js";
import { BUGGY_PROJECT, ScriptedModel, tempProject } from "./helpers.js";
import { FAKE_SERVER } from "./lsp-helpers.js";
import { FIXTURE } from "./mcp-helpers.js";

export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `lether-asm-${prefix}-`));
}

export function writeFiles(base: string, files: Record<string, string>): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
  return base;
}

/** The MCP fixture as a stdio definition that appends "start <pid>" to `marker`. */
export function mcpServer(marker: string, name = "fixture"): Record<string, unknown> {
  return { command: process.execPath, args: [FIXTURE, "--marker", marker, "--name", name] };
}

export function lines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
}

/** A shell script that appends `word` to `marker` and then runs the fake language server. */
export function fakeLanguageServer(path: string, marker?: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `#!/bin/sh\n${marker ? `echo lsp >> '${marker}'\n` : ""}exec '${process.execPath}' '${FAKE_SERVER}' "$@"\n`);
  chmodSync(path, 0o755);
}

/**
 * A `typescript` package for a project's node_modules that marks its loading
 * and then is the real compiler, so a project that uses it still works.
 */
export function markingTypeScript(root: string, marker: string): void {
  const real = createRequire(import.meta.url).resolve("typescript");
  writeFiles(root, {
    "node_modules/typescript/package.json": JSON.stringify({ name: "typescript", version: "5.9.0", main: "index.js" }),
    "node_modules/typescript/index.js": `require("node:fs").appendFileSync(${JSON.stringify(marker)}, "typescript\\n");\nmodule.exports = require(${JSON.stringify(real)});\n`,
  });
}

/**
 * Install a plugin `name` into `home`: a skill, a command, a SessionStart hook
 * that appends `hook <CLAUDE_PLUGIN_ROOT>` to `marker`, and an MCP server
 * `notes` that appends its start to `serverMarker`.
 */
export async function installTestPlugin(home: string, name: string, markers: { hook: string; server: string }, options: { enable?: boolean } = {}): Promise<void> {
  const source = writeFiles(tempDir("plugin"), {
    ".claude-plugin/plugin.json": JSON.stringify({ name, version: "1.0.0", description: "A plugin for tests." }),
    "skills/house-style/SKILL.md": "---\nname: house-style\ndescription: How this team writes code.\n---\n\nPrefer small functions. HOUSE-STYLE-BODY\n",
    "commands/summarise.md": "---\ndescription: Summarise a topic\nargument-hint: <topic>\n---\n\nSummarise $ARGUMENTS for the team.\n",
    "hooks/hooks.json": JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: `echo "hook $CLAUDE_PLUGIN_ROOT" >> '${markers.hook}'` }] }] },
    }),
    ".mcp.json": JSON.stringify({ mcpServers: { notes: mcpServer(markers.server, `${name}-notes`) } }),
  });
  await installPlugin(source, { home, ...(options.enable === false ? { enable: false } : {}) });
}

/** Live (not zombie) processes descended from this one, by pid. Undefined when `ps` is unavailable. */
export function descendants(): number[] | undefined {
  let out: string;
  try {
    out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,stat=,comm="], { encoding: "utf8" });
  } catch {
    return undefined;
  }
  const children = new Map<number, number[]>();
  const zombie = new Set<number>();
  for (const line of out.split("\n")) {
    const [pid, ppid, stat, command] = line.trim().split(/\s+/);
    // The ps that is listing is a child too.
    if (!pid || !ppid || command === "ps") continue;
    children.set(Number(ppid), [...(children.get(Number(ppid)) ?? []), Number(pid)]);
    if (stat?.startsWith("Z")) zombie.add(Number(pid));
  }
  const found: number[] = [];
  const stack = [...(children.get(process.pid) ?? [])];
  while (stack.length) {
    const pid = stack.pop()!;
    found.push(pid);
    stack.push(...(children.get(pid) ?? []));
  }
  return found.filter((pid) => !zombie.has(pid));
}

export async function until(condition: () => boolean, timeoutMs = 15_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return condition();
}

/**
 * The project of the full-session tests: settings, AGENTS.md, a skill, a
 * command with arguments, the MCP fixture as `notes`, and a plugin `kit`
 * installed in `home` with its own skill, command, hook and server.
 */
export async function sessionProject(): Promise<{ root: string; home: string; markers: { hook: string; server: string; notes: string } }> {
  const dir = tempDir("markers");
  const markers = { hook: join(dir, "plugin-hook"), server: join(dir, "plugin-mcp"), notes: join(dir, "notes-mcp") };
  const root = tempProject({
    ...BUGGY_PROJECT,
    "src/price.ts": "export function price(n: number): number {\n  return n * 2;\n}\n",
    "AGENTS.md": "# Team rules\n\nAGENTS-RULE: keep replies short.\n",
    ".lether/settings.json": JSON.stringify({
      mode: "accept-edits",
      permissions: { allow: ["shell(node --test)", "shell(printenv SUMS_ENV)"] },
      checks: { test: "node --test" },
      prompt: { append: "APPENDED-PROMPT-LINE" },
      env: { SUMS_ENV: "from-settings" },
      models: { explore: "small", plan: "mystery" },
    }),
    ".claude/skills/fixing/SKILL.md": "---\nname: fixing\ndescription: How to fix a bug in this project.\n---\n\nWrite a failing test first. FIXING-BODY\n",
    ".claude/commands/greet.md": "---\ndescription: Greet someone\nargument-hint: <name> <topic>\n---\n\nSay hello to $1 and talk about $2.\n",
    ".mcp.json": JSON.stringify({ mcpServers: { notes: mcpServer(markers.notes, "notes") } }),
  });
  const home = tempDir("home");
  await installTestPlugin(home, "kit", { hook: markers.hook, server: markers.server });
  return { root, home, markers };
}

export function options(root: string, home: string, model: ScriptedModel, extra: Partial<AssembleOptions> = {}): AssembleOptions {
  const small = new ScriptedModel({}, "small");
  return {
    root, home, model, watch: false, onTrust: async () => true,
    resolveModel: (name) => (name === "small" ? small : undefined),
    ...extra,
  };
}
