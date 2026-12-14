/**
 * Hook configuration: Claude Code's hook shape and `.lether/hooks/` modules,
 * registered as handlers on Lether's hook bus.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { runCommandHook, type HookBus, type HookEvent, type HookHandler, type HookPayload, type HookResult } from "../hooks.js";
import { entryNames, readCodeTree, refusal, supportHash, type CodeTree } from "./code-tree.js";
import { isObject, sha256 } from "./json.js";
import type { HookConfig } from "./settings.js";

/** Where a hook was declared. Handlers for one event run in this order. */
export type HookLevel = "managed" | "user" | "project" | "plugin";
export const HOOK_LEVELS: ReadonlyArray<HookLevel> = ["managed", "user", "project", "plugin"];

export const HOOK_EVENTS: ReadonlyArray<HookEvent> = [
  "SessionStart", "SessionEnd", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PostToolUse", "PostToolUseFailure",
  "SubagentStart", "SubagentStop", "TaskCreated", "TaskCompleted", "ThreadMessage", "Stop", "FileChanged", "CwdChanged", "Notification",
];
const EVENTS: ReadonlySet<string> = new Set(HOOK_EVENTS);
/** Only these carry a tool name; a matcher on any other event matches something Lether does not send (Claude Code's SessionStart source, say). */
const TOOL_EVENTS: ReadonlySet<string> = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure", "PermissionRequest"]);
/** Claude Code's default command timeout, in seconds. */
const DEFAULT_TIMEOUT_S = 60;

export interface Registered {
  /** Handlers added to the bus. */
  count: number;
  /** What was not registered, and why. Each names its source. */
  skipped: string[];
  /** Remove every handler this call added. */
  dispose: () => void;
}

export interface RegisterHooksOptions {
  /** Where commands run: the project root. */
  cwd: string;
  /** Names the configuration in messages, such as the settings file path. */
  source: string;
  /** Extra environment for commands (the settings' `env`). */
  env?: Record<string, string>;
}

const LETHER_TO_CLAUDE: Record<string, string> = {
  shell: "Bash", read: "Read", edit: "Edit", write: "Write", glob: "Glob", grep: "Grep", agent: "Task",
};
/** Lether's input field to the name Claude Code's tools use for it. */
const FIELD_TO_CLAUDE: Record<string, string> = { path: "file_path", old: "old_string", new: "new_string", all: "replace_all" };
const FIELD_FROM_CLAUDE = Object.fromEntries(Object.entries(FIELD_TO_CLAUDE).map(([lether, claude]) => [claude, lether]));

function claudeToolName(tool: string): string {
  if (LETHER_TO_CLAUDE[tool]) return LETHER_TO_CLAUDE[tool]!;
  // Bridged MCP tools are server__tool here and mcp__server__tool there.
  return tool.includes("__") && !tool.startsWith("mcp__") ? `mcp__${tool}` : tool;
}

function renameFields(input: unknown, names: Record<string, string>): unknown {
  if (!isObject(input)) return input;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) out[names[key] ?? key] = value;
  return out;
}

/**
 * The event as a Claude Code hook script expects it, with Lether's own
 * fields kept alongside, so existing scripts that read `tool_name` and
 * `tool_input.file_path` work unchanged.
 */
export function claudePayload(payload: HookPayload, cwd: string): Record<string, unknown> {
  const out: Record<string, unknown> = { ...payload, hook_event_name: payload.event, cwd };
  if (payload.thread !== undefined) out.session_id = payload.thread;
  if (typeof payload.tool === "string") {
    out.tool_name = claudeToolName(payload.tool);
    out.tool_input = renameFields(payload.input, FIELD_TO_CLAUDE);
  }
  if (payload.result !== undefined) out.tool_response = payload.result;
  return out;
}

/**
 * The environment a hook command gets on top of the host's: the project
 * directory that Claude Code hook scripts read, then the settings' `env`.
 * It is handed to the process, never written into shell text.
 */
function hookEnvironment(cwd: string, env: Record<string, string>): Record<string, string> {
  return { CLAUDE_PROJECT_DIR: cwd, LETHER_PROJECT_DIR: cwd, ...env };
}

/**
 * Register Claude Code-shaped hook configuration on the bus:
 * `{ PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command, timeout }] }] }`.
 * Handler types other than `command` and events Lether does not raise are
 * skipped and reported, never fatal.
 */
export function registerHooks(bus: HookBus, config: HookConfig | unknown, options: RegisterHooksOptions): Registered {
  const disposers: Array<() => void> = [];
  const skipped: string[] = [];
  const result: Registered = { count: 0, skipped, dispose: () => { for (const undo of disposers.splice(0)) undo(); } };
  if (config === undefined || config === null) return result;
  if (!isObject(config)) { skipped.push(`${options.source}: hooks must be an object of event names`); return result; }
  const environment = hookEnvironment(options.cwd, options.env ?? {});
  for (const [event, groups] of Object.entries(config)) {
    if (!EVENTS.has(event)) { skipped.push(`${options.source}: ${event} is not an event Lether raises; its hooks were not registered`); continue; }
    if (!Array.isArray(groups)) { skipped.push(`${options.source}: ${event} must be a list of matcher groups`); continue; }
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group.hooks)) { skipped.push(`${options.source}: a ${event} group has no hooks list`); continue; }
      let matcher = typeof group.matcher === "string" ? group.matcher : undefined;
      if (matcher && !TOOL_EVENTS.has(event) && matcher !== "*") {
        skipped.push(`${options.source}: the matcher ${JSON.stringify(matcher)} on ${event} is ignored; Lether matches only tool events`);
        matcher = undefined;
      }
      for (const handler of group.hooks) {
        if (!isObject(handler) || handler.type !== "command") {
          skipped.push(`${options.source}: a ${event} handler of type ${isObject(handler) ? JSON.stringify(handler.type) : "unknown"} is not supported; only command handlers are`);
          continue;
        }
        if (typeof handler.command !== "string" || !handler.command.trim()) { skipped.push(`${options.source}: a ${event} command handler has no command`); continue; }
        const command = handler.command;
        const seconds = typeof handler.timeout === "number" && handler.timeout > 0 ? handler.timeout : DEFAULT_TIMEOUT_S;
        const run: HookHandler = async (payload, signal) => {
          const answer = await runCommandHook(command, claudePayload(payload, options.cwd) as HookPayload, {
            cwd: options.cwd, timeoutMs: seconds * 1000, env: environment, ...(signal ? { signal } : {}),
          });
          if (answer && answer.input !== undefined) return { ...answer, input: renameFields(answer.input, FIELD_FROM_CLAUDE) } as HookResult;
          return answer;
        };
        disposers.push(bus.on(event as HookEvent, run, { ...(matcher !== undefined ? { matcher } : {}), name: `${options.source}: ${command}` }));
        result.count++;
      }
    }
  }
  return result;
}

// ── module handlers ────────────────────────────────────────────────────────

/** One handler in a hook module, optionally limited to some tools. */
export type ModuleHookEntry = HookHandler | { matcher?: string; handler: HookHandler };
/** What a `.lether/hooks/*.ts` file exports, as its default export or as named exports per event. */
export type ModuleHooks = Partial<Record<HookEvent, ModuleHookEntry | ModuleHookEntry[]>>;

/** Identity, for type checking a hook module: `export default defineHooks({ PreToolUse: … })`. */
export function defineHooks(hooks: ModuleHooks): ModuleHooks {
  return hooks;
}

export interface HookModuleFile {
  /** Absolute path. */
  path: string;
  /** Relative to the directory that holds `.lether`, with forward slashes. */
  name: string;
  /** sha256 of the content. */
  hash: string;
}

const MODULE_EXTENSIONS = /\.(?:ts|mts|js|mjs)$/;
/** A file directly in `.lether/hooks` that is loaded as a hook module. */
export const HOOK_MODULE_FILE = /^(?!.*\.d\.ts$).*\.(?:ts|mts|js|mjs)$/;

/**
 * The trust item name for everything under a hook or tool folder other than
 * its entry modules: what those modules can import. `folder` is relative to
 * the base, such as `.lether/hooks`.
 */
export const treeItemName = (folder: string): string => `${folder}/**`;

/** The hash of what entry modules in `tree` can import, as the trust item for `folder` records it. */
export function treeSupport(tree: CodeTree, entries: RegExp): { hash: string; count: number } | undefined {
  return supportHash(tree, entryNames(tree, entries));
}

/** The hook modules in `<base>/.lether/hooks/`, by name. */
export function listHookModules(base: string): HookModuleFile[] {
  const dir = join(base, ".lether", "hooks");
  if (!existsSync(dir)) return [];
  const files: HookModuleFile[] = [];
  for (const entry of readdirSync(dir).sort()) {
    if (!MODULE_EXTENSIONS.test(entry) || entry.endsWith(".d.ts")) continue;
    const path = join(dir, entry);
    try {
      if (!statSync(path).isFile()) continue;
      files.push({ path, name: relative(base, path).split("\\").join("/"), hash: sha256(readFileSync(path)) });
    } catch { /* vanished between listing and reading */ }
  }
  return files;
}

function entriesOf(value: unknown): ModuleHookEntry[] | undefined {
  const list = Array.isArray(value) ? value : [value];
  const ok = list.every((entry) => typeof entry === "function" || (isObject(entry) && typeof entry.handler === "function"));
  return ok ? (list as ModuleHookEntry[]) : undefined;
}

/**
 * Import hook modules and register what they export. `expect` pins each
 * file to the content hash the user trusted: a file whose content differs
 * by the time it is imported is skipped. The hash is in the import URL, so
 * a changed file is never served from the module cache under an old name.
 */
export async function registerHookModules(
  bus: HookBus,
  files: ReadonlyArray<HookModuleFile>,
  options: { source: string; expect?: ReadonlyMap<string, string> },
): Promise<Registered> {
  const disposers: Array<() => void> = [];
  const skipped: string[] = [];
  const result: Registered = { count: 0, skipped, dispose: () => { for (const undo of disposers.splice(0)) undo(); } };
  for (const file of files) {
    let hash: string;
    const folder = dirname(file.name);
    // Pinned: the whole folder is read and checked just before the import, which leaves only
    // the moment between that read and Node's. Importing a copy of the hashed bytes would close
    // it, but a copy elsewhere loses the project's node_modules and tsconfig, which resolve from
    // the file's own location, and a copy inside the repository would litter it.
    const tree = options.expect ? readCodeTree(dirname(file.path)) : undefined;
    try { hash = tree?.files.get(basename(file.path))?.hash ?? sha256(readFileSync(file.path)); } catch { skipped.push(`${options.source}: ${file.name} could not be read`); continue; }
    const pinned = options.expect?.get(file.name);
    if (options.expect && pinned !== hash) { skipped.push(`${options.source}: ${file.name} changed since the project was trusted; it was not loaded`); continue; }
    if (tree && options.expect) {
      const support = treeSupport(tree, HOOK_MODULE_FILE)?.hash;
      if (options.expect.get(treeItemName(folder)) !== support) {
        skipped.push(`${options.source}: ${file.name} not loaded: files under ${folder} that it can import changed since the project was trusted`);
        continue;
      }
      const refused = refusal(tree, file.path, file.name, folder);
      if (refused) { skipped.push(`${options.source}: ${refused}`); continue; }
    }
    let loaded: Record<string, unknown>;
    try {
      loaded = await import(`${pathToFileURL(file.path).href}?sha=${hash.slice(0, 16)}`) as Record<string, unknown>;
    } catch (cause) {
      skipped.push(`${options.source}: ${file.name} failed to load: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`);
      continue;
    }
    const declared: Record<string, unknown> = { ...(isObject(loaded.default) ? loaded.default : {}) };
    for (const [key, value] of Object.entries(loaded)) if (key !== "default") declared[key] = value;
    let found = 0;
    for (const [event, value] of Object.entries(declared)) {
      if (!EVENTS.has(event)) continue;
      const entries = entriesOf(value);
      if (!entries) { skipped.push(`${options.source}: ${file.name} exports ${event}, which is not a handler`); continue; }
      for (const entry of entries) {
        const handler = typeof entry === "function" ? entry : entry.handler;
        const matcher = typeof entry === "function" ? undefined : entry.matcher;
        disposers.push(bus.on(event as HookEvent, handler, { ...(matcher ? { matcher } : {}), name: `${options.source}: ${file.name} ${event}` }));
        found++;
      }
    }
    if (!found) skipped.push(`${options.source}: ${file.name} exports no handler for any event`);
    result.count += found;
  }
  return result;
}
