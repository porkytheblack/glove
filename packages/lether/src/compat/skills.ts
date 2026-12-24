/**
 * Agent Skills (`<dir>/SKILL.md` with YAML frontmatter) as a Glove
 * `SkillReader`, with progressive disclosure: the listing names and
 * describes each skill, a read returns the body, and a bundled file is
 * read by its path inside the skill's directory. Scripts are never loaded:
 * the directory is given so the agent runs them through `shell`.
 */
import type { SkillReadResult, SkillReader, SkillSummary } from "glove-core";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  CONFIG_DIRS, SCOPE_RANK, asBoolean, asString, clip, confined, firstParagraph, isDirectory, listDir,
  parseFrontmatter, readText, shownPath, stringList, walkFiles, type IgnoredKey, type Origin, type Scope,
} from "./files.js";
import type { InstalledPlugin } from "./plugins.js";

export interface SkillEntry {
  /** The name it is read by; `plugin:name` for a plugin's skill. */
  name: string;
  description: string;
  /** Absolute path of the skill's directory. */
  dir: string;
  origin: Origin;
  /** Kept out of the listing (`disable-model-invocation`), still readable by name. */
  hidden: boolean;
  /** Can be run as `/name` (`user-invocable`, default true). */
  userInvocable: boolean;
  argumentHint?: string;
  /** Globs: the skill is listed only while the agent works on matching files. */
  paths?: string[];
  /** `context: fork`, with the `agent` kind it names. */
  fork?: { agent?: string };
  /** Frontmatter keys read but not acted on, for doctor. */
  ignored: IgnoredKey[];
}

export interface SkillRoot {
  dir: string;
  origin: Origin;
}

export interface DiscoverOptions {
  root: string;
  home: string;
  /** Enabled plugins whose skills are included. */
  plugins?: ReadonlyArray<InstalledPlugin>;
  /** Only these scopes. Default all. */
  scopes?: ReadonlyArray<Scope>;
}

/** The project and user directories to look in, per the options' scopes. */
export function localBases(options: DiscoverOptions): Array<readonly ["project" | "user", string]> {
  const scopes = options.scopes ?? ["project", "user", "plugin"];
  return ([["project", options.root], ["user", options.home]] as const).filter(([scope]) => scopes.includes(scope));
}

function wantsPlugins(options: DiscoverOptions): boolean {
  return (options.scopes ?? ["plugin"]).includes("plugin");
}

export interface SkillSet {
  skills: SkillEntry[];
  /** Name clashes and unreadable files, for the user. */
  warnings: string[];
}

/** Frontmatter keys of the Agent Skills spec and of Claude Code that are read or knowingly kept. */
const SPEC_KEYS = new Set(["name", "description", "license", "compatibility", "metadata"]);
const HONOURED_KEYS = new Set(["disable-model-invocation", "user-invocable", "argument-hint", "paths", "context", "agent"]);
const IGNORED_REASONS: Record<string, string> = {
  "allowed-tools": "Lether's permission rules decide which tools run; a skill cannot widen or pre-approve them.",
  model: "A skill cannot change the model; start a thread on another model with the agent tool instead.",
  effort: "A skill cannot change the reasoning effort.",
  hooks: "Hooks declared in a skill are not registered; put them in settings or a plugin's hooks.json.",
  "when_to_use": "Not part of Lether's listing; put it in the description.",
};

const NAME = /^[a-z0-9][a-z0-9._-]*$/i;

/** Where skills are looked for, nearest scope first, and within a scope the winning directory first. */
export function skillRoots(options: DiscoverOptions): SkillRoot[] {
  const roots: SkillRoot[] = [];
  for (const [scope, base] of localBases(options)) {
    for (const dir of [...CONFIG_DIRS].reverse()) roots.push({ dir: join(base, dir, "skills"), origin: { scope, dir: join(base, dir, "skills") } });
  }
  for (const plugin of wantsPlugins(options) ? options.plugins ?? [] : []) {
    for (const dir of pluginSkillDirs(plugin)) roots.push({ dir, origin: { scope: "plugin", plugin: plugin.name, pluginDir: plugin.dir, dir } });
  }
  return roots;
}

export function pluginSkillDirs(plugin: InstalledPlugin): string[] {
  const dirs = [join(plugin.dir, "skills"), ...(plugin.manifest.skills ?? []).map((path) => join(plugin.dir, path))];
  return [...new Set(dirs)];
}

/** Read one skill directory. Returns undefined when it has no SKILL.md. */
export async function readSkill(dir: string, origin: Origin, warnings: string[] = []): Promise<SkillEntry | undefined> {
  const text = await readText(join(dir, "SKILL.md"));
  if (text === undefined) return undefined;
  const { data, body, error } = parseFrontmatter(text);
  const where = join(dir, "SKILL.md");
  if (error) warnings.push(`${where}: the frontmatter could not be read (${error}); using the directory name and first paragraph.`);
  const dirName = basename(dir);
  let name = asString(data.name) ?? dirName;
  if (!NAME.test(name)) {
    warnings.push(`${where}: "${name}" is not a valid skill name; using ${dirName}.`);
    name = dirName;
  } else if (name !== dirName) {
    warnings.push(`${where}: the skill is named ${name} but its directory is ${dirName}; the name in the file is used.`);
  }
  if (origin.plugin) name = `${origin.plugin}:${name}`;
  let description = asString(data.description);
  if (!description) {
    description = firstParagraph(body) || `Skill ${name}.`;
    warnings.push(`${where}: no description; the first paragraph is used.`);
  }
  const ignored: IgnoredKey[] = [];
  for (const key of Object.keys(data)) {
    if (SPEC_KEYS.has(key) || HONOURED_KEYS.has(key)) continue;
    ignored.push({ key, reason: IGNORED_REASONS[key] ?? "Unknown frontmatter key." });
  }
  const entry: SkillEntry = {
    name,
    description: clip(description, 1024),
    dir,
    origin,
    hidden: asBoolean(data["disable-model-invocation"]) === true,
    userInvocable: asBoolean(data["user-invocable"]) !== false,
    ignored,
  };
  const hint = asString(data["argument-hint"]);
  if (hint) entry.argumentHint = hint;
  const paths = stringList(data.paths);
  if (paths?.length) entry.paths = paths;
  if (asString(data.context) === "fork") {
    const agent = asString(data.agent);
    entry.fork = agent ? { agent } : {};
  } else if (data.context !== undefined) {
    ignored.push({ key: "context", reason: `context: ${String(data.context)} is not one Lether knows; only fork is.` });
  }
  return entry;
}

/**
 * Find every skill. On a name clash the nearest scope wins (project over
 * user over plugin; within a scope `.lether` over `.claude` over `.agents`)
 * and a warning says which was shadowed.
 */
export async function discoverSkills(options: DiscoverOptions): Promise<SkillSet> {
  const warnings: string[] = [];
  const byName = new Map<string, SkillEntry>();
  for (const root of skillRoots(options)) {
    if (!(await isDirectory(root.dir))) continue;
    for (const child of await listDir(root.dir)) {
      if (child.startsWith(".")) continue;
      const dir = join(root.dir, child);
      if (!(await isDirectory(dir))) continue;
      const skill = await readSkill(dir, root.origin, warnings);
      if (!skill) continue;
      const kept = byName.get(skill.name);
      if (kept) {
        warnings.push(`Skill ${skill.name} in ${skill.dir} is shadowed by the one in ${kept.dir} (${kept.origin.scope} wins over ${skill.origin.scope}).`);
        continue;
      }
      byName.set(skill.name, skill);
    }
  }
  const skills = [...byName.values()].sort((a, b) => SCOPE_RANK[a.origin.scope] - SCOPE_RANK[b.origin.scope] || a.name.localeCompare(b.name));
  return { skills, warnings };
}

// ── the reader ───────────────────────────────────────────────────────────

const MAX_FILE_BYTES = 256 * 1024;
const MAX_LISTED_FILES = 60;

/** A bundled file the reader will not hand to the model, with why. */
export class SkillReadError extends Error {}

function isScript(rel: string): boolean {
  return rel.startsWith("scripts/");
}

/** Body text as the model reads it: Claude Code's variables filled, inline commands flagged. */
export function prepareSkillBody(body: string, dir: string, origin: Origin): string {
  let text = body.replaceAll("${CLAUDE_SKILL_DIR}", dir);
  if (origin.pluginDir) text = text.replaceAll("${CLAUDE_PLUGIN_ROOT}", origin.pluginDir);
  return text;
}

const INLINE_COMMAND = /(^|[\s(])!`([^`\n]+)`/g;

/**
 * Lether's `SkillReader`. Reads go to disk each time, so an edited skill is
 * read as it is now. `root` is the project root, for how paths are shown.
 */
export class LetherSkillReader implements SkillReader {
  private readonly byName: Map<string, SkillEntry>;

  constructor(readonly skills: ReadonlyArray<SkillEntry>, private readonly root: string) {
    this.byName = new Map(skills.map((skill) => [skill.name, skill]));
  }

  get(name: string): SkillEntry | undefined {
    return this.byName.get(name);
  }

  /** The summaries for the listing; hidden ones are readable but not listed. */
  async list(): Promise<SkillSummary[]> {
    return this.skills.map((skill) => this.summary(skill));
  }

  summary(skill: SkillEntry): SkillSummary {
    return {
      name: skill.name,
      description: skill.description,
      path: shownPath(skill.dir, this.root),
      // Path-limited skills appear in the per-step context block instead, when they apply.
      hidden: skill.hidden || skill.paths !== undefined,
      ...(skill.origin.scope === "project" ? { priority: 1 } : {}),
    };
  }

  async files(skill: SkillEntry): Promise<string[]> {
    return walkFiles(skill.dir, { maxFiles: 400, skip: (rel) => rel === "SKILL.md" });
  }

  async read(name: string, section?: string): Promise<SkillReadResult | null> {
    const skill = this.byName.get(name);
    if (!skill) return null;
    const all = await this.files(skill);
    const readable = all.filter((rel) => !isScript(rel));
    const scripts = all.filter(isScript);
    const base: Omit<SkillReadResult, "content"> = {
      name: skill.name,
      description: skill.description,
      path: shownPath(skill.dir, this.root),
      ...(readable.length ? { available_sections: readable.slice(0, MAX_LISTED_FILES) } : {}),
    };
    if (section) {
      const content = await this.readBundled(skill, section, all);
      if (content === undefined) return null;
      return { ...base, section, content };
    }
    const text = await readText(join(skill.dir, "SKILL.md"));
    if (text === undefined) throw new SkillReadError(`The skill ${name} was removed from ${shownPath(skill.dir, this.root)} since the session started.`);
    const notes: string[] = [];
    let body = prepareSkillBody(parseFrontmatter(text).body, skill.dir, skill.origin);
    const inline = [...body.matchAll(INLINE_COMMAND)].map((match) => match[2]!);
    if (inline.length) {
      body = body.replace(INLINE_COMMAND, (_all, lead: string, command: string) => `${lead}\`${command}\``);
      notes.push(`This skill embeds commands whose output it expects (${inline.map((command) => `\`${command}\``).join(", ")}). They were not run. Run any you need with the shell tool.`);
    }
    if (scripts.length) {
      notes.push(`Scripts in this skill are not shown. Run them with the shell tool from ${shownPath(skill.dir, this.root)}: ${scripts.slice(0, 20).join(", ")}${scripts.length > 20 ? ", …" : ""}.`);
    }
    if (readable.length > MAX_LISTED_FILES) notes.push(`${readable.length - MAX_LISTED_FILES} more bundled files are not listed; read one by its path as the section.`);
    if (skill.fork) {
      notes.push(`This skill is meant to run in a separate thread. To follow it, start one with the agent tool: { agent: "${skill.fork.agent && skill.fork.agent !== "general-purpose" ? skill.fork.agent : "self"}", context: "fork", goal: "Follow the skill ${skill.name}: …" }.`);
    }
    const content = notes.length ? `${body.trimEnd()}\n\n<skill-notes>\n${notes.join("\n")}\n</skill-notes>` : body;
    return { ...base, content };
  }

  /** A file bundled with the skill, by its path inside the skill's directory. */
  private async readBundled(skill: SkillEntry, section: string, all: string[]): Promise<string | undefined> {
    const clean = section.replace(/\\/g, "/").replace(/^\.\/+/, "");
    // Core's in-memory reader names sections without the extension ("api-reference"); accept that too.
    const candidates = [clean, `${clean}.md`, ...all.filter((rel) => rel.replace(/\.md$/, "") === clean || basename(rel, ".md") === clean)];
    for (const rel of [...new Set(candidates)]) {
      if (rel === "SKILL.md") continue;
      const path = await confined(skill.dir, rel);
      if (!path) continue;
      if (isScript(rel)) throw new SkillReadError(`${rel} is a script of the skill ${skill.name}. Scripts are not loaded into context; run it with the shell tool from ${shownPath(skill.dir, this.root)}.`);
      const bytes = await readFile(path).catch(() => undefined);
      if (!bytes) continue;
      if (bytes.subarray(0, 8000).includes(0)) throw new SkillReadError(`${rel} in the skill ${skill.name} is a binary file. Use its path, ${shownPath(path, this.root)}, with the shell tool if you need it.`);
      if (bytes.length > MAX_FILE_BYTES) {
        return `${bytes.subarray(0, MAX_FILE_BYTES).toString("utf8")}\n… ${bytes.length - MAX_FILE_BYTES} more bytes not shown; the file is at ${shownPath(path, this.root)}.`;
      }
      return bytes.toString("utf8");
    }
    if (/(^|\/)\.\.(\/|$)/.test(clean) || clean.startsWith("/")) {
      throw new SkillReadError(`${section} is outside the skill ${skill.name}. Only files inside its directory can be read this way.`);
    }
    return undefined;
  }
}

/**
 * Skills whose `paths` match a file the agent is working on, rendered for
 * the per-step context block; undefined when none do.
 */
export function pathSkillsBlock(skills: ReadonlyArray<SkillEntry>, focus: ReadonlyArray<string>, match: (pattern: string, path: string) => boolean): string | undefined {
  const lines: string[] = [];
  for (const skill of skills) {
    if (!skill.paths || skill.hidden) continue;
    if (!focus.some((file) => skill.paths!.some((pattern) => match(pattern, file)))) continue;
    lines.push(`  <skill name="${skill.name.replace(/"/g, "&quot;")}">${skill.description.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</skill>`);
  }
  if (!lines.length) return undefined;
  return `<skills-for-these-files hint="read one with glove_read_skill">\n${lines.join("\n")}\n</skills-for-these-files>`;
}
