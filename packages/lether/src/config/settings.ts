/**
 * Settings: the files that configure Lether, merged in a fixed order.
 *
 * Later levels win for single values; lists such as permission rules
 * concatenate, so a deny written anywhere still holds (the policy checks deny
 * before allow). At each level Claude Code's matching file is read first for
 * the keys Lether understands, then Lether's own file, which wins at that level.
 */
import { isAbsolute, join } from "node:path";
import type { GateStrictness } from "../gate.js";
import type { Mode } from "../permissions.js";
import type { ThreadLimits } from "../threads.js";
import { isObject, readJsonObject } from "./json.js";

export type SettingsLevel = "managed" | "user" | "project" | "local" | "flags";
// No role for classifying: nothing in Lether asks a model to classify, so such a setting would do nothing.
export type ModelRole = "lead" | "explore" | "plan" | "verifier" | "compact";
export const MODEL_ROLES: ReadonlyArray<ModelRole> = ["lead", "explore", "plan", "verifier", "compact"];

/** One handler in Claude Code's hook configuration shape. Types other than `command` are kept so they can be reported. */
export interface HookHandlerConfig {
  type: string;
  command?: string;
  /** Seconds, as in Claude Code. */
  timeout?: number;
  [key: string]: unknown;
}

export interface HookMatcherGroup {
  matcher?: string;
  hooks: HookHandlerConfig[];
}

/** `{ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "…" }] }] }` */
export type HookConfig = Record<string, HookMatcherGroup[]>;

/** Hook configuration as one settings file declared it. Kept per file: order and trust depend on where it came from. */
export interface HookSource {
  level: SettingsLevel;
  file: string;
  config: HookConfig;
}

/** The shape of a Lether settings file (and of `flags`). */
export interface SettingsInput {
  /**
   * `readRoots`: directories outside the project, absolute, that reads may look in without
   * asking (see `SessionOptions.readRoots`). From the project's own files they wait for trust.
   */
  permissions?: { allow?: string[]; ask?: string[]; deny?: string[]; defaultMode?: string; readRoots?: string[] };
  mode?: string;
  checks?: Record<string, string>;
  models?: Partial<Record<ModelRole, string>>;
  /** The output-token cap a surface builds its model adapters with, and gives Lether as `outputLimit`. */
  maxOutputTokens?: number;
  /** The lead model takes images: a surface passes it to Lether as `vision`. */
  vision?: boolean;
  prompt?: { append?: string | string[] };
  gate?: { strictness?: GateStrictness; maxRounds?: number };
  threads?: Partial<ThreadLimits>;
  hooks?: HookConfig;
  mcpServers?: Record<string, unknown>;
  env?: Record<string, string>;
  enabledPlugins?: Record<string, boolean> | string[];
}

export interface LetherSettings {
  permissions: { allow: string[]; ask: string[]; deny: string[]; readRoots?: string[] };
  mode?: Mode;
  checks: Record<string, string>;
  models: Partial<Record<ModelRole, string>>;
  /** Read by surfaces that build their own adapters; Lether itself does not apply it. */
  maxOutputTokens?: number;
  /** Read by surfaces, which pass it to Lether as `vision`. */
  vision?: boolean;
  prompt: { append: string[] };
  gate: { strictness?: GateStrictness; maxRounds?: number };
  threads: Partial<ThreadLimits>;
  hooks: HookSource[];
  mcpServers: Record<string, unknown>;
  env: Record<string, string>;
  /** Plugin names some level enabled and no later level disabled. */
  enabledPlugins: string[];
}

export interface SettingsFileStatus {
  path: string;
  level: SettingsLevel;
  format: "lether" | "claude";
  status: "loaded" | "missing" | "error";
  error?: string;
}

/** Where one effective value came from. A list has one entry per item; a map one per key. */
export interface SettingOrigin {
  key: string;
  value: unknown;
  level: SettingsLevel;
  file: string;
}

export interface LoadedSettings {
  settings: LetherSettings;
  origins: SettingOrigin[];
  files: SettingsFileStatus[];
  /** Files that could not be read or parsed, and values of the wrong type. Each names the file. */
  errors: string[];
  /** Values that were read but not applied, and why (unknown keys, modes with no safe equivalent). */
  notes: string[];
  /** Values from the project that widen what the agent may do, held back because the project is not trusted. */
  withheld: SettingOrigin[];
}

export interface LoadSettingsOptions {
  root: string;
  home: string;
  /** A managed policy file. Nothing is read for that level without it. */
  managedPath?: string;
  /** Command-line values, in the shape of a Lether settings file. */
  flags?: SettingsInput;
  /**
   * Whether the project's own files may widen permissions. False (the
   * default) withholds their allow rules, a mode wider than the levels below
   * would give, and `env`; their deny and ask rules always apply.
   */
  projectTrusted?: boolean;
}

const LETHER_MODES: ReadonlySet<string> = new Set(["plan", "default", "accept-edits", "auto"]);
const MODE_RANK: Record<Mode, number> = { plan: 0, default: 1, "accept-edits": 2, auto: 3 };
const LETHER_KEYS = new Set(["$schema", "permissions", "mode", "checks", "models", "maxOutputTokens", "vision", "prompt", "gate", "threads", "hooks", "mcpServers", "env", "enabledPlugins"]);
const THREAD_KEYS: ReadonlyArray<keyof ThreadLimits> = ["maxDepth", "maxLive", "maxExchange", "maxBodyChars", "maxTotal", "maxWorktrees", "maxMessages"];

/**
 * Claude Code's `permissions.defaultMode` in Lether's terms.
 *
 * `bypassPermissions` maps to nothing. Claude Code's bypass skips every
 * prompt; Lether's nearest mode, `auto`, still runs every command without
 * asking. A file written for another tool (often committed by someone else)
 * must not remove every prompt in Lether, so only Lether's own settings or a
 * flag can choose `auto`. `dontAsk` refuses whatever no rule allows, which is
 * never wider than `default`; Lether already refuses unapproved asks when
 * nobody is present to answer.
 */
export function mapClaudeMode(name: string): { mode?: Mode; note?: string } {
  switch (name) {
    case "default": return { mode: "default" };
    case "acceptEdits": return { mode: "accept-edits" };
    case "plan": return { mode: "plan" };
    case "dontAsk": return { mode: "default", note: "dontAsk is read as default: Lether refuses unapproved calls whenever nobody can answer a prompt." };
    case "bypassPermissions": return { note: "bypassPermissions is ignored: only Lether's own settings or a flag can choose auto mode." };
    default: return { note: `${JSON.stringify(name)} is not a mode Lether knows; ignored.` };
  }
}

interface Layer {
  level: SettingsLevel;
  file: string;
  permissions: { allow: string[]; ask: string[]; deny: string[] };
  readRoots: string[];
  mode?: Mode;
  checks: Record<string, string>;
  models: Partial<Record<ModelRole, string>>;
  maxOutputTokens?: number;
  vision?: boolean;
  append: string[];
  gate: { strictness?: GateStrictness; maxRounds?: number };
  threads: Partial<ThreadLimits>;
  hooks?: HookConfig;
  mcpServers: Record<string, unknown>;
  env: Record<string, string>;
  plugins: Record<string, boolean>;
}

function stringList(value: unknown, where: string, errors: string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) { errors.push(`${where} must be a list of strings`); return []; }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim()) out.push(item.trim());
    else errors.push(`${where} has an entry that is not a rule string: ${JSON.stringify(item)}`);
  }
  return out;
}

function stringMap(value: unknown, where: string, errors: string[]): Record<string, string> {
  if (value === undefined) return {};
  if (!isObject(value)) { errors.push(`${where} must be an object of strings`); return {}; }
  const out: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") out[key] = item;
    else errors.push(`${where}.${key} must be a string`);
  }
  return out;
}

/** Light validation of the hook shape. Deeper problems are reported when the hooks are registered. */
export function validateHookConfig(value: unknown, where: string, errors: string[]): HookConfig | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) { errors.push(`${where} must be an object of event names`); return undefined; }
  const out: HookConfig = {};
  for (const [event, groups] of Object.entries(value)) {
    if (!Array.isArray(groups)) { errors.push(`${where}.${event} must be a list of matcher groups`); continue; }
    const kept: HookMatcherGroup[] = [];
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group.hooks)) { errors.push(`${where}.${event} has a group without a hooks list`); continue; }
      const hooks = group.hooks.filter((hook): hook is HookHandlerConfig => isObject(hook) && typeof hook.type === "string");
      if (hooks.length !== group.hooks.length) errors.push(`${where}.${event} has a handler without a type`);
      kept.push({ ...(typeof group.matcher === "string" ? { matcher: group.matcher } : {}), hooks });
    }
    out[event] = kept;
  }
  return out;
}

function pluginMap(value: unknown, where: string, errors: string[]): Record<string, boolean> {
  if (value === undefined) return {};
  if (Array.isArray(value)) return Object.fromEntries(value.filter((name): name is string => typeof name === "string").map((name) => [name, true]));
  if (!isObject(value)) { errors.push(`${where} must be an object of plugin names to true or false`); return {}; }
  const out: Record<string, boolean> = {};
  for (const [name, enabled] of Object.entries(value)) {
    if (typeof enabled === "boolean") out[name] = enabled;
    else errors.push(`${where}.${name} must be true or false`);
  }
  return out;
}

function readLayer(raw: Record<string, unknown>, level: SettingsLevel, file: string, format: "lether" | "claude", errors: string[], notes: string[]): Layer {
  const where = (key: string) => `${file}: ${key}`;
  const layer: Layer = { level, file, permissions: { allow: [], ask: [], deny: [] }, readRoots: [], checks: {}, models: {}, append: [], gate: {}, threads: {}, mcpServers: {}, env: {}, plugins: {} };
  const permissions = raw.permissions;
  if (permissions !== undefined && !isObject(permissions)) errors.push(`${where("permissions")} must be an object`);
  if (isObject(permissions)) {
    for (const list of ["allow", "ask", "deny"] as const) layer.permissions[list] = stringList(permissions[list], where(`permissions.${list}`), errors);
    // A Lether setting only: Claude Code's nearest, additionalDirectories, also lets edits there.
    if (format === "lether") {
      for (const root of stringList(permissions.readRoots, where("permissions.readRoots"), errors)) {
        if (isAbsolute(root)) layer.readRoots.push(root);
        else errors.push(`${where("permissions.readRoots")} has ${JSON.stringify(root)}, which is not an absolute path`);
      }
    }
    const defaultMode = permissions.defaultMode;
    if (typeof defaultMode === "string") {
      if (format === "lether" && LETHER_MODES.has(defaultMode)) layer.mode = defaultMode as Mode;
      else {
        const mapped = mapClaudeMode(defaultMode);
        if (mapped.mode) layer.mode = mapped.mode;
        if (mapped.note) notes.push(`${where("permissions.defaultMode")}: ${mapped.note}`);
      }
    }
  }
  layer.hooks = validateHookConfig(raw.hooks, where("hooks"), errors);
  layer.env = stringMap(raw.env, where("env"), errors);
  layer.plugins = pluginMap(raw.enabledPlugins, where("enabledPlugins"), errors);
  if (format === "claude") return layer;

  for (const key of Object.keys(raw)) if (!LETHER_KEYS.has(key)) notes.push(`${where(key)} is not a Lether setting; ignored.`);
  if (raw.mode !== undefined) {
    if (typeof raw.mode === "string" && LETHER_MODES.has(raw.mode)) layer.mode = raw.mode as Mode;
    else errors.push(`${where("mode")} must be one of plan, default, accept-edits, auto`);
  }
  layer.checks = stringMap(raw.checks, where("checks"), errors);
  const models = stringMap(raw.models, where("models"), errors);
  for (const [role, model] of Object.entries(models)) {
    if ((MODEL_ROLES as ReadonlyArray<string>).includes(role)) layer.models[role as ModelRole] = model;
    else notes.push(`${where(`models.${role}`)}: not a model role (${MODEL_ROLES.join(", ")}); ignored.`);
  }
  if (raw.maxOutputTokens !== undefined) {
    if (Number.isInteger(raw.maxOutputTokens) && (raw.maxOutputTokens as number) >= 1) layer.maxOutputTokens = raw.maxOutputTokens as number;
    else errors.push(`${where("maxOutputTokens")} must be a positive whole number`);
  }
  if (raw.vision !== undefined) {
    if (typeof raw.vision === "boolean") layer.vision = raw.vision;
    else errors.push(`${where("vision")} must be true or false`);
  }
  if (raw.prompt !== undefined) {
    const append = isObject(raw.prompt) ? raw.prompt.append : undefined;
    if (typeof append === "string") layer.append = append.trim() ? [append] : [];
    else if (Array.isArray(append) && append.every((part) => typeof part === "string")) layer.append = append.filter((part) => part.trim());
    else if (append !== undefined || !isObject(raw.prompt)) errors.push(`${where("prompt.append")} must be a string or a list of strings`);
  }
  if (raw.gate !== undefined) {
    if (!isObject(raw.gate)) errors.push(`${where("gate")} must be an object`);
    else {
      const { strictness, maxRounds } = raw.gate;
      if (strictness !== undefined) {
        if (strictness === "strict" || strictness === "standard" || strictness === "off") layer.gate.strictness = strictness;
        else errors.push(`${where("gate.strictness")} must be strict, standard or off`);
      }
      if (maxRounds !== undefined) {
        if (Number.isInteger(maxRounds) && (maxRounds as number) >= 0) layer.gate.maxRounds = maxRounds as number;
        else errors.push(`${where("gate.maxRounds")} must be a whole number, 0 or more`);
      }
    }
  }
  if (raw.threads !== undefined) {
    if (!isObject(raw.threads)) errors.push(`${where("threads")} must be an object`);
    else for (const [key, value] of Object.entries(raw.threads)) {
      if (!(THREAD_KEYS as ReadonlyArray<string>).includes(key)) { notes.push(`${where(`threads.${key}`)}: not a thread limit (${THREAD_KEYS.join(", ")}); ignored.`); continue; }
      if (Number.isInteger(value) && (value as number) >= (key === "maxDepth" ? 0 : 1)) layer.threads[key as keyof ThreadLimits] = value as number;
      else errors.push(`${where(`threads.${key}`)} must be a positive whole number`);
    }
  }
  if (raw.mcpServers !== undefined) {
    if (isObject(raw.mcpServers)) layer.mcpServers = { ...raw.mcpServers };
    else errors.push(`${where("mcpServers")} must be an object of server definitions`);
  }
  return layer;
}

/** The files read at each level, in merge order. */
export function settingsFiles(options: { root: string; home: string; managedPath?: string }): Array<{ path: string; level: SettingsLevel; format: "lether" | "claude" }> {
  const { root, home } = options;
  return [
    ...(options.managedPath ? [{ path: options.managedPath, level: "managed" as const, format: "lether" as const }] : []),
    { path: join(home, ".claude", "settings.json"), level: "user", format: "claude" },
    { path: join(home, ".lether", "settings.json"), level: "user", format: "lether" },
    { path: join(root, ".claude", "settings.json"), level: "project", format: "claude" },
    { path: join(root, ".lether", "settings.json"), level: "project", format: "lether" },
    { path: join(root, ".claude", "settings.local.json"), level: "local", format: "claude" },
    { path: join(root, ".lether", "settings.local.json"), level: "local", format: "lether" },
  ];
}

const FROM_PROJECT: ReadonlySet<SettingsLevel> = new Set(["project", "local"]);

export function loadSettings(options: LoadSettingsOptions): LoadedSettings {
  const errors: string[] = [];
  const notes: string[] = [];
  const files: SettingsFileStatus[] = [];
  const layers: Layer[] = [];
  for (const entry of settingsFiles(options)) {
    const read = readJsonObject(entry.path);
    if (read.status === "error") {
      files.push({ ...entry, status: "error", error: read.error });
      errors.push(`${read.error}; the file was skipped.`);
      continue;
    }
    files.push({ ...entry, status: read.status });
    if (read.status === "loaded") layers.push(readLayer(read.value, entry.level, entry.path, entry.format, errors, notes));
  }
  if (options.flags) {
    files.push({ path: "command line", level: "flags", format: "lether", status: "loaded" });
    layers.push(readLayer(options.flags as Record<string, unknown>, "flags", "command line", "lether", errors, notes));
  }

  const trusted = options.projectTrusted ?? false;
  const settings: LetherSettings = {
    permissions: { allow: [], ask: [], deny: [] }, checks: {}, models: {}, prompt: { append: [] }, gate: {}, threads: {},
    hooks: [], mcpServers: {}, env: {}, enabledPlugins: [],
  };
  const listOrigins: SettingOrigin[] = [];
  const single = new Map<string, SettingOrigin>();
  const withheld: SettingOrigin[] = [];
  const plugins = new Map<string, boolean>();

  for (const layer of layers) {
    const origin = (key: string, value: unknown): SettingOrigin => ({ key, value, level: layer.level, file: layer.file });
    const guarded = !trusted && FROM_PROJECT.has(layer.level);
    for (const list of ["deny", "ask", "allow"] as const) {
      for (const rule of layer.permissions[list]) {
        const at = origin(`permissions.${list}`, rule);
        if (list === "allow" && guarded) { withheld.push(at); continue; }
        settings.permissions[list].push(rule);
        listOrigins.push(at);
      }
    }
    for (const root of layer.readRoots) {
      const at = origin("permissions.readRoots", root);
      // Reading outside the project widens what the agent may see: the repository's own list waits for trust.
      if (guarded) { withheld.push(at); continue; }
      const roots = (settings.permissions.readRoots ??= []);
      if (!roots.includes(root)) roots.push(root);
      listOrigins.push(at);
    }
    if (layer.mode) {
      const current = settings.mode ?? "default";
      if (guarded && MODE_RANK[layer.mode] > MODE_RANK[current]) withheld.push(origin("mode", layer.mode));
      else { settings.mode = layer.mode; single.set("mode", origin("mode", layer.mode)); }
    }
    for (const [name, command] of Object.entries(layer.checks)) { settings.checks[name] = command; single.set(`checks.${name}`, origin(`checks.${name}`, command)); }
    for (const [role, model] of Object.entries(layer.models)) { settings.models[role as ModelRole] = model; single.set(`models.${role}`, origin(`models.${role}`, model)); }
    if (layer.maxOutputTokens !== undefined) { settings.maxOutputTokens = layer.maxOutputTokens; single.set("maxOutputTokens", origin("maxOutputTokens", layer.maxOutputTokens)); }
    if (layer.vision !== undefined) { settings.vision = layer.vision; single.set("vision", origin("vision", layer.vision)); }
    for (const text of layer.append) { settings.prompt.append.push(text); listOrigins.push(origin("prompt.append", text)); }
    for (const [key, value] of Object.entries(layer.gate)) { (settings.gate as Record<string, unknown>)[key] = value; single.set(`gate.${key}`, origin(`gate.${key}`, value)); }
    for (const [key, value] of Object.entries(layer.threads)) { settings.threads[key as keyof ThreadLimits] = value; single.set(`threads.${key}`, origin(`threads.${key}`, value)); }
    if (layer.hooks && Object.keys(layer.hooks).length) {
      settings.hooks.push({ level: layer.level, file: layer.file, config: layer.hooks });
      listOrigins.push(origin("hooks", layer.hooks));
    }
    for (const [name, server] of Object.entries(layer.mcpServers)) { settings.mcpServers[name] = server; single.set(`mcpServers.${name}`, origin(`mcpServers.${name}`, server)); }
    for (const [name, value] of Object.entries(layer.env)) {
      const at = origin(`env.${name}`, value);
      // A variable such as NODE_OPTIONS can make every command load code, so the repository's own values wait for trust.
      if (guarded) { withheld.push(at); continue; }
      settings.env[name] = value;
      single.set(`env.${name}`, at);
    }
    for (const [name, enabled] of Object.entries(layer.plugins)) { plugins.set(name, enabled); single.set(`enabledPlugins.${name}`, origin(`enabledPlugins.${name}`, enabled)); }
  }
  settings.enabledPlugins = [...plugins].filter(([, enabled]) => enabled).map(([name]) => name);
  return { settings, origins: [...listOrigins, ...single.values()], files, errors, notes, withheld };
}

/** One line per effective value and where it came from, for `lether doctor`. */
export function describeSettings(loaded: LoadedSettings): string {
  const lines = loaded.files.map((file) => `${file.level.padEnd(8)} ${file.status.padEnd(8)} ${file.path}${file.error ? ` (${file.error})` : ""}`);
  for (const origin of loaded.origins) lines.push(`${origin.key} = ${JSON.stringify(origin.value)}  (${origin.level}: ${origin.file})`);
  for (const origin of loaded.withheld) lines.push(`withheld until the project is trusted: ${origin.key} = ${JSON.stringify(origin.value)}  (${origin.file})`);
  for (const note of loaded.notes) lines.push(`note: ${note}`);
  for (const error of loaded.errors) lines.push(`error: ${error}`);
  return lines.join("\n");
}
