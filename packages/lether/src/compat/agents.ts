/**
 * Subagent files (`.claude/agents/*.md`) as Lether thread kinds.
 *
 * Frontmatter `name`, `description`, `tools` and `model` map onto
 * `AgentKind`; the body is the kind's prompt. Nothing in a file can widen
 * what a thread may do: tools only narrow, and a mode only applies when it
 * is narrower than the parent's.
 */
import { basename, join } from "node:path";
import type { AgentKind } from "../extension.js";
import { BUILT_IN_AGENTS } from "../lether.js";
import { canonicalTool } from "../permissions.js";
import {
  CONFIG_DIRS, SCOPE_RANK, asString, clip, firstParagraph, isDirectory, isFile, listDir, parseFrontmatter,
  readText, stringList, type IgnoredKey, type Origin,
} from "./files.js";
import type { InstalledPlugin } from "./plugins.js";
import { localBases, type DiscoverOptions } from "./skills.js";

export interface AgentFile {
  name: string;
  file: string;
  origin: Origin;
  kind: AgentKind;
  /** Tool names in the file Lether has no tool for. */
  unknownTools: string[];
  ignored: IgnoredKey[];
}

export interface AgentFileOptions extends DiscoverOptions {
  /**
   * Claude Code model names to the keys of Lether's `models` option.
   * Default: haiku → small, sonnet → default, opus → strong. A name not
   * mapped is kept as it is; `inherit` means the parent's model.
   */
  models?: Record<string, string>;
}

const DEFAULT_MODELS: Record<string, string> = { haiku: "small", sonnet: "default", opus: "strong" };

/** Claude Code tools whose Lether equivalent `canonicalTool` does not know. */
const EXTRA_TOOLS: Record<string, string> = { todowrite: "tasks", notebookedit: "edit", ls: "glob" };
const LETHER_TOOLS = new Set(["read", "write", "edit", "glob", "grep", "shell", "tasks", "verify", "message", "agent"]);

const MODES: Record<string, AgentKind["mode"]> = { plan: "plan", default: "default", acceptEdits: "accept-edits" };

const KNOWN = new Set(["name", "description", "tools", "model", "permissionMode", "color", "isolation"]);
const IGNORED_REASONS: Record<string, string> = {
  disallowedTools: "Not read: list the tools the agent may use in tools instead.",
  skills: "Every thread can read every skill; a per-agent skill list is not applied.",
  hooks: "Hooks declared in an agent file are not registered.",
  mcpServers: "MCP servers declared in an agent file are not started.",
  maxTurns: "The turn limit comes from the agent tool's maxTurns.",
  memory: "Lether has no per-agent memory.",
};

function mapTool(name: string): { tool?: string; unknown?: string } {
  const bare = name.replace(/\(.*\)$/s, "").trim();
  if (!bare) return {};
  const lower = bare.toLowerCase();
  const mapped = EXTRA_TOOLS[lower] ?? canonicalTool(bare);
  if (LETHER_TOOLS.has(mapped) || /^mcp__/.test(bare)) return { tool: mapped };
  return { tool: mapped, unknown: bare };
}

export function agentDirs(options: DiscoverOptions): Array<{ dir: string; origin: Origin }> {
  const roots: Array<{ dir: string; origin: Origin }> = [];
  for (const [scope, base] of localBases(options)) {
    for (const dir of [...CONFIG_DIRS].reverse()) {
      if (dir === ".agents") continue;
      roots.push({ dir: join(base, dir, "agents"), origin: { scope, dir: join(base, dir, "agents") } });
    }
  }
  for (const plugin of (options.scopes ?? ["plugin"]).includes("plugin") ? options.plugins ?? [] : []) {
    for (const dir of pluginAgentPaths(plugin)) roots.push({ dir, origin: { scope: "plugin", plugin: plugin.name, pluginDir: plugin.dir, dir } });
  }
  return roots;
}

export function pluginAgentPaths(plugin: InstalledPlugin): string[] {
  return [...new Set([join(plugin.dir, "agents"), ...(plugin.manifest.agents ?? []).map((path) => join(plugin.dir, path))])];
}

/** Read one subagent file. */
export async function readAgentFile(file: string, origin: Origin, options: Pick<AgentFileOptions, "models"> = {}, warnings: string[] = []): Promise<AgentFile | undefined> {
  const text = await readText(file);
  if (text === undefined) return undefined;
  const { data, body, error } = parseFrontmatter(text);
  if (error) warnings.push(`${file}: the frontmatter could not be read (${error}).`);
  let local = asString(data.name) ?? basename(file, ".md");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(local)) {
    warnings.push(`${file}: "${local}" cannot be an agent name; using the file name.`);
    local = basename(file, ".md");
  }
  const name = origin.plugin ? `${origin.plugin}:${local}` : local;
  const prompt = body.trim();
  const description = asString(data.description) ?? firstParagraph(prompt);
  if (!description) { warnings.push(`${file}: no description, so a parent could not tell when to use it; skipped.`); return undefined; }
  const kind: AgentKind = { description: clip(description, 400), prompt };
  const unknownTools: string[] = [];
  const listed = stringList(data.tools);
  if (listed) {
    const tools = new Set<string>();
    for (const entry of listed) {
      const { tool, unknown } = mapTool(entry);
      if (unknown) unknownTools.push(unknown);
      else if (tool) tools.add(tool);
    }
    // A child that cannot reach its parent cannot ask a question or report a blocker.
    tools.add("message");
    kind.tools = [...tools];
  }
  const ignored: IgnoredKey[] = [];
  const model = asString(data.model);
  if (model && model !== "inherit") kind.model = { ...DEFAULT_MODELS, ...options.models }[model] ?? model;
  const permission = asString(data.permissionMode);
  if (permission) {
    const mode = MODES[permission];
    if (mode) kind.mode = mode;
    else ignored.push({ key: "permissionMode", reason: `${permission} cannot be granted by a file; the thread runs in its parent's mode or narrower.` });
  }
  const isolation = data.isolation;
  if (isolation === "shared" || isolation === "worktree") kind.isolation = isolation;
  else if (isolation !== undefined) ignored.push({ key: "isolation", reason: `${JSON.stringify(isolation)} is not shared or worktree; threads of this kind work in the parent's checkout unless the caller asks for a worktree.` });
  for (const key of Object.keys(data)) {
    if (KNOWN.has(key)) continue;
    ignored.push({ key, reason: IGNORED_REASONS[key] ?? "Unknown frontmatter key." });
  }
  if (unknownTools.length) ignored.push({ key: "tools", reason: `No Lether tool for ${unknownTools.join(", ")}; left out.` });
  return { name, file, origin, kind, unknownTools, ignored };
}

export interface AgentFileSet {
  files: AgentFile[];
  /** By name, ready for `LetherExtension.agents` or `LetherOptions.agents`. */
  agents: Record<string, AgentKind>;
  warnings: string[];
}

/**
 * Every subagent file, nearest scope winning on a clash. A file cannot
 * replace one of Lether's built-in kinds (`self`, `explore`, `verifier`),
 * which the host relies on.
 */
export async function loadAgentFiles(options: AgentFileOptions): Promise<AgentFileSet> {
  const warnings: string[] = [];
  const found: AgentFile[] = [];
  for (const root of agentDirs(options)) {
    const files = (await isFile(root.dir)) ? [root.dir] : (await isDirectory(root.dir)) ? (await listDir(root.dir)).filter((child) => child.endsWith(".md")).map((child) => join(root.dir, child)) : [];
    for (const file of files) {
      const entry = await readAgentFile(file, root.origin, options, warnings);
      if (entry) found.push(entry);
    }
  }
  found.sort((a, b) => SCOPE_RANK[a.origin.scope] - SCOPE_RANK[b.origin.scope]);
  const kept: AgentFile[] = [];
  const agents: Record<string, AgentKind> = {};
  for (const entry of found) {
    if (entry.name in BUILT_IN_AGENTS) { warnings.push(`${entry.file}: ${entry.name} is a built-in agent kind and cannot be replaced; skipped.`); continue; }
    const before = kept.find((other) => other.name === entry.name);
    if (before) { warnings.push(`Agent ${entry.name} in ${entry.file} is shadowed by ${before.file}.`); continue; }
    kept.push(entry);
    agents[entry.name] = entry.kind;
  }
  return { files: kept, agents, warnings };
}
