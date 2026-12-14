/**
 * Diagnostics on edit: every `edit` and `write` answers back with the errors
 * it introduced and the ones it resolved, and the context block lists the
 * errors still open in the files the session is working on.
 *
 * The before-snapshot is taken in PreToolUse, the after in PostToolUse, and
 * the difference goes into the tool result through the hook's context. Both
 * providers in this directory read the file at the moment they are asked, so
 * the before-snapshot needs no waiting in PreToolUse; the PostToolUse side
 * waits at most a fixed budget and otherwise says the answer is still coming.
 */
import { statSync } from "node:fs";
import { diagnosticKey, type CodeDiagnostic, type SemanticProvider } from "../code/semantic.js";
import type { LetherExtension } from "../extension.js";
import type { HookPayload } from "../hooks.js";
import type { Session } from "../session.js";

export interface DiagnosticsExtensionOptions {
  /** Extension name. Default "diagnostics". */
  name?: string;
  /** Longest an edit's result waits for diagnostics. Default 2000 ms. */
  budgetMs?: number;
  /** Most diagnostics listed in an edit's result. Default 6. */
  maxLines?: number;
  /** Severities an edit's result reports. Default errors and warnings. */
  severities?: ReadonlyArray<CodeDiagnostic["severity"]>;
  /** Longest the context block waits before using what it last knew. Default 1000 ms. */
  contextBudgetMs?: number;
  /** Most errors listed in the context block. Default 5. */
  contextMaxLines?: number;
}

type Outcome = { ok: true; value: CodeDiagnostic[] } | { ok: false; error: string };

interface Tracked {
  promise: Promise<Outcome>;
  outcome?: Outcome;
}

function track(work: () => Promise<CodeDiagnostic[]>): Tracked {
  const tracked: Tracked = { promise: undefined as unknown as Promise<Outcome> };
  let started: Promise<CodeDiagnostic[]>;
  try {
    started = work();
  } catch (cause) {
    started = Promise.reject(cause);
  }
  tracked.promise = started.then(
    (value): Outcome => (tracked.outcome = { ok: true, value }),
    (cause: unknown): Outcome => (tracked.outcome = { ok: false, error: firstLine(cause instanceof Error ? cause.message : String(cause), 200) }),
  );
  return tracked;
}

function within(promises: ReadonlyArray<Promise<unknown>>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    Promise.all(promises).then(() => { clearTimeout(timer); resolve(true); });
  });
}

function firstLine(text: string, max: number): string {
  const line = text.split("\n")[0]!.trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function describe(diagnostic: CodeDiagnostic, withPath: boolean): string {
  const where = `${withPath ? `${diagnostic.path}:` : ""}${diagnostic.line}:${diagnostic.column}`;
  return `${where} ${diagnostic.severity}${diagnostic.code ? ` ${diagnostic.code}` : ""} ${firstLine(diagnostic.message, 200)}`;
}

/** Entries of `next` beyond what `previous` had, counting repeats. */
function added(previous: ReadonlyArray<CodeDiagnostic>, next: ReadonlyArray<CodeDiagnostic>): CodeDiagnostic[] {
  const counts = new Map<string, number>();
  for (const entry of previous) counts.set(diagnosticKey(entry), (counts.get(diagnosticKey(entry)) ?? 0) + 1);
  const out: CodeDiagnostic[] = [];
  for (const entry of next) {
    const key = diagnosticKey(entry);
    const left = counts.get(key) ?? 0;
    if (left > 0) counts.set(key, left - 1);
    else out.push(entry);
  }
  return out;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;
const rank = (diagnostic: CodeDiagnostic) => (diagnostic.severity === "error" ? 0 : diagnostic.severity === "warning" ? 1 : 2);

/** The text an edit's result gets for one file, or undefined when there is nothing worth saying. */
export function describeChange(path: string, before: Outcome | undefined, after: Outcome, options: { maxLines: number; severities: ReadonlySet<string> }): string | undefined {
  if (!after.ok) return `diagnostics for ${path} unavailable: ${after.error}`;
  const keep = (list: ReadonlyArray<CodeDiagnostic>) => list.filter((entry) => options.severities.has(entry.severity)).sort((a, b) => rank(a) - rank(b) || a.line - b.line);
  const now = keep(after.value);
  const errorsNow = now.filter((entry) => entry.severity === "error").length;
  const lines: string[] = [];
  const list = (label: string, entries: CodeDiagnostic[]) => {
    for (const entry of entries) lines.push(`${label}: ${describe(entry, false)}`);
  };
  let header: string;
  if (!before || !before.ok) {
    if (!now.length) return undefined;
    header = `diagnostics for ${path}${before ? ` (no baseline: ${before.error})` : ""}: ${plural(errorsNow, "error")} now`;
    list("now", now);
  } else {
    const was = keep(before.value);
    const introduced = added(was, now);
    const resolved = added(now, was);
    if (!introduced.length && !resolved.length) {
      return errorsNow ? `diagnostics for ${path}: no change; ${plural(errorsNow, "error")} in the file` : undefined;
    }
    header = `diagnostics for ${path}: ${introduced.length} introduced, ${resolved.length} resolved${errorsNow ? `; ${plural(errorsNow, "error")} in the file now` : ""}`;
    list("introduced", introduced);
    list("resolved", resolved);
  }
  const shown = lines.slice(0, options.maxLines);
  if (lines.length > shown.length) shown.push(`… ${lines.length - shown.length} more`);
  return [header, ...shown].join("\n");
}

export function diagnosticsExtension(provider: SemanticProvider, options: DiagnosticsExtensionOptions = {}): LetherExtension {
  const budgetMs = options.budgetMs ?? 2000;
  const maxLines = options.maxLines ?? 6;
  const severities = new Set(options.severities ?? ["error", "warning"]);
  const contextBudgetMs = options.contextBudgetMs ?? 1000;
  const contextMaxLines = options.contextMaxLines ?? 5;
  /** Before-snapshots by thread and path, from PreToolUse to PostToolUse. */
  const pending = new Map<string, { path: string; before: Tracked }>();
  /** The last diagnostics known per file, with the file's stamp when they were asked for. */
  const latest = new Map<string, { stamp: string; diagnostics: CodeDiagnostic[] }>();
  const unsubscribe: Array<() => void> = [];
  let inflight: Promise<unknown> | undefined;
  let session: Session | undefined;

  const stampOf = (path: string): string => {
    try {
      const stat = statSync(session!.workbench.resolve(path, "."));
      return `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return "missing";
    }
  };

  /** Ask the provider, recording what comes back as the latest for each path. */
  const ask = (paths: string[]): Tracked => {
    const stamps = new Map(paths.map((path) => [path, stampOf(path)]));
    const tracked = track(() => provider.diagnostics(paths));
    void tracked.promise.then((outcome) => {
      if (!outcome.ok) return;
      for (const path of paths) {
        if (stampOf(path) !== stamps.get(path)) continue;
        latest.set(path, { stamp: stamps.get(path)!, diagnostics: outcome.value.filter((entry) => entry.path === path) });
      }
    });
    return tracked;
  };

  /** The root-relative path an edit or write touches, when the provider can check it. */
  const target = (payload: HookPayload): string | undefined => {
    const input = payload.input as { path?: unknown } | undefined;
    if (!session || typeof input?.path !== "string") return undefined;
    const thread = (payload.thread ? session.threads.get(payload.thread) : undefined) ?? session.root;
    const bench = session.workbenchFor(thread);
    // The provider answers for the session's checkout; a thread in another one is not its to check.
    if (bench.root !== session.workbench.root) return undefined;
    let path: string;
    try {
      path = bench.relative(input.path);
    } catch {
      return undefined;
    }
    return provider.supports(path) ? path : undefined;
  };

  const key = (payload: HookPayload, path: string) => `${payload.thread ?? ""}\u0000${path}`;

  return {
    name: options.name ?? "diagnostics",

    setup(current) {
      session = current;
      const matcher = /^(?:edit|write)$/;
      unsubscribe.push(current.hooks.on("PreToolUse", (payload) => {
        const path = target(payload);
        if (path) pending.set(key(payload, path), { path, before: ask([path]) });
      }, { matcher, name: "diagnostics-before" }));

      unsubscribe.push(current.hooks.on("PostToolUse", async (payload) => {
        const path = target(payload);
        if (!path) return;
        const entry = pending.get(key(payload, path));
        pending.delete(key(payload, path));
        const after = ask([path]);
        const promises = [after.promise, ...(entry ? [entry.before.promise] : [])];
        if (!(await within(promises, budgetMs))) {
          return { context: `diagnostics for ${path} still computing; errors will be listed in <diagnostics> once known` };
        }
        const text = describeChange(path, entry?.before.outcome, after.outcome!, { maxLines, severities });
        return text ? { context: text } : undefined;
      }, { matcher, name: "diagnostics-after" }));

      unsubscribe.push(current.hooks.on("PostToolUseFailure", (payload) => {
        const path = target(payload);
        if (path) pending.delete(key(payload, path));
      }, { matcher, name: "diagnostics-failed-edit" }));
    },

    async context(current) {
      const focus = current.focusSet().filter((path) => provider.supports(path));
      if (!focus.length) return undefined;
      // One question at a time: a slow provider is not asked again on every step.
      if (!inflight) {
        const tracked = ask([...focus]);
        inflight = tracked.promise.finally(() => { inflight = undefined; });
      }
      await within([inflight], contextBudgetMs);
      const errors: CodeDiagnostic[] = [];
      for (const path of focus) {
        const known = latest.get(path);
        // What was known for an older version of the file is not shown as current.
        if (!known || known.stamp !== stampOf(path)) continue;
        errors.push(...known.diagnostics.filter((entry) => entry.severity === "error"));
      }
      if (!errors.length) return undefined;
      const lines = errors.slice(0, contextMaxLines).map((entry) => describe(entry, true));
      if (errors.length > lines.length) {
        const files = new Set(errors.slice(lines.length).map((entry) => entry.path)).size;
        lines.push(`… ${plural(errors.length - lines.length, "more error")} in ${plural(files, "file")}`);
      }
      return `<diagnostics>\nErrors in files you are working on:\n${lines.join("\n")}\n</diagnostics>`;
    },

    async dispose() {
      for (const off of unsubscribe.splice(0)) off();
      pending.clear();
      await provider.dispose();
    },
  };
}
