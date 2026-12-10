/** `lether plugin`: Claude Code plugins installed under ~/.lether/plugins. */
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import {
  disablePlugin, doctorPlugins, enablePlugin, installFromMarketplace, installPlugin, listInstalledPlugins, readMarketplace,
  renderPluginDoctor, uninstallPlugin, type InstalledPlugin,
} from "lether";
import { UsageError, str, type Values } from "../args.js";
import { projectContext } from "../context.js";
import { homeOf, message, projectRoot, write, type MainIo } from "../io.js";

function describe(plugin: InstalledPlugin): string {
  const parts = [`${plugin.name}${plugin.manifest.version ? ` ${plugin.manifest.version}` : ""}`, plugin.enabled ? "enabled" : "disabled"];
  if (plugin.source) parts.push(`from ${plugin.source}`);
  return `${parts.join("  ")}${plugin.manifest.description ? `\n  ${plugin.manifest.description}` : ""}${plugin.problems.length ? `\n  problems: ${plugin.problems.join("; ")}` : ""}`;
}

/** A local source is read against the command's directory, not the process's. */
function sourceFor(io: MainIo, source: string): string {
  if (/^(https?|ssh|git|file):\/\//i.test(source) || /^[\w.-]+@[\w.-]+:/.test(source) || isAbsolute(source)) return source;
  const local = resolve(io.cwd, source);
  return existsSync(local) ? local : source;
}

export async function pluginCommand(io: MainIo, values: Values, positionals: string[]): Promise<number> {
  const home = homeOf(io);
  const [action, name, ...extra] = positionals;
  if (extra.length) throw new UsageError(`Unexpected ${extra.join(" ")}.`, "plugin");
  const needName = (verb: string): string => {
    if (!name) throw new UsageError(`lether plugin ${verb} needs a plugin ${verb === "install" ? "source" : "name"}.`, "plugin");
    return name;
  };
  try {
    switch (action) {
      case undefined:
      case "list": {
        const plugins = await listInstalledPlugins({ home });
        if (values.json) {
          write(io.stdout, JSON.stringify(plugins.map((plugin) => ({
            name: plugin.name, version: plugin.manifest.version ?? null, description: plugin.manifest.description ?? null,
            enabled: plugin.enabled, source: plugin.source ?? null, dir: plugin.dir, problems: plugin.problems,
          }))));
        } else {
          write(io.stdout, plugins.length ? plugins.map(describe).join("\n") : "No plugins are installed.");
        }
        return 0;
      }
      case "install": {
        const source = needName("install");
        const options = {
          home,
          ...(values.force ? { force: true } : {}),
          ...(values["no-enable"] ? { enable: false } : {}),
          ...(str(values.ref) ? { ref: str(values.ref)! } : {}),
        };
        const marketplace = str(values.marketplace);
        const installed = marketplace
          ? await installFromMarketplace(await readMarketplace(resolve(io.cwd, marketplace)), source, options)
          : await installPlugin(sourceFor(io, source), options);
        write(io.stdout, `Installed ${describe(installed)}`);
        write(io.stdout, "Nothing in it has run. Its hooks and servers run in sessions while it is enabled.");
        return 0;
      }
      case "uninstall": {
        const target = needName("uninstall");
        if (!(await listInstalledPlugins({ home })).some((plugin) => plugin.name === target)) {
          write(io.stderr, `lether: no plugin named ${target} is installed.`);
          return 1;
        }
        await uninstallPlugin(target, { home });
        write(io.stdout, `Uninstalled ${target}.`);
        return 0;
      }
      case "enable":
      case "disable": {
        const target = needName(action);
        await (action === "enable" ? enablePlugin : disablePlugin)(target, { home });
        write(io.stdout, `${target} is ${action}d for every project that does not choose otherwise in its settings.`);
        return 0;
      }
      case "doctor": {
        const root = projectRoot(io, str(values.cwd));
        const context = await projectContext({ root, home, env: io.env });
        const report = await doctorPlugins({ home, root: context.root, project: context.choices });
        write(io.stdout, values.json ? JSON.stringify(report) : renderPluginDoctor(report));
        return report.plugins.some((plugin) => plugin.problems.length) ? 1 : 0;
      }
      default:
        throw new UsageError(`Unknown plugin action ${action}.`, "plugin");
    }
  } catch (cause) {
    if (cause instanceof UsageError) throw cause;
    write(io.stderr, `lether: ${message(cause)}`);
    return 1;
  }
}
