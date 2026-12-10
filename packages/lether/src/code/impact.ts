/**
 * Impact of signature changes: when an edit changes or removes an exported
 * symbol's signature, the edit's result lists where it is used, so the
 * callers are updated before a test has to say so.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HookBus } from "../hooks.js";
import type { Session } from "../session.js";
import { qualified } from "./code-index.js";
import { isIndexable, parseSource, type CodeSymbol } from "./parse.js";
import type { CodeService } from "./service.js";

export interface SignatureChange {
  /** Qualified: `RefundService.create`. */
  symbol: string;
  change: "changed" | "removed";
  before: string;
  after?: string;
}

/**
 * Exported symbols whose signature differs between two outlines of one file.
 * Overloads are compared as a set; a symbol only added is not a change.
 */
export function signatureChanges(before: ReadonlyArray<CodeSymbol>, after: ReadonlyArray<CodeSymbol>): SignatureChange[] {
  const group = (symbols: ReadonlyArray<CodeSymbol>) => {
    const map = new Map<string, CodeSymbol[]>();
    for (const symbol of symbols) {
      if (!symbol.exported) continue;
      const key = qualified(symbol);
      map.set(key, [...(map.get(key) ?? []), symbol]);
    }
    return map;
  };
  const was = group(before);
  const now = group(after);
  const changes: SignatureChange[] = [];
  for (const [key, old] of was) {
    const current = now.get(key);
    const shapes = (symbols: CodeSymbol[]) => symbols.map((symbol) => symbol.shape).sort().join(",");
    if (!current) changes.push({ symbol: key, change: "removed", before: old[0]!.signature });
    else if (shapes(old) !== shapes(current)) changes.push({ symbol: key, change: "changed", before: old[0]!.signature, after: current[0]!.signature });
  }
  return changes;
}

async function outlineOf(root: string, path: string): Promise<CodeSymbol[] | undefined> {
  let text: string;
  try { text = readFileSync(join(root, path), "utf8"); } catch { return undefined; }
  return (await parseSource(path, text))?.symbols;
}

/**
 * Register the hooks: before `edit` or `write` the file's outline is taken;
 * after it, changed exported signatures are listed with their callers in
 * the tool's result. Returns a function that removes them.
 */
export function registerImpactHooks(session: Session, service: CodeService, hooks: HookBus = session.hooks): () => void {
  const before = new Map<string, CodeSymbol[]>();
  const target = (thread: string | undefined, input: unknown): string | undefined => {
    const path = (input as { path?: unknown } | undefined)?.path;
    if (typeof path !== "string") return undefined;
    const owner = thread ? session.threads.get(thread) : undefined;
    try {
      const relative = (owner ? session.workbenchFor(owner) : session.workbench).relative(path);
      return isIndexable(relative) ? relative : undefined;
    } catch {
      return undefined;
    }
  };
  const key = (thread: string | undefined, path: string) => `${thread ?? ""}\u0000${path}`;

  const offPre = hooks.on("PreToolUse", async (payload) => {
    const path = target(payload.thread, payload.input);
    if (!path) return;
    const symbols = await outlineOf(session.workbench.root, path);
    if (symbols) before.set(key(payload.thread, path), symbols);
    else before.delete(key(payload.thread, path));
  }, { matcher: "edit|write", name: "code:impact-before" });

  const offPost = hooks.on("PostToolUse", async (payload) => {
    const path = target(payload.thread, payload.input);
    if (!path) return;
    const old = before.get(key(payload.thread, path));
    before.delete(key(payload.thread, path));
    if (!old) return;
    const now = await outlineOf(session.workbench.root, path);
    if (!now) return;
    const changes = signatureChanges(old, now);
    if (!changes.length) return;
    service.index.invalidate();
    const lines: string[] = [];
    for (const change of changes.slice(0, 5)) {
      const callers = await service.callersOf(change.symbol, { limit: 8, budgetMs: 2000 });
      const what = change.change === "removed" ? `${change.symbol} was removed or renamed (was: ${change.before})` : `${change.symbol} changed: ${change.before} → ${change.after}`;
      if (!callers.total) {
        lines.push(`${what}. No other uses found by name${callers.partial ? " in the part of the project indexed so far" : ""}.`);
        continue;
      }
      const sites = callers.sites.map((site) => `${site.path}:${site.line}${site.enclosing ? ` in ${site.enclosing}` : ""}`);
      lines.push(`${what}. ${callers.summary} (name-based${callers.partial ? ", index still filling" : ""}): ${sites.join(", ")}${callers.total > sites.length ? `, … ${callers.total - sites.length} more (code references)` : ""}. Update them if the change breaks them.`);
    }
    if (changes.length > 5) lines.push(`${changes.length - 5} more exported signatures changed in ${path}.`);
    return { context: lines.join("\n") };
  }, { matcher: "edit|write", name: "code:impact-after" });

  const offChanged = hooks.on("FileChanged", () => { service.index.invalidate(); }, { name: "code:index-invalidate" });

  return () => { offPre(); offPost(); offChanged(); before.clear(); };
}
