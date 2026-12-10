/**
 * Permission policy: rules and a mode decide allow, ask or deny for a tool call.
 *
 * A rule is `Tool` or `Tool(specifier)`. Deny is checked first, then ask,
 * then allow, then the mode's default. Shell commands are split into their
 * simple commands, and every part must be allowed.
 */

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
}

export interface Verdict {
  decision: Decision;
  reason: string;
  /** The rule that decided it, when one did. */
  rule?: string;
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

/** `**` crosses directories, `*` stays inside one. A pattern with no `/` matches at any depth. */
export function matchPath(pattern: string, path: string): boolean {
  const clean = path.replace(/^\.\//, "");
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
  if (regex.test(clean)) return true;
  return !pattern.includes("/") && regex.test(clean.split("/").pop() ?? clean);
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

export interface SplitCommand {
  /** The simple commands, in order. */
  commands: string[];
  /** True when part of the line cannot be read statically (substitution, a here-document, eval). */
  opaque: boolean;
}

/**
 * Split a shell line into its simple commands on `;`, `&&`, `||`, `|`, `&`
 * and newlines, outside quotes. Leading `VAR=value` assignments are dropped.
 */
export function splitCommand(line: string): SplitCommand {
  const commands: string[] = [];
  let opaque = false;
  let current = "";
  let quote: '"' | "'" | undefined;
  const push = () => {
    let text = current.trim();
    current = "";
    while (/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/.test(text)) {
      text = text.replace(/^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S*)\s+/, "");
    }
    text = text.replace(/^[({]\s*/, "").replace(/\s*[)}]$/, "").trim();
    if (text) commands.push(text);
  };
  for (let i = 0; i < line.length; i++) {
    const char = line[i]!;
    if (quote) {
      if (char === "\\" && quote === '"') { current += char + (line[++i] ?? ""); continue; }
      if (char === quote) quote = undefined;
      if (quote === '"' && (char === "`" || (char === "$" && line[i + 1] === "("))) opaque = true;
      current += char;
      continue;
    }
    if (char === "\\") { current += char + (line[++i] ?? ""); continue; }
    if (char === '"' || char === "'") { quote = char; current += char; continue; }
    if (char === "`" || (char === "$" && line[i + 1] === "(") || (char === "<" && line[i + 1] === "<") || (char === "<" && line[i + 1] === "(")) opaque = true;
    if (char === ";" || char === "\n") { push(); continue; }
    if (char === "&" || char === "|") {
      // "2>&1" and ">&2" are redirections, not separators.
      if (char === "&" && /[<>]$/.test(current)) { current += char; continue; }
      if (line[i + 1] === char) i++;
      push();
      continue;
    }
    current += char;
  }
  if (quote) opaque = true;
  push();
  if (commands.some((command) => /^(eval|source|exec|\.)(\s|$)/.test(command) || /^(bash|sh|zsh)\s+-c\b/.test(command))) opaque = true;
  return { commands, opaque };
}

/** Paths that ask in every mode: they change what the agent itself is allowed to do. */
const PROTECTED: ReadonlyArray<string> = [
  ".lether/**", ".claude/**", ".git/**", ".github/workflows/**", ".gitlab-ci.yml", ".circleci/**",
];

const DEFAULT_DENY: ReadonlyArray<string> = [
  "read(.env)", "read(.env.*)", "edit(.env)", "edit(.env.*)", "write(.env)", "write(.env.*)",
  "read(*.pem)", "read(id_rsa)", "read(id_ed25519)",
];

function strictest(a: Verdict, b: Verdict): Verdict {
  const rank: Record<Decision, number> = { allow: 0, ask: 1, deny: 2 };
  return rank[b.decision] > rank[a.decision] ? b : a;
}

export class PermissionPolicy {
  readonly mode: Mode;
  private readonly allow: ParsedRule[];
  private readonly ask: ParsedRule[];
  private readonly deny: ParsedRule[];
  private readonly headless: boolean;

  private options: { rules?: Rules; mode?: Mode; headless?: boolean; defaultDeny?: boolean };

  constructor(options: { rules?: Rules; mode?: Mode; headless?: boolean; defaultDeny?: boolean } = {}) {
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
    const verdict = call.kind === "shell" && call.command !== undefined
      ? this.decideShell(call as CallDescriptor & { command: string })
      : this.decideOne(call, undefined);
    if (verdict.decision === "ask" && this.headless) {
      return { decision: "deny", reason: `${verdict.reason} Nobody is present to approve it; a rule such as ${this.suggest(call)} would allow it.` };
    }
    return verdict;
  }

  private suggest(call: CallDescriptor): string {
    if (call.kind === "shell" && call.command) return `shell(${splitCommand(call.command).commands[0] ?? call.command})`;
    if (call.paths?.length) return `${call.tool}(${call.paths[0]})`;
    return call.tool;
  }

  private decideShell(call: CallDescriptor & { command: string }): Verdict {
    const { commands, opaque } = splitCommand(call.command);
    // A deny rule written against the whole line still applies to it.
    const whole = this.match(this.deny, call.tool, [call.command], undefined);
    if (whole) return { decision: "deny", reason: `Denied by rule ${whole.source}.`, rule: whole.source };
    if (!commands.length) return { decision: "deny", reason: "Empty command." };
    let verdict: Verdict = { decision: "allow", reason: "Every part of the command is allowed." };
    for (const command of commands) verdict = strictest(verdict, this.decideOne(call, command));
    if (opaque && verdict.decision === "allow" && this.mode !== "auto") {
      return { decision: "ask", reason: "The command runs text that cannot be checked against the rules (substitution, eval or a here-document)." };
    }
    return verdict;
  }

  private decideOne(call: CallDescriptor, command: string | undefined): Verdict {
    const subjects = command !== undefined ? [command] : call.paths ?? [];
    const denied = this.match(this.deny, call.tool, subjects, command);
    if (denied) return { decision: "deny", reason: `Denied by rule ${denied.source}.`, rule: denied.source };

    if (call.kind === "edit" && subjects.some((path) => PROTECTED.some((pattern) => matchPath(pattern, path)))) {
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

  private ruleMatches(rule: ParsedRule, tool: string, subject: string | undefined, isCommand: boolean): boolean {
    if (!toolMatches(rule.tool, tool)) return false;
    if (rule.specifier === undefined) return true;
    if (subject === undefined) return false;
    return isCommand ? matchCommand(rule.specifier, subject) : matchPath(rule.specifier, subject);
  }

  /** A rule that matches any subject (deny and ask: one hit is enough). */
  private match(rules: ReadonlyArray<ParsedRule>, tool: string, subjects: ReadonlyArray<string>, command: string | undefined): ParsedRule | undefined {
    return rules.find((rule) => subjects.length
      ? subjects.some((subject) => this.ruleMatches(rule, tool, subject, command !== undefined))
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
