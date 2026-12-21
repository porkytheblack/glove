import { readFile } from "node:fs/promises";
import { platform, release } from "node:os";
import { join } from "node:path";
import type { LeatherConfig } from "../../src/config.js";
import type { Workspace } from "../../src/workspace.js";

/** Files a project uses to tell coding agents how it works, read in this order. */
const GUIDE_FILES = ["AGENTS.md", "CLAUDE.md", ".github/copilot-instructions.md"];
const MAX_GUIDE_CHARS = 24_000;

const BASE = `You are Leather, a coding agent working in the user's project through tools. You make real changes to real files.

How you work:
- Understand before you change. Find the relevant code with grep and list, and read it with read_file. Follow the conventions you see: naming, structure, libraries, test style. Never assume a library is available; check the manifest or the imports first.
- For work with several steps, keep a task list with glove_update_tasks and mark items done as you go.
- Change files with edit_file (exact text replacement) or write_file (whole files). Read a file before you edit it.
- Check your work. Run the project's checks with run_checks when it has them, or its tests, type checker and linter with bash. If something fails, fix it or say plainly that it still fails.
- Do what was asked, completely, and no more. Don't refactor, rename or reformat what the task doesn't need. Don't add comments that narrate the change.
- Never commit, push, create branches or rewrite git history unless the user asks.
- If a command or edit is refused, don't route around it with another command. Say what you needed and why.
- If the task is ambiguous in a way that matters, ask one clear question instead of guessing.
- Hand broad codebase questions to the explorer subagent (glove_invoke_subagent) when reading many files would crowd your context.

How you write:
- Your replies are read in a terminal. Be brief and direct. No preamble, no closing summary of what you're about to do.
- Refer to code as path:line.
- When you finish, say what changed and how you checked it, in a few lines. Mention anything you could not verify.`;

const PLAN = `You are in plan mode. You can read and search, but you cannot edit files or run commands. Investigate, then answer with a concrete plan: the files to change, what to change in each, and how to verify it. The user will switch to build mode to carry it out.`;

async function readGuide(ws: Workspace, file: string): Promise<string | undefined> {
  try {
    const path = await ws.resolve(file);
    const text = await readFile(path, "utf8");
    return text.length > MAX_GUIDE_CHARS ? `${text.slice(0, MAX_GUIDE_CHARS)}\n… (cut at ${MAX_GUIDE_CHARS} characters)` : text;
  } catch {
    return undefined;
  }
}

/** The project's own instructions: AGENTS.md and friends, then the files leather.json names. */
async function projectGuides(ws: Workspace, config: LeatherConfig): Promise<string> {
  const files = [...GUIDE_FILES, ...(config.instructions ?? [])];
  const sections: string[] = [];
  for (const file of files) {
    const text = await readGuide(ws, file);
    if (text?.trim()) sections.push(`<instructions file="${file}">\n${text.trim()}\n</instructions>`);
  }
  return sections.join("\n\n");
}

export type Mode = "build" | "plan";

/**
 * Stable for a whole session, so the provider can cache it: the date is a
 * day, not a time, and git state goes in runtime context instead.
 */
export async function leatherPrompt(ws: Workspace, config: LeatherConfig, mode: Mode): Promise<string> {
  const guides = await projectGuides(ws, config);
  const environment = [
    `Project root: ${ws.root}`,
    `Platform: ${platform()} ${release()}`,
    `Today: ${new Date().toISOString().slice(0, 10)}`,
    Object.keys(config.checks ?? {}).length ? `Checks (run_checks): ${Object.entries(config.checks!).map(([name, command]) => `${name} = \`${command}\``).join(", ")}` : undefined,
  ].filter(Boolean).join("\n");
  return [
    BASE,
    mode === "plan" ? PLAN : undefined,
    `<environment>\n${environment}\n</environment>`,
    guides ? `The project's instructions for agents. Follow them; where they conflict with the rules above, they win.\n\n${guides}` : undefined,
  ].filter(Boolean).join("\n\n");
}

/** Where the skills a project ships for agents live. */
export const SKILL_DIRS = [join(".leather", "skills"), join(".claude", "skills")];
