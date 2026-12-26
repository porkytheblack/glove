import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

/** What a permission rule decides: run it, ask the person first, or refuse. */
export const Decision = z.enum(["allow", "ask", "deny"]);
export type Decision = z.infer<typeof Decision>;

/**
 * `leather.json` at the project root, merged over the user's
 * `~/.config/leather/config.json`. Every field is optional.
 */
export const LeatherConfig = z.object({
  /** `provider/model`, e.g. `anthropic/claude-sonnet-5-5` or `openrouter/anthropic/claude-sonnet-4`. */
  model: z.string().optional(),
  /** Extra instruction files, relative to the project root, read alongside AGENTS.md. */
  instructions: z.array(z.string()).optional(),
  /** Named commands that check the work, e.g. `{ "test": "pnpm test" }`. `run_checks` runs them without asking. */
  checks: z.record(z.string(), z.string()).optional(),
  permission: z.object({
    /** Writing and editing files. Default `allow`: Leather works in your tree, and git is your undo. */
    edit: Decision.optional(),
    /**
     * Shell commands. One decision for all, or glob patterns to decisions
     * (`{ "git push*": "ask", "rm -rf *": "deny", "*": "allow" }`; the most
     * specific matching pattern wins). Default: read-only commands run, the
     * rest ask.
     */
    bash: z.union([Decision, z.record(z.string(), Decision)]).optional(),
  }).optional(),
}).strict();
export type LeatherConfig = z.infer<typeof LeatherConfig>;

export function globalConfigPath(): string {
  const xdg = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(xdg, "leather", "config.json");
}

async function readConfigFile(file: string): Promise<LeatherConfig> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
  const parsed = LeatherConfig.safeParse(JSON.parse(text));
  if (!parsed.success) {
    throw new Error(`${file} is not a valid Leather config:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

/** The user's config with the project's laid over it. */
export async function loadConfig(root: string): Promise<LeatherConfig> {
  const [user, project] = await Promise.all([
    readConfigFile(globalConfigPath()),
    readConfigFile(join(root, "leather.json")),
  ]);
  const bash = (a: LeatherConfig["permission"], b: LeatherConfig["permission"]) => {
    const x = a?.bash, y = b?.bash;
    if (typeof x === "object" && typeof y === "object") return { ...x, ...y };
    return y ?? x;
  };
  return {
    ...user,
    ...project,
    checks: { ...user.checks, ...project.checks },
    instructions: [...(user.instructions ?? []), ...(project.instructions ?? [])],
    permission: {
      edit: project.permission?.edit ?? user.permission?.edit,
      bash: bash(user.permission, project.permission),
    },
  };
}

// ── Shell command decisions ────────────────────────────────────────────────

const READ_ONLY_COMMANDS = new Set([
  "ls", "cat", "head", "tail", "wc", "pwd", "echo", "which", "file", "stat", "tree", "du", "df",
  "grep", "egrep", "fgrep", "rg", "ag", "sort", "uniq", "cut", "diff", "basename", "dirname",
  "realpath", "readlink", "date", "env", "printenv", "whoami", "uname", "nl", "jq", "true",
]);
const READ_ONLY_GIT = new Set([
  "status", "diff", "log", "show", "blame", "ls-files", "rev-parse", "describe", "shortlog",
  "grep", "cat-file", "ls-tree", "merge-base", "reflog",
]);

/**
 * Whether a command only reads. Conservative: anything with redirection,
 * substitution or a command outside the list counts as a write.
 */
export function isReadOnlyCommand(command: string): boolean {
  if (/[<>`]|\$\(|\$\{/.test(command)) return false;
  const segments = command.split(/&&|\|\||;|\||\n/).map((part) => part.trim()).filter(Boolean);
  if (segments.length === 0) return false;
  return segments.every((segment) => {
    const words = segment.split(/\s+/);
    const [name, sub] = words;
    if (!name) return false;
    if (name === "git") {
      if (!sub || !READ_ONLY_GIT.has(sub)) return sub === "branch" && words.length === 2;
      return !words.includes("--output") && !words.some((word) => word.startsWith("--output="));
    }
    if (name === "find") return !words.some((word) => /^-(exec|execdir|delete|ok|okdir|fprint)/.test(word));
    if (name === "sed") return words.includes("-n") && !words.some((word) => /^-i/.test(word));
    return READ_ONLY_COMMANDS.has(name);
  });
}

function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "s");
}

/** What the config decides for one shell command. */
export function bashDecision(config: LeatherConfig, command: string): Decision {
  const rule = config.permission?.bash;
  const readOnly = isReadOnlyCommand(command);
  if (typeof rule === "string") return rule === "deny" ? "deny" : readOnly ? "allow" : rule;
  const trimmed = command.trim();
  const match = Object.entries(rule ?? {})
    .filter(([pattern]) => globToRegExp(pattern).test(trimmed))
    // The most specific pattern wins: the one with the most literal characters.
    .sort(([a], [b]) => b.replace(/[*?]/g, "").length - a.replace(/[*?]/g, "").length)[0];
  if (match) {
    // A catch-all never makes a read-only command ask; a specific pattern can.
    const catchAll = match[0].replace(/[*?\s]/g, "") === "";
    if (catchAll && readOnly && match[1] === "ask") return "allow";
    return match[1];
  }
  return readOnly ? "allow" : "ask";
}

export function editDecision(config: LeatherConfig): Decision {
  return config.permission?.edit ?? "allow";
}
