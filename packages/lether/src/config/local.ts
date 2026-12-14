/**
 * "Always allow": a rule the user approved, written to the project's local
 * settings file.
 */
import { randomBytes } from "node:crypto";
import { closeSync, constants, linkSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { detectIndent, isObject, readJsonObject, writeFileAtomic } from "./json.js";
import type { TrustExtras, TrustStore } from "./trust.js";

export type RuleList = "allow" | "ask" | "deny";

export interface AppendRuleResult {
  ok: boolean;
  /** False when the rule was already there. */
  changed: boolean;
  path: string;
  error?: string;
}

const RULE = /^[^()\s]+(?:\s*\(.*\))?$/s;

export interface AppendRuleOptions {
  trust?: TrustStore;
  extras?: TrustExtras;
  /** How long to wait for another writer's lock. Default 2000 ms. */
  lockWaitMs?: number;
  /** A lock older than this is taken to be left by a process that died, and is taken over. Default 10000 ms. */
  staleLockMs?: number;
}

const LOCK_WAIT_MS = 2_000;
const STALE_LOCK_MS = 10_000;
const LOCK_STEP_MS = 20;

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Create `lockPath` exclusively, retrying briefly while another writer holds it. A lock whose
 * file has not changed for `staleMs` is removed and the create tried again; a lock another
 * writer took over meanwhile is put back. One window remains: a third writer creating the
 * lock in the instant between the move and the putting back. The lock records a token, so
 * releasing never removes a lock another process has since taken over.
 */
function takeLock(lockPath: string, waitMs: number, staleMs: number): { release(): void } | undefined {
  mkdirSync(dirname(lockPath), { recursive: true });
  const token = `${process.pid} ${randomBytes(8).toString("hex")}\n`;
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      try { writeSync(fd, token); } finally { closeSync(fd); }
      return {
        release() {
          try { if (readFileSync(lockPath, "utf8") === token) unlinkSync(lockPath); } catch { /* already gone */ }
        },
      };
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    }
    try {
      const seen = readFileSync(lockPath, "utf8");
      if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
        // Another writer may have taken the stale lock over since it was read: move the file
        // aside (atomic), and remove it only if it is still the lock that was judged stale.
        const aside = `${lockPath}.${randomBytes(6).toString("hex")}`;
        renameSync(lockPath, aside);
        if (readFileSync(aside, "utf8") !== seen) {
          try { linkSync(aside, lockPath); } catch { /* yet another writer holds it now; it is theirs */ }
        }
        unlinkSync(aside);
        continue;
      }
    } catch {
      // Released meanwhile: try again at once. Anything else is retried until the deadline.
      if (Date.now() >= deadline) return undefined;
      continue;
    }
    if (Date.now() >= deadline) return undefined;
    pause(LOCK_STEP_MS);
  }
}

/**
 * Add `rule` to `permissions.<list>` in `<root>/.lether/settings.local.json`.
 * Every other key is kept, in its order, and the file keeps its indentation
 * and final newline. The write is atomic. A file that does not parse is
 * left alone and reported: overwriting it would lose what the user wrote.
 *
 * Adding a rule changes what the project allows, which is part of its trust
 * fingerprint. When `trust` is given and the project was trusted just
 * before, it is trusted again afterwards, so the user's own answer does not
 * make the project look changed. Pass the same `extras` the project was
 * trusted with. A project that was not trusted stays so.
 */
export function appendLocalRule(root: string, list: RuleList, rule: string, options: AppendRuleOptions = {}): AppendRuleResult {
  const path = join(root, ".lether", "settings.local.json");
  const text = rule.trim();
  if (!RULE.test(text)) return { ok: false, changed: false, path, error: `${JSON.stringify(rule)} is not a rule: write Tool or Tool(specifier).` };
  if (list !== "allow" && list !== "ask" && list !== "deny") return { ok: false, changed: false, path, error: `${String(list)} is not allow, ask or deny.` };
  // Two sessions (or two threads' approvals) may add rules at once; each reads, changes and
  // writes the whole file, so without a lock one rule could be lost.
  const lock = takeLock(`${path}.lock`, options.lockWaitMs ?? LOCK_WAIT_MS, options.staleLockMs ?? STALE_LOCK_MS);
  if (!lock) {
    return { ok: false, changed: false, path, error: `${path} is being changed by another Lether process (${path}.lock); try again, or remove the lock file if no other process is running.` };
  }
  try {
    return appendLocked(root, path, list, text, options);
  } finally {
    lock.release();
  }
}

function appendLocked(root: string, path: string, list: RuleList, text: string, options: AppendRuleOptions): AppendRuleResult {
  const read = readJsonObject(path);
  if (read.status === "error") return { ok: false, changed: false, path, error: `${read.error}. Fix or remove the file, then try again.` };
  const current = read.status === "loaded" ? read.value : {};
  if (current.permissions !== undefined && !isObject(current.permissions)) {
    return { ok: false, changed: false, path, error: `${path}: permissions is not an object, so the rule was not added.` };
  }
  const permissions: Record<string, unknown> = isObject(current.permissions) ? current.permissions : {};
  const existing = permissions[list];
  if (existing !== undefined && !Array.isArray(existing)) {
    return { ok: false, changed: false, path, error: `${path}: permissions.${list} is not a list, so the rule was not added.` };
  }
  const rules = (existing ?? []) as unknown[];
  if (rules.includes(text)) return { ok: true, changed: false, path };

  const wasTrusted = options.trust?.status(root, options.extras).state === "trusted";
  permissions[list] = [...rules, text];
  const next = { ...current, permissions };
  const original = read.status === "loaded" ? read.text : "";
  const indent = original ? detectIndent(original) : 2;
  const trailing = original ? (original.endsWith("\n") ? "\n" : "") : "\n";
  writeFileAtomic(path, `${JSON.stringify(next, null, indent)}${trailing}`);
  if (wasTrusted) options.trust!.trust(root, options.extras);
  return { ok: true, changed: true, path };
}
