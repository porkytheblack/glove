/**
 * One entry point: everything a project's configuration contributes to a
 * Lether, with the repository's own code held back until it is trusted.
 */
import { join } from "node:path";
import type { LetherExtension } from "../extension.js";
import type { LetherOptions } from "../lether.js";
import type { Session } from "../session.js";
import { HOOK_LEVELS, listHookModules, registerHookModules, registerHooks, type HookLevel, type Registered } from "./hooks.js";
import { NestedInstructions, loadInstructions, type LoadedInstructions } from "./instructions.js";
import { loadSettings, type HookConfig, type LoadedSettings, type SettingsInput, type SettingsLevel } from "./settings.js";
import { TrustStore, type TrustExtras, type TrustStatus } from "./trust.js";

/** Hook configuration that did not come from a settings file: a plugin's `hooks/hooks.json`, say. */
export interface ExtraHooks {
  level: HookLevel;
  /** Names it in messages and in the trust list. */
  source: string;
  config: HookConfig;
  /** Where its commands run. Default: the project root. */
  cwd?: string;
  /** Variables its commands see on top of the settings' `env`, such as a plugin's CLAUDE_PLUGIN_ROOT. */
  env?: Record<string, string>;
  /**
   * True when the repository caused it to be here (a plugin the project's
   * settings enable). It then waits for trust like the project's own hooks,
   * and counts in the trust fingerprint.
   */
  fromProject?: boolean;
}

export interface ResolveProjectOptions {
  root: string;
  home: string;
  flags?: SettingsInput;
  /** Read for LETHER_MANAGED_SETTINGS when `managedPath` is not given. Default: process.env. */
  env?: Record<string, string | undefined>;
  managedPath?: string;
  extraHooks?: ReadonlyArray<ExtraHooks>;
  /** MCP servers named by the repository through another file (plugins). Counted in the trust fingerprint. */
  extraMcpServers?: Record<string, unknown>;
  /** Plugins the repository enables through another file. Counted in the trust fingerprint. */
  extraPlugins?: ReadonlyArray<string>;
  /** Default: the store under `home`. */
  trust?: TrustStore;
}

export type ProjectOptions = Pick<Partial<LetherOptions>, "rules" | "readRoots" | "mode" | "checks" | "gate" | "threads" | "instructions">;

export interface ResolvedProject {
  /** Spread into `createLether`. Rules and mode are here because `Session` builds its policy in its constructor. */
  options: ProjectOptions;
  /** Registers hooks in `setup`, delivers nested instruction files, adds the `rules` line. */
  extension: LetherExtension;
  settings: LoadedSettings;
  trust: TrustStatus;
  instructions: LoadedInstructions;
  /** Hooks and files that were not loaded, and why; filled in by the extension's setup. */
  problems: string[];
}

const SETTINGS_TO_HOOK_LEVEL: Record<SettingsLevel, HookLevel> = { managed: "managed", user: "user", flags: "user", project: "project", local: "project" };

export function resolveProject(options: ResolveProjectOptions): ResolvedProject {
  const { root, home } = options;
  const env = options.env ?? process.env;
  const managedPath = options.managedPath ?? env.LETHER_MANAGED_SETTINGS;
  const store = options.trust ?? new TrustStore({ home });
  const extras: TrustExtras = {
    hooks: (options.extraHooks ?? []).filter((entry) => entry.fromProject).map((entry) => ({ source: entry.source, config: entry.config })),
    ...(options.extraMcpServers ? { mcpServers: options.extraMcpServers } : {}),
    ...(options.extraPlugins ? { plugins: options.extraPlugins } : {}),
  };
  const trust = store.status(root, extras);
  const trusted = trust.state === "trusted";
  const settings = loadSettings({ root, home, ...(managedPath ? { managedPath } : {}), ...(options.flags ? { flags: options.flags } : {}), projectTrusted: trusted });
  const instructions = loadInstructions({ root, home });
  const s = settings.settings;

  const projectOptions: ProjectOptions = { rules: { allow: s.permissions.allow, ask: s.permissions.ask, deny: s.permissions.deny } };
  if (s.permissions.readRoots?.length) projectOptions.readRoots = [...s.permissions.readRoots];
  if (s.mode) projectOptions.mode = s.mode;
  if (Object.keys(s.checks).length) projectOptions.checks = { ...s.checks };
  if (Object.keys(s.gate).length) projectOptions.gate = { ...s.gate };
  if (Object.keys(s.threads).length) projectOptions.threads = { ...s.threads };
  const text = [instructions.text, ...s.prompt.append].filter((part) => part.trim()).join("\n\n");
  if (text) projectOptions.instructions = text;

  const problems: string[] = [...settings.errors, ...trust.errors];
  if (!trusted && trust.items.length) problems.push(`The project is ${trust.state}: its hooks, hook modules and allow rules were not loaded.`);
  let nested: NestedInstructions | undefined;
  const registered: Registered[] = [];

  const extension: LetherExtension = {
    name: "config",
    async setup(session: Session) {
      const cwd = session.workbench.root;
      const take = (result: Registered) => { registered.push(result); problems.push(...result.skipped); };
      // Registration order is run order: managed, user, project, plugin.
      for (const level of HOOK_LEVELS) {
        if (level === "project" && !trusted) continue;
        for (const source of s.hooks) {
          if (SETTINGS_TO_HOOK_LEVEL[source.level] !== level) continue;
          take(registerHooks(session.hooks, source.config, { cwd, source: source.file, env: s.env }));
        }
        if (level === "user") {
          take(await registerHookModules(session.hooks, listHookModules(home), { source: join(home, ".lether", "hooks") }));
        }
        if (level === "project") {
          // Pinned to what the user trusted: a file edited since is not imported.
          const pinned = new Map(trust.items.filter((item) => item.kind === "hook-module").map((item) => [item.name, item.hash]));
          take(await registerHookModules(session.hooks, listHookModules(cwd), { source: ".lether/hooks", expect: pinned }));
        }
        for (const entry of options.extraHooks ?? []) {
          if (entry.level !== level || (entry.fromProject && !trusted)) continue;
          take(registerHooks(session.hooks, entry.config, { cwd: entry.cwd ?? cwd, source: entry.source, env: { ...s.env, ...entry.env } }));
        }
      }
      nested = new NestedInstructions(session.workbench.root, home);
    },
    mount(builder, thread, session) {
      nested?.mount(builder, thread, session);
    },
    context(session, thread) {
      const files = [...instructions.files.map((file) => file.path), ...(nested?.inForce(session, thread) ?? [])];
      return files.length ? `rules     ${files.join(", ")}` : undefined;
    },
    dispose() {
      for (const result of registered.splice(0)) result.dispose();
    },
  };

  return { options: projectOptions, extension, settings, trust, instructions, problems };
}
