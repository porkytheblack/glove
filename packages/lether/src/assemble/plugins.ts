/**
 * Plugins as the rest of Lether sees them: which ones the repository turned
 * on, their hooks for the config layer, and their MCP servers under names a
 * tool name and a permission rule can carry.
 */
import { createHash } from "node:crypto";
import type { PluginContributions } from "../compat/contributions.js";
import type { InstalledPlugin } from "../compat/plugins.js";
import type { ExtraHooks } from "../config/project.js";
import type { HookConfig, LoadedSettings, SettingsLevel } from "../config/settings.js";
import type { PluginServers } from "../mcp/config.js";

const FROM_REPOSITORY: ReadonlySet<SettingsLevel> = new Set(["project", "local"]);
const MAX_SERVER_NAME = 40;

/**
 * The name a plugin's server is known by: `plugin_<plugin>_<server>`, as
 * Claude Code names it, so `mcp__plugin_<plugin>_<server>` rules carry over.
 * `plugin:server` cannot be used: a tool name cannot hold `:`, and the
 * bridged tool is `<server name>__<tool>`. The name is cut to the catalogue's
 * 40 characters with a hash suffix that keeps two long names apart.
 */
export function pluginServerName(plugin: string, server: string): string {
  const clean = (text: string) => text.replace(/[^A-Za-z0-9-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "");
  const name = `plugin_${clean(plugin)}_${clean(server)}`.replace(/_+$/, "");
  if (name.length <= MAX_SERVER_NAME) return name;
  const hash = createHash("sha256").update(`${plugin}\u0000${server}`).digest("hex").slice(0, 8);
  return `${name.slice(0, MAX_SERVER_NAME - 9).replace(/[_-]+$/, "")}_${hash}`;
}

/** The project's plugin choices in effect, and the settings level each final choice came from. */
export function pluginChoices(loaded: LoadedSettings): { choices: Record<string, boolean>; levels: Record<string, SettingsLevel> } {
  const choices: Record<string, boolean> = {};
  const levels: Record<string, SettingsLevel> = {};
  for (const origin of loaded.origins) {
    if (!origin.key.startsWith("enabledPlugins.") || typeof origin.value !== "boolean") continue;
    // Claude Code writes `name@marketplace`; installed plugins are known by name.
    const name = origin.key.slice("enabledPlugins.".length).split("@")[0]!.trim();
    if (!name) continue;
    choices[name] = origin.value;
    levels[name] = origin.level;
  }
  return { choices, levels };
}

/**
 * Plugins that are on only because the repository's settings turned them on.
 * Their hooks and servers wait for trust like the repository's own.
 */
export function repositoryPlugins(plugins: ReadonlyArray<InstalledPlugin>, levels: Record<string, SettingsLevel>): Set<string> {
  const out = new Set<string>();
  for (const plugin of plugins) {
    const level = levels[plugin.name];
    if (level && FROM_REPOSITORY.has(level) && !plugin.enabled) out.add(plugin.name);
  }
  return out;
}

/** Plugin hooks for `resolveProject`, each with the plugin's own environment. */
export function pluginHooks(contributions: PluginContributions, fromRepository: ReadonlySet<string>): ExtraHooks[] {
  return contributions.hooks.map((entry) => ({
    level: "plugin" as const,
    source: `plugin ${entry.plugin}`,
    config: entry.hooks as HookConfig,
    cwd: entry.root,
    env: entry.env,
    ...(fromRepository.has(entry.plugin) ? { fromProject: true } : {}),
  }));
}

/** Plugin servers renamed for the catalogue, one group per plugin, and the same servers flat for the trust list. */
export function pluginServers(contributions: PluginContributions): { groups: PluginServers[]; flat: Record<string, unknown>; names: Record<string, string> } {
  const groups = new Map<string, Record<string, unknown>>();
  const flat: Record<string, unknown> = {};
  /** `plugin:server` to the catalogue name. */
  const names: Record<string, string> = {};
  for (const [key, server] of Object.entries(contributions.mcpServers)) {
    const { plugin, server: local, ...definition } = server;
    const name = pluginServerName(plugin, local);
    names[key] = name;
    flat[name] = definition;
    const group = groups.get(plugin) ?? {};
    group[name] = definition;
    groups.set(plugin, group);
  }
  return { groups: [...groups].map(([plugin, servers]) => ({ plugin, servers, source: "plugin" as const })), flat, names };
}

/** Servers from settings files, split by where they were declared so project ones still need approval. */
export function settingsServers(loaded: LoadedSettings): PluginServers[] {
  const byFile = new Map<string, PluginServers>();
  for (const origin of loaded.origins) {
    if (!origin.key.startsWith("mcpServers.")) continue;
    const name = origin.key.slice("mcpServers.".length);
    const source = FROM_REPOSITORY.has(origin.level) ? "project" : "user";
    const key = `${source}\u0000${origin.file}`;
    const entry = byFile.get(key) ?? { plugin: origin.file, servers: {}, source };
    entry.servers[name] = origin.value;
    byFile.set(key, entry);
  }
  return [...byFile.values()];
}
