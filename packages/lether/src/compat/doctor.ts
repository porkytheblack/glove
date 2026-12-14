/**
 * `lether plugin doctor`: per installed plugin, what it contributes and
 * what Lether ignored in it, and why.
 */
import { join } from "node:path";
import { pluginContributions } from "./contributions.js";
import { isDirectory, isFile } from "./files.js";
import { listInstalledPlugins, projectPluginChoices, UNSUPPORTED_DIRS } from "./plugins.js";

export interface IgnoredPart {
  /** What was ignored: a manifest key, a directory, or `skill x: key`. */
  what: string;
  reason: string;
}

export interface PluginDoctorEntry {
  name: string;
  version?: string;
  description?: string;
  dir: string;
  source?: string;
  /** In effect for this project: the user's choice changed by the project's. */
  enabled: boolean;
  contributes: {
    skills: string[];
    commands: string[];
    agents: string[];
    /** `Event` or `Event(matcher)`. */
    hooks: string[];
    mcpServers: string[];
  };
  ignored: IgnoredPart[];
  problems: string[];
}

export interface PluginDoctorReport {
  plugins: PluginDoctorEntry[];
}

export async function doctorPlugins(options: { home: string; root: string; project?: Record<string, boolean> | ReadonlyArray<string> }): Promise<PluginDoctorReport> {
  const choices = projectPluginChoices(options.project);
  const report: PluginDoctorReport = { plugins: [] };
  for (const plugin of await listInstalledPlugins(options)) {
    const found = await pluginContributions({ home: options.home, root: options.root, plugins: [plugin] });
    const ignored: IgnoredPart[] = plugin.ignored.map((item) => ({ what: `plugin.json ${item.key}`, reason: item.reason }));
    for (const [dir, reason] of Object.entries(UNSUPPORTED_DIRS)) if (await isDirectory(join(plugin.dir, dir))) ignored.push({ what: `${dir}/`, reason });
    if (await isFile(join(plugin.dir, "settings.json"))) ignored.push({ what: "settings.json", reason: "A plugin's own settings (status line, permissions, …) are not applied." });
    for (const skill of found.skills) for (const item of skill.ignored) ignored.push({ what: `skill ${skill.name}: ${item.key}`, reason: item.reason });
    for (const command of found.commands) for (const item of command.ignored) ignored.push({ what: `command /${command.name}: ${item.key}`, reason: item.reason });
    for (const agent of found.agentFiles) for (const item of agent.ignored) ignored.push({ what: `agent ${agent.name}: ${item.key}`, reason: item.reason });
    const hooks = found.hooks.flatMap((entry) => Object.entries(entry.hooks).flatMap(([event, groups]) => groups.map((group) => (group.matcher ? `${event}(${group.matcher})` : event))));
    const entry: PluginDoctorEntry = {
      name: plugin.name,
      dir: plugin.dir,
      enabled: choices[plugin.name] ?? plugin.enabled,
      contributes: {
        skills: found.skills.map((skill) => skill.name),
        commands: found.commands.filter((command) => command.kind === "command").map((command) => `/${command.name}`),
        agents: Object.keys(found.agents),
        hooks,
        mcpServers: Object.keys(found.mcpServers),
      },
      ignored,
      problems: [...plugin.problems, ...found.warnings],
    };
    if (plugin.manifest.version) entry.version = plugin.manifest.version;
    if (plugin.manifest.description) entry.description = plugin.manifest.description;
    if (plugin.source) entry.source = plugin.source;
    report.plugins.push(entry);
  }
  return report;
}

/** The report as text for a terminal. */
export function renderPluginDoctor(report: PluginDoctorReport): string {
  if (!report.plugins.length) return "No plugins are installed.";
  const blocks: string[] = [];
  for (const plugin of report.plugins) {
    const lines = [`${plugin.name}${plugin.version ? ` ${plugin.version}` : ""} (${plugin.enabled ? "enabled" : "disabled"})`];
    if (plugin.description) lines.push(`  ${plugin.description}`);
    lines.push(`  from: ${plugin.source ?? plugin.dir}`);
    const parts: Array<[string, string[]]> = [
      ["skills", plugin.contributes.skills], ["commands", plugin.contributes.commands], ["agents", plugin.contributes.agents],
      ["hooks", plugin.contributes.hooks], ["MCP servers", plugin.contributes.mcpServers],
    ];
    const some = parts.filter(([, items]) => items.length);
    if (!some.length) lines.push("  contributes nothing Lether reads");
    for (const [label, items] of some) lines.push(`  ${label}: ${items.join(", ")}`);
    if (plugin.ignored.length) {
      lines.push("  ignored:");
      for (const item of plugin.ignored) lines.push(`    ${item.what}: ${item.reason}`);
    }
    if (plugin.problems.length) {
      lines.push("  problems:");
      for (const problem of plugin.problems) lines.push(`    ${problem}`);
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}
