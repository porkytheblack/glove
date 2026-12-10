/**
 * Claude Code plugins, read as data.
 *
 * A plugin is a directory with `.claude-plugin/plugin.json` and any of
 * `skills/`, `commands/`, `agents/`, `hooks/hooks.json` and `.mcp.json`.
 * Installed copies live in `<home>/.lether/plugins/<name>/`; which are
 * enabled is kept in `<home>/.lether/plugins/state.json`, and a project
 * can enable or disable one for itself in its settings.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { isDirectory, isFile, isInside, listDir, readJson, type IgnoredKey } from "./files.js";

export interface PluginAuthor {
  name?: string;
  email?: string;
  url?: string;
}

export interface PluginManifest {
  name: string;
  version?: string;
  description?: string;
  author?: PluginAuthor;
  homepage?: string;
  repository?: string;
  license?: string;
  keywords?: string[];
  /** Extra command files or directories, relative to the plugin root. They add to `commands/`. */
  commands?: string[];
  agents?: string[];
  skills?: string[];
  /** A path to a hooks file, or the hooks configuration itself. */
  hooks?: string[] | ClaudeHooksFile;
  /** A path to an MCP configuration file, or the server map itself. */
  mcpServers?: string[] | Record<string, McpServerConfig>;
}

/** One hook handler in Claude Code's shape. */
export interface ClaudeHookHandler {
  type: string;
  command?: string;
  timeout?: number;
  [key: string]: unknown;
}

export interface ClaudeHookGroup {
  matcher?: string;
  hooks: ClaudeHookHandler[];
}

/** `{ "PreToolUse": [{ matcher, hooks: [...] }], … }` */
export type ClaudeHooksConfig = Record<string, ClaudeHookGroup[]>;

export interface ClaudeHooksFile {
  description?: string;
  hooks: ClaudeHooksConfig;
}

/** An MCP server as `.mcp.json` describes it: stdio (`command`) or remote (`url`). */
export interface McpServerConfig {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  [key: string]: unknown;
}

export interface InstalledPlugin {
  name: string;
  dir: string;
  manifest: PluginManifest;
  /** Enabled in the user's state file. */
  enabled: boolean;
  /** Where it was installed from, when Lether installed it. */
  source?: string;
  /** Things in the manifest that could not be read. */
  problems: string[];
  /** Manifest keys Lether has no surface for. */
  ignored: IgnoredKey[];
}

export interface PluginState {
  version: 1;
  plugins: Record<string, { enabled: boolean; source?: string; installedAt?: string }>;
}

const KNOWN_KEYS = new Set([
  "name", "version", "description", "author", "homepage", "repository", "license", "keywords",
  "commands", "agents", "skills", "hooks", "mcpServers",
]);

const UNSUPPORTED_KEYS: Record<string, string> = {
  outputStyles: "Lether has no output styles; the plugin's styles are not applied.",
  lspServers: "Lether does not start language servers from plugins.",
  statusLine: "Lether has no status line to configure.",
  themes: "Lether has no themes.",
};

/** Default directories Lether has no surface for, reported by doctor when present. */
export const UNSUPPORTED_DIRS: Record<string, string> = {
  "output-styles": "Output styles are not supported.",
  themes: "Themes are not supported.",
};

const NAME = /^[a-z0-9][a-z0-9._-]*$/i;

export function pluginsDir(home: string): string {
  return join(home, ".lether", "plugins");
}

function statePath(home: string): string {
  return join(pluginsDir(home), "state.json");
}

function pathList(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.every((item) => typeof item === "string")) return value as string[];
  return undefined;
}

/** Read a plugin directory's manifest. A plugin without one is named after its directory. */
export async function readPluginManifest(dir: string): Promise<{ manifest: PluginManifest; problems: string[]; ignored: IgnoredKey[] }> {
  const problems: string[] = [];
  const ignored: IgnoredKey[] = [];
  const file = join(dir, ".claude-plugin", "plugin.json");
  const read = await readJson(file);
  const raw = read.value;
  if (read.error) problems.push(`.claude-plugin/plugin.json is not valid JSON: ${read.error}`);
  if (read.missing || read.error || typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    if (!read.missing && !read.error) problems.push(".claude-plugin/plugin.json is not an object.");
    return { manifest: { name: basename(dir) }, problems, ignored };
  }
  const data = raw as Record<string, unknown>;
  const manifest: PluginManifest = { name: typeof data.name === "string" && data.name.trim() ? data.name.trim() : basename(dir) };
  if (typeof data.name !== "string") problems.push("The manifest has no name; the directory name is used.");
  if (typeof data.version === "string") manifest.version = data.version;
  if (typeof data.description === "string") manifest.description = data.description;
  if (typeof data.author === "string") manifest.author = { name: data.author };
  else if (typeof data.author === "object" && data.author) manifest.author = data.author as PluginAuthor;
  for (const key of ["homepage", "repository", "license"] as const) {
    const value = data[key];
    if (typeof value === "string") manifest[key] = value;
    else if (key === "repository" && typeof value === "object" && value && typeof (value as { url?: unknown }).url === "string") manifest.repository = (value as { url: string }).url;
  }
  if (Array.isArray(data.keywords)) manifest.keywords = data.keywords.filter((item): item is string => typeof item === "string");
  for (const key of ["commands", "agents", "skills"] as const) {
    if (data[key] === undefined) continue;
    const list = pathList(data[key]);
    if (list) manifest[key] = list;
    else problems.push(`"${key}" should be a path or a list of paths.`);
  }
  if (data.hooks !== undefined) {
    const list = pathList(data.hooks);
    if (list) manifest.hooks = list;
    else if (typeof data.hooks === "object" && data.hooks && !Array.isArray(data.hooks)) {
      const inline = data.hooks as Record<string, unknown>;
      manifest.hooks = "hooks" in inline ? (inline as unknown as ClaudeHooksFile) : { hooks: inline as ClaudeHooksConfig };
    } else problems.push('"hooks" should be a path or a hooks object.');
  }
  if (data.mcpServers !== undefined) {
    const list = pathList(data.mcpServers);
    if (list) manifest.mcpServers = list;
    else if (typeof data.mcpServers === "object" && data.mcpServers && !Array.isArray(data.mcpServers)) manifest.mcpServers = data.mcpServers as Record<string, McpServerConfig>;
    else problems.push('"mcpServers" should be a path or a server map.');
  }
  for (const key of Object.keys(data)) {
    if (KNOWN_KEYS.has(key)) continue;
    ignored.push({ key, reason: UNSUPPORTED_KEYS[key] ?? "Unknown manifest key; Lether does not read it." });
  }
  return { manifest, problems, ignored };
}

export async function readPluginState(home: string): Promise<PluginState> {
  const read = await readJson(statePath(home));
  const value = read.value as Partial<PluginState> | undefined;
  if (value && typeof value === "object" && value.plugins && typeof value.plugins === "object") return { version: 1, plugins: { ...value.plugins } };
  return { version: 1, plugins: {} };
}

async function writePluginState(home: string, state: PluginState): Promise<void> {
  await mkdir(pluginsDir(home), { recursive: true });
  // Written whole and renamed into place so a crash never leaves half a file.
  const temp = `${statePath(home)}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`);
  await rename(temp, statePath(home));
}

/** Every plugin under `<home>/.lether/plugins/`, sorted by name. */
export async function listInstalledPlugins(options: { home: string }): Promise<InstalledPlugin[]> {
  const base = pluginsDir(options.home);
  const state = await readPluginState(options.home);
  const found: InstalledPlugin[] = [];
  for (const entry of await listDir(base)) {
    if (entry.startsWith(".") || !NAME.test(entry)) continue;
    const dir = join(base, entry);
    if (!(await isDirectory(dir))) continue;
    const { manifest, problems, ignored } = await readPluginManifest(dir);
    // The directory is what Lether named it at install; a manifest that disagrees is reported, not followed.
    if (manifest.name !== entry) problems.push(`The manifest names it ${manifest.name}, but it is installed as ${entry}; ${entry} is used.`);
    const record = state.plugins[entry];
    found.push({ name: entry, dir, manifest: { ...manifest, name: entry }, enabled: record?.enabled ?? false, ...(record?.source ? { source: record.source } : {}), problems, ignored });
  }
  return found;
}

async function setEnabled(name: string, enabled: boolean, home: string): Promise<void> {
  if (!NAME.test(name)) throw new Error(`${name} is not a plugin name.`);
  if (!(await isDirectory(join(pluginsDir(home), name)))) throw new Error(`No plugin named ${name} is installed.`);
  const state = await readPluginState(home);
  state.plugins[name] = { ...state.plugins[name], enabled };
  await writePluginState(home, state);
}

export function enablePlugin(name: string, options: { home: string }): Promise<void> {
  return setEnabled(name, true, options.home);
}

export function disablePlugin(name: string, options: { home: string }): Promise<void> {
  return setEnabled(name, false, options.home);
}

/**
 * A project's plugin choices from its settings, in Claude Code's
 * `enabledPlugins` shape (`{ "name@marketplace": true }`) or as a list of
 * names. Returns name → enabled.
 */
export function projectPluginChoices(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const key = (name: string) => name.split("@")[0]!.trim();
  if (Array.isArray(value)) for (const name of value) { if (typeof name === "string" && key(name)) out[key(name)] = true; }
  else if (value && typeof value === "object") {
    for (const [name, on] of Object.entries(value as Record<string, unknown>)) if (typeof on === "boolean" && key(name)) out[key(name)] = on;
  }
  return out;
}

/**
 * The plugins in effect: those enabled in the user's state, changed by the
 * project's choices. A project can only choose among installed plugins.
 */
export async function enabledPlugins(options: { home: string; project?: Record<string, boolean> | ReadonlyArray<string> }): Promise<InstalledPlugin[]> {
  const choices = projectPluginChoices(options.project);
  return (await listInstalledPlugins(options)).filter((plugin) => choices[plugin.name] ?? plugin.enabled);
}

// ── install ──────────────────────────────────────────────────────────────

export interface InstallOptions {
  home: string;
  /** Replace an installed plugin of the same name. */
  force?: boolean;
  /** Enable it after installing. Default true. */
  enable?: boolean;
  /** A branch or tag, for a git source. */
  ref?: string;
  /** The git executable. Default `git`. */
  git?: string;
}

function looksLikeGitUrl(source: string): boolean {
  return /^(https?|ssh|git|file):\/\//i.test(source) || /^[\w.-]+@[\w.-]+:/.test(source);
}

async function looksLikeBareRepository(dir: string): Promise<boolean> {
  return (await isFile(join(dir, "HEAD"))) && (await isDirectory(join(dir, "objects"))) && !(await isDirectory(join(dir, ".claude-plugin")));
}

function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "file:git:http:https:ssh" };
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function run(file: string, args: string[], cwd: string): Promise<void> {
  return new Promise((done, fail) => {
    execFile(file, args, { cwd, env: gitEnv(), timeout: 120_000, maxBuffer: 4 * 1024 * 1024 }, (error, _stdout, stderr) => {
      if (error) fail(new Error(`${file} ${args[0]} failed: ${String(stderr).trim().split("\n").slice(-3).join(" ") || error.message}`));
      else done();
    });
  });
}

/**
 * Install a plugin from a local directory (copied) or a git repository
 * (cloned with an argument list, never through a shell). Nothing in the
 * plugin runs during install.
 */
export async function installPlugin(source: string, options: InstallOptions): Promise<InstalledPlugin> {
  if (!source.trim() || source.startsWith("-")) throw new Error(`${JSON.stringify(source)} is not a plugin source.`);
  const base = pluginsDir(options.home);
  await mkdir(base, { recursive: true });
  const staging = await mkdtemp(join(base, ".staging-"));
  const work = join(staging, "plugin");
  try {
    const local = !looksLikeGitUrl(source) ? resolve(source) : undefined;
    if (local && (await isDirectory(local)) && !(await looksLikeBareRepository(local))) {
      await cp(local, work, { recursive: true, filter: (from) => basename(from) !== ".git", verbatimSymlinks: true });
    } else if (local && !(await isDirectory(local))) {
      throw new Error(`${source} is neither a directory nor a git URL.`);
    } else {
      // The ext:: and fd:: transports run commands; GIT_ALLOW_PROTOCOL refuses them.
      const args = ["clone", "--depth", "1", "--quiet", ...(options.ref ? ["--branch", options.ref] : []), "--", local ?? source, work];
      await run(options.git ?? "git", args, staging);
      await rm(join(work, ".git"), { recursive: true, force: true });
    }
    const { manifest } = await readPluginManifest(work);
    const name = manifest.name;
    if (!NAME.test(name)) throw new Error(`The plugin's name ${JSON.stringify(name)} is not a valid plugin name (letters, digits, ".", "_" and "-").`);
    const target = join(base, name);
    if (await isDirectory(target)) {
      if (!options.force) throw new Error(`A plugin named ${name} is already installed. Pass force to replace it.`);
      await rm(target, { recursive: true, force: true });
    }
    await rename(work, target);
    const state = await readPluginState(options.home);
    state.plugins[name] = { enabled: options.enable ?? true, source, installedAt: new Date().toISOString() };
    await writePluginState(options.home, state);
    const installed = (await listInstalledPlugins(options)).find((plugin) => plugin.name === name);
    if (!installed) throw new Error(`${name} was copied but could not be read back.`);
    return installed;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Remove an installed plugin and its state. */
export async function uninstallPlugin(name: string, options: { home: string }): Promise<void> {
  if (!NAME.test(name)) throw new Error(`${name} is not a plugin name.`);
  await rm(join(pluginsDir(options.home), name), { recursive: true, force: true });
  const state = await readPluginState(options.home);
  delete state.plugins[name];
  await writePluginState(options.home, state);
}

// ── marketplaces ─────────────────────────────────────────────────────────

export type MarketplaceSource =
  | { kind: "path"; path: string }
  | { kind: "git"; url: string; ref?: string; subdir?: string };

export interface MarketplaceEntry {
  name: string;
  description?: string;
  version?: string;
  source: MarketplaceSource;
  category?: string;
  tags?: string[];
}

export interface Marketplace {
  name: string;
  owner?: PluginAuthor;
  description?: string;
  plugins: MarketplaceEntry[];
  /** Entries that could not be read, with why. */
  problems: string[];
}

/**
 * Parse a marketplace file (`.claude-plugin/marketplace.json`). `base` is
 * the directory relative sources resolve against: the marketplace
 * repository's root, which is the parent of `.claude-plugin/`.
 */
export function parseMarketplace(value: unknown, base: string): Marketplace {
  const problems: string[] = [];
  const data = (typeof value === "object" && value && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const metadata = (typeof data.metadata === "object" && data.metadata ? data.metadata : {}) as Record<string, unknown>;
  const pluginRoot = typeof metadata.pluginRoot === "string" ? metadata.pluginRoot : undefined;
  const market: Marketplace = { name: typeof data.name === "string" ? data.name : basename(base), plugins: [], problems };
  if (typeof data.owner === "object" && data.owner) market.owner = data.owner as PluginAuthor;
  const description = typeof data.description === "string" ? data.description : typeof metadata.description === "string" ? metadata.description : undefined;
  if (description) market.description = description;
  if (!Array.isArray(data.plugins)) { problems.push("The marketplace has no plugins list."); return market; }
  for (const [index, raw] of data.plugins.entries()) {
    const entry = (typeof raw === "object" && raw ? raw : {}) as Record<string, unknown>;
    const name = typeof entry.name === "string" ? entry.name : undefined;
    if (!name || !NAME.test(name)) { problems.push(`Entry ${index + 1} has no valid name.`); continue; }
    const source = marketplaceSource(entry.source, base, pluginRoot);
    if (!source) { problems.push(`${name}: its source is not one Lether can install (a relative path, github, url or git-subdir).`); continue; }
    const item: MarketplaceEntry = { name, source };
    if (typeof entry.description === "string") item.description = entry.description;
    if (typeof entry.version === "string") item.version = entry.version;
    if (typeof entry.category === "string") item.category = entry.category;
    if (Array.isArray(entry.tags)) item.tags = entry.tags.filter((tag): tag is string => typeof tag === "string");
    market.plugins.push(item);
  }
  return market;
}

function marketplaceSource(raw: unknown, base: string, pluginRoot: string | undefined): MarketplaceSource | undefined {
  if (typeof raw === "string") {
    if (looksLikeGitUrl(raw)) return { kind: "git", url: raw };
    if (isAbsolute(raw)) return undefined;
    // A bare name is looked up under metadata.pluginRoot when the marketplace sets one.
    const relativeTo = pluginRoot && !raw.startsWith(".") ? resolve(base, pluginRoot) : base;
    const path = resolve(relativeTo, raw);
    return isInside(resolve(base), path) ? { kind: "path", path } : undefined;
  }
  if (typeof raw !== "object" || !raw) return undefined;
  const spec = raw as Record<string, unknown>;
  const ref = typeof spec.ref === "string" ? spec.ref : typeof spec.branch === "string" ? spec.branch : undefined;
  if (spec.source === "github" && typeof spec.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(spec.repo)) {
    return { kind: "git", url: `https://github.com/${spec.repo}.git`, ...(ref ? { ref } : {}) };
  }
  if ((spec.source === "url" || spec.source === "git") && typeof spec.url === "string" && looksLikeGitUrl(spec.url)) {
    return { kind: "git", url: spec.url, ...(ref ? { ref } : {}) };
  }
  if (spec.source === "git-subdir" && typeof spec.url === "string" && typeof spec.path === "string" && looksLikeGitUrl(spec.url)) {
    return { kind: "git", url: spec.url, subdir: spec.path, ...(ref ? { ref } : {}) };
  }
  return undefined;
}

/** Read a marketplace file from disk. */
export async function readMarketplace(file: string): Promise<Marketplace> {
  const read = await readJson(file);
  if (read.missing) throw new Error(`There is no marketplace file at ${file}.`);
  if (read.error) throw new Error(`${file} is not valid JSON: ${read.error}`);
  const dir = dirname(file);
  return parseMarketplace(read.value, basename(dir) === ".claude-plugin" ? dirname(dir) : dir);
}

/** Install one plugin a marketplace lists. */
export async function installFromMarketplace(marketplace: Marketplace, name: string, options: InstallOptions): Promise<InstalledPlugin> {
  const entry = marketplace.plugins.find((plugin) => plugin.name === name);
  if (!entry) throw new Error(`The marketplace ${marketplace.name} has no plugin named ${name}. It lists: ${marketplace.plugins.map((plugin) => plugin.name).join(", ") || "none"}.`);
  if (entry.source.kind === "path") return installPlugin(entry.source.path, options);
  if (entry.source.subdir) {
    // Clone the whole repository to a scratch place, then install the subdirectory from it.
    const scratch = await mkdtemp(join(pluginsDir(options.home), ".clone-"));
    try {
      const repo = join(scratch, "repo");
      await run(options.git ?? "git", ["clone", "--depth", "1", "--quiet", ...(entry.source.ref ? ["--branch", entry.source.ref] : []), "--", entry.source.url, repo], scratch);
      const sub = resolve(repo, entry.source.subdir);
      if (!isInside(repo, sub)) throw new Error(`${name}: its subdirectory leaves the repository.`);
      const { ref: _ref, ...rest } = options;
      return await installPlugin(sub, rest);
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  return installPlugin(entry.source.url, { ...options, ...(entry.source.ref ? { ref: entry.source.ref } : {}) });
}
