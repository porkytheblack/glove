/**
 * Permission policy: rules and a mode decide allow, ask or deny for a tool call.
 *
 * A rule is `Tool` or `Tool(specifier)`. Deny is checked first, then ask,
 * then allow, then the mode's default. Shell commands are split into their
 * simple commands, and every part must be allowed.
 */

import { isAbsolute } from "node:path";
import { changeDirectory, fsProbe, inspection, isOutputFilter, literalWord, physicalRoots, readRootOf, type CommandEnv, type PathProbe } from "./shellread.js";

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
  /** For a shell line that asks: the allow rule that would cover that command. */
  suggestion?: string;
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
  /**
   * Standard input given as text on the line: a here-document (`<<EOF`) or a
   * here-string (`<<<word`). Text, not a file: nothing is opened for it.
   */
  input?: "here-document" | "here-string";
  /**
   * The input operators as written, with their word (`<<'EOF'`, `<<<"text"`). An allow rule
   * must show them: `shell(python3 *)` covers `python3 - <<'EOF'`, `shell(python3 -)` does not.
   */
  inputs?: string[];
  /**
   * True when that text expands a variable (an unquoted here-document's body, a here-string
   * with `$`): the command is then not decided as a harmless read or print, since what it is
   * given comes from the environment, as `echo $HOME` is not.
   */
  inputExpands?: boolean;
}

export interface SplitCommand {
  /** The simple commands, in order, with leading assignments dropped. */
  commands: string[];
  /** The same commands taken apart, in the same order. */
  parts: CommandPart[];
  /** True when part of the line is not plain commands: substitution, eval, a here-document's text. */
  opaque: boolean;
  /**
   * True when part of the line may run code the parts do not show (substitution, eval, a
   * here-document whose expansion runs a command). A here-document's text alone is input,
   * not code: it makes the line `opaque` but not `unchecked`.
   */
  unchecked: boolean;
  /** What made the line unchecked, for the model; set with `unchecked`. */
  opaqueReason?: string;
  /** The operator before each part (`|`, `&&`, `||`, `;`, `&`); "" for the first. */
  operators: string[];
  /** True when parts were grouped in a subshell or braces, which the parts alone do not show. */
  grouped: boolean;
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/;

/** Targets a redirection may name without touching a file, whatever the operator. */
const HARMLESS_TARGET = /^(?:\/dev\/null|\/dev\/stdout|\/dev\/stderr)$/;

/**
 * A descriptor to duplicate (`2>&1`, `<&0`), move (`>&3-`) or close (`>&-`): only after `>&`
 * or `<&`. After `>`, `>>`, `&>`, `<` and the rest, `1` or `-` is a file of that name.
 */
const DESCRIPTOR_TARGET = /^(?:\d+-?|-)$/;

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
      else if (char === "<" && raw[j] === "<") {
        // "<<<" a here-string, "<<-" and "<<" a here-document.
        op += "<"; j++;
        if (raw[j] === "<" || raw[j] === "-") { op += raw[j]; j++; }
      }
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
  let input: CommandPart["input"];
  const inputs: string[] = [];
  let inputExpands = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.op !== undefined) {
      const target = tokens[i + 1]?.op === undefined ? tokens[++i]?.text ?? "" : "";
      // Text on the line, not a file. What it expands is checked where the line is split.
      if (token.op === "<<" || token.op === "<<-") { input = "here-document"; inputs.push(`${token.text}${target}`); continue; }
      if (token.op === "<<<") { input = "here-string"; inputs.push(`${token.text}${target}`); if (/[$`]/.test(target)) inputExpands = true; continue; }
      // "&>" and ">&file" both send output to a file; ">&2" duplicates a descriptor.
      const writes = token.op !== "<" && token.op !== "<&";
      const descriptor = (token.op === ">&" || token.op === "<&") && DESCRIPTOR_TARGET.test(target);
      if (target === "" || !(descriptor || HARMLESS_TARGET.test(target))) redirects.push({ op: token.op, target, writes });
      continue;
    }
    if (!words.length && ASSIGNMENT.test(token.text)) assignments.push(token.text);
    else words.push(token.text);
  }
  return { raw, assignments, words, redirects, ...(input ? { input, inputs } : {}), ...(inputExpands ? { inputExpands } : {}) };
}

/**
 * Whether the text at `i` expands into something that runs code: command
 * substitution, arithmetic (which evaluates a variable's value, and so can
 * run a substitution held in it), a subscript other than a plain number
 * (arithmetic too), and `${…@…}` transformations (`@P` expands prompt escapes).
 * `${PIPESTATUS[0]}` and `${#}` and the like only read a value.
 */
function expandsAt(text: string, i: number): boolean {
  const char = text[i];
  if (char === "`") return true;
  if (char !== "$") return false;
  const next = text[i + 1];
  if (next === "(" || next === "[") return true;
  if (next !== "{") return false;
  const close = text.indexOf("}", i + 2);
  const inner = close < 0 ? text.slice(i + 2) : text.slice(i + 2, close);
  if (/^[A-Za-z_][A-Za-z0-9_]*\[(?:\d+|@|\*)\]$/.test(inner)) return false;
  // A subscript, a transformation, or a substring offset (arithmetic on its own).
  return /[[@]/.test(inner) || /:[^-=?+]/.test(inner);
}

/** A here-document's delimiter word at `start`: its text and where it ends; undefined when there is none. */
function delimiterAt(line: string, start: number): { delimiter: string; quoted: boolean; end: number } | undefined {
  let k = start;
  while (k < line.length && !/[\s;&|<>()]/.test(line[k]!)) {
    const char = line[k]!;
    if (char === "'" || char === '"') {
      const close = line.indexOf(char, k + 1);
      if (close < 0) return undefined;
      k = close + 1;
      continue;
    }
    k += char === "\\" ? 2 : 1;
  }
  const word = line.slice(start, Math.min(k, line.length));
  if (!word) return undefined;
  // Any quoting of the word leaves the body as written; the delimiter is the word without its quotes.
  return { delimiter: word.replace(/\\(.)/g, "$1").replace(/['"]/g, ""), quoted: /['"\\]/.test(word), end: k };
}

/** Whether an unquoted here-document's body runs code when it is expanded: `$(…)`, backticks, arithmetic. */
function bodyExpands(body: string): boolean {
  for (let i = 0; i < body.length; i++) {
    // In a here-document a backslash escapes `$`, a backtick and itself.
    if (body[i] === "\\") { i++; continue; }
    if (expandsAt(body, i)) return true;
  }
  return false;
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
  let unchecked = false;
  let opaqueReason: string | undefined;
  const opaqueBy = (reason: string) => { opaque = true; unchecked = true; opaqueReason ??= reason; };
  let grouped = false;
  let current = "";
  /** Here-documents started on the current line, whose bodies follow its newline. */
  const pending: Array<{ delimiter: string; quoted: boolean; strip: boolean; part: number }> = [];
  /** `$` is ANSI-C quoting (`$'…'`), in which a backslash escapes the closing quote. */
  let quote: '"' | "'" | "$" | undefined;
  const push = () => {
    let text = current.trim();
    current = "";
    // A group's braces are words of their own ("{ a; }"); "${x}" and "{a,b}" end in a brace that is not one.
    // A subshell's ")" closes more than the part opened: "$(id)" does not.
    let ungrouped = text.replace(/^\(\s*/, "").replace(/^\{\s+/, "");
    const unbalanced = (ungrouped.match(/\)/g)?.length ?? 0) > (ungrouped.match(/\(/g)?.length ?? 0);
    ungrouped = ungrouped.replace(unbalanced ? /\s*\)$/ : /(?:^|\s)\}$/, "").trim();
    if (ungrouped !== text) grouped = true;
    text = ungrouped;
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
  const SUBSTITUTION = "It runs a command substitution ($(…) or backticks), arithmetic or a variable transformation whose result the rules cannot see before it runs.";
  /** The bodies of the here-documents started on the line that ends at `newline`; returns where the next line starts. */
  const readBodies = (newline: number): number => {
    let pos = newline + 1;
    for (const doc of pending) {
      let found = false;
      while (pos <= line.length) {
        const end = line.indexOf("\n", pos);
        const stop = end < 0 ? line.length : end;
        const text = line.slice(pos, stop);
        pos = stop + 1;
        if ((doc.strip ? text.replace(/^\t+/, "") : text) === doc.delimiter) { found = true; break; }
        // An unquoted delimiter: the body is expanded, so a substitution in it runs.
        if (!doc.quoted && /\$/.test(text.replace(/\\[\\$`]/g, ""))) { const owner = parts[doc.part]; if (owner) owner.inputExpands = true; }
        if (!doc.quoted && bodyExpands(text)) opaqueBy(`The here-document's text runs a command substitution or arithmetic when it is expanded. Quote its delimiter (<<'${doc.delimiter}') to pass the text as written.`);
        if (end < 0) break;
      }
      if (!found) opaqueBy(`The here-document is not closed by a line holding only ${doc.delimiter}.`);
    }
    pending.length = 0;
    return pos;
  };
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quote) {
      if (char === "\\" && quote !== "'") { current += char + (line[++i] ?? ""); continue; }
      if (char === (quote === "$" ? "'" : quote)) quote = undefined;
      else if (quote === '"' && expandsAt(line, i)) opaqueBy(SUBSTITUTION);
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
    if (char === "<" && line[i + 1] === "<") {
      if (line[i + 2] === "<") { current += "<<<"; i += 2; continue; }
      // A here-document: its body is text for the command's input, read after this line ends.
      let start = i + 2;
      const strip = line[start] === "-";
      if (strip) start++;
      while (line[start] === " " || line[start] === "\t") start++;
      const word = delimiterAt(line, start);
      if (!word) { opaqueBy("The here-document has no delimiter word."); current += line.slice(i, start); i = start - 1; continue; }
      pending.push({ delimiter: word.delimiter, quoted: word.quoted, strip, part: parts.length });
      opaque = true;
      current += line.slice(i, word.end);
      i = word.end - 1;
      continue;
    }
    if (expandsAt(line, i)) opaqueBy(SUBSTITUTION);
    if ((char === "<" || char === ">") && line[i + 1] === "(") opaqueBy("It uses process substitution (<(…) or >(…)), which runs a command the rules cannot see.");
    if (char === "\n") {
      push();
      operator = ";";
      if (pending.length) i = readBodies(i) - 1;
      continue;
    }
    if (char === ";") { push(); operator = ";"; continue; }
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
  if (quote) opaqueBy("A quote is not closed.");
  push();
  if (pending.length) opaqueBy("The here-document has no body: the line ends before it.");
  if (parts.some(({ words }) => /^(eval|source|exec|\.|coproc)$/.test(words[0] ?? "") || /^(?:\S*\/)?(?:bash|sh|zsh|dash|ksh)$/.test(words[0] ?? "") && words.slice(1).some((word) => /^-[A-Za-z]*c[A-Za-z]*$/.test(word)))) {
    opaqueBy("It runs text as a command (eval, source, exec or a shell's -c), which the rules cannot check.");
  }
  return { commands, parts, opaque, unchecked, ...(opaqueReason ? { opaqueReason } : {}), operators, grouped };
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
 * `lexical` has its `..` applied to the text; `written` keeps them, for a
 * probe to walk as the kernel does (a `..` after a link goes up from the
 * link's target, not from where the link sits).
 */
function redirectPath(target: string, cwd = "."): { lexical: string; written: string } | undefined {
  let text = target;
  if (/^'[^']*'$/.test(text) || /^"[^"$`\\]*"$/.test(text)) text = text.slice(1, -1);
  if (!text || /[$`'"\\*?[\]{}~]/.test(text) || text.startsWith("/")) return undefined;
  const segments: string[] = cwd === "." ? [] : cwd.split("/").filter(Boolean);
  for (const segment of text.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") { if (!segments.length) return undefined; segments.pop(); continue; }
    segments.push(segment);
  }
  if (!segments.length) return undefined;
  return { lexical: segments.join("/"), written: cwd === "." ? text : `${cwd}/${text}` };
}

/**
 * Expansions that print a number the shell keeps about itself and run nothing: the last exit
 * status, the argument count, the shell's and the last background job's process ids, and an
 * element of the exit statuses of the last pipeline. Ordinary variables are not among them:
 * their values come from the environment, and the earlier review kept `echo $HOME` asking.
 */
const STATUS_EXPANSION = /\$(?:\?|#|\$|!|\{PIPESTATUS\[(?:\d+|@|\*)\]\})/g;

/**
 * `echo` with literal words (and the status expansions above), `true` and `:`: bash builtins
 * that print fixed text or nothing. No option but `-n`: `-e` turns escapes into bytes, and a
 * word that only looks like text could be an option. An exported function of the same name
 * would run instead of the builtin. (`printf` is not among them: hosts and their tests use a
 * bare `printf` as the plain example of a command that asks unless a rule allows it.)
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
  /** The word as text, with the status expansions taken out; undefined when anything else expands. */
  const text = (word: string): string | undefined => {
    // In single quotes these are text anyway; taking them out changes nothing that matters here.
    const rest = word.replace(STATUS_EXPANSION, "");
    return rest === "" || rest === '""' ? "" : literalWord(rest);
  };
  return args.every((word) => text(word) !== undefined);
}

/**
 * The rule that would allow one simple command: its words and the text it is given as input
 * (any delimiter), with its assignments when one of them changes what runs. Not its
 * redirections: one to /dev/null or a descriptor changes nothing, and one to a file is
 * decided as the read or write it is, whatever the rule says.
 */
function ruleFor(command: string): string {
  const part = parsePart(command);
  if (!part.words.length) return command.trim();
  const inputs = (part.inputs ?? []).map((input) => input.replace(/^(\d*<<<?).*$/s, "$1*"));
  return [...(part.assignments.every(safeAssignment) ? [] : part.assignments), ...part.words, ...inputs].join(" ");
}

/** Bash's reserved words: a part that starts with one is a loop or a conditional, not a command. */
const RESERVED = new Set(["for", "while", "until", "do", "done", "if", "then", "elif", "else", "fi", "case", "esac", "select", "function"]);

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
  /**
   * Directories outside the project that reads may look in without asking:
   * the read tool, and read-only shell commands (`ls /usr/share/fonts`). Absolute paths;
   * each is taken as the directory it names when the policy is made, links resolved, and a
   * path is inside one only when where it leads (links followed) is. Deny and ask rules
   * still apply to every file in them. Default: none.
   */
  readRoots?: ReadonlyArray<string>;
}

export class PermissionPolicy {
  readonly mode: Mode;
  private readonly allow: ParsedRule[];
  private readonly ask: ParsedRule[];
  private readonly deny: ParsedRule[];
  private readonly headless: boolean;
  private readRoots: string[];

  private readonly probes = new Map<string, PathProbe>();
  private options: PolicyOptions;

  constructor(options: PolicyOptions = {}) {
    this.options = options;
    this.mode = options.mode ?? "default";
    this.headless = options.headless ?? false;
    this.readRoots = physicalRoots(options.readRoots);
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
    const copy = new PermissionPolicy({ ...this.options, mode, readRoots: [] });
    // The directories as they were resolved when this policy was made: a link swapped in since is not followed.
    copy.readRoots = this.readRoots;
    return copy;
  }

  decide(call: CallDescriptor): Verdict {
    let verdict = call.kind === "shell" && call.command !== undefined
      ? this.decideShell(call as CallDescriptor & { command: string })
      : this.decideOne(call, undefined);
    if (call.via !== undefined && call.via !== call.tool && verdict.decision !== "deny") verdict = strictest(verdict, this.decideVia(call, call.via));
    if (verdict.decision === "ask" && this.headless) {
      const rule = verdict.suggestion === "" ? undefined : this.suggest(call, verdict);
      return {
        ...(verdict.subject !== undefined ? { subject: verdict.subject } : {}), ...(verdict.suggestion !== undefined ? { suggestion: verdict.suggestion } : {}), decision: "deny",
        reason: `${verdict.reason} Nobody is present to approve it${rule ? `; a rule such as ${rule} would allow it.` : ", and no rule would allow it as written."}`,
      };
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
    if (call.kind === "shell" && call.command) return `shell(${verdict.suggestion ?? ruleFor(verdict.subject ?? splitCommand(call.command).commands[0] ?? call.command)})`;
    if (call.paths?.length) return `${call.tool}(${call.paths[0]})`;
    return call.tool;
  }

  private decideShell(call: CallDescriptor & { command: string }): Verdict {
    const { commands, parts, unchecked, opaqueReason, operators, grouped } = splitCommand(call.command);
    // A deny rule written against the whole line still applies to it.
    const whole = this.match(this.deny, call.tool, [call.command], undefined);
    if (whole) return { decision: "deny", reason: `Denied by rule ${whole.source}.`, rule: whole.source };
    if (!commands.length) return { decision: "deny", reason: "Empty command." };
    const env = call.env ?? process.env;
    const probe = this.probeFor(call.root);
    // A line that sets shell options or the glob ignore list first: what its globs match is not decided here.
    const globs = !parts.some((part) => part.words[0] === "shopt" || part.words[0] === "set" || part.assignments.some((assignment) => assignment.startsWith("GLOBIGNORE=")));
    /**
     * Where the next part runs, relative to the root: the call's directory until a `cd` moves
     * it; undefined once that cannot be known (a `cd` outside the project, in a subshell or
     * group, or one that may fail before the parts after it run). Paths are then not decided
     * as the project's files: reads fall back to the rules, and a redirection asks.
     */
    let cwd: string | undefined = call.cwd ?? ".";
    const relativePath = (env.PATH ?? "").split(":").some((entry) => !entry || !isAbsolute(entry));
    let verdict: Verdict = { decision: "allow", reason: "Every part of the command is allowed." };
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      // Plumbing: a filter that reads only the pipe before it opens no file and runs nothing.
      const filter = operators[i] === "|" && !part.assignments.length && !part.redirects.length && isOutputFilter(part.words, { env, ...(probe ? { probe } : {}) });
      const target: string[] | undefined = probe && cwd !== undefined && !env.CDPATH ? changeDirectory(part.words, cwd, probe, env) : undefined;
      // With a relative PATH entry, where the line runs also chooses which program a name runs: cd then needs a rule.
      const cd = relativePath ? undefined : target;
      const next = { ...this.decidePart(call, part, commands[i]!, { filter, cwd, root: call.root, env, globs, cd }), subject: commands[i]!, suggestion: ruleFor(part.raw) };
      verdict = strictest(verdict, next);
      if (["cd", "pushd", "popd", "builtin", "command"].includes(part.words[0] ?? "")) {
        // Only `cd dir && …` moves the parts after it for certain: after ";" they run even when cd fails.
        const follows = operators[i + 1];
        cwd = target && !grouped && operators[i] !== "|" && follows === "&&" ? target[target.length - 1] : undefined;
      }
    }
    if (unchecked && verdict.decision !== "deny" && this.mode !== "auto") {
      const why = opaqueReason ?? "The command runs text that cannot be checked against the rules (substitution, eval or a here-document).";
      // No allow rule lifts this: an empty suggestion says so.
      return verdict.decision === "allow" ? { decision: "ask", reason: why, suggestion: "" } : { ...verdict, reason: `${verdict.reason} ${why}`, suggestion: "" };
    }
    return verdict;
  }

  /** Paths decided as the read tool decides each, and with the same reasons. */
  private decideReads(reads: ReadonlyArray<string>, allowed: string): Verdict {
    let verdict: Verdict = { decision: "allow", reason: allowed };
    for (const path of new Set(reads.length ? reads : ["."])) {
      const read = this.decideOne({ tool: "read", kind: "read", paths: [path] }, undefined);
      if (RANK_OF[read.decision] > RANK_OF[verdict.decision]) verdict = { ...read, reason: `It reads ${path}: ${read.reason}` };
      if (verdict.decision === "deny") break;
    }
    return verdict;
  }

  /**
   * A read-only inspection command, decided as the reads of every file it
   * would open; undefined when the command is not one (or no probe is set,
   * or where it runs is not known). Why a glob in it could not be expanded
   * goes to `notes`.
   */
  private decideInspection(part: CommandPart, how: { cwd: string | undefined; root: string | undefined; env: CommandEnv; globs: boolean }, notes: string[]): Verdict | undefined {
    const probe = this.probeFor(how.root);
    if (!probe || part.assignments.length || how.cwd === undefined) return undefined;
    const reads = inspection(part.words, how.cwd, probe, how.env, { globs: how.globs, notes })?.reads;
    if (!reads) return undefined;
    return this.decideReads(reads, reads.some((path) => isAbsolute(path)) ? "It only reads inside the project and its read roots." : "It only reads inside the project.");
  }

  private probeFor(root: string | undefined): PathProbe | undefined {
    const top = root ?? this.options.projectRoot;
    if (top === undefined || this.options.projectRoot === undefined) return undefined;
    let probe = this.probes.get(top);
    if (!probe) {
      try { probe = fsProbe(top, this.readRoots); } catch { return undefined; }
      this.probes.set(top, probe);
    }
    return probe;
  }

  /**
   * One simple command. Deny and ask rules are checked against every way of
   * reading it (as written, without its assignments, without its
   * redirections). An allow rule must show what runs: an assignment that can
   * change what the command executes has to be in the rule, and so does text
   * given as its input (`<<'EOF'`); redirections need not be in it, since each
   * is decided as the write or read of its file and one to /dev/null or
   * another descriptor changes nothing. A read-only inspection command is
   * decided as its reads, `cd` into the project as a read of the directory,
   * and an output filter after a pipe adds nothing.
   */
  private decidePart(call: CallDescriptor, part: CommandPart, stripped: string, how: { filter: boolean; cwd: string | undefined; root: string | undefined; env: CommandEnv; globs: boolean; cd: string[] | undefined }): Verdict {
    if (!part.words.length) return this.decideOne(call, stripped);
    const inputs = part.inputs ?? [];
    const bare = part.words.join(" ");
    const withInput = [...part.words, ...inputs].join(" ");
    const assigned = [...part.assignments, ...part.words].join(" ");
    const assignedInput = [...part.assignments, ...part.words, ...inputs].join(" ");
    const readings = [...new Set([stripped, bare, withInput, assigned, assignedInput, part.raw])];
    for (const rules of [this.deny, this.ask]) {
      const hit = this.match(rules, call.tool, readings, "command");
      if (hit) return this.decideOne(call, readings.find((reading) => this.ruleMatches(hit, call.tool, reading, true)) ?? stripped);
    }
    if (how.filter) return { decision: "allow", reason: "It only filters the output before it." };
    const notes: string[] = [];
    let verdict: Verdict | undefined;
    if (!part.assignments.length && !part.inputExpands) {
      if (how.cd && !part.redirects.length && !inputs.length) return this.decideReads(how.cd, "It changes to a directory inside the project; the commands after it are decided from there.");
      verdict = harmlessBuiltin(part.words, how.env) ? { decision: "allow", reason: "It only prints text." } : this.decideInspection(part, how, notes);
    }
    if (!verdict) {
      const shown = part.assignments.every(safeAssignment) ? [withInput, stripped] : [assignedInput, part.raw];
      verdict = shown.map((reading) => this.decideOne(call, reading)).reduce((best, next) => (RANK_OF[next.decision] < RANK_OF[best.decision] ? next : best));
      if (verdict.decision !== "allow") {
        const teach = RESERVED.has(part.words[0]!)
          ? "Loops and conditionals are not checked part by part: run the commands in them directly on the files (head -n 6 a.md b.md prints each file under its name, as a loop over them would)."
          : notes.join(" ");
        if (teach) verdict = { ...verdict, reason: `${verdict.reason} ${teach}` };
      }
    }
    for (const redirect of part.redirects) {
      const lexical = how.cwd === undefined ? undefined : redirectPath(redirect.target, how.cwd);
      const where = redirect.writes ? "writes to" : "reads from";
      // Through a link the file written or read is the one it names: both are decided.
      const probe = this.probeFor(how.root);
      const paths = lexical === undefined ? undefined : probe ? probe.resolve(lexical.written, ".") : [lexical.lexical];
      if (paths === undefined || paths.some((path) => isAbsolute(path))) {
        if (this.mode === "auto") continue;
        const why = how.cwd === undefined
          ? "after a cd that leaves the project or may not happen, so where it is cannot be checked. Run it from the project with a path inside it, or use the write tool."
          : `which may be outside the project or cannot be read before it runs.${redirect.writes ? " Write inside the project, with the write tool or a redirection to a project path." : ""}`;
        const asked = `The command ${where} ${redirect.target || "a file"}, ${why}`;
        // Already asked for another reason: both are worth knowing to find what would work.
        verdict = verdict.decision === "ask" ? { ...verdict, reason: `${verdict.reason} ${asked}` } : strictest(verdict, { decision: "ask", reason: asked });
        continue;
      }
      for (const path of paths) {
        // A write is decided as the write and edit tools would decide a change to the file.
        const file = redirect.writes
          ? strictest(this.decideOne({ tool: "write", kind: "edit", paths: [path] }, undefined), this.decideOne({ tool: "edit", kind: "edit", paths: [path] }, undefined))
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

    // Paths are named from the project root; an absolute one lies outside it.
    const outside = command === undefined ? subjects.filter((path) => isAbsolute(path)) : [];
    switch (call.kind) {
      case "read": {
        const loose = outside.find((path) => !readRootOf(this.readRoots, path));
        if (loose !== undefined) return { decision: "ask", reason: `${loose} is outside the project. Reads outside it ask unless it lies in one of the read roots (the readRoots option, or permissions.readRoots in settings).` };
        return { decision: "allow", reason: outside.length ? "Reading inside a read root is allowed." : "Reading inside the project is allowed." };
      }
      case "internal": return { decision: "allow", reason: "This changes only the session's own records." };
      case "edit":
        if (outside.length) return { decision: "ask", reason: `${outside[0]} is outside the project, so changing it asks.` };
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
