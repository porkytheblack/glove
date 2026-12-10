/**
 * Shell commands that only look: read-only inspection (`ls`, `cat`, `grep`,
 * `git status` …) and output filters at the end of a pipeline (`| tail -40`).
 *
 * The policy decides an inspection command as the reads of the files it would
 * open, by the rules the `read` tool obeys, so `cat .env` gets the verdict
 * `read .env` gets. Recognition is by allowlist: a flag, a word or a form not
 * listed here makes the command an ordinary command again, which asks.
 */
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { physicalPath, readRootOf, rootRelative, within as inside } from "./physical.js";

export { physicalRoots, readRootOf } from "./physical.js";

/** The environment a command runs with: what its name finds on PATH and what configuration it reads. */
export type CommandEnv = Readonly<Record<string, string | undefined>>;

/**
 * Where `path`, taken from the absolute directory `base`, leads as the kernel walks it: one
 * segment at a time, each link followed before a `..` after it is applied, so `link/..` is
 * the directory above the link's target, not the directory the link sits in. Segments that
 * do not exist yet are joined on (a write creates them). Undefined when a link loops or
 * cannot be read.
 */
export function physicalJoin(base: string, path: string): string | undefined {
  let current: string | undefined = isAbsolute(path) ? "/" : resolve(base);
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      current = physicalPath(current);
      if (current === undefined) return undefined;
      current = dirname(current);
      continue;
    }
    current = join(current, segment);
  }
  return physicalPath(current);
}

/** What the policy may ask about the file system to decide an inspection command. */
export interface PathProbe {
  /**
   * A path argument as root-relative paths: as written and, when a link inside the project
   * leads elsewhere, where it leads too. Undefined when it lies outside the root, or names
   * something other than a file or directory (a FIFO or device would hang the command).
   * A path inside one of the read roots is returned absolute (as written and as the file it
   * leads to), and only when what it leads to is inside that read root as well.
   */
  resolve(path: string, cwd: string): string[] | undefined;
  /** True for an existing directory (a path as `resolve` returns it). */
  isDirectory(path: string): boolean;
  /** True when something exists at the path (a path as `resolve` returns it). */
  exists(path: string): boolean;
  /** Every file under a directory, as `resolve` names paths; undefined when there are too many or a link is among them. */
  filesUnder(path: string): string[] | undefined;
  /** The names in a directory (a path as `resolve` returns it); undefined when it is not one or cannot be read. */
  entries(path: string): string[] | undefined;
  /** Files `git diff` can show: the index and HEAD. Undefined when git cannot say. */
  tracked(env?: CommandEnv): string[] | undefined;
  /**
   * Why a program name, run with `env`, might not be the system's own program
   * (found on PATH inside the project, through a relative PATH entry, or shadowed by an
   * exported function); undefined when it is.
   */
  programHazard(name: string, env: CommandEnv): string | undefined;
  /**
   * Why git, run from `cwd`, might run something the repository names (a repository
   * planted below the root, exec-capable keys in the repository's own configuration,
   * configuration included from the working tree, submodules); undefined when it would not.
   */
  gitHazard(cwd: string, env: CommandEnv): string | undefined;
}

/** Most entries a recursive search may cover before it is asked about instead. */
const WALK_LIMIT = 5000;

/** Builtins of bash: no PATH lookup, though an exported function can still stand in for one. */
const BUILTINS: ReadonlySet<string> = new Set(["cd", "pwd", "true", "false"]);

/**
 * Variables that name a file a program reads its configuration or its code
 * from. One that points into the project lets an edit change what an allowed
 * command does; a relative one points wherever the command runs.
 */
const FILE_VARIABLES: Readonly<Record<string, ReadonlyArray<string>>> = {
  "*": ["BASH_ENV", "ENV"],
  rg: ["RIPGREP_CONFIG_PATH"],
  file: ["MAGIC"],
  git: ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_SYSTEM", "GIT_CONFIG", "GIT_EXEC_PATH", "GIT_EXTERNAL_DIFF", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_ASKPASS", "GIT_SSH", "GIT_SSH_COMMAND", "GIT_PAGER", "PAGER"],
};
/** Variables that change what a program reads, whatever their value. */
const CHANGES_WHAT_IS_READ: Readonly<Record<string, ReadonlyArray<string>>> = {
  // With it, options after an operand are operands: "-n" in `cat a -n` would be a file.
  "*": ["POSIXLY_CORRECT"],
  // Old greps read options from it, -r and -f included.
  grep: ["GREP_OPTIONS"],
  // Another repository than the one the checks below looked at.
  git: ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_NAMESPACE"],
};

/**
 * Keys of git configuration that make status, diff, log, show, blame or
 * ls-files run a program. Trusted in the user's own (global, system)
 * configuration; in the repository's, they are the repository's code.
 */
function execKey(key: string, value: string): boolean {
  const name = key.toLowerCase();
  if (name === "core.fsmonitor") return !/^(true|false|yes|no|on|off|1|0|)$/i.test(value.trim());
  return name === "diff.external" || name === "core.worktree"
    || /^diff\..+\.(command|textconv)$/.test(name)
    || /^filter\..+\.(clean|smudge|process)$/.test(name)
    || /^gpg(\..+)?\.program$/.test(name);
}

/** A program's first hit on PATH, or why it cannot be trusted to be the system's. */
function findProgram(name: string, env: CommandEnv, top: string | undefined): { path: string } | { hazard: string } {
  if (env[`BASH_FUNC_${name}%%`] !== undefined || env[`BASH_FUNC_${name}()`] !== undefined) return { hazard: `an exported shell function stands in for ${name}` };
  if (BUILTINS.has(name)) return { path: name };
  for (const entry of (env.PATH ?? "").split(":")) {
    // An empty or relative entry searches wherever the command runs: inside the project.
    if (!entry || !isAbsolute(entry)) return { hazard: `PATH has the relative entry "${entry}", so ${name} may be found in the project` };
    const candidate = join(entry, name);
    try {
      if (!statSync(candidate).isFile()) continue;
      accessSync(candidate, constants.X_OK);
    } catch {
      continue;
    }
    const physical = physicalPath(candidate);
    if (top !== undefined && (physical === undefined || inside(top, physical))) return { hazard: `${name} on PATH is ${rootRelative(top, physical ?? candidate)}, inside the project` };
    return { path: candidate };
  }
  return { hazard: `${name} is not on PATH` };
}

/** Why an inspection program cannot be trusted to do only what its words say; undefined when it can. */
function environmentHazard(name: string, env: CommandEnv, top: string | undefined): string | undefined {
  for (const variable of [...CHANGES_WHAT_IS_READ["*"]!, ...(CHANGES_WHAT_IS_READ[name] ?? [])]) {
    if (env[variable]) return `${variable} is set`;
  }
  for (const variable of [...FILE_VARIABLES["*"]!, ...(FILE_VARIABLES[name] ?? [])]) {
    const value = env[variable];
    if (!value) continue;
    // A command line (GIT_SSH_COMMAND) or a list (MAGIC): any word that names a project path counts.
    for (const word of value.split(/[\s:]+/).filter(Boolean)) {
      if (!isAbsolute(word)) {
        if (/^[\w.-]+$/.test(word) && !word.includes("/") && variable.endsWith("COMMAND")) continue;
        return `${variable} names the relative path ${word}`;
      }
      const physical = physicalPath(word);
      if (top !== undefined && (physical === undefined || inside(top, physical))) return `${variable} names a file inside the project`;
    }
  }
  const found = findProgram(name, env, top);
  return "hazard" in found ? found.hazard : undefined;
}

/**
 * A probe over a project root, as the session uses it. `readRoots` are
 * directories outside the project (system fonts, a toolchain's headers) that
 * read-only commands may also look in; absolute, as `physicalRoots` gives them.
 */
export function fsProbe(root: string, readRoots: ReadonlyArray<string> = []): PathProbe {
  const top = realpathSync(resolve(root));
  const within = (absolute: string) => inside(top, absolute);
  const rel = (absolute: string) => rootRelative(top, absolute);
  /** A path as `resolve` returns it, as an absolute path. */
  const absoluteOf = (path: string) => (isAbsolute(path) ? path : join(top, path));
  /** Where a path outside the project leads, when that is inside a read root and is a file or directory. */
  const outside = (absolute: string, real: string): string[] | undefined => {
    if (!readRootOf(readRoots, real)) return undefined;
    try {
      const stat = statSync(real);
      if (!stat.isFile() && !stat.isDirectory()) return undefined;
    } catch { /* not there: nothing is read */ }
    return real === absolute ? [absolute] : [absolute, real];
  };
  /** Run git for the probe itself: the system's git, never the repository's fsmonitor. */
  const git = (args: string[], env: CommandEnv): string => {
    const found = findProgram("git", env, top);
    if ("hazard" in found) throw new Error(found.hazard);
    const clean: NodeJS.ProcessEnv = { ...env };
    delete clean.NODE_TEST_CONTEXT;
    return execFileSync(found.path, ["-c", "core.fsmonitor=false", ...args], { cwd: top, env: clean, stdio: ["ignore", "pipe", "ignore"], timeout: 5000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" });
  };
  return {
    resolve(path, cwd) {
      const absolute = isAbsolute(path) ? resolve(path) : resolve(absoluteOf(cwd), path);
      // Where it really leads: a `..` after a link goes up from the link's target, as in the kernel.
      const real = physicalJoin(absoluteOf(cwd), path);
      if (real === undefined) return undefined;
      if (!within(absolute)) return outside(absolute, real);
      if (!within(real)) return undefined;
      try {
        const stat = statSync(real);
        if (!stat.isFile() && !stat.isDirectory()) return undefined;
      } catch { /* not there yet */ }
      const paths = [rel(absolute)];
      // A link inside the root is decided as what it names, too.
      if (rel(real) !== paths[0]) paths.push(rel(real));
      return paths;
    },
    isDirectory(path) {
      try { return statSync(absoluteOf(path)).isDirectory(); } catch { return false; }
    },
    exists(path) {
      return existsSync(absoluteOf(path));
    },
    entries(path) {
      try { return readdirSync(absoluteOf(path)); } catch { return undefined; }
    },
    filesUnder(path) {
      const files: string[] = [];
      const base = absoluteOf(path);
      // Under a read root, files are named absolute, as resolve names them there.
      const name = within(base) ? rel : (absolute: string) => absolute;
      const stack = [base];
      let seen = 0;
      while (stack.length) {
        const dir = stack.pop()!;
        let entries;
        try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return undefined; }
        for (const entry of entries) {
          if (++seen > WALK_LIMIT) return undefined;
          const full = join(dir, entry.name);
          if (entry.isSymbolicLink()) return undefined;
          if (entry.isDirectory()) stack.push(full);
          else if (entry.isFile()) files.push(name(full));
          else return undefined;
        }
      }
      try { if (lstatSync(base).isSymbolicLink()) return undefined; } catch { return undefined; }
      return files;
    },
    tracked(env = process.env) {
      try {
        const index = git(["ls-files", "-z"], env).split("\0");
        let head: string[] = [];
        try { head = git(["ls-tree", "-r", "-z", "--name-only", "HEAD"], env).split("\0"); } catch { /* no commit yet */ }
        return [...new Set([...index, ...head].filter(Boolean))];
      } catch {
        return undefined;
      }
    },
    programHazard(name, env) {
      return environmentHazard(name, env, top);
    },
    gitHazard(cwd, env) {
      const hazard = environmentHazard("git", env, top);
      if (hazard) return hazard;
      // Git takes the first repository it finds going up from where it runs: a directory with
      // .git, or one that looks like a bare repository (HEAD, objects, refs), which plain
      // files committed to the project can be. Only the root's own may be found.
      let dir = resolve(top, cwd);
      if (!within(dir)) return "it runs outside the project";
      while (dir !== top) {
        for (const marker of [".git", "HEAD"]) {
          try { lstatSync(join(dir, marker)); return `${rel(dir)} holds ${marker}, so git would take it for a repository`; } catch { /* absent */ }
        }
        dir = dirname(dir);
      }
      // The root's .git: a directory, or a file that points out of the working tree (a worktree's).
      const dotGit = join(top, ".git");
      let gitDir: string;
      try {
        const stat = lstatSync(dotGit);
        if (stat.isDirectory()) gitDir = dotGit;
        else if (stat.isFile()) {
          const named = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8"))?.[1];
          const target = named === undefined ? undefined : physicalJoin(top, named);
          if (target === undefined || (within(target) && !inside(dotGit, target))) return "the project's .git file points into the working tree";
          gitDir = target;
        } else return "the project's .git is a link";
      } catch {
        return "the project root has no .git of its own";
      }
      let listing: string;
      try { listing = git(["config", "--list", "--show-scope", "--show-origin", "--includes", "-z"], env); } catch { return "git could not list its configuration"; }
      const fields = listing.split("\0");
      for (let i = 0; i + 2 < fields.length; i += 3) {
        const scope = fields[i]!;
        const origin = fields[i + 1]!;
        const entry = fields[i + 2]!;
        const cut = entry.indexOf("\n");
        const key = cut < 0 ? entry : entry.slice(0, cut);
        const value = cut < 0 ? "" : entry.slice(cut + 1);
        // Configuration read from a file the model can edit is the model's configuration.
        if (origin.startsWith("file:")) {
          const file = physicalJoin(top, origin.slice(5));
          if (file === undefined || (within(file) && !inside(gitDir, file) && !inside(dotGit, file))) return `git reads configuration from ${origin.slice(5)}, in the working tree`;
        }
        if (scope !== "global" && scope !== "system" && execKey(key, value)) return `the repository's git configuration sets ${key}, which runs a program`;
      }
      // Submodules are repositories of their own, with configuration these checks did not read.
      if (existsSync(join(top, ".gitmodules"))) return "the project has submodules";
      try {
        if (/(?:^|\0)160000 /.test(git(["ls-files", "--stage", "-z"], env))) return "the project has submodules";
      } catch {
        return "git could not list the index";
      }
      return undefined;
    },
  };
}

/**
 * A word whose meaning the shell does not change: plain, or wholly in single
 * quotes, or in double quotes with nothing that expands. Globs, variables,
 * tildes, braces and escapes make it undefined.
 */
export function literalWord(word: string): string | undefined {
  if (!word) return undefined;
  const chars = quotedChars(word);
  if (!chars || chars.some((char) => !char.quoted && !PLAIN.test(char.char))) return undefined;
  return chars.map((char) => char.char).join("");
}

/** Characters that mean themselves outside quotes. */
const PLAIN = /^[A-Za-z0-9_\-+=.,:/@%^]$/;

/**
 * A word's characters after quote removal, each marked by whether quoting
 * made it literal. Inside double quotes a backslash escapes only `$`, a
 * backtick, `"` and itself (as bash reads it), so `"a\|b"` is the four
 * characters `a\|b` and `"\$HOME"` is the text `$HOME`. Undefined when part
 * of the word expands (`$`, a backtick or `!` in double quotes, any
 * backslash outside them) or a quote is not closed. Unquoted characters
 * are returned as they are, for the caller to judge.
 */
function quotedChars(word: string): Array<{ char: string; quoted: boolean }> | undefined {
  const out: Array<{ char: string; quoted: boolean }> = [];
  for (let i = 0; i < word.length; i++) {
    const char = word[i]!;
    if (char === "'") {
      const end = word.indexOf("'", i + 1);
      if (end < 0) return undefined;
      for (const inner of word.slice(i + 1, end)) out.push({ char: inner, quoted: true });
      i = end;
      continue;
    }
    if (char === '"') {
      let j = i + 1;
      for (; j < word.length && word[j] !== '"'; j++) {
        const inner = word[j]!;
        if (inner === "$" || inner === "`" || inner === "!") return undefined;
        if (inner === "\\") {
          const next = word[j + 1];
          if (next === undefined || next === "\n") return undefined;
          if (next === "$" || next === "`" || next === '"' || next === "\\") { out.push({ char: next, quoted: true }); j++; continue; }
        }
        out.push({ char: inner, quoted: true });
      }
      if (j >= word.length) return undefined;
      i = j;
      continue;
    }
    if (char === "\\") return undefined;
    out.push({ char, quoted: false });
  }
  return out;
}

interface FlagSpec {
  /** Short flags that take no value. */
  bool?: string;
  /** Short flags that take a value (attached or the next word). */
  valued?: string;
  /** Long flags that take no value. */
  long?: ReadonlyArray<string>;
  /** Long flags that take a value (`--name=value` or `--name value`). */
  longValued?: ReadonlyArray<string>;
  /** `-40` means `-n 40` (head and tail). */
  numeric?: boolean;
}

interface Parsed {
  positionals: string[];
  /** Flag name (`n`, `--lines`) to the values it was given; a flag without a value has `""`. */
  flags: Map<string, string[]>;
  /**
   * Flags and their values written after an operand. GNU tools permute them back to flags;
   * BSD and busybox tools do not, and read them as more operands (`cat a -n` opens "-n").
   */
  late: string[];
}

/** Parse words after the command name by a flag allowlist. Undefined for any flag not on it or any word that is not literal. */
function parseFlags(words: ReadonlyArray<string>, spec: FlagSpec): Parsed | undefined {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const add = (name: string, value = "") => flags.set(name, [...(flags.get(name) ?? []), value]);
  const literal = words.map(literalWord);
  if (literal.some((word) => word === undefined)) return undefined;
  const list = literal as string[];
  const late: string[] = [];
  let rest = false;
  /** The flag word at `i` and any value it takes; the index of its last word, or undefined when it is not allowed. */
  const flag = (i: number): number | undefined => {
    const word = list[i]!;
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const name = eq >= 0 ? word.slice(0, eq) : word;
      // A flag listed both ways (`--stat`, `--stat=…`) takes a value only after "=".
      if (eq < 0 && spec.long?.includes(name.slice(2))) { add(name); return i; }
      if (!spec.longValued?.includes(name.slice(2))) return undefined;
      if (eq >= 0) { add(name, word.slice(eq + 1)); return i; }
      if (i + 1 >= list.length) return undefined;
      add(name, list[i + 1]!);
      return i + 1;
    }
    if (spec.numeric && /^-\d+$/.test(word)) { add("n", word.slice(1)); return i; }
    for (let j = 1; j < word.length; j++) {
      const char = word[j]!;
      if (spec.valued?.includes(char)) {
        const attached = word.slice(j + 1);
        if (attached) { add(char, attached); return i; }
        if (i + 1 >= list.length) return undefined;
        add(char, list[i + 1]!);
        return i + 1;
      }
      if (!spec.bool?.includes(char)) return undefined;
      add(char);
    }
    return i;
  };
  for (let i = 0; i < list.length; i++) {
    const word = list[i]!;
    // A quoted word is never a flag to the shell, but the program still reads it as one.
    if (rest || word === "-" || !word.startsWith("-")) { positionals.push(word); continue; }
    if (word === "--") { rest = true; continue; }
    const last = flag(i);
    if (last === undefined) return undefined;
    if (positionals.length) late.push(...list.slice(i, last + 1));
    i = last;
  }
  return { positionals, flags, late };
}

/** What an inspection command reads: files whose content it shows, and paths it only names or lists. */
export interface Inspection {
  /** Root-relative paths, each decided as a read. */
  reads: string[];
}

type Inspector = (args: string[], cwd: string, probe: PathProbe, env: CommandEnv) => Inspection | undefined;

/** Path arguments as reads, or undefined when one is outside the root. */
function pathsOf(args: ReadonlyArray<string>, cwd: string, probe: PathProbe): string[] | undefined {
  const reads: string[] = [];
  for (const arg of args) {
    const resolved = probe.resolve(arg, cwd);
    if (!resolved) return undefined;
    reads.push(...resolved);
  }
  return reads;
}

/** Files a command that reads simple file arguments opens (`cat a b`). */
const files = (spec: FlagSpec): Inspector => (args, cwd, probe) => {
  const parsed = parseFlags(args, spec);
  if (!parsed) return undefined;
  const reads = pathsOf([...parsed.positionals, ...parsed.late], cwd, probe);
  return reads ? { reads } : undefined;
};

/** A directory argument searched recursively: every file under it is read. */
function underAll(paths: ReadonlyArray<string>, probe: PathProbe): string[] | undefined {
  const reads: string[] = [];
  for (const path of paths) {
    reads.push(path);
    if (!probe.isDirectory(path)) continue;
    const under = probe.filesUnder(path);
    if (!under) return undefined;
    reads.push(...under);
  }
  return reads;
}

const GREP: FlagSpec = {
  bool: "ivnclLoqswxEFGHhIaZzrRPUT",
  valued: "eABCm",
  long: [
    "recursive", "ignore-case", "invert-match", "line-number", "count", "files-with-matches", "files-without-match",
    "only-matching", "quiet", "silent", "no-messages", "word-regexp", "line-regexp", "extended-regexp", "fixed-strings",
    "basic-regexp", "perl-regexp", "with-filename", "no-filename", "null", "null-data", "text",
  ],
  longValued: ["regexp", "after-context", "before-context", "context", "max-count", "include", "exclude", "exclude-dir", "color", "colour", "binary-files"],
};

function grep(args: string[], cwd: string, probe: PathProbe): Inspection | undefined {
  const parsed = parseFlags(args, GREP);
  if (!parsed) return undefined;
  const { flags } = parsed;
  // -R follows every link; the walk refuses links, but -R is also -r.
  const recursive = flags.has("r") || flags.has("R") || flags.has("--recursive");
  const given = flags.has("e") || flags.has("--regexp");
  if (!given && !parsed.positionals.length) return undefined;
  const positionals = [...(given ? parsed.positionals : parsed.positionals.slice(1)), ...parsed.late];
  if (!recursive) {
    const reads = pathsOf(positionals, cwd, probe);
    return reads ? { reads } : undefined;
  }
  const targets = pathsOf(positionals.length ? positionals : ["."], cwd, probe);
  if (!targets) return undefined;
  const reads = underAll(targets, probe);
  return reads ? { reads } : undefined;
}

const RG: FlagSpec = {
  bool: "ivwxFnNclqoHsSIau.",
  valued: "eABCmgtT",
  long: [
    "ignore-case", "smart-case", "case-sensitive", "invert-match", "word-regexp", "line-regexp", "fixed-strings",
    "line-number", "no-line-number", "count", "files-with-matches", "files-without-match", "quiet", "only-matching",
    "with-filename", "no-filename", "hidden", "no-ignore", "no-heading", "heading", "vimgrep", "files", "no-config", "text",
  ],
  longValued: ["regexp", "after-context", "before-context", "context", "max-count", "glob", "iglob", "type", "type-not", "color", "max-columns", "max-depth", "sort"],
};

function rg(args: string[], cwd: string, probe: PathProbe): Inspection | undefined {
  const parsed = parseFlags(args, RG);
  if (!parsed) return undefined;
  const { flags } = parsed;
  const listing = flags.has("--files");
  const hasPattern = flags.has("e") || flags.has("--regexp") || listing;
  if (!hasPattern && !parsed.positionals.length) return undefined;
  const positionals = hasPattern ? parsed.positionals : parsed.positionals.slice(1);
  const targets = pathsOf(positionals.length ? positionals : ["."], cwd, probe);
  if (!targets) return undefined;
  if (listing) return { reads: targets };
  // Searched as if nothing were ignored or hidden: a superset of what rg opens.
  const reads = underAll(targets, probe);
  return reads ? { reads } : undefined;
}

const FIND_NO_ARG = new Set([
  "-print", "-print0", "-prune", "-empty", "-depth", "-true", "-false", "-readable", "-writable", "-executable",
  "-not", "!", "-a", "-and", "-o", "-or", "-quit", "-ls", "-mount", "-xdev", "-nouser", "-nogroup", "(", ")",
]);
const FIND_ONE_ARG = new Set([
  "-name", "-iname", "-path", "-ipath", "-wholename", "-iwholename", "-regex", "-iregex", "-regextype", "-type", "-xtype",
  "-maxdepth", "-mindepth", "-size", "-mtime", "-mmin", "-atime", "-amin", "-ctime", "-cmin", "-user", "-group",
  "-perm", "-links", "-uid", "-gid", "-printf", "-fstype",
]);
/** Primaries whose argument is a file find looks at. */
const FIND_FILE_ARG = new Set(["-newer", "-samefile", "-anewer", "-cnewer"]);

function find(args: string[], cwd: string, probe: PathProbe): Inspection | undefined {
  // An escaped parenthesis or bang reaches find as the bare character.
  const words = args.map((arg) => (arg === "\\(" || arg === "\\)" || arg === "\\!" ? arg.slice(1) : arg));
  const literal = words.map((word) => (word === "(" || word === ")" || word === "!" ? word : literalWord(word)));
  if (literal.some((word) => word === undefined)) return undefined;
  const list = literal as string[];
  let i = 0;
  // Only -P (never follow links) may come before the paths.
  while (i < list.length && list[i] === "-P") i++;
  const paths: string[] = [];
  while (i < list.length && !list[i]!.startsWith("-") && list[i] !== "(" && list[i] !== "!") paths.push(list[i++]!);
  const extra: string[] = [];
  for (; i < list.length; i++) {
    const word = list[i]!;
    if (FIND_NO_ARG.has(word)) continue;
    if (FIND_ONE_ARG.has(word) || FIND_FILE_ARG.has(word)) {
      if (i + 1 >= list.length) return undefined;
      if (FIND_FILE_ARG.has(word)) extra.push(list[i + 1]!);
      i++;
      continue;
    }
    return undefined;
  }
  const reads = pathsOf([...(paths.length ? paths : ["."]), ...extra], cwd, probe);
  return reads ? { reads } : undefined;
}

/** Global git options allowed before the subcommand: none that change what runs or where. */
const GIT_GLOBAL = new Set(["--no-pager"]);

/**
 * Flags that only choose what metadata to print. Not --full-diff or --follow:
 * both show patches of paths other than the ones named (every file a commit
 * touched; the file under its earlier names), which the read rules never saw.
 */
const GIT_FORMAT_LONG = ["no-color", "oneline", "abbrev-commit", "no-abbrev-commit", "stat", "shortstat", "numstat", "name-only", "name-status", "summary", "graph", "all", "reverse", "no-merges", "merges", "first-parent", "topo-order", "date-order", "decorate", "no-decorate", "all-match", "invert-grep", "regexp-ignore-case", "patch", "no-patch", "word-diff", "minimal", "patience", "histogram", "ignore-all-space", "ignore-space-change", "relative", "cached", "staged", "exit-code", "quiet", "check", "find-renames", "no-renames", "full-index", "raw", "cc", "source", "children", "parents", "left-right", "cherry-pick", "boundary", "no-walk"];
const GIT_FORMAT_VALUED = ["format", "pretty", "max-count", "skip", "since", "until", "after", "before", "author", "committer", "grep", "date", "decorate", "color", "unified", "word-diff", "diff-filter", "stat", "abbrev", "find-renames", "relative", "diff-algorithm", "encoding"];

/** Options that print file content (a patch, a pickaxe search, line history). */
const SHOWS_CONTENT = (flags: Map<string, string[]>): boolean =>
  ["p", "u", "U", "S", "G", "--patch", "--full-diff", "--word-diff", "--cc", "--unified", "--check", "--raw"].some((name) => flags.has(name));
const NAMES_ONLY = (flags: Map<string, string[]>): boolean =>
  ["--stat", "--shortstat", "--numstat", "--name-only", "--name-status", "--summary", "--quiet", "--no-patch", "s"].some((name) => flags.has(name));

function git(args: string[], cwd: string, probe: PathProbe, env: CommandEnv): Inspection | undefined {
  const decided = gitReads(args, cwd, probe, env);
  // Whatever it reads, git must not be able to run something the repository names.
  return decided && probe.gitHazard(cwd, env) === undefined ? decided : undefined;
}

/** `rev:path` and `:path` (and the index stage form `:2:path`) as the path they print. */
function revisionPath(word: string): string | undefined {
  if (!/^[^:]*:./.test(word)) return undefined;
  let path = word.slice(word.indexOf(":") + 1);
  if (word.startsWith(":") && /^[0-3]:/.test(path)) path = path.slice(2);
  return path;
}

function gitReads(args: string[], cwd: string, probe: PathProbe, env: CommandEnv): Inspection | undefined {
  let i = 0;
  while (i < args.length && GIT_GLOBAL.has(args[i]!)) i++;
  const sub = args[i];
  const rest = args.slice(i + 1);
  // What follows "--" is always a path.
  const dash = rest.indexOf("--");
  const pathspecs = dash >= 0 ? rest.slice(dash + 1) : [];
  const before = dash >= 0 ? rest.slice(0, dash) : rest;
  const parse = (spec: FlagSpec) => parseFlags(before, spec);
  /** Literal words as paths. Pathspec magic (":(glob)…", ":!x") and globs are not paths the rules can see. */
  const asPaths = (list: ReadonlyArray<string>) => {
    if (list.some((path) => path.startsWith(":") || /[*?[\]]/.test(path))) return undefined;
    return pathsOf(list, cwd, probe);
  };
  const literalSpecs: string[] = [];
  for (const word of pathspecs) {
    const literal = literalWord(word);
    if (literal === undefined) return undefined;
    literalSpecs.push(literal);
  }
  switch (sub) {
    case "status": {
      const parsed = parse({ bool: "sbuz", long: ["short", "branch", "porcelain", "long", "ignored", "show-stash", "no-ahead-behind", "ahead-behind"], longValued: ["porcelain", "untracked-files", "ignored", "column"] });
      if (!parsed) return undefined;
      const reads = asPaths([...parsed.positionals, ...literalSpecs]);
      return reads ? { reads: reads.length ? reads : ["."] } : undefined;
    }
    case "rev-parse": {
      const parsed = parse({ long: ["show-toplevel", "abbrev-ref", "short", "verify", "git-dir", "is-inside-work-tree", "show-prefix", "show-cdup", "symbolic-full-name", "absolute-git-dir", "quiet"], longValued: ["short", "abbrev-ref"], bool: "q" });
      if (!parsed || literalSpecs.length) return undefined;
      return { reads: ["."] };
    }
    case "branch": {
      const parsed = parse({ bool: "arv", long: ["list", "all", "remotes", "verbose", "show-current", "no-color", "merged", "no-merged"], longValued: ["color", "sort", "format", "contains", "no-contains", "points-at"] });
      if (!parsed || literalSpecs.length) return undefined;
      // A name without --list would create a branch.
      if (parsed.positionals.length && !parsed.flags.has("--list")) return undefined;
      return { reads: ["."] };
    }
    case "ls-files": {
      const parsed = parse({ bool: "cmodsztvk", long: ["cached", "modified", "others", "deleted", "stage", "exclude-standard", "full-name", "error-unmatch", "directory", "no-empty-directory", "killed", "unmerged", "eol"] });
      if (!parsed) return undefined;
      const reads = asPaths([...parsed.positionals, ...literalSpecs]);
      return reads ? { reads: reads.length ? reads : ["."] } : undefined;
    }
    case "blame": {
      const parsed = parse({ bool: "wlstfnecMC", valued: "L", long: ["porcelain", "line-porcelain", "show-name", "show-number", "show-email", "root", "incremental"], longValued: ["date", "abbrev"] });
      if (!parsed) return undefined;
      // Each word may be a revision or the file; deciding all of them as files is the stricter reading.
      const reads = asPaths([...parsed.positionals, ...literalSpecs]);
      return reads && reads.length ? { reads } : undefined;
    }
    case "log":
    case "show":
    case "diff": {
      const parsed = parse({ bool: "pusmzwbRM", valued: "nUSG", long: GIT_FORMAT_LONG, longValued: GIT_FORMAT_VALUED, numeric: sub === "log" });
      if (!parsed) return undefined;
      const { flags } = parsed;
      const words = parsed.positionals;
      // `git show rev:path` prints the file at that revision. The path is from the top of the
      // repository unless it starts with ./ or ../, which git reads from where it runs.
      const revPaths = words.map(revisionPath).filter((path): path is string => path !== undefined);
      if (revPaths.some((path) => path.startsWith(":") || /[*?[\]]/.test(path))) return undefined;
      const fromTop = pathsOf(revPaths.filter((path) => !/^\.\.?(?:\/|$)/.test(path)), ".", probe);
      const fromHere = pathsOf(revPaths.filter((path) => /^\.\.?(?:\/|$)/.test(path)), cwd, probe);
      const plain = asPaths([...literalSpecs, ...words.filter((word) => !word.includes(":"))]);
      if (!plain || !fromTop || !fromHere) return undefined;
      const named = [...plain, ...fromTop, ...fromHere];
      const content = sub === "log" ? SHOWS_CONTENT(flags) : !NAMES_ONLY(flags) || SHOWS_CONTENT(flags);
      if (!content) return { reads: named.length ? named : ["."] };
      // A patch shows the files it names; one that names none shows whatever changed. Git reads
      // a word as a path when it is one on disk (a word that is both is an error), so words that
      // all exist name files, and anything else is a revision whose whole patch would be shown.
      const isPath = (word: string) => !word.includes(":") && probe.resolve(word, cwd)?.every((path) => probe.exists(path)) === true;
      const allPaths = words.every(isPath);
      const narrowed = literalSpecs.length > 0 || revPaths.length > 0 || (words.length > 0 && allPaths);
      // Plain `git diff` (or --cached) can show only files git tracks now.
      if (!narrowed && !(sub === "diff" && !words.length)) return undefined;
      const directories = narrowed ? named.filter((path) => probe.isDirectory(path)) : ["."];
      if (!directories.length) return { reads: named };
      // A directory stands for the files in it. History can hold files deleted since, which only
      // a diff of the files as they are now is sure not to show.
      if (sub !== "diff") return undefined;
      // Against an older revision the directory held files that are gone now: tracked() lists
      // only what the index and HEAD hold.
      if (words.some((word) => !isPath(word) && word !== "HEAD")) return undefined;
      if (probe.gitHazard(cwd, env) !== undefined) return undefined;
      const tracked = probe.tracked(env);
      if (!tracked) return undefined;
      const inside = tracked.filter((file) => directories.some((dir) => dir === "." || file === dir || file.startsWith(`${dir}/`)));
      return { reads: [...named, ...(narrowed ? [] : ["."]), ...inside] };
    }
    default:
      return undefined;
  }
}

const INSPECTORS: Record<string, Inspector> = {
  pwd: (args) => (parseFlags(args, { bool: "LP" })?.positionals.length === 0 ? { reads: [] } : undefined),
  ls: (args, cwd, probe) => {
    const parsed = parseFlags(args, {
      bool: "aAlhR1FpdtrSiscugnoUvXGBkCmqQ",
      long: ["all", "almost-all", "human-readable", "recursive", "classify", "directory", "reverse", "size", "inode", "group-directories-first", "numeric-uid-gid"],
      longValued: ["color", "sort", "format", "time-style", "indicator-style"],
    });
    if (!parsed) return undefined;
    const reads = pathsOf([...(parsed.positionals.length ? parsed.positionals : ["."]), ...parsed.late], cwd, probe);
    return reads ? { reads } : undefined;
  },
  cat: files({ bool: "nbsETAvet", long: ["number", "number-nonblank", "show-all", "squeeze-blank", "show-ends", "show-tabs"] }),
  head: files({ bool: "qvz", valued: "nc", numeric: true, long: ["quiet", "silent", "verbose", "zero-terminated"], longValued: ["lines", "bytes"] }),
  tail: files({ bool: "qvz", valued: "nc", numeric: true, long: ["quiet", "silent", "verbose", "zero-terminated"], longValued: ["lines", "bytes"] }),
  wc: files({ bool: "lwcmL", long: ["lines", "words", "bytes", "chars", "max-line-length"] }),
  stat: files({ bool: "Lt", valued: "c", long: ["dereference", "terse"], longValued: ["format", "printf"] }),
  file: files({ bool: "bLiNk", long: ["brief", "mime", "mime-type", "mime-encoding", "dereference", "keep-going", "no-pad"] }),
  find, grep, rg, git,
};

/**
 * What a simple command reads, when it is a read-only inspection command;
 * undefined otherwise. `words` are as `splitCommand` gives them (quotes kept).
 * `cd` is not here: whether it is harmless depends on what follows it.
 */
export function inspection(words: ReadonlyArray<string>, cwd: string, probe: PathProbe, env: CommandEnv = process.env, options: { globs?: boolean; notes?: string[] } = {}): Inspection | undefined {
  const list = words[0] === "!" ? words.slice(1) : [...words];
  const name = list[0];
  if (name === undefined || !Object.hasOwn(INSPECTORS, name)) return undefined;
  const args = expandGlobs(list.slice(1), cwd, probe, env, options.globs ?? true, options.notes);
  if (!args) return undefined;
  const decided = INSPECTORS[name]!(args, cwd, probe, env);
  // The name must run the system's program, reading no configuration the project can write.
  return decided && probe.programHazard(name, env) === undefined ? decided : undefined;
}

/** Most paths the globs of one command may expand to before it is asked about instead. */
export const GLOB_LIMIT = 500;

/** Shell state that changes what a glob matches (dotglob, nocaseglob, extglob, a GLOBIGNORE list). */
const GLOB_STATE = ["BASHOPTS", "SHELLOPTS", "GLOBIGNORE"];

type GlobToken = { text: string } | { any: true } | { one: true } | { set: string; negated: boolean };

/**
 * A word's glob as path segments of tokens; `undefined` when the word has no
 * unquoted `*`, `?` or `[`; a string when it is a glob in a form not expanded
 * here (braces, extglob, a range or class in brackets, a variable, a tilde).
 */
function globSegments(word: string): GlobToken[][] | undefined | string {
  if (!/[*?[]/.test(word)) return undefined;
  const chars = quotedChars(word);
  if (!chars) return /[$`]/.test(word) ? "it expands a variable or a command as well" : undefined;
  if (!chars.some((char) => !char.quoted && /[*?[]/.test(char.char))) return undefined;
  const segments: GlobToken[][] = [[]];
  const push = (token: GlobToken) => {
    const segment = segments[segments.length - 1]!;
    const last = segment[segment.length - 1];
    if ("text" in token && last && "text" in last) last.text += token.text;
    else segment.push(token);
  };
  for (let i = 0; i < chars.length; i++) {
    const { char, quoted } = chars[i]!;
    if (char === "/") { segments.push([]); continue; }
    if (quoted || PLAIN.test(char)) { push({ text: char }); continue; }
    if (char === "*") { push({ any: true }); continue; }
    if (char === "?") { push({ one: true }); continue; }
    if (char === "[") {
      let j = i + 1;
      const negated = chars[j]?.char === "!" || chars[j]?.char === "^";
      if (negated) j++;
      let set = "";
      // A "]" first in the set is one of its characters.
      if (chars[j]?.char === "]") { set += "]"; j++; }
      for (; j < chars.length && !(chars[j]!.char === "]" && !chars[j]!.quoted); j++) set += chars[j]!.char;
      if (j >= chars.length) return "it has an unclosed [";
      // Ranges follow the locale's collation order, and classes ([:alpha:]) its tables: not decided here.
      if (/[-[/]/.test(set) || !set) return "it has a range or class in brackets";
      push({ set, negated });
      i = j;
      continue;
    }
    if (char === "~" && i === 0) return "it starts with ~";
    if (char === "$" || char === "`") return "it expands a variable or a command as well";
    return `it has ${char === "{" || char === "}" ? "braces" : `"${char}"`}, which this check does not expand`;
  }
  return segments;
}

function segmentRegex(tokens: ReadonlyArray<GlobToken>): RegExp {
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const escapeSet = (text: string) => text.replace(/[\\\]^-]/g, "\\$&");
  // As bash with dotglob off: a wildcard or set at the start of a name never matches its leading dot.
  const first = tokens[0];
  const lead = first && !("text" in first) ? "(?!\\.)" : "";
  const body = tokens.map((token) => {
    if ("text" in token) return escape(token.text);
    if ("any" in token) return "[^/]*";
    if ("one" in token) return "[^/]";
    return `[${token.negated ? "^" : ""}${escapeSet(token.set)}]`;
  }).join("");
  return new RegExp(`^${lead}${body}$`, "u");
}

/**
 * The words with each glob replaced by what it matches, sorted, as the shell
 * would pass them; undefined (with a note saying why) when a glob cannot be
 * expanded faithfully here, so the command is decided as before.
 *
 * The matches are listed when the command is decided, not when it runs: a
 * file created or replaced in between (a link swapped in) is not seen. That
 * is the same window a literal path has between its check and its use.
 */
function expandGlobs(words: ReadonlyArray<string>, cwd: string, probe: PathProbe, env: CommandEnv, enabled: boolean, notes?: string[]): string[] | undefined {
  const out: string[] = [];
  let total = 0;
  for (const word of words) {
    const segments = globSegments(word);
    if (segments === undefined) { out.push(word); continue; }
    const refuse = (why: string) => { notes?.push(`The pattern ${word} was not expanded to check what it reads: ${why}. Name the files instead.`); return undefined; };
    if (typeof segments === "string") return refuse(segments);
    if (!enabled) return refuse("the line changes shell options first");
    const state = GLOB_STATE.find((name) => env[name]);
    if (state) return refuse(`${state} is set, which changes what it matches`);
    const absolute = segments[0]!.length === 0 && segments.length > 1;
    const parts = absolute ? segments.slice(1) : segments;
    // A trailing "/" keeps only directories.
    const dirsOnly = parts.length > 1 && parts[parts.length - 1]!.length === 0;
    if (dirsOnly) parts.pop();
    if (parts.some((part) => !part.length)) return refuse("it has an empty path segment");
    if (parts.some((part) => part.length === 1 && "text" in part[0]! && part[0].text === "..")) return refuse("it reaches out of the directory with ..");
    let prefixes = [absolute ? "/" : ""];
    let visited = 0;
    for (let k = 0; k < parts.length; k++) {
      const part = parts[k]!;
      const last = k === parts.length - 1;
      const next: string[] = [];
      if (part.length === 1 && "text" in part[0]!) {
        // A plain directory name on the way down is only joined on: the directories above a
        // read root are outside every root, and the next glob lists (and checks) where it leads.
        if (!last) { prefixes = prefixes.map((prefix) => `${prefix}${(part[0] as { text: string }).text}/`); continue; }
        for (const prefix of prefixes) next.push(`${prefix}${part[0].text}`);
      } else {
        const regex = segmentRegex(part);
        for (const prefix of prefixes) {
          // The directory must itself be one the checks accept: inside the project or a read root.
          const dir = probe.resolve(prefix || ".", cwd);
          if (!dir) continue;
          const names = probe.entries(dir[dir.length - 1]!);
          if (!names) continue;
          visited += names.length;
          if (visited > WALK_LIMIT) return refuse(`it lists more than ${WALK_LIMIT} entries`);
          for (const name of names.sort()) if (regex.test(name)) next.push(`${prefix}${name}`);
        }
      }
      // A name that must be a directory (one more segment follows, or a trailing "/") is kept only when it is one.
      prefixes = [];
      for (const candidate of next) {
        const found = probe.resolve(candidate, cwd);
        // The shell would pass it on: a match the checks refuse (a link out, a FIFO) is not left out quietly.
        if (!found) return refuse(`${candidate} is outside the project, leads out of it through a link, or is not a file or directory`);
        const physical = found[found.length - 1]!;
        if (!probe.exists(physical)) continue;
        if (!last || dirsOnly) {
          if (probe.isDirectory(physical)) prefixes.push(`${candidate}/`);
        } else prefixes.push(candidate);
      }
      if (!prefixes.length) break;
    }
    if (!prefixes.length) return refuse("nothing matches it, or what matches is outside the project");
    total += prefixes.length;
    if (total > GLOB_LIMIT) return refuse(`it matches more than ${GLOB_LIMIT} paths`);
    for (const match of prefixes.sort()) {
      // A match read as an option, or a name that does not survive being written back, is not decided here.
      if (match.startsWith("-")) return refuse(`${match} would be read as an option`);
      if (/['\n\r\u0000-\u001f\u007f�]/u.test(match)) return refuse("a matching name has characters this check does not pass on");
      out.push(`'${match}'`);
    }
  }
  return out;
}

/** `cd <dir>` to a directory inside the project, as root-relative paths; undefined otherwise. */
export function changeDirectory(words: ReadonlyArray<string>, cwd: string, probe: PathProbe, env: CommandEnv = process.env): string[] | undefined {
  if (words[0] !== "cd" || words.length !== 2) return undefined;
  if (probe.programHazard("cd", env) !== undefined) return undefined;
  const target = literalWord(words[1]!);
  if (target === undefined || target === "-" || target.startsWith("-")) return undefined;
  const resolved = probe.resolve(target, cwd);
  if (!resolved || !resolved.every((path) => probe.isDirectory(path))) return undefined;
  return resolved;
}

const FILTERS: Record<string, FlagSpec & { maxPositionals: number; pattern?: boolean }> = {
  head: { bool: "qvz", valued: "nc", numeric: true, longValued: ["lines", "bytes"], maxPositionals: 0 },
  tail: { bool: "qvz", valued: "nc", numeric: true, longValued: ["lines", "bytes"], maxPositionals: 0 },
  wc: { bool: "lwcmL", long: ["lines", "words", "bytes", "chars", "max-line-length"], maxPositionals: 0 },
  // Not -o (writes a file), -T (temporary files), --compress-program (runs one) or --files0-from (reads files).
  sort: { bool: "nrufbdghMVsRz", valued: "kt", long: ["numeric-sort", "reverse", "unique", "ignore-case", "stable", "human-numeric-sort", "version-sort"], longValued: ["key", "field-separator"], maxPositionals: 0 },
  // A second positional would be a file uniq writes.
  uniq: { bool: "cduiz", valued: "fsw", long: ["count", "repeated", "unique", "ignore-case"], longValued: ["skip-fields", "skip-chars", "check-chars"], maxPositionals: 0 },
  cut: { bool: "sz", valued: "dfcb", long: ["complement", "only-delimited"], longValued: ["delimiter", "fields", "characters", "bytes", "output-delimiter"], maxPositionals: 0 },
  // tr never opens a file: its operands are character sets.
  tr: { bool: "dscCt", maxPositionals: 2 },
  cat: { maxPositionals: 0 },
  // Not -r: with no file, a recursive grep searches the directory, not its input.
  grep: { ...GREP, bool: "ivnclLoqswxEFGHhIaz", long: GREP.long!.filter((flag) => flag !== "recursive"), maxPositionals: 1, pattern: true },
  rg: { ...RG, bool: "ivwxFnNclqoHsSa", long: RG.long!.filter((flag) => flag !== "files" && flag !== "hidden" && flag !== "no-ignore"), maxPositionals: 1, pattern: true },
};

/**
 * True for a command that only transforms what it reads on standard input
 * (`tail -40`, `grep -v ok`, `wc -l`): placed after a pipe, it opens no file
 * and runs nothing, so it cannot widen what the command before it does.
 */
export function isOutputFilter(words: ReadonlyArray<string>, context?: { env: CommandEnv; probe?: PathProbe }): boolean {
  const spec = FILTERS[words[0] ?? ""];
  if (!spec || !Object.hasOwn(FILTERS, words[0]!)) return false;
  const parsed = parseFlags(words.slice(1), spec);
  // A flag after an operand is one more operand to a tool that does not permute: a file.
  if (!parsed || parsed.late.length) return false;
  // Without a probe only the PATH's shape can be checked: no root to say what is inside.
  if (context) {
    const hazard = context.probe ? context.probe.programHazard(words[0]!, context.env) : environmentHazard(words[0]!, context.env, undefined);
    if (hazard !== undefined) return false;
  }
  let max = spec.maxPositionals;
  // With -e the pattern is given, so no positional is left for it.
  if (spec.pattern && (parsed.flags.has("e") || parsed.flags.has("--regexp"))) max = 0;
  else if (spec.pattern && !parsed.positionals.length) return false;
  return parsed.positionals.length <= max;
}
