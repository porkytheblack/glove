/**
 * Slash commands: the built-ins the interface answers itself, parsing, and
 * completion hints merged with the project's commands (`assembled.commands()`).
 */
import type { AssembledCommand } from "lether";

export interface CommandHint {
  name: string;
  args?: string;
  description: string;
  /** "built-in", or where a project command came from. */
  source: string;
}

export const BUILTINS: ReadonlyArray<CommandHint> = [
  { name: "help", description: "Keys and commands", source: "built-in" },
  { name: "mode", args: "[name]", description: "Show the permission mode, or change it: plan, default, accept-edits, auto", source: "built-in" },
  { name: "cost", description: "Token use per thread and in total", source: "built-in" },
  { name: "tasks", description: "Show or hide the task ledger (Ctrl+T)", source: "built-in" },
  { name: "threads", description: "Show or hide the thread roster (Ctrl+O)", source: "built-in" },
  { name: "focus", args: "[thread]", description: "Follow one thread's transcript; no argument stops", source: "built-in" },
  { name: "result", args: "[n]", description: "The full result of the nth most recent tool call (default 1)", source: "built-in" },
  { name: "doctor", description: "What was loaded, from where, and what was not", source: "built-in" },
  { name: "trust", description: "Whether this project is trusted, and what it wants to run", source: "built-in" },
  { name: "rewind", args: "[checkpoint]", description: "List checkpoints, or restore the files to one", source: "built-in" },
  { name: "clear", description: "Clear the screen (the session is kept)", source: "built-in" },
  { name: "quit", description: "Leave (also /exit)", source: "built-in" },
];

const BUILTIN_NAMES = new Set([...BUILTINS.map((command) => command.name), "exit"]);

export function isBuiltin(name: string): boolean {
  return BUILTIN_NAMES.has(name);
}

/**
 * `/name args` when `text` is a command: a name of word characters, colons,
 * dots or dashes. "/etc/hosts is wrong" is a prompt, not a command.
 */
export function parseSlash(text: string): { name: string; args: string } | undefined {
  const match = /^\/([A-Za-z0-9_][\w:.-]*)(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return undefined;
  return { name: match[1]!, args: (match[2] ?? "").trim() };
}

export function projectHints(commands: ReadonlyArray<AssembledCommand>): CommandHint[] {
  return commands.map((command) => ({
    name: command.name, description: command.description, source: command.source,
    ...(command.argumentHint ? { args: command.argumentHint } : {}),
  }));
}

/** Commands whose name starts with what is typed after the slash; built-ins first. Empty once arguments are being typed. */
export function completions(text: string, hints: ReadonlyArray<CommandHint>, max = 6): CommandHint[] {
  const match = /^\/([\w:.-]*)$/.exec(text);
  if (!match) return [];
  const prefix = match[1]!.toLowerCase();
  const seen = new Set<string>();
  const out: CommandHint[] = [];
  for (const hint of [...BUILTINS, ...hints]) {
    if (seen.has(hint.name) || !hint.name.toLowerCase().startsWith(prefix)) continue;
    seen.add(hint.name);
    out.push(hint);
    if (out.length >= max) break;
  }
  return out;
}

/** What Tab turns the input into: the longest common prefix of the matches, with a space when only one matches. */
export function complete(text: string, hints: ReadonlyArray<CommandHint>): string | undefined {
  const matches = completions(text, hints, 1000);
  if (!matches.length) return undefined;
  if (matches.length === 1) return `/${matches[0]!.name} `;
  let prefix = matches[0]!.name;
  for (const match of matches) {
    while (!match.name.startsWith(prefix)) prefix = prefix.slice(0, -1);
  }
  const next = `/${prefix}`;
  return next.length > text.length ? next : undefined;
}
