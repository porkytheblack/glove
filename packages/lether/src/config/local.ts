/**
 * "Always allow": a rule the user approved, written to the project's local
 * settings file.
 */
import { join } from "node:path";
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
export function appendLocalRule(root: string, list: RuleList, rule: string, options: { trust?: TrustStore; extras?: TrustExtras } = {}): AppendRuleResult {
  const path = join(root, ".lether", "settings.local.json");
  const text = rule.trim();
  if (!RULE.test(text)) return { ok: false, changed: false, path, error: `${JSON.stringify(rule)} is not a rule: write Tool or Tool(specifier).` };
  if (list !== "allow" && list !== "ask" && list !== "deny") return { ok: false, changed: false, path, error: `${String(list)} is not allow, ask or deny.` };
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
