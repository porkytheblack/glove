/**
 * What the subcommands that do not open a session need to know about a
 * project: its settings, the plugins in effect, the configuration those
 * plugins bring, and the trust inventory that results.
 *
 * `assemble` works this out internally before it builds a Lether, but does
 * not export it. This mirrors its first steps (settings read untrusted for
 * `enabledPlugins`, plugin choices per level, contributions, the trust
 * extras and the MCP server groups) so that `lether trust` and `lether mcp`
 * see the same fingerprint and the same servers a session would.
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import {
  TrustStore, enabledPlugins, loadSettings, pluginContributions, pluginServerName,
  type InstalledPlugin, type LoadedSettings, type PluginContributions, type SettingsInput, type SettingsLevel, type TrustExtras, type TrustStatus,
} from "lether";

/** `mcp.PluginServers`, which the package root does not re-export by name. */
export interface ServerGroup {
  plugin: string;
  servers: Record<string, unknown>;
  source?: "project" | "user" | "plugin";
}

export interface ProjectContext {
  root: string;
  home: string;
  settings: LoadedSettings;
  /** Plugin name to enabled, as the settings levels chose (Claude Code's `enabledPlugins`). */
  choices: Record<string, boolean>;
  plugins: InstalledPlugin[];
  contributions: PluginContributions;
  extras: TrustExtras;
  /** MCP server groups from settings files and plugins, for the catalogue. */
  serverGroups: ServerGroup[];
  trust(): TrustStatus;
}

const FROM_REPOSITORY: ReadonlySet<SettingsLevel> = new Set(["project", "local"]);

export function realRoot(root: string): string {
  try { return realpathSync(resolve(root)); } catch { return resolve(root); }
}

export async function projectContext(options: { root: string; home: string; env: Record<string, string | undefined>; flags?: SettingsInput }): Promise<ProjectContext> {
  const root = realRoot(options.root);
  const { home } = options;
  const managedPath = options.env.LETHER_MANAGED_SETTINGS;
  const settings = loadSettings({ root, home, ...(managedPath ? { managedPath } : {}), ...(options.flags ? { flags: options.flags } : {}) });

  const choices: Record<string, boolean> = {};
  const levels: Record<string, SettingsLevel> = {};
  for (const origin of settings.origins) {
    if (!origin.key.startsWith("enabledPlugins.") || typeof origin.value !== "boolean") continue;
    const name = origin.key.slice("enabledPlugins.".length).split("@")[0]!.trim();
    if (!name) continue;
    choices[name] = origin.value;
    levels[name] = origin.level;
  }
  const plugins = await enabledPlugins({ home, project: choices });
  // On only because the repository's settings turned it on: its hooks and servers wait for trust.
  const fromRepository = new Set(plugins.filter((plugin) => {
    const level = levels[plugin.name];
    return level !== undefined && FROM_REPOSITORY.has(level) && !plugin.enabled;
  }).map((plugin) => plugin.name));
  const contributions = await pluginContributions({ home, root, plugins });

  const flat: Record<string, unknown> = {};
  const groups = new Map<string, Record<string, unknown>>();
  for (const server of Object.values(contributions.mcpServers)) {
    const { plugin, server: local, ...definition } = server;
    const name = pluginServerName(plugin, local);
    flat[name] = definition;
    const group = groups.get(plugin) ?? {};
    group[name] = definition;
    groups.set(plugin, group);
  }
  const serverGroups: ServerGroup[] = [];
  const byFile = new Map<string, ServerGroup>();
  for (const origin of settings.origins) {
    if (!origin.key.startsWith("mcpServers.")) continue;
    const source = FROM_REPOSITORY.has(origin.level) ? "project" : "user";
    const key = `${source}\u0000${origin.file}`;
    const entry = byFile.get(key) ?? { plugin: origin.file, servers: {}, source };
    entry.servers[origin.key.slice("mcpServers.".length)] = origin.value;
    byFile.set(key, entry);
  }
  serverGroups.push(...byFile.values());
  for (const [plugin, servers] of groups) serverGroups.push({ plugin, servers, source: "plugin" });

  const extras: TrustExtras = {
    hooks: contributions.hooks.filter((entry) => fromRepository.has(entry.plugin)).map((entry) => ({ source: `plugin ${entry.plugin}`, config: entry.hooks })),
    mcpServers: flat,
    plugins: plugins.map((plugin) => plugin.name),
  };
  const store = new TrustStore({ home });
  return { root, home, settings, choices, plugins, contributions, extras, serverGroups, trust: () => store.status(root, extras) };
}
