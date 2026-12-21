import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The Leather package itself: where `agents/` and `foundry.application.ts` live. */
export const packageDir = fileURLToPath(new URL("../", import.meta.url));

/**
 * Where Leather keeps everything it remembers, outside the projects it works
 * on: `$LEATHER_HOME`, else `$XDG_DATA_HOME/leather`, else
 * `~/.local/share/leather`.
 */
export function leatherHome(): string {
  if (process.env.LEATHER_HOME) return process.env.LEATHER_HOME;
  const xdg = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(xdg, "leather");
}

/** A short, stable id for a project root. */
export function projectKey(root: string): string {
  return createHash("sha256").update(root).digest("hex").slice(0, 16);
}

/**
 * One project's state: Foundry's data (`foundry.json`), transcripts and the
 * lock. One state directory per project keeps one Foundry runtime per data
 * store, as Foundry requires, while several projects run side by side.
 *
 * The CLI sets LEATHER_STATE_DIR before it starts the runtime; run processes
 * inherit it.
 */
export function stateDir(): string {
  const dir = process.env.LEATHER_STATE_DIR;
  if (!dir) throw new Error("LEATHER_STATE_DIR is not set: start Leather with the leather command.");
  return dir;
}

export function statePath(...parts: string[]): string {
  return join(stateDir(), ...parts);
}

export function projectStateDir(root: string): string {
  return join(leatherHome(), "projects", projectKey(root));
}
