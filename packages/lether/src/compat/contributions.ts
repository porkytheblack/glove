/**
 * What enabled plugins contribute, as plain data: skill roots, commands,
 * agent kinds, hook configuration in Claude Code's shape and MCP server
 * maps, each namespaced `plugin:name`. Registering the hooks and starting
 * the servers is for the parts of Lether that own them.
 */
import { join } from "node:path";
import type { AgentKind } from "../extension.js";
import { loadAgentFiles, type AgentFile } from "./agents.js";
import { discoverCommands, type CommandEntry } from "./commands.js";
import { confined, isFile, readJson } from "./files.js";
import {
  enabledPlugins, type ClaudeHookGroup, type ClaudeHooksConfig, type InstalledPlugin, type McpServerConfig,
} from "./plugins.js";
import { discoverSkills, pluginSkillDirs, type SkillEntry } from "./skills.js";

export interface PluginHooks {
  plugin: string;
  /** The plugin's directory; also `CLAUDE_PLUGIN_ROOT` for its commands. */
  root: string;
  /** Environment the hook commands expect. */
  env: Record<string, string>;
  /** With `${CLAUDE_PLUGIN_ROOT}` already replaced. */
  hooks: ClaudeHooksConfig;
}

export interface PluginMcpServer extends McpServerConfig {
  /** The plugin it came from and its name there; the map key is `plugin:server`. */
  plugin: string;
  server: string;
}

export interface PluginContributions {
  plugins: InstalledPlugin[];
  skillRoots: Array<{ plugin: string; dir: string }>;
  skills: SkillEntry[];
  commands: CommandEntry[];
  agentFiles: AgentFile[];
  agents: Record<string, AgentKind>;
  hooks: PluginHooks[];
  /** Keyed `plugin:server`. */
  mcpServers: Record<string, PluginMcpServer>;
  warnings: string[];
}

function substitute<T>(value: T, root: string): T {
  if (typeof value === "string") return value.replaceAll("${CLAUDE_PLUGIN_ROOT}", root) as T;
  if (Array.isArray(value)) return value.map((item) => substitute(item, root)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, substitute(item, root)])) as T;
  return value;
}

/** Check a hooks object has Claude Code's shape; keep what does and report what does not. */
export function normaliseHooks(value: unknown, where: string, warnings: string[]): ClaudeHooksConfig {
  const out: ClaudeHooksConfig = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) { warnings.push(`${where}: hooks should be an object of events.`); return out; }
  for (const [event, groups] of Object.entries(value as Record<string, unknown>)) {
    if (!Array.isArray(groups)) { warnings.push(`${where}: ${event} should be a list of matcher groups.`); continue; }
    const kept: ClaudeHookGroup[] = [];
    for (const group of groups) {
      const g = group as { matcher?: unknown; hooks?: unknown };
      if (!g || typeof g !== "object" || !Array.isArray(g.hooks)) { warnings.push(`${where}: a ${event} entry has no hooks list.`); continue; }
      const handlers = g.hooks.filter((handler): handler is ClaudeHookGroup["hooks"][number] => !!handler && typeof handler === "object" && typeof (handler as { type?: unknown }).type === "string");
      if (handlers.length !== g.hooks.length) warnings.push(`${where}: a ${event} handler has no type; left out.`);
      if (!handlers.length) continue;
      kept.push({ ...(typeof g.matcher === "string" ? { matcher: g.matcher } : {}), hooks: handlers });
    }
    if (kept.length) out[event] = kept;
  }
  return out;
}

async function pluginHooks(plugin: InstalledPlugin, warnings: string[]): Promise<ClaudeHooksConfig | undefined> {
  const configs: ClaudeHooksConfig[] = [];
  const files = new Set<string>();
  if (await isFile(join(plugin.dir, "hooks", "hooks.json"))) files.add("hooks/hooks.json");
  const declared = plugin.manifest.hooks;
  if (Array.isArray(declared)) for (const path of declared) files.add(path.replace(/^\.\//, ""));
  else if (declared) configs.push(normaliseHooks(declared.hooks, `${plugin.name} plugin.json`, warnings));
  for (const rel of files) {
    const path = await confined(plugin.dir, rel);
    if (!path) { warnings.push(`${plugin.name}: ${rel} is missing or outside the plugin.`); continue; }
    const read = await readJson(path);
    if (read.error) { warnings.push(`${plugin.name}: ${rel} is not valid JSON: ${read.error}`); continue; }
    const value = read.value as { hooks?: unknown } | undefined;
    configs.push(normaliseHooks(value && typeof value === "object" && "hooks" in value ? value.hooks : value, `${plugin.name} ${rel}`, warnings));
  }
  const merged: ClaudeHooksConfig = {};
  for (const config of configs) for (const [event, groups] of Object.entries(config)) (merged[event] ??= []).push(...groups);
  return Object.keys(merged).length ? substitute(merged, plugin.dir) : undefined;
}

function serverMap(value: unknown): Record<string, McpServerConfig> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const object = value as Record<string, unknown>;
  const map = "mcpServers" in object ? object.mcpServers : object;
  if (!map || typeof map !== "object" || Array.isArray(map)) return undefined;
  return map as Record<string, McpServerConfig>;
}

async function pluginMcp(plugin: InstalledPlugin, warnings: string[]): Promise<Record<string, McpServerConfig>> {
  const maps: Array<Record<string, McpServerConfig>> = [];
  const files = new Set<string>();
  if (await isFile(join(plugin.dir, ".mcp.json"))) files.add(".mcp.json");
  const declared = plugin.manifest.mcpServers;
  if (Array.isArray(declared)) for (const path of declared) files.add(path.replace(/^\.\//, ""));
  else if (declared) maps.push(declared);
  for (const rel of files) {
    const path = await confined(plugin.dir, rel);
    if (!path) { warnings.push(`${plugin.name}: ${rel} is missing or outside the plugin.`); continue; }
    const read = await readJson(path);
    const map = serverMap(read.value);
    if (read.error || !map) { warnings.push(`${plugin.name}: ${rel} is not an MCP server map${read.error ? `: ${read.error}` : ""}.`); continue; }
    maps.push(map);
  }
  const out: Record<string, McpServerConfig> = {};
  for (const map of maps) {
    for (const [name, config] of Object.entries(map)) {
      if (!config || typeof config !== "object" || (typeof config.command !== "string" && typeof config.url !== "string")) {
        warnings.push(`${plugin.name}: MCP server ${name} has neither a command nor a url; left out.`);
        continue;
      }
      out[name] = substitute(config, plugin.dir);
    }
  }
  return out;
}

export interface ContributionOptions {
  home: string;
  /** The project root. */
  root: string;
  /** The project's plugin choices from its settings: names, or `{ name: enabled }`. */
  project?: Record<string, boolean> | ReadonlyArray<string>;
  /** Already resolved, to skip reading the state file. */
  plugins?: ReadonlyArray<InstalledPlugin>;
  models?: Record<string, string>;
}

/** Everything the enabled plugins contribute. Reads files; runs nothing. */
export async function pluginContributions(options: ContributionOptions): Promise<PluginContributions> {
  const plugins = options.plugins ? [...options.plugins] : await enabledPlugins(options);
  const warnings: string[] = [];
  const onlyPlugins = { root: options.root, home: options.home, plugins, scopes: ["plugin"] as const };
  const skillSet = await discoverSkills(onlyPlugins);
  const commandSet = await discoverCommands({ ...onlyPlugins, skills: skillSet.skills });
  const agentSet = await loadAgentFiles({ ...onlyPlugins, ...(options.models ? { models: options.models } : {}) });
  warnings.push(...skillSet.warnings, ...commandSet.warnings, ...agentSet.warnings);
  const hooks: PluginHooks[] = [];
  const mcpServers: Record<string, PluginMcpServer> = {};
  for (const plugin of plugins) {
    const config = await pluginHooks(plugin, warnings);
    if (config) hooks.push({ plugin: plugin.name, root: plugin.dir, env: { CLAUDE_PLUGIN_ROOT: plugin.dir }, hooks: config });
    for (const [server, config] of Object.entries(await pluginMcp(plugin, warnings))) {
      mcpServers[`${plugin.name}:${server}`] = { ...config, plugin: plugin.name, server };
    }
  }
  return {
    plugins,
    skillRoots: plugins.flatMap((plugin) => pluginSkillDirs(plugin).map((dir) => ({ plugin: plugin.name, dir }))),
    skills: skillSet.skills,
    commands: commandSet.commands,
    agentFiles: agentSet.files,
    agents: agentSet.agents,
    hooks,
    mcpServers,
    warnings,
  };
}
