/**
 * The exported environment of a shell session, carried from one command to
 * the next.
 *
 * After a command the shell writes its exported variables as NUL-separated
 * `name=value` records using builtins only (so a command that breaks PATH
 * cannot break the capture). The values are parsed here and handed to the
 * next command through the process environment, never through shell text, so
 * no value is ever read as shell.
 */
import { isSecretName, redactSecrets } from "./secrets.js";

/** The trailer that writes the exported environment to `file`, using builtins only. */
export function envCaptureScript(file: string): string {
  return `for __lether_n in $(compgen -e); do printf '%s=%s\\0' "$__lether_n" "\${!__lether_n}"; done > ${JSON.stringify(file)} 2>/dev/null`;
}

/**
 * Variables that are never captured or replayed.
 *
 * - Startup code: bash runs `BASH_ENV`/`ENV` as a file and `BASH_FUNC_*` as
 *   function definitions when a shell starts, and `SHELLOPTS`/`BASHOPTS`
 *   switch options on. Replaying them would run code the next command's text
 *   does not show, so a rule that allows that command would allow it too.
 *   `PROMPT_COMMAND` and `PS4` are code in the same way.
 * - Loader injection: `LD_PRELOAD`, `LD_AUDIT`, `DYLD_INSERT_LIBRARIES` load
 *   code into every later process, checks included, for the same reason.
 * - Lether's own: `LETHER` is set per command, `NODE_TEST_CONTEXT` must never
 *   reach a command (a nested `node --test` would pass whatever happened), and
 *   `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` would point Lether's tree
 *   oids at another repository or index.
 * - Per process: `PWD`, `OLDPWD`, `SHLVL`, `_` and the like describe the shell
 *   that just exited; the working directory is carried separately.
 */
const NEVER = new Set([
  "BASH_ENV", "ENV", "SHELLOPTS", "BASHOPTS", "PROMPT_COMMAND", "PS4",
  "LD_PRELOAD", "LD_AUDIT", "DYLD_INSERT_LIBRARIES", "DYLD_LIBRARY_PATH",
  "LETHER", "NODE_TEST_CONTEXT", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE",
  "PWD", "OLDPWD", "SHLVL", "_", "COLUMNS", "LINES",
]);

export function replayable(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !NEVER.has(name) && !name.startsWith("BASH_FUNC_");
}

const MAX_VARIABLES = 512;
const MAX_VALUE = 64 * 1024;

/** Parse a capture file. Malformed records are dropped. */
export function parseCapture(raw: string): Map<string, string> {
  const vars = new Map<string, string>();
  for (const record of raw.split("\0")) {
    const at = record.indexOf("=");
    if (at <= 0) continue;
    const name = record.slice(0, at);
    const value = record.slice(at + 1);
    if (!replayable(name) || value.length > MAX_VALUE) continue;
    vars.set(name, value);
    if (vars.size >= MAX_VARIABLES) break;
  }
  return vars;
}

/**
 * What a session has changed relative to the environment Lether started
 * with: a value, or null for a variable the session unset.
 */
export class ShellEnvironment {
  private readonly changes = new Map<string, string | null>();

  constructor(private readonly base: () => NodeJS.ProcessEnv = () => process.env) {}

  /** The environment for the next command, before Lether's own variables are added. */
  apply(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const next = { ...env };
    for (const [name, value] of this.changes) {
      if (value === null) delete next[name];
      else next[name] = value;
    }
    return next;
  }

  /** Take what a command left exported as the session's environment. */
  absorb(captured: Map<string, string>): void {
    const base = this.base();
    this.changes.clear();
    for (const [name, value] of captured) if (base[name] !== value) this.changes.set(name, value);
    for (const name of Object.keys(base)) {
      if (replayable(name) && !captured.has(name)) this.changes.set(name, null);
    }
  }

  /** Variables the session set, by name. Values are left out: they may be credentials. */
  names(): string[] {
    return [...this.changes].filter(([, value]) => value !== null).map(([name]) => name).sort();
  }

  /**
   * The changes that may be written to disk with a saved session. A variable
   * with a credential's name, or a value that looks like one, stays in memory.
   */
  persistable(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const [name, value] of this.changes) {
      if (isSecretName(name)) continue;
      if (value !== null && redactSecrets(value) !== value) continue;
      out[name] = value;
    }
    return out;
  }

  /** Restore changes saved with `persistable`. */
  restore(saved: Record<string, string | null>): void {
    for (const [name, value] of Object.entries(saved)) {
      if (!replayable(name) || (value !== null && (typeof value !== "string" || value.length > MAX_VALUE))) continue;
      this.changes.set(name, value);
    }
  }

  clear(): void {
    this.changes.clear();
  }
}
