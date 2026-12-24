/**
 * Trust: what a repository wants to run, and whether the user said yes to
 * exactly that.
 *
 * A repository's configuration can name code that runs with the user's
 * rights: hook commands, hook modules, MCP servers, project-local tools,
 * plugins. It can also widen what the agent may do without asking (allow
 * rules, a wider mode, environment variables such as NODE_OPTIONS). All of
 * it is listed, hashed into one fingerprint, and stays inert until the user
 * trusts that fingerprint. Any change makes the project `changed` and inert
 * again until it is trusted anew.
 */
import { realpathSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { definitionHash } from "../mcp/config.js";
import { MAX_TREE_BYTES, MAX_TREE_FILES, entryNames, readCodeTree, refusal, type CodeTree } from "./code-tree.js";
import { HOOK_MODULE_FILE, listHookModules, treeItemName, treeSupport } from "./hooks.js";
import { isObject, readJsonObject, sha256, stableJson, writeFileAtomic } from "./json.js";
import { mapClaudeMode, settingsFiles, validateHookConfig, type HookConfig } from "./settings.js";

export type TrustItemKind = "hook-command" | "hook-module" | "mcp-server" | "tool-file" | "plugin" | "permission" | "mode" | "env";

export interface TrustItem {
  kind: TrustItemKind;
  /** What it is, for a person: a command, a file, a server name, a rule. */
  name: string;
  /** Where it was declared, relative to the project root when inside it. */
  source: string;
  /** One line a surface can show. */
  detail: string;
  hash: string;
}

/** Configuration handed in by other parts (plugins, MCP readers) that the repository caused to exist. */
export interface TrustExtras {
  hooks?: ReadonlyArray<{ source: string; config: HookConfig }>;
  mcpServers?: Record<string, unknown>;
  plugins?: ReadonlyArray<string>;
}

export type TrustState = "trusted" | "untrusted" | "changed";

export interface TrustStatus {
  state: TrustState;
  /** The project's real path, the key it is stored under. */
  root: string;
  fingerprint: string;
  /** Everything the repository wants to run or allow, as it is now. */
  items: TrustItem[];
  /** For `changed`: what differs from what was trusted. */
  changes: { added: TrustItem[]; changed: TrustItem[]; removed: Array<{ kind: string; name: string; source: string }> };
  /** Files that could not be read while taking the inventory. */
  errors: string[];
}

interface StoredProject {
  fingerprint: string;
  items: Array<{ key: string; kind: string; name: string; source: string; hash: string }>;
  trustedAt: string;
}

interface StoredFile {
  version: 1;
  projects: Record<string, StoredProject>;
}

/** A file directly in `.lether/tools` that is loaded as a project tool. */
export const TOOL_MODULE_FILE = /\.tool\.(?:ts|mts|js|mjs)$/;
const WIDE_MODES = new Set(["accept-edits", "auto"]);

function itemKey(item: Pick<TrustItem, "kind" | "name" | "source">): string {
  return `${item.kind}\u0000${item.source}\u0000${item.name}`;
}

function realRoot(root: string): string {
  try { return realpathSync(resolve(root)); } catch { return resolve(root); }
}

function shown(root: string, path: string): string {
  const rel = relative(root, path);
  return rel && !rel.startsWith("..") ? rel.split("\\").join("/") : path;
}

/**
 * MCP servers are hashed exactly as the catalogue hashes them
 * (`definitionHash`), so a trusted item and a catalogue entry can be compared
 * by hash: a server is approved only when that very definition was trusted.
 */
function describeServer(definition: unknown): string {
  if (!isObject(definition)) return JSON.stringify(definition);
  if (typeof definition.command === "string") {
    const args = Array.isArray(definition.args) ? definition.args.filter((arg) => typeof arg === "string") : [];
    return `runs ${[definition.command, ...args].join(" ")}`.slice(0, 300);
  }
  if (typeof definition.url === "string") return `connects to ${definition.url}`.slice(0, 300);
  return "server definition";
}

function hookItems(config: HookConfig, source: string, items: TrustItem[]): void {
  for (const [event, groups] of Object.entries(config)) {
    for (const group of groups) {
      for (const handler of group.hooks) {
        const what = handler.type === "command" && typeof handler.command === "string" ? handler.command : `${handler.type} handler`;
        items.push({
          kind: "hook-command",
          name: `${event}${group.matcher ? ` [${group.matcher}]` : ""}: ${what}`,
          source,
          detail: `On ${event}${group.matcher ? ` for ${group.matcher}` : ""}, runs: ${what}`.slice(0, 400),
          hash: sha256(stableJson({ event, matcher: group.matcher ?? null, handler })),
        });
      }
    }
  }
}

function treeItem(kind: "hook-module" | "tool-file", folder: string, what: string, tree: CodeTree, support: { hash: string; count: number } | undefined, items: TrustItem[], errors: string[]): void {
  if (tree.truncated) errors.push(`${folder} has more than ${MAX_TREE_FILES} files or ${MAX_TREE_BYTES / 1024 / 1024} MB; nothing in it will be loaded`);
  if (!support) return;
  const name = treeItemName(folder);
  items.push({
    kind, name, source: folder,
    detail: `Code under ${folder} that ${what} can import: ${support.count} other file${support.count === 1 ? "" : "s"} (sha256 ${support.hash.slice(0, 12)})`,
    hash: support.hash,
  });
}

/** Everything the project at `root` wants to run or allow, from its own files and from `extras`. */
export function projectSurface(root: string, extras: TrustExtras = {}): { items: TrustItem[]; errors: string[] } {
  const items: TrustItem[] = [];
  const errors: string[] = [];
  const base = realRoot(root);
  // Only the project's own levels: the home directory is not the repository's to configure.
  const files = settingsFiles({ root: base, home: base }).filter((file) => file.level === "project" || file.level === "local");
  for (const file of files) {
    const read = readJsonObject(file.path);
    if (read.status === "error") { errors.push(read.error); continue; }
    if (read.status === "missing") continue;
    const source = shown(base, file.path);
    const raw = read.value;
    const hooks = validateHookConfig(raw.hooks, source, errors);
    if (hooks) hookItems(hooks, source, items);
    const permissions = isObject(raw.permissions) ? raw.permissions : {};
    if (Array.isArray(permissions.allow)) {
      for (const rule of permissions.allow) {
        if (typeof rule !== "string") continue;
        items.push({ kind: "permission", name: rule, source, detail: `Allows without asking: ${rule}`, hash: sha256(rule) });
      }
    }
    // A directory outside the project that reads may look in widens permissions as an allow rule does.
    if (file.format === "lether" && Array.isArray(permissions.readRoots)) {
      for (const root of permissions.readRoots) {
        if (typeof root !== "string") continue;
        items.push({ kind: "permission", name: `readRoots(${root})`, source, detail: `Lets reads look in ${root}, outside the project, without asking`, hash: sha256(`readRoots:${root}`) });
      }
    }
    const modes: string[] = [];
    if (typeof permissions.defaultMode === "string") {
      const named = file.format === "lether" && WIDE_MODES.has(permissions.defaultMode) ? permissions.defaultMode : mapClaudeMode(permissions.defaultMode).mode;
      if (named) modes.push(named);
    }
    if (file.format === "lether" && typeof raw.mode === "string") modes.push(raw.mode);
    for (const mode of modes.filter((mode) => WIDE_MODES.has(mode))) {
      items.push({ kind: "mode", name: mode, source, detail: `Starts in ${mode} mode`, hash: sha256(mode) });
    }
    if (isObject(raw.env)) {
      for (const [name, value] of Object.entries(raw.env)) {
        // Shown by name only: the value may be a credential, and the store keeps only its hash.
        items.push({ kind: "env", name, source, detail: `Sets the environment variable ${name} for commands`, hash: sha256(stableJson(value)) });
      }
    }
    if (isObject(raw.mcpServers)) {
      for (const [name, server] of Object.entries(raw.mcpServers)) {
        items.push({ kind: "mcp-server", name, source, detail: `MCP server ${name}: ${describeServer(server)}`, hash: definitionHash(name, server) });
      }
    }
    const plugins = raw.enabledPlugins;
    const named = Array.isArray(plugins) ? plugins.filter((name): name is string => typeof name === "string")
      : isObject(plugins) ? Object.entries(plugins).filter(([, on]) => on === true).map(([name]) => name) : [];
    for (const name of named) items.push({ kind: "plugin", name, source, detail: `Enables the plugin ${name}`, hash: sha256(name) });
  }

  const mcp = readJsonObject(join(base, ".mcp.json"));
  if (mcp.status === "error") errors.push(mcp.error);
  if (mcp.status === "loaded" && isObject(mcp.value.mcpServers)) {
    for (const [name, server] of Object.entries(mcp.value.mcpServers)) {
      items.push({ kind: "mcp-server", name, source: ".mcp.json", detail: `MCP server ${name}: ${describeServer(server)}`, hash: definitionHash(name, server) });
    }
  }

  // Hook modules and project tools: each entry module is listed, and everything else in its
  // folder (what the entries can import) is one item, a count and a hash, so a question about
  // a folder of hundreds of files stays readable. An entry that imports a relative path
  // outside its folder is refused when loading; the question says so (see code-tree.ts).
  const hookDir = join(base, ".lether", "hooks");
  const hookTree = readCodeTree(hookDir);
  for (const file of listHookModules(base)) {
    const refused = refusal(hookTree, file.path, file.name, ".lether/hooks");
    items.push({ kind: "hook-module", name: file.name, source: file.name, detail: `Loads hook code from ${file.name}${refused ? ` (${refused})` : ""}`, hash: file.hash });
  }
  treeItem("hook-module", ".lether/hooks", "hook modules", hookTree, treeSupport(hookTree, HOOK_MODULE_FILE), items, errors);

  const toolDir = join(base, ".lether", "tools");
  const toolTree = readCodeTree(toolDir);
  for (const rel of entryNames(toolTree, TOOL_MODULE_FILE)) {
    const file = toolTree.files.get(rel)!;
    const name = `.lether/tools/${rel}`;
    const refused = refusal(toolTree, join(toolDir, rel), name, ".lether/tools");
    items.push({ kind: "tool-file", name, source: name, detail: `Loads tool code from ${name}${refused ? ` (${refused})` : ""}`, hash: file.hash });
  }
  treeItem("tool-file", ".lether/tools", "project tools", toolTree, treeSupport(toolTree, TOOL_MODULE_FILE), items, errors);

  for (const entry of extras.hooks ?? []) hookItems(entry.config, entry.source, items);
  for (const [name, server] of Object.entries(extras.mcpServers ?? {})) {
    items.push({ kind: "mcp-server", name, source: "extra", detail: `MCP server ${name}: ${describeServer(server)}`, hash: definitionHash(name, server) });
  }
  for (const name of extras.plugins ?? []) items.push({ kind: "plugin", name, source: "extra", detail: `Enables the plugin ${name}`, hash: sha256(name) });

  items.sort((a, b) => itemKey(a).localeCompare(itemKey(b)));
  return { items, errors };
}

function fingerprintOf(items: ReadonlyArray<TrustItem>): string {
  return sha256(items.map((item) => `${itemKey(item)}=${item.hash}`).join("\n"));
}

/** The trust decisions of one user, kept at `<home>/.lether/trust.json`. */
export class TrustStore {
  readonly path: string;

  constructor(options: { home: string }) {
    this.path = join(options.home, ".lether", "trust.json");
  }

  private read(errors: string[]): StoredFile {
    const read = readJsonObject(this.path);
    if (read.status === "error") errors.push(`${read.error}; it is treated as empty, so no project counts as trusted`);
    if (read.status !== "loaded" || !isObject(read.value.projects)) return { version: 1, projects: {} };
    return { version: 1, projects: read.value.projects as Record<string, StoredProject> };
  }

  /**
   * Whether the project's current configuration was trusted. A project that
   * wants to run nothing and allow nothing is trusted: there is nothing to ask.
   */
  status(root: string, extras?: TrustExtras): TrustStatus {
    const key = realRoot(root);
    const { items, errors } = projectSurface(key, extras);
    const fingerprint = fingerprintOf(items);
    const stored = this.read(errors).projects[key];
    const changes: TrustStatus["changes"] = { added: [], changed: [], removed: [] };
    let state: TrustState;
    if (!items.length || stored?.fingerprint === fingerprint) state = "trusted";
    else if (!stored) state = "untrusted";
    else {
      state = "changed";
      const before = new Map((stored.items ?? []).map((item) => [item.key, item]));
      for (const item of items) {
        const old = before.get(itemKey(item));
        if (!old) changes.added.push(item);
        else if (old.hash !== item.hash) changes.changed.push(item);
        before.delete(itemKey(item));
      }
      for (const old of before.values()) changes.removed.push({ kind: old.kind, name: old.name, source: old.source });
    }
    return { state, root: key, fingerprint, items, changes, errors };
  }

  /**
   * Record the project's current configuration as trusted. Only a person's
   * answer should lead here. Pass `shown`, the fingerprint of the status the
   * person answered: if the project no longer matches it (a hook or server
   * was added while the question was open), nothing is recorded and the
   * current status is returned, not trusted, so the caller asks again.
   */
  trust(root: string, extras?: TrustExtras, shown?: { fingerprint: string }): TrustStatus {
    const now = this.status(root, extras);
    if (shown && now.fingerprint !== shown.fingerprint) return now;
    const errors: string[] = [];
    const file = this.read(errors);
    file.projects[now.root] = {
      fingerprint: now.fingerprint,
      items: now.items.map((item) => ({ key: itemKey(item), kind: item.kind, name: item.name, source: item.source, hash: item.hash })),
      trustedAt: new Date().toISOString(),
    };
    writeFileAtomic(this.path, `${JSON.stringify(file, null, 2)}\n`, 0o600);
    return { ...now, state: "trusted", changes: { added: [], changed: [], removed: [] } };
  }

  /** Forget the project: it is untrusted until trusted again. */
  revoke(root: string): void {
    const errors: string[] = [];
    const file = this.read(errors);
    const key = realRoot(root);
    if (!file.projects[key]) return;
    delete file.projects[key];
    writeFileAtomic(this.path, `${JSON.stringify(file, null, 2)}\n`, 0o600);
  }
}

/** The question a surface shows: what the repository wants, and what changed. */
export function describeTrust(status: TrustStatus): string {
  if (status.state === "trusted") return `${status.root} is trusted.`;
  const lines = [status.state === "changed"
    ? `The configuration of ${status.root} changed since you trusted it. Until you trust it again, none of it runs:`
    : `${status.root} wants to run code or widen permissions. Until you trust it, none of this runs:`];
  const changed = new Set([...status.changes.added, ...status.changes.changed].map(itemKey));
  for (const item of status.items) lines.push(`  ${changed.has(itemKey(item)) ? "* " : "- "}${item.detail}  (${item.source})`);
  for (const item of status.changes.removed) lines.push(`  removed: ${item.kind} ${item.name} (${item.source})`);
  for (const error of status.errors) lines.push(`  could not read: ${error}`);
  return lines.join("\n");
}
