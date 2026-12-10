/**
 * Instruction files: AGENTS.md and CLAUDE.md, from the project root and its
 * ancestors at start, and from subdirectories the first time the agent
 * works under them.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { IGloveBuilder } from "glove-core";
import type { Session } from "../session.js";
import type { LetherThread } from "../threads.js";

export const INSTRUCTION_NAMES = ["AGENTS.md", "CLAUDE.md"] as const;
const MAX_IMPORT_DEPTH = 5;
const MAX_FILE_CHARS = 40_000;
const MAX_TOTAL_CHARS = 120_000;
const MAX_NESTED_DIRS = 500;
const MAX_WALK_ENTRIES = 50_000;

export interface InstructionFile {
  /** For display: relative to the root inside the project, `~/…` under home, absolute otherwise. */
  path: string;
  absolute: string;
  /** The file whose `@path` import brought this one in. */
  importedBy?: string;
}

export interface LoadedInstructions {
  /** Ready for the system prompt: each file in its own block, outermost first. */
  text: string;
  files: InstructionFile[];
  /** Duplicates dropped, imports refused, files cut short. */
  notes: string[];
}

interface Context {
  root: string;
  home: string;
  seen: Set<string>;
  files: InstructionFile[];
  notes: string[];
  blocks: string[];
  total: number;
}

function real(path: string): string {
  try { return realpathSync(path); } catch { return resolve(path); }
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

export function displayPath(root: string, home: string, path: string): string {
  if (inside(root, path)) return relative(root, path).split(sep).join("/") || ".";
  if (inside(home, path)) return `~/${relative(home, path).split(sep).join("/")}`;
  return path;
}

function readText(path: string): string | undefined {
  try { return statSync(path).isFile() ? readFileSync(path, "utf8") : undefined; } catch { return undefined; }
}

const FILLER = new Set([
  "see", "read", "follow", "refer", "to", "the", "in", "at", "for", "this", "project", "repository", "repo", "please",
  "first", "file", "instructions", "rules", "guidelines", "are", "is", "all", "here", "of", "and", "agent", "agents",
  "claude", "moved", "lives", "live", "kept", "it", "they", "them", "our", "its", "use",
]);

/**
 * True when a file does nothing but send the reader to `other`: "@AGENTS.md",
 * "See AGENTS.md.", a link to it. Headings and HTML comments do not count;
 * any word beyond a short list of connecting words does.
 */
export function onlyPointsAt(text: string, other: string): boolean {
  const body = text.replace(/<!--[\s\S]*?-->/g, "").split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("#")).join(" ");
  if (!body || body.length > 200) return false;
  const name = other.toLowerCase();
  const lower = body.toLowerCase();
  if (!lower.includes(name)) return false;
  const rest = lower
    .replace(/\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/@?(?:\.\/)?[\w./-]*\.md\b/g, (file) => (file.endsWith(name) ? " " : " otherfile "))
    .split(/[^a-z]+/)
    .filter(Boolean);
  return rest.every((word) => FILLER.has(word));
}

/** `@path` references outside code, with the text position of each. */
function importsIn(text: string): string[] {
  const found: string[] = [];
  let fenced = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const prose = line.replace(/`[^`]*`/g, "");
    for (const match of prose.matchAll(/(?:^|[\s(])@((?:~\/|\.{1,2}\/|\/)?[\w.\-/]+)/g)) {
      const target = match[1]!.replace(/[.,;:]+$/, "");
      // A bare word is a mention (@someone), not a file.
      if (target.includes("/") || target.includes(".")) found.push(target);
    }
  }
  return found;
}

function add(ctx: Context, absolute: string, text: string, importedBy: string | undefined, depth: number): void {
  const key = real(absolute);
  if (ctx.seen.has(key)) return;
  ctx.seen.add(key);
  const path = displayPath(ctx.root, ctx.home, absolute);
  let body = text.trim();
  if (body.length > MAX_FILE_CHARS) { body = `${body.slice(0, MAX_FILE_CHARS)}\n[cut: the file is longer than ${MAX_FILE_CHARS} characters]`; ctx.notes.push(`${path} was cut to ${MAX_FILE_CHARS} characters`); }
  if (ctx.total + body.length > MAX_TOTAL_CHARS) { ctx.notes.push(`${path} was left out: instruction files passed ${MAX_TOTAL_CHARS} characters in all`); return; }
  ctx.total += body.length;
  ctx.files.push({ path, absolute, ...(importedBy ? { importedBy } : {}) });
  ctx.blocks.push(`<instructions file="${path}"${importedBy ? ` imported-by="${importedBy}"` : ""}>\n${body}\n</instructions>`);
  for (const target of importsIn(text)) {
    const resolved = target.startsWith("~/") ? join(ctx.home, target.slice(2)) : isAbsolute(target) ? target : resolve(dirname(absolute), target);
    if (readText(resolved) === undefined) continue;
    if (!inside(ctx.root, real(resolved))) { ctx.notes.push(`${path}: the import @${target} leaves the project and was not followed`); continue; }
    if (depth >= MAX_IMPORT_DEPTH) { ctx.notes.push(`${path}: the import @${target} is deeper than ${MAX_IMPORT_DEPTH} levels and was not followed`); continue; }
    add(ctx, resolved, readText(resolved)!, path, depth + 1);
  }
}

/** One directory's files, with a pointer from one name to the other dropped. */
function directoryFiles(dir: string, notes: string[], show: (path: string) => string): Array<{ absolute: string; text: string }> {
  const present = INSTRUCTION_NAMES.map((name) => ({ name, absolute: join(dir, name), text: readText(join(dir, name)) }))
    .filter((entry): entry is { name: typeof INSTRUCTION_NAMES[number]; absolute: string; text: string } => entry.text !== undefined);
  if (present.length < 2) return present;
  const [agents, claude] = present as [typeof present[number], typeof present[number]];
  if (real(agents.absolute) === real(claude.absolute) || agents.text.trim() === claude.text.trim()) {
    notes.push(`${show(claude.absolute)} is the same as ${show(agents.absolute)}; read once`);
    return [agents];
  }
  if (onlyPointsAt(claude.text, "AGENTS.md")) { notes.push(`${show(claude.absolute)} only points at AGENTS.md; dropped`); return [agents]; }
  if (onlyPointsAt(agents.text, "CLAUDE.md")) { notes.push(`${show(agents.absolute)} only points at CLAUDE.md; dropped`); return [claude]; }
  return present;
}

function load(dirs: ReadonlyArray<string>, root: string, home: string): LoadedInstructions {
  const ctx: Context = { root: real(root), home: real(home), seen: new Set(), files: [], notes: [], blocks: [], total: 0 };
  for (const dir of dirs) {
    for (const file of directoryFiles(dir, ctx.notes, (path) => displayPath(ctx.root, ctx.home, path))) add(ctx, file.absolute, file.text, undefined, 0);
  }
  return { text: ctx.blocks.join("\n\n"), files: ctx.files, notes: ctx.notes };
}

/**
 * The project's instructions at start: AGENTS.md and CLAUDE.md in the root
 * and each ancestor up to the home directory (inclusive), outermost first.
 * A root outside the home directory contributes only its own files.
 */
export function loadInstructions(options: { root: string; home: string }): LoadedInstructions {
  const root = real(options.root);
  const home = real(options.home);
  const dirs = [root];
  if (inside(home, root)) {
    for (let dir = root; dir !== home;) {
      dir = dirname(dir);
      dirs.unshift(dir);
    }
  }
  return load(dirs, root, home);
}

/** One subdirectory's instructions, imports confined to the project. */
export function loadDirectoryInstructions(options: { root: string; home: string; dir: string }): LoadedInstructions {
  return load([resolve(options.root, options.dir)], options.root, options.home);
}

/**
 * Subdirectories (relative, forward slashes) that hold their own instruction
 * files. In a git repository this is what git would track or offer to
 * (ignored directories such as node_modules are skipped); otherwise a
 * bounded walk that skips hidden directories and node_modules.
 */
export function findNestedInstructionDirs(rootPath: string): { dirs: string[]; notes: string[] } {
  const root = real(rootPath);
  const notes: string[] = [];
  const dirs = new Set<string>();
  let listed: string[] | undefined;
  if (existsSync(join(root, ".git"))) {
    try {
      const out = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...INSTRUCTION_NAMES.map((name) => `:(glob)**/${name}`)], {
        cwd: root, stdio: ["ignore", "pipe", "ignore"], maxBuffer: 16 * 1024 * 1024,
      }).toString("utf8");
      listed = out.split("\0").filter(Boolean);
    } catch { /* not usable as a repository; walk instead */ }
  }
  if (!listed) {
    listed = [];
    let seen = 0;
    const walk = (dir: string, depth: number) => {
      if (depth > 12 || seen > MAX_WALK_ENTRIES) return;
      let entries;
      try { entries = readdirSync(join(root, dir), { withFileTypes: true }); } catch { return; }
      for (const entry of entries) {
        if (++seen > MAX_WALK_ENTRIES) { notes.push(`stopped looking for nested instruction files after ${MAX_WALK_ENTRIES} entries`); return; }
        const path = dir ? `${dir}/${entry.name}` : entry.name;
        if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") walk(path, depth + 1);
        else if (entry.isFile() && (INSTRUCTION_NAMES as ReadonlyArray<string>).includes(entry.name)) listed!.push(path);
      }
    };
    walk("", 0);
  }
  for (const path of listed) {
    const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    if (dir && existsSync(join(root, path))) dirs.add(dir);
  }
  const sorted = [...dirs].sort();
  if (sorted.length > MAX_NESTED_DIRS) notes.push(`${sorted.length} directories have instruction files; only the first ${MAX_NESTED_DIRS} are watched`);
  return { dirs: sorted.slice(0, MAX_NESTED_DIRS), notes };
}

interface ThreadState {
  entered: Set<string>;
  delivered: Set<string>;
}

/**
 * Nested instruction files, delivered when first entered. Each directory
 * gets a `history` context provider keyed on its file's path: it stays empty
 * until the session's focus set (files read or edited) reaches under the
 * directory, then returns the file's text, which Glove saves to the
 * conversation once and again only after compaction drops it.
 */
export class NestedInstructions {
  readonly dirs: ReadonlyArray<string>;
  readonly notes: string[];
  private readonly loaded = new Map<string, LoadedInstructions>();
  private readonly state = new Map<string, ThreadState>();

  constructor(private readonly root: string, private readonly home: string, found = findNestedInstructionDirs(root)) {
    this.dirs = found.dirs;
    this.notes = [...found.notes];
  }

  private load(dir: string): LoadedInstructions {
    let entry = this.loaded.get(dir);
    if (!entry) {
      entry = loadDirectoryInstructions({ root: this.root, home: this.home, dir });
      this.notes.push(...entry.notes);
      this.loaded.set(dir, entry);
    }
    return entry;
  }

  private stateFor(thread: LetherThread): ThreadState {
    let state = this.state.get(thread.id);
    if (!state) { state = { entered: new Set(), delivered: new Set() }; this.state.set(thread.id, state); }
    return state;
  }

  /** Mark directories the focus set has reached. Entering is permanent: the focus set forgets, the rules do not. */
  private update(session: Session, state: ThreadState): void {
    const focus = session.focusSet();
    for (const dir of this.dirs) {
      if (state.entered.has(dir)) continue;
      if (focus.some((path) => path.startsWith(`${dir}/`))) state.entered.add(dir);
    }
  }

  /** The primary file of a directory, which names its provider. */
  private keyFile(dir: string): string {
    return this.load(dir).files[0]?.path ?? `${dir}/AGENTS.md`;
  }

  mount(builder: IGloveBuilder, thread: LetherThread, session: Session): void {
    const state = this.stateFor(thread);
    for (const dir of this.dirs) {
      builder.addContextProvider(() => {
        this.update(session, state);
        if (!state.entered.has(dir)) return "";
        const loaded = this.load(dir);
        if (!loaded.text) return "";
        state.delivered.add(dir);
        return `Instructions for files under ${dir}/, in addition to the project's:\n${loaded.text}`;
      }, { delivery: "history", key: `instructions:${this.keyFile(dir)}` });
    }
  }

  /**
   * Files in force for a thread beyond the root's. A file entered during
   * the current request reaches the conversation with the next one, so it
   * is marked for the model to read now.
   */
  inForce(session: Session, thread: LetherThread): string[] {
    const state = this.stateFor(thread);
    this.update(session, state);
    const out: string[] = [];
    for (const dir of this.dirs) {
      if (!state.entered.has(dir)) continue;
      for (const file of this.load(dir).files) {
        out.push(state.delivered.has(dir) || file.importedBy ? file.path : `${file.path} (new: read it before changing files under ${dir}/)`);
      }
    }
    return out;
  }
}
