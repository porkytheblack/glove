/**
 * Permission policy: rules and a mode decide allow, ask or deny for a tool call.
 *
 * A rule is `Tool` or `Tool(specifier)`. Deny is checked first, then ask,
 * then allow, then the mode's default. Shell commands are split into their
 * simple commands, and every part must be allowed.
 */

import { changeDirectory, fsProbe, inspection, isOutputFilter, literalWord, type CommandEnv, type PathProbe } from "./shellread.js";

export type Decision = "allow" | "ask" | "deny";
export type Mode = "plan" | "default" | "accept-edits" | "auto";
/**
 * `internal` is a call that changes only the session's own records (the task
 * ledger, messages between threads, starting a child): allowed in every mode
 * unless a rule says otherwise. `external` acts on something outside the
 * checkout (an MCP tool that writes, a deploy): it asks unless a rule allows
 * it. `other` is a tool Lether knows nothing about.
 */
export type CallKind = "read" | "edit" | "shell" | "internal" | "external" | "other";

export interface Rules {
  allow?: ReadonlyArray<string>;
  ask?: ReadonlyArray<string>;
  deny?: ReadonlyArray<string>;
}

/** What the gateway knows about a call before it runs. */
export interface CallDescriptor {
  tool: string;
  kind: CallKind;
  /** Paths the call touches, relative to the project root. */
  paths?: ReadonlyArray<string>;
  /** The shell command, for `kind: "shell"`. */
  command?: string;
  /** Where a shell command runs, relative to the project root. Default: the root. */
  cwd?: string;
  /** The checkout a shell command runs in, when it is not the project root (a thread's worktree). */
  root?: string;
  /**
   * The tool the model called, when `tool` names another whose rules govern the call (the code
   * tool is decided as a read; verify as a command). Deny and ask rules written for this tool
   * apply as well, so `deny: ["code"]` holds.
   */
  via?: string;
  /**
   * The environment a shell command runs with, when the caller knows it (the shell tool's
   * session). Read-only commands are decided as reads only when their names find the
   * system's programs on its PATH and it points them at no configuration in the project.
   * Default: this process's environment.
   */
  env?: CommandEnv;
}

export interface Verdict {
  decision: Decision;
  reason: string;
  /** The rule that decided it, when one did. */
  rule?: string;
  /** For a shell line: the simple command that decided it. */
  subject?: string;
}

const MODE_RANK: Record<Mode, number> = { plan: 0, default: 1, "accept-edits": 2, auto: 3 };

/** True when `child` allows no more than `parent`. */
export function modeWithin(child: Mode, parent: Mode): boolean {
  return MODE_RANK[child] <= MODE_RANK[parent];
}

/** Claude Code tool names, as they appear in existing settings files. */
const ALIASES: Record<string, string> = {
  bash: "shell", read: "read", edit: "edit", write: "write", multiedit: "edit",
  glob: "glob", grep: "grep", agent: "agent", task: "agent",
};

/**
 * A tool name as Lether's rules know it. `mcp__server__tool` is the bridged
 * `server__tool`; a bare `mcp__server`, which Claude Code reads as every
 * tool of that server, is `server__*`.
 */
export function canonicalTool(name: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return `${mcp[1]}__${mcp[2]}`;
  const server = /^mcp__([^_]+(?:_[^_]+)*)$/.exec(name);
  if (server) return `${server[1]}__*`;
  return ALIASES[name.toLowerCase()] ?? name;
}

/** Whether a rule's tool part names `tool`: exactly, or as a pattern with `*` (`github__*`). */
function toolMatches(ruleTool: string, tool: string): boolean {
  const canonical = canonicalTool(tool);
  if (!ruleTool.includes("*")) return ruleTool === canonical;
  const source = ruleTool.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${source}$`).test(canonical);
}

interface ParsedRule {
  source: string;
  tool: string;
  specifier?: string;
}

function parseRule(rule: string): ParsedRule {
  const match = /^([^()\s]+)\s*(?:\((.*)\))?$/s.exec(rule.trim());
  if (!match) return { source: rule, tool: rule.trim() };
  return { source: rule, tool: canonicalTool(match[1]!), ...(match[2] !== undefined ? { specifier: match[2].trim() } : {}) };
}

function escapeRegex(text: string): string {
  return text.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

const PATTERNS = new Map<string, RegExp>();

/**
 * `**` crosses directories, `*` stays inside one. A pattern with no `/` matches at any depth.
 * `caseless` matches as a case-insensitive file system resolves names (macOS, Windows), where
 * `.ENV` opens `.env`: for rules that refuse, matching more is the safe side.
 */
export function matchPath(pattern: string, path: string, caseless = false): boolean {
  if (caseless) return matchPath(pattern.toLowerCase(), path.toLowerCase());
  const clean = path.replace(/^\.\//, "");
  const regex = PATTERNS.get(pattern) ?? compilePath(pattern);
  if (regex.test(clean)) return true;
  return !pattern.includes("/") && regex.test(clean.split("/").pop() ?? clean);
}

function compilePath(pattern: string): RegExp {
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    if (char === "*" && pattern[i + 1] === "*") {
      source += pattern[i + 2] === "/" ? "(?:.*/)?" : ".*";
      i += pattern[i + 2] === "/" ? 2 : 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += escapeRegex(char);
  }
  const regex = new RegExp(`^${source}$`);
  // Patterns come from settings: a handful, used for every path a call names.
  if (PATTERNS.size > 500) PATTERNS.clear();
  PATTERNS.set(pattern, regex);
  return regex;
}

/** A command rule: `*` matches any run of characters; `pnpm test:*` is the older prefix form. */
export function matchCommand(pattern: string, command: string): boolean {
  const normalised = command.trim().replace(/\s+/g, " ");
  const spec = pattern.trim().replace(/:\*$/, " *").replace(/\s+/g, " ");
  if (!spec.includes("*")) return normalised === spec;
  const source = spec.split("*").map(escapeRegex).join(".*");
  if (new RegExp(`^${source}$`, "s").test(normalised)) return true;
  // "pnpm test *" also covers a bare "pnpm test".
  return spec.endsWith(" *") && normalised === spec.slice(0, -2);
}

/** A redirection of a simple command: `> out.txt`, `2>>log`, `< input`, `&> all.log`. */
export interface Redirect {
  /** The operator as written, without the file descriptor: `>`, `>>`, `>|`, `&>`, `&>>`, `>&`, `<`, `<>`, `<&`. */
  op: string;
  /** The target word as written (quotes kept). */
  target: string;
  /** True when the target is written to; false for an input redirection. */
  writes: boolean;
}

/** One simple command, taken apart. */
export interface CommandPart {
  /** The command as written, assignments and redirections included. */
  raw: string;
  /** Leading `NAME=value` assignments, as written. */
  assignments: string[];
  /** The command's words, without assignments and redirections. */
  words: string[];
  /** Redirections to or from a file (not `2>&1` or `/dev/null`, which change nothing). */
  redirects: Redirect[];
}

export interface SplitCommand {
  /** The simple commands, in order, with leading assignments dropped. */
  commands: string[];
  /** The same commands taken apart, in the same order. */
  parts: CommandPart[];
  /** True when part of the line cannot be read statically (substitution, a here-document, eval). */
  opaque: boolean;
  /** The operator before each part (`|`, `&&`, `||`, `;`, `&`); "" for the first. */
  operators: string[];
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;

/** Targets a redirection may name without touching a file. */
const HARMLESS_TARGET = /^(?:&?\d+-?|&?-|\/dev\/null|\/dev\/stdout|\/dev\/stderr)$/;

/**
 * Take one simple command apart into assignments, words and redirections.
 * Quotes are kept in the words; `$'…'` is read with its backslash escapes,
 * as bash reads it.
 */
function parsePart(raw: string): CommandPart {
  const tokens: Array<{ text: string; op?: string }> = [];
  let word = "";
  let started = false;
  const flush = () => {
    if (started) tokens.push({ text: word });
    word = "";
    started = false;
  };
  for (let i = 0; i < raw.length; i++) {
    const char = raw[i]!;
    if (char === "\\") { word += char + (raw[i + 1] ?? ""); i++; started = true; continue; }
    if (char === "'" || char === '"' || (char === "$" && raw[i + 1] === "'")) {
      const ansi = char === "$";
      const close = ansi ? "'" : char;
      let j = ansi ? i + 2 : i + 1;
      while (j < raw.length && raw[j] !== close) {
        if (raw[j] === "\\" && (ansi || close === '"')) j++;
        j++;
      }
      word += raw.slice(i, j + 1);
      started = true;
      i = j;
      continue;
    }
    if (/\s/.test(char)) { flush(); continue; }
    if (char === ">" || char === "<" || (char === "&" && raw[i + 1] === ">")) {
      // A file descriptor written right before the operator belongs to it: "2>".
      const fd = /^\d+$/.test(word) ? word : "";
      if (started && !fd) flush();
      else { word = ""; started = false; }
      let op = char;
      let j = i + 1;
      if (char === "&") { op += ">"; j++; if (raw[j] === ">") { op += ">"; j++; } }
      else if (char === ">" && (raw[j] === ">" || raw[j] === "|" || raw[j] === "&")) { op += raw[j]; j++; }
      else if (char === "<" && (raw[j] === ">" || raw[j] === "&")) { op += raw[j]; j++; }
      tokens.push({ text: fd + op, op });
      i = j - 1;
      continue;
    }
    word += char;
    started = true;
  }
  flush();

  const assignments: string[] = [];
  const words: string[] = [];
  const redirects: Redirect[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.op !== undefined) {
      const target = tokens[i + 1]?.op === undefined ? tokens[++i]?.text ?? "" : "";
      // "&>" and ">&file" both send output to a file; ">&2" duplicates a descriptor.
      const writes = token.op !== "<" && token.op !== "<&";
      if (!HARMLESS_TARGET.test(target) || target === "") redirects.push({ op: token.op, target, writes });
      continue;
    }
    if (!words.length && ASSIGNMENT.test(token.text)) assignments.push(token.text);
    else words.push(token.text);
  }
  return { raw, assignments, words, redirects };
}

/**
 * Split a shell line into its simple commands on `;`, `&&`, `||`, `|`, `&`
 * and newlines, outside quotes and comments, as bash reads them. Leading
 * `VAR=value` assignments are dropped from `commands` and kept in `parts`.
 */
export function splitCommand(line: string): SplitCommand {
  const commands: string[] = [];
  const parts: CommandPart[] = [];
  const operators: string[] = [];
  let operator = "";
  let opaque = false;
  let current = "";
  /** `$` is ANSI-C quoting (`$'…'`), in which a backslash escapes the closing quote. */
  let quote: '"' | "'" | "$" | undefined;
  const push = () => {
    let text = current.trim();
    current = "";
    text = text.replace(/^[({]\s*/, "").replace(/\s*[)}]$/, "").trim();
    if (!text) return;
    const part = parsePart(text);
    parts.push(part);
    operators.push(operator);
    let stripped = text;
    while (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/.test(stripped)) {
      stripped = stripped.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/, "");
    }
    commands.push(stripped);
  };
  /** Expansions that run code or evaluate arithmetic on a variable's value (which can run code). */
  const expands = (i: number): boolean => line[i] === "`"
    || (line[i] === "$" && (line[i + 1] === "(" || line[i + 1] === "["))
    || (line[i] === "$" && line[i + 1] === "{" && /^\{[^}]*\[/.test(line.slice(i + 1)));
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quote) {
      if (char === "\\" && quote !== "'") { current += char + (line[++i] ?? ""); continue; }
      if (char === (quote === "$" ? "'" : quote)) quote = undefined;
      else if (quote === '"' && expands(i)) opaque = true;
      current += char;
      continue;
    }
    if (char === "\\") { current += char + (line[++i] ?? ""); continue; }
    if (char === "$" && line[i + 1] === "'") { quote = "$"; current += "$'"; i++; continue; }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    // A word that starts with "#" starts a comment, which runs to the end of the line.
    if (char === "#" && (current === "" || /\s$/.test(current))) {
      while (i + 1 < line.length && line[i + 1] !== "\n") i++;
      continue;
    }
    if (expands(i) || (char === "<" && (line[i + 1] === "<" || line[i + 1] === "(")) || (char === ">" && line[i + 1] === "(")) opaque = true;
    if (char === ";" || char === "\n") { push(); operator = ";"; continue; }
    if (char === "&" || char === "|") {
      // "2>&1", ">&2", "&>file" and ">|file" are redirections, not separators.
      if (char === "&" && (/[<>]$/.test(current) || line[i + 1] === ">")) { current += char; continue; }
      if (char === "|" && /(?:^|[^>])>$/.test(current)) { current += char; continue; }
      let op: string = char;
      if (line[i + 1] === char) { i++; op += char; }
      // "|&" pipes standard error too: still a pipe.
      else if (char === "|" && line[i + 1] === "&") i++;
      push();
      operator = op;
      continue;
    }
    current += char;
  }
  if (quote) opaque = true;
  push();
  if (parts.some(({ words }) => /^(eval|source|exec|\.|coproc)$/.test(words[0] ?? "") || /^(?:\S*\/)?(?:bash|sh|zsh|dash|ksh)$/.test(words[0] ?? "") && words.slice(1).some((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word)))) opaque = true;
  return { commands, parts, opaque, operators };
}

/**
 * Variables a command may set in front of itself without a rule having to
 * show them: they change output, not what runs. Anything else (`PATH`,
 * `NODE_OPTIONS`, `LD_PRELOAD`, `GIT_*`, `BASH_ENV` …) can make an allowed
 * command run other code, so the rule must name the assignment.
 */
const SAFE_ASSIGNMENT = new Set([
  "CI", "NODE_ENV", "FORCE_COLOR", "NO_COLOR", "TERM", "TZ", "LANG", "LANGUAGE", "LC_ALL", "LC_CTYPE", "LC_MESSAGES",
  "COLUMNS", "LINES", "RUST_BACKTRACE", "PYTHONUNBUFFERED", "PYTHONDONTWRITEBYTECODE",
]);

function safeAssignment(assignment: string): boolean {
  const at = assignment.indexOf("=");
  const name = assignment.slice(0, at);
  const value = assignment.slice(at + 1);
  return SAFE_ASSIGNMENT.has(name) && !/[`$\\]/.test(value);
}

/**
 * A redirection target as a project path, or undefined when it may lie
 * outside the project or cannot be read statically (a variable, a glob).
 */
function redirectPath(target: string, cwd = "."): string | undefined {
  let text = target;
  if (/^'[^']*'$/.test(text) || /^"[^"$`\\]*"$/.test(text)) text = text.slice(1, -1);
  if (!text || /[$`'"\\*?[\]{}~]/.test(text) || text.startsWith("/")) return undefined;
  const segments: string[] = cwd === "." ? [] : cwd.split("/").filter(Boolean);
  for (const segment of text.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") { if (!segments.length) return undefined; segments.pop(); continue; }
    segments.push(segment);
  }
  return segments.length ? segments.join("/") : undefined;
}

/**
 * `echo` with literal words (and the last exit status, `$?`), `true` and `:`: bash builtins
 * that print fixed text or nothing. No option but `-n`: `-e` turns escapes into bytes, and a
 * word that only looks like text could be an option. An exported function of the same name
 * would run instead of the builtin.
 */
function harmlessBuiltin(words: ReadonlyArray<string>, env: CommandEnv): boolean {
  const name = words[0];
  if (name !== "echo" && name !== "true" && name !== ":") return false;
  if (env[`BASH_FUNC_${name}%%`] !== undefined || env[`BASH_FUNC_${name}()`] !== undefined) return false;
  let args = words.slice(1);
  if (name === "echo") {
    while (args[0] === "-n") args = args.slice(1);
    if (args[0] !== undefined && /^-[neE]+$/.test(literalWord(args[0]) ?? "")) return false;
  }
  return args.every((word) => {
    // `$?` is the only expansion allowed, bare or in double quotes; in single quotes it is text anyway.
    const rest = word.replace(/\$\?/g, "");
    return rest === "" || rest === '""' || literalWord(rest) !== undefined;
  });
}

/** Paths that ask in every mode: they change what the agent itself is allowed to do. */
const PROTECTED: ReadonlyArray<string> = [
  ".lether/**", ".claude/**", ".github/workflows/**", ".gitlab-ci.yml", ".circleci/**",
  // A repository's configuration at any depth, and a .git file that says where it is: git
  // runs what they name (core.fsmonitor, diff drivers) when it finds them.
  "**/.git", "**/.git/**",
];

const DEFAULT_DENY: ReadonlyArray<string> = [
  "read(.env)", "read(.env.*)", "edit(.env)", "edit(.env.*)", "write(.env)", "write(.env.*)",
  "read(*.pem)", "read(id_rsa)", "read(id_ed25519)",
];

const RANK_OF: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };

function strictest(a: Verdict, b: Verdict): Verdict {
  return RANK_OF[b.decision] > RANK_OF[a.decision] ? b : a;
}

export interface PolicyOptions {
  rules?: Rules;
  mode?: Mode;
  headless?: boolean;
  defaultDeny?: boolean;
  /**
   * The project root, which lets the policy look at the project's files so
   * that read-only shell commands (`ls`, `cat`, `grep`, `git diff` …) are
   * decided as the reads they are. Without it, every command is decided by
   * the shell rules alone. A call may name another checkout in `root`.
   */
  projectRoot?: string;
}

export class PermissionPolicy {
  readonly mode: Mode;
  private readonly allow: ParsedRule[];
  private readonly ask: ParsedRule[];
  private readonly deny: ParsedRule[];
  private readonly headless: boolean;

  private readonly probes = new Map<string, PathProbe>();
  private options: PolicyOptions;

  constructor(options: PolicyOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "default";
    this.headless = options.headless ?? false;
    this.allow = (options.rules?.allow ?? []).map(parseRule);
    this.ask = (options.rules?.ask ?? []).map(parseRule);
    this.deny = [...(options.defaultDeny === false ? [] : DEFAULT_DENY), ...(options.rules?.deny ?? [])].map(parseRule);
  }

  /**
   * Add an allow rule to this policy for the rest of the session. Copies made
   * by `withMode` after this call carry it too, so every thread sees it at
   * once. Deny and ask rules still win over it, as they win over any allow.
   */
  addAllow(rule: string): void {
    this.allow.push(parseRule(rule));
    const rules = this.options.rules ?? {};
    this.options = { ...this.options, rules: { ...rules, allow: [...(rules.allow ?? []), rule] } };
  }

  /** The same rules under another mode, for a child thread. */
  withMode(mode: Mode): PermissionPolicy {
    return new PermissionPolicy({ ...this.options, mode });
  }

  decide(call: CallDescriptor): Verdict {
    let verdict = call.kind === "shell" && call.command !== undefined
      ? this.decideShell(call as CallDescriptor & { command: string })
      : this.decideOne(call, undefined);
    if (call.via !== undefined && call.via !== call.tool && verdict.decision !== "deny") verdict = strictest(verdict, this.decideVia(call, call.via));
    if (verdict.decision === "ask" && this.headless) {
      return { ...(verdict.subject !== undefined ? { subject: verdict.subject } : {}), decision: "deny", reason: `${verdict.reason} Nobody is present to approve it; a rule such as ${this.suggest(call, verdict)} would allow it.` };
    }
    return verdict;
  }

  /** Deny and ask rules written for the tool the model called, when another tool's rules decide the call. */
  private decideVia(call: CallDescriptor, via: string): Verdict {
    const command = call.kind === "shell" ? call.command : undefined;
    const subjects = command !== undefined ? [command] : call.paths ?? [];
    const denied = this.match(this.deny, via, subjects, command);
    if (denied) return { decision: "deny", reason: `Denied by rule ${denied.source}.`, rule: denied.source };
    const asked = this.match(this.ask, via, subjects, command);
    if (asked) return { decision: "ask", reason: `Rule ${asked.source} asks first.`, rule: asked.source };
    return { decision: "allow", reason: "No rule for the tool itself applies." };
  }

  private suggest(call: CallDescriptor, verdict: Verdict): string {
    if (call.kind === "shell" && call.command) return `shell(${verdict.subject ?? splitCommand(call.command).commands[0] ?? call.command})`;
    if (call.paths?.length) return `${call.tool}(${call.paths[0]})`;
    return call.tool;
  }

  private decideShell(call: CallDescriptor & { command: string }): Verdict {
    const { commands, parts, opaque, operators } = splitCommand(call.command);
    // A deny rule written against the whole line still applies to it.
    const whole = this.match(this.deny, call.tool, [call.command], undefined);
    if (whole) return { decision: "deny", reason: `Denied by rule ${whole.source}.`, rule: whole.source };
    if (!commands.length) return { decision: "deny", reason: "Empty command." };
    const cwd = call.cwd ?? ".";
    const env = call.env ?? process.env;
    const probe = this.probeFor(call.root);
    let verdict: Verdict = { decision: "allow", reason: "Every part of the command is allowed." };
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      // Plumbing: a filter that reads only the pipe before it opens no file and runs nothing.
      const filter = operators[i] === "|" && !part.assignments.length && !part.redirects.length && isOutputFilter(part.words, { env, ...(probe ? { probe } : {}) });
      // `cd` changes where the rest of the line runs, so it is harmless only alone.
      const alone = parts.length === 1;
      const next = { ...this.decidePart(call, part, commands[i]!, { filter, alone, cwd, root: call.root, env }), subject: commands[i]! };
      verdict = strictest(verdict, next);
    }
    if (opaque && verdict.decision === "allow" && this.mode !== "auto") {
      return { decision: "ask", reason: "The command runs text that cannot be checked against the rules (substitution, eval or a here-document)." };
    }
    return verdict;
  }

  /**
   * A read-only inspection command, decided as the reads of every file it
   * would open; undefined when the command is not one (or no probe is set).
   */
  private decideInspection(part: CommandPart, how: { alone: boolean; cwd: string; root: string | undefined; env: CommandEnv }): Verdict | undefined {
    const probe = this.probeFor(how.root);
    if (!probe || part.assignments.length) return undefined;
    const reads = inspection(part.words, how.cwd, probe, how.env)?.reads ?? (how.alone ? changeDirectory(part.words, how.cwd, probe, how.env) : undefined);
    if (!reads) return undefined;
    let verdict: Verdict = { decision: "allow", reason: "It only reads inside the project." };
    // As the read tool decides each path, and with the same reasons.
    for (const path of new Set(reads.length ? reads : ["."])) {
      const read = this.decideOne({ tool: "read", kind: "read", paths: [path] }, undefined);
      if (RANK_OF[read.decision] > RANK_OF[verdict.decision]) verdict = { ...read, reason: `It reads ${path}: ${read.reason}` };
      if (verdict.decision === "deny") break;
    }
    return verdict;
  }

  /**
   * One simple command. Deny and ask rules are checked against every way of
   * reading it (as written, without its assignments, without its
   * redirections). An allow rule must show what runs: an assignment that can
   * change what the command executes has to be in the rule, and each
   * redirection is decided as the write or read of its file. A read-only
   * inspection command is decided as its reads, and an output filter after a
   * pipe adds nothing.
   */
  private probeFor(root: string | undefined): PathProbe | undefined {
    const top = root ?? this.options.projectRoot;
    if (top === undefined || this.options.projectRoot === undefined) return undefined;
    let probe = this.probes.get(top);
    if (!probe) {
      try { probe = fsProbe(top); } catch { return undefined; }
      this.probes.set(top, probe);
    }
    return probe;
  }

  private decidePart(call: CallDescriptor, part: CommandPart, stripped: string, how: { filter: boolean; alone: boolean; cwd: string; root: string | undefined; env: CommandEnv }): Verdict {
    if (!part.words.length) return this.decideOne(call, stripped);
    const bare = part.words.join(" ");
    const assigned = [...part.assignments, ...part.words].join(" ");
    const readings = [...new Set([stripped, bare, assigned, part.raw])];
    for (const rules of [this.deny, this.ask]) {
      const hit = this.match(rules, call.tool, readings, "command");
      if (hit) return this.decideOne(call, readings.find((reading) => this.ruleMatches(hit, call.tool, reading, true)) ?? stripped);
    }
    if (how.filter) return { decision: "allow", reason: "It only filters the output before it." };
    if (!part.assignments.length && !part.redirects.length && harmlessBuiltin(part.words, how.env)) return { decision: "allow", reason: "It only prints literal text." };
    const shown = part.assignments.every(safeAssignment) ? [bare, stripped] : [assigned, part.raw];
    let verdict = this.decideInspection(part, how)
      ?? shown.map((reading) => this.decideOne(call, reading)).reduce((best, next) => (RANK_OF[next.decision] < RANK_OF[best.decision] ? next : best));
    for (const redirect of part.redirects) {
      const lexical = redirectPath(redirect.target, how.cwd);
      const where = redirect.writes ? "writes to" : "reads from";
      // Through a link the file written or read is the one it names: both are decided.
      const probe = this.probeFor(how.root);
      const paths = lexical === undefined ? undefined : probe ? probe.resolve(lexical, ".") : [lexical];
      if (paths === undefined) {
        if (this.mode === "auto") continue;
        verdict = strictest(verdict, { decision: "ask", reason: `The command ${where} ${redirect.target || "a file"}, which may be outside the project or cannot be read before it runs.` });
        continue;
      }
      for (const path of paths) {
        const file = redirect.writes
          ? this.decideOne({ tool: "write", kind: "edit", paths: [path] }, undefined)
          : this.decideOne({ tool: "read", kind: "read", paths: [path] }, undefined);
        if (file.decision !== "allow") verdict = strictest(verdict, { ...file, reason: `The command ${where} ${path}: ${file.reason}` });
      }
    }
    return verdict;
  }

  private decideOne(call: CallDescriptor, command: string | undefined): Verdict {
    const subjects = command !== undefined ? [command] : call.paths ?? [];
    const denied = this.match(this.deny, call.tool, subjects, command);
    if (denied) return { decision: "deny", reason: `Denied by rule ${denied.source}.`, rule: denied.source };

    if (call.kind === "edit" && subjects.some((path) => PROTECTED.some((pattern) => matchPath(pattern, path, true)))) {
      return { decision: "ask", reason: "This path configures the agent or the repository's automation, so changing it always asks." };
    }
    const asked = this.match(this.ask, call.tool, subjects, command);
    if (asked) return { decision: "ask", reason: `Rule ${asked.source} asks first.`, rule: asked.source };

    if (this.mode === "plan" && call.kind !== "read" && call.kind !== "internal") {
      return { decision: "deny", reason: "Plan mode is read-only." };
    }
    const allowed = this.matchAll(this.allow, call.tool, subjects, command);
    if (allowed) return { decision: "allow", reason: `Allowed by rule ${allowed.source}.`, rule: allowed.source };

    switch (call.kind) {
      case "read": return { decision: "allow", reason: "Reading inside the project is allowed." };
      case "internal": return { decision: "allow", reason: "This changes only the session's own records." };
      case "edit":
        return this.mode === "accept-edits" || this.mode === "auto"
          ? { decision: "allow", reason: `Edits are allowed in ${this.mode} mode.` }
          : { decision: "ask", reason: "Edits ask unless a rule allows them." };
      case "shell":
        return this.mode === "auto"
          ? { decision: "allow", reason: "Commands are allowed in auto mode." }
          : { decision: "ask", reason: "Commands ask unless a rule allows them." };
      case "external":
        return this.mode === "auto"
          ? { decision: "allow", reason: "Allowed in auto mode." }
          : { decision: "ask", reason: "This acts outside the project, so it asks unless a rule allows it." };
      case "other":
        return this.mode === "auto"
          ? { decision: "allow", reason: "Allowed in auto mode." }
          : { decision: "allow", reason: "No rule applies to this tool." };
    }
  }

  private ruleMatches(rule: ParsedRule, tool: string, subject: string | undefined, isCommand: boolean, caseless = false): boolean {
    if (!toolMatches(rule.tool, tool)) return false;
    if (rule.specifier === undefined) return true;
    if (subject === undefined) return false;
    return isCommand ? matchCommand(rule.specifier, subject) : matchPath(rule.specifier, subject, caseless);
  }

  /** A rule that matches any subject (deny and ask: one hit is enough, and a path matches whatever its case). */
  private match(rules: ReadonlyArray<ParsedRule>, tool: string, subjects: ReadonlyArray<string>, command: string | undefined): ParsedRule | undefined {
    return rules.find((rule) => subjects.length
      ? subjects.some((subject) => this.ruleMatches(rule, tool, subject, command !== undefined, true))
      : this.ruleMatches(rule, tool, undefined, false));
  }

  /** A rule set that covers every subject (allow: all must be covered). */
  private matchAll(rules: ReadonlyArray<ParsedRule>, tool: string, subjects: ReadonlyArray<string>, command: string | undefined): ParsedRule | undefined {
    if (!subjects.length) return rules.find((rule) => this.ruleMatches(rule, tool, undefined, false));
    let last: ParsedRule | undefined;
    for (const subject of subjects) {
      last = rules.find((rule) => this.ruleMatches(rule, tool, subject, command !== undefined));
      if (!last) return undefined;
    }
    return last;
  }
}
