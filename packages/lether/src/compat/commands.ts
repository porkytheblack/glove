/**
 * Slash commands: `.claude/commands/*.md` and friends, plus skills a user
 * may invoke, turned into prompt text with arguments substituted.
 *
 * A surface calls `expandCommand` on what the user typed before handing it
 * to `Lether.run`. Inline commands (`!`cmd``) are never run here: for a
 * trusted source they come back as a list for the caller to run through
 * the gateway, and `applyShellOutputs` puts their output in place.
 */
import { randomBytes } from "node:crypto";
import { basename, extname, join, relative, sep } from "node:path";
import {
  CONFIG_DIRS, SCOPE_RANK, asString, clip, firstParagraph, isDirectory, isFile, isTrusted, listDir,
  parseFrontmatter, readText, type IgnoredKey, type Origin, type Trust,
} from "./files.js";
import type { InstalledPlugin } from "./plugins.js";
import { discoverSkills, localBases, prepareSkillBody, type DiscoverOptions, type SkillEntry } from "./skills.js";

export interface CommandEntry {
  /** What follows the slash; `plugin:name` for a plugin's command. */
  name: string;
  description: string;
  argumentHint?: string;
  /** The Markdown file: a command file or a skill's SKILL.md. */
  file: string;
  origin: Origin;
  kind: "command" | "skill";
  /** The subdirectory a command file sits in, shown with its description. */
  namespace?: string;
  ignored: IgnoredKey[];
}

const COMMAND_KEYS = new Set(["description", "argument-hint", "disable-model-invocation", "name"]);
const COMMAND_IGNORED: Record<string, string> = {
  "allowed-tools": "Lether's permission rules decide which tools run; a command cannot pre-approve them.",
  model: "A command cannot change the model.",
};

function commandRoots(options: DiscoverOptions): Array<{ dir: string; origin: Origin }> {
  const roots: Array<{ dir: string; origin: Origin }> = [];
  for (const [scope, base] of localBases(options)) {
    for (const dir of [...CONFIG_DIRS].reverse()) {
      if (dir === ".agents") continue;
      roots.push({ dir: join(base, dir, "commands"), origin: { scope, dir: join(base, dir, "commands") } });
    }
  }
  for (const plugin of (options.scopes ?? ["plugin"]).includes("plugin") ? options.plugins ?? [] : []) {
    for (const dir of pluginCommandPaths(plugin)) roots.push({ dir, origin: { scope: "plugin", plugin: plugin.name, pluginDir: plugin.dir, dir } });
  }
  return roots;
}

export function pluginCommandPaths(plugin: InstalledPlugin): string[] {
  return [...new Set([join(plugin.dir, "commands"), ...(plugin.manifest.commands ?? []).map((path) => join(plugin.dir, path))])];
}

async function markdownFiles(path: string, depth = 0): Promise<string[]> {
  if (await isFile(path)) return extname(path) === ".md" ? [path] : [];
  if (depth > 3 || !(await isDirectory(path))) return [];
  const out: string[] = [];
  for (const child of await listDir(path)) {
    if (child.startsWith(".")) continue;
    out.push(...(await markdownFiles(join(path, child), depth + 1)));
  }
  return out;
}

/** Read one command file. */
export async function readCommandFile(file: string, origin: Origin, warnings: string[] = []): Promise<CommandEntry | undefined> {
  const text = await readText(file);
  if (text === undefined) return undefined;
  const { data, body, error } = parseFrontmatter(text);
  if (error) warnings.push(`${file}: the frontmatter could not be read (${error}).`);
  const local = basename(file, ".md");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(local)) { warnings.push(`${file}: "${local}" cannot be a command name.`); return undefined; }
  const name = origin.plugin ? `${origin.plugin}:${local}` : local;
  const sub = relative(origin.dir, join(file, "..")).split(sep).join("/");
  const ignored: IgnoredKey[] = [];
  for (const key of Object.keys(data)) {
    if (COMMAND_KEYS.has(key)) continue;
    ignored.push({ key, reason: COMMAND_IGNORED[key] ?? "Unknown frontmatter key." });
  }
  const entry: CommandEntry = {
    name,
    description: clip(asString(data.description) ?? (firstParagraph(body) || `Command ${name}.`), 300),
    file,
    origin,
    kind: "command",
    ignored,
  };
  const hint = asString(data["argument-hint"]);
  if (hint) entry.argumentHint = hint;
  if (sub && !sub.startsWith("..")) entry.namespace = sub;
  return entry;
}

export interface CommandSet {
  commands: CommandEntry[];
  warnings: string[];
}

/**
 * Every command a user can type. Nearest scope wins on a clash; within one
 * scope a skill wins over a command file of the same name.
 */
export async function discoverCommands(options: DiscoverOptions & { skills?: ReadonlyArray<SkillEntry> }): Promise<CommandSet> {
  const warnings: string[] = [];
  const found: CommandEntry[] = [];
  const skills = options.skills ?? (await discoverSkills(options)).skills;
  for (const skill of skills) {
    if (!skill.userInvocable) continue;
    found.push({
      name: skill.name, description: skill.description, file: join(skill.dir, "SKILL.md"), origin: skill.origin, kind: "skill", ignored: [],
      ...(skill.argumentHint ? { argumentHint: skill.argumentHint } : {}),
    });
  }
  for (const root of commandRoots(options)) {
    for (const file of await markdownFiles(root.dir)) {
      const entry = await readCommandFile(file, root.origin, warnings);
      if (entry) found.push(entry);
    }
  }
  // Stable sort: scope first, skills before command files, then discovery order (nearest directory first).
  const ordered = found
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => SCOPE_RANK[a.entry.origin.scope] - SCOPE_RANK[b.entry.origin.scope] || (a.entry.kind === b.entry.kind ? 0 : a.entry.kind === "skill" ? -1 : 1) || a.index - b.index)
    .map(({ entry }) => entry);
  const byName = new Map<string, CommandEntry>();
  for (const entry of ordered) {
    const kept = byName.get(entry.name);
    if (kept) { warnings.push(`Command /${entry.name} in ${entry.file} is shadowed by ${kept.file}.`); continue; }
    byName.set(entry.name, entry);
  }
  return { commands: [...byName.values()], warnings };
}

/** Split arguments on whitespace, keeping quoted runs together. */
export function splitArguments(text: string): string[] {
  const out: string[] = [];
  const pattern = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  for (const match of text.matchAll(pattern)) out.push(match[1] !== undefined ? match[1].replace(/\\(.)/g, "$1") : match[2] ?? match[3]!);
  return out;
}

/**
 * Fill `$ARGUMENTS`, `$ARGUMENTS[n]` (from 0) and `$1`, `$2`… (from 1).
 * When the body uses none of them, the arguments are appended, as Claude
 * Code does, so they are never silently dropped.
 */
export function substituteArguments(body: string, raw: string): string {
  const args = splitArguments(raw);
  let used = false;
  // One pass, so a `$2` inside the user's own arguments is not substituted again.
  let text = body.replace(/\$ARGUMENTS\[(\d+)\]|\$ARGUMENTS\b|\$([1-9]\d*)\b/g, (_all, zeroBased: string | undefined, oneBased: string | undefined) => {
    used = true;
    if (zeroBased !== undefined) return args[Number(zeroBased)] ?? "";
    if (oneBased !== undefined) return args[Number(oneBased) - 1] ?? "";
    return raw;
  });
  if (!used && raw.trim()) text = `${text.trimEnd()}\n\nARGUMENTS: ${raw}`;
  return text;
}

export interface ShellRequest {
  /** The placeholder in `prompt` that the command's output replaces. */
  id: string;
  command: string;
}

export interface CommandExpansion {
  command: CommandEntry;
  /** The arguments as typed. */
  arguments: string;
  /** The text to give `Lether.run`, after `applyShellOutputs` when `shell` is not empty. */
  prompt: string;
  /** Commands the caller must run through the gateway (trusted sources only). */
  shell: ShellRequest[];
  /** Inline commands left unrun because the source is not trusted. */
  notRun: string[];
}

export interface ExpandOptions extends DiscoverOptions {
  /** Which sources may have their inline commands run. Default: none. */
  trusted?: Trust;
  /** Commands already discovered, to skip reading the disk again. */
  commands?: ReadonlyArray<CommandEntry>;
}

const INLINE_COMMAND = /(^|[\s(])!`([^`\n]+)`/g;
const MAX_PROMPT = 64 * 1024;

/** Find the command `name` names: exact, or a plugin's command by its short name when only one plugin has it. */
export function findCommand(commands: ReadonlyArray<CommandEntry>, name: string): CommandEntry | undefined {
  const exact = commands.find((entry) => entry.name === name);
  if (exact) return exact;
  if (name.includes(":")) return undefined;
  const short = commands.filter((entry) => entry.origin.scope === "plugin" && entry.name.slice(entry.name.indexOf(":") + 1) === name);
  return short.length === 1 ? short[0] : undefined;
}

/**
 * Turn `/name arg1 arg2` into the prompt for `Lether.run`. Undefined when
 * the text is not a slash command, or names none that exists.
 */
export async function expandCommand(text: string, options: ExpandOptions): Promise<CommandExpansion | undefined> {
  const match = /^\s*\/([A-Za-z0-9][A-Za-z0-9._:-]*)(?:[ \t]+([\s\S]*))?\s*$/.exec(text);
  if (!match) return undefined;
  const commands = options.commands ?? (await discoverCommands(options)).commands;
  const command = findCommand(commands, match[1]!);
  if (!command) return undefined;
  const raw = (match[2] ?? "").trim();
  const source = await readText(command.file);
  if (source === undefined) return undefined;
  let body = parseFrontmatter(source).body;
  if (command.kind === "skill") body = prepareSkillBody(body, join(command.file, ".."), command.origin);
  else if (command.origin.pluginDir) body = body.replaceAll("${CLAUDE_PLUGIN_ROOT}", command.origin.pluginDir);
  // Inline commands are taken out before the arguments go in, so neither
  // typed text nor an argument can become a command, and a command's text
  // is exactly what the file says.
  const trusted = isTrusted(options.trusted, command.origin);
  const shell: ShellRequest[] = [];
  const notRun: string[] = [];
  const nonce = randomBytes(6).toString("hex");
  body = body.replace(INLINE_COMMAND, (_all, lead: string, inline: string) => {
    if (!trusted) {
      notRun.push(inline);
      return `${lead}\`${inline}\` (not run: this command comes from a source that is not trusted)`;
    }
    const id = `[[lether-shell-${nonce}-${shell.length + 1}]]`;
    shell.push({ id, command: inline });
    return `${lead}${id}`;
  });
  body = substituteArguments(body, raw);
  if (body.length > MAX_PROMPT) body = `${body.slice(0, MAX_PROMPT)}\n… the command file is longer than ${MAX_PROMPT} characters; the rest is left out.`;
  return { command, arguments: raw, prompt: body.trim(), shell, notRun };
}

/**
 * Put each inline command's output in place. `outputs` maps a request's id
 * to its output; one left out is marked as not run.
 */
export function applyShellOutputs(expansion: CommandExpansion, outputs: Record<string, string>): string {
  let text = expansion.prompt;
  for (const request of expansion.shell) {
    const output = outputs[request.id];
    text = text.replaceAll(request.id, output !== undefined ? `\n\`\`\`\n$ ${request.command}\n${output.trimEnd()}\n\`\`\`\n` : `\`${request.command}\` (not run)`);
  }
  return text;
}
