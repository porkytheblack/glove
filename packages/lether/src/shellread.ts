/**
 * Shell commands that only look: read-only inspection (`ls`, `cat`, `grep`,
 * `git status` …) and output filters at the end of a pipeline (`| tail -40`).
 *
 * The policy decides an inspection command as the reads of the files it would
 * open, by the rules the `read` tool obeys, so `cat .env` gets the verdict
 * `read .env` gets. Recognition is by allowlist: a flag, a word or a form not
 * listed here makes the command an ordinary command again, which asks.
 */
import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** What the policy may ask about the file system to decide an inspection command. */
export interface PathProbe {
  /**
   * A path argument as root-relative paths: as written and, when a link inside the project
   * leads elsewhere, where it leads too. Undefined when it lies outside the root.
   */
  resolve(path: string, cwd: string): string[] | undefined;
  /** True for an existing directory (root-relative). */
  isDirectory(path: string): boolean;
  /** True when something exists at the path (root-relative). */
  exists(path: string): boolean;
  /** Every file under a directory, root-relative; undefined when there are too many or a link is among them. */
  filesUnder(path: string): string[] | undefined;
  /** Files `git diff` can show: the index and HEAD. Undefined when git cannot say. */
  tracked(): string[] | undefined;
}

/** Most entries a recursive search may cover before it is asked about instead. */
const WALK_LIMIT = 5000;

/** A probe over a project root, as the session uses it. */
export function fsProbe(root: string): PathProbe {
  const top = realpathSync(resolve(root));
  const within = (absolute: string) => absolute === top || absolute.startsWith(top + sep);
  const rel = (absolute: string) => relative(top, absolute).split(sep).join("/") || ".";
  return {
    resolve(path, cwd) {
      const absolute = isAbsolute(path) ? resolve(path) : resolve(top, cwd, path);
      if (!within(absolute)) return undefined;
      let existing = absolute;
      while (!existsSync(existing) && existing !== top) existing = resolve(existing, "..");
      let real: string;
      try { real = realpathSync(existing); } catch { return undefined; }
      if (!within(real)) return undefined;
      const paths = [rel(absolute)];
      // A link inside the root is decided as what it names, too.
      const target = existing === absolute ? real : join(real, relative(existing, absolute));
      if (rel(target) !== paths[0]) paths.push(rel(target));
      return paths;
    },
    isDirectory(path) {
      try { return statSync(join(top, path)).isDirectory(); } catch { return false; }
    },
    exists(path) {
      return existsSync(join(top, path));
    },
    filesUnder(path) {
      const files: string[] = [];
      const stack = [join(top, path)];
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
          else if (entry.isFile()) files.push(rel(full));
          else return undefined;
        }
      }
      try { if (lstatSync(join(top, path)).isSymbolicLink()) return undefined; } catch { return undefined; }
      return files;
    },
    tracked() {
      const run = (args: string[]) => execFileSync("git", args, { cwd: top, stdio: ["ignore", "pipe", "ignore"], timeout: 5000, maxBuffer: 32 * 1024 * 1024, encoding: "utf8" });
      try {
        const index = run(["ls-files", "-z"]).split("\0");
        let head: string[] = [];
        try { head = run(["ls-tree", "-r", "-z", "--name-only", "HEAD"]).split("\0"); } catch { /* no commit yet */ }
        return [...new Set([...index, ...head].filter(Boolean))];
      } catch {
        return undefined;
      }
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
  let text = "";
  // Segments: plain characters, '…', and "…" with nothing in it the shell expands.
  for (const segment of word.match(/'[^']*'|"[^"$`\\!]*"|[A-Za-z0-9_\-+=.,:/@%^]+|[\s\S]/g) ?? []) {
    if (segment.length > 1 && (segment[0] === "'" || segment[0] === '"')) text += segment.slice(1, -1);
    else if (/^[A-Za-z0-9_\-+=.,:/@%^]+$/.test(segment)) text += segment;
    else return undefined;
  }
  return text;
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
}

/** Parse words after the command name by a flag allowlist. Undefined for any flag not on it or any word that is not literal. */
function parseFlags(words: ReadonlyArray<string>, spec: FlagSpec): Parsed | undefined {
  const positionals: string[] = [];
  const flags = new Map<string, string[]>();
  const add = (name: string, value = "") => flags.set(name, [...(flags.get(name) ?? []), value]);
  const literal = words.map(literalWord);
  if (literal.some((word) => word === undefined)) return undefined;
  const list = literal as string[];
  let rest = false;
  for (let i = 0; i < list.length; i++) {
    const word = list[i]!;
    // A quoted word is never a flag to the shell, but the program still reads it as one.
    if (rest || word === "-" || !word.startsWith("-")) { positionals.push(word); continue; }
    if (word === "--") { rest = true; continue; }
    if (word.startsWith("--")) {
      const eq = word.indexOf("=");
      const name = eq >= 0 ? word.slice(0, eq) : word;
      // A flag listed both ways (`--stat`, `--stat=…`) takes a value only after "=".
      if (eq < 0 && spec.long?.includes(name.slice(2))) { add(name); continue; }
      if (spec.longValued?.includes(name.slice(2))) {
        if (eq >= 0) add(name, word.slice(eq + 1));
        else { if (i + 1 >= list.length) return undefined; add(name, list[++i]!); }
        continue;
      }
      return undefined;
    }
    if (spec.numeric && /^-\d+$/.test(word)) { add("n", word.slice(1)); continue; }
    for (let j = 1; j < word.length; j++) {
      const char = word[j]!;
      if (spec.valued?.includes(char)) {
        const attached = word.slice(j + 1);
        if (attached) add(char, attached);
        else { if (i + 1 >= list.length) return undefined; add(char, list[++i]!); }
        break;
      }
      if (!spec.bool?.includes(char)) return undefined;
      add(char);
    }
  }
  return { positionals, flags };
}

/** What an inspection command reads: files whose content it shows, and paths it only names or lists. */
export interface Inspection {
  /** Root-relative paths, each decided as a read. */
  reads: string[];
}

type Inspector = (args: string[], cwd: string, probe: PathProbe) => Inspection | undefined;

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
  const reads = pathsOf(parsed.positionals, cwd, probe);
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
  const positionals = given ? parsed.positionals : parsed.positionals.slice(1);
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

/** Flags that only choose what metadata to print. */
const GIT_FORMAT_LONG = ["no-color", "oneline", "abbrev-commit", "no-abbrev-commit", "stat", "shortstat", "numstat", "name-only", "name-status", "summary", "graph", "all", "reverse", "no-merges", "merges", "first-parent", "topo-order", "date-order", "decorate", "no-decorate", "all-match", "invert-grep", "regexp-ignore-case", "patch", "no-patch", "full-diff", "follow", "word-diff", "minimal", "patience", "histogram", "ignore-all-space", "ignore-space-change", "relative", "cached", "staged", "exit-code", "quiet", "check", "find-renames", "no-renames", "full-index", "raw", "cc", "source", "children", "parents", "left-right", "cherry-pick", "boundary", "no-walk"];
const GIT_FORMAT_VALUED = ["format", "pretty", "max-count", "skip", "since", "until", "after", "before", "author", "committer", "grep", "date", "decorate", "color", "unified", "word-diff", "diff-filter", "stat", "abbrev", "find-renames", "relative", "diff-algorithm", "encoding"];

/** Options that print file content (a patch, a pickaxe search, line history). */
const SHOWS_CONTENT = (flags: Map<string, string[]>): boolean =>
  ["p", "u", "U", "S", "G", "--patch", "--full-diff", "--word-diff", "--cc", "--unified", "--check", "--raw"].some((name) => flags.has(name));
const NAMES_ONLY = (flags: Map<string, string[]>): boolean =>
  ["--stat", "--shortstat", "--numstat", "--name-only", "--name-status", "--summary", "--quiet", "--no-patch", "s"].some((name) => flags.has(name));

function git(args: string[], cwd: string, probe: PathProbe): Inspection | undefined {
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
      // `git show rev:path` prints the file at that revision.
      const revPaths = words.filter((word) => /^[^:]*:./.test(word)).map((word) => word.slice(word.indexOf(":") + 1));
      const named = asPaths([...literalSpecs, ...revPaths, ...words.filter((word) => !word.includes(":"))]);
      if (!named) return undefined;
      const content = sub === "log" ? SHOWS_CONTENT(flags) : !NAMES_ONLY(flags) || SHOWS_CONTENT(flags);
      if (!content) return { reads: named.length ? named : ["."] };
      // A patch shows the files it names; one that names none shows whatever changed. Git reads
      // a word as a path when it is one on disk (a word that is both is an error), so words that
      // all exist name files, and anything else is a revision whose whole patch would be shown.
      const allPaths = words.every((word) => !word.includes(":") && probe.resolve(word, cwd)?.every((path) => probe.exists(path)));
      const narrowed = literalSpecs.length > 0 || revPaths.length > 0 || (words.length > 0 && allPaths);
      // Plain `git diff` (or --cached) can show only files git tracks now.
      if (!narrowed && !(sub === "diff" && !words.length)) return undefined;
      const directories = narrowed ? named.filter((path) => probe.isDirectory(path)) : ["."];
      if (!directories.length) return { reads: named };
      // A directory stands for the files in it. History can hold files deleted since, which only
      // a diff of the files as they are now is sure not to show.
      if (sub !== "diff") return undefined;
      const tracked = probe.tracked();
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
    const reads = pathsOf(parsed.positionals.length ? parsed.positionals : ["."], cwd, probe);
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
export function inspection(words: ReadonlyArray<string>, cwd: string, probe: PathProbe): Inspection | undefined {
  const list = words[0] === "!" ? words.slice(1) : [...words];
  const name = list[0];
  if (name === undefined || !Object.hasOwn(INSPECTORS, name)) return undefined;
  return INSPECTORS[name]!(list.slice(1), cwd, probe);
}

/** `cd <dir>` to a directory inside the project, as root-relative paths; undefined otherwise. */
export function changeDirectory(words: ReadonlyArray<string>, cwd: string, probe: PathProbe): string[] | undefined {
  if (words[0] !== "cd" || words.length !== 2) return undefined;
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
export function isOutputFilter(words: ReadonlyArray<string>): boolean {
  const spec = FILTERS[words[0] ?? ""];
  if (!spec || !Object.hasOwn(FILTERS, words[0]!)) return false;
  const parsed = parseFlags(words.slice(1), spec);
  if (!parsed) return false;
  let max = spec.maxPositionals;
  // With -e the pattern is given, so no positional is left for it.
  if (spec.pattern && (parsed.flags.has("e") || parsed.flags.has("--regexp"))) max = 0;
  else if (spec.pattern && !parsed.positionals.length) return false;
  return parsed.positionals.length <= max;
}
