/**
 * Pure text helpers for the terminal interface: widths, truncation, short
 * summaries of tool inputs, durations and token counts. Nothing here touches
 * a terminal, so all of it is tested directly.
 */
import stringWidth from "string-width";
import type { UsageTotals } from "lether";

/** Columns a string takes on a terminal (wide characters count two, escapes none). */
export function width(text: string): number {
  return stringWidth(text);
}

/** Cut `text` to at most `max` columns, ending with "…" when cut. */
export function truncate(text: string, max: number): string {
  if (max <= 0) return "";
  if (width(text) <= max) return text;
  if (max === 1) return "…";
  let out = "";
  let used = 0;
  for (const char of text) {
    const w = width(char);
    if (used + w > max - 1) break;
    out += char;
    used += w;
  }
  return `${out}…`;
}

/** Collapse whitespace (newlines included) to single spaces. */
export function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** The first `max` lines of `text`, and how many were left out. */
export function headLines(text: string, max: number): { lines: string[]; hidden: number } {
  const all = text.replace(/\s+$/, "").split("\n");
  if (all.length === 1 && all[0] === "") return { lines: [], hidden: 0 };
  if (all.length <= max) return { lines: all, hidden: 0 };
  return { lines: all.slice(0, max), hidden: all.length - max };
}

/** The last `max` lines of `text`, and how many came before them. */
export function tailLines(text: string, max: number): { lines: string[]; hidden: number } {
  const all = text.split("\n");
  if (all.length <= max) return { lines: all, hidden: 0 };
  return { lines: all.slice(all.length - max), hidden: all.length - max };
}

export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "0s";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.floor(seconds % 60);
  if (minutes < 60) return `${minutes}m${String(rest).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
}

/** Elapsed wall time at one-second resolution: "0s", "42s", "3m07s". */
export function formatElapsed(ms: number): string {
  return formatDuration(Math.max(0, Math.floor(ms / 1000) * 1000)).replace(/\.0s$/, "s").replace(/^0ms$/, "0s");
}

export function formatTokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

/**
 * The share of input tokens served from the prompt cache, 0..1, or undefined
 * with no input yet. Adapters disagree on whether `tokensIn` includes cached
 * tokens (OpenAI-style counts do, Anthropic's do not): a cache read larger
 * than `tokensIn` can only mean the exclusive kind.
 */
export function cacheShare(usage: UsageTotals): number | undefined {
  const { tokensIn, cacheRead, cacheCreation } = usage;
  if (tokensIn <= 0 && cacheRead <= 0) return undefined;
  if (cacheRead > tokensIn) return cacheRead / (tokensIn + cacheRead + cacheCreation);
  return tokensIn > 0 ? cacheRead / tokensIn : undefined;
}

export function percent(share: number | undefined): string {
  return share === undefined ? "–" : `${Math.round(share * 100)}%`;
}

function parseInput(input: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(input);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const str = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);

/**
 * A short, one-line summary of a tool call's input, from the event's
 * (already redacted) JSON: the path, command or pattern a person would want
 * to see. Falls back to the first string field, then to the raw text.
 */
export function argSummary(tool: string, input: string): string {
  const args = parseInput(input);
  if (!args) return oneLine(input);
  switch (tool) {
    case "read": case "write": {
      const path = str(args.path) ?? "";
      const range = typeof args.offset === "number" ? ` @${args.offset}` : "";
      return `${path}${range}`;
    }
    case "edit": {
      const edits = Array.isArray(args.edits) ? args.edits as Array<Record<string, unknown>> : [];
      const paths = [...new Set([str(args.path), ...edits.map((edit) => str(edit.path))].filter((path): path is string => !!path))];
      const count = edits.length || 1;
      return `${paths.join(", ")}${count > 1 ? ` (${count} edits)` : ""}`;
    }
    case "shell": {
      const command = str(args.command);
      if (command) return oneLine(command);
      if (str(args.handle)) return `${args.kill ? "kill " : ""}${String(args.handle)}`;
      if (str(args.service)) return `service ${String(args.service)}`;
      break;
    }
    case "glob": case "grep":
      return [str(args.pattern), str(args.path)].filter(Boolean).join(" in ");
    case "verify":
      return [Array.isArray(args.checks) ? args.checks.join(", ") : "default checks", str(args.scope) ? `in ${String(args.scope)}` : ""].filter(Boolean).join(" ");
    case "tasks": {
      const ops = Array.isArray(args.ops) ? args.ops as Array<Record<string, unknown>> : [];
      return ops.map((op) => [str(op.op), str(op.id) ?? str(op.title)].filter(Boolean).join(" ")).join("; ");
    }
    case "ask":
      return oneLine(str(args.question) ?? "");
    case "agent": {
      const runs = Array.isArray(args.runs) ? args.runs as Array<Record<string, unknown>> : [];
      if (runs.length) return runs.map((run) => [str(run.agent) ?? "self", oneLine(str(run.goal) ?? "")].filter(Boolean).join(": ")).join("; ");
      for (const op of ["wait", "stop", "discard"]) if (args[op] !== undefined) return `${op} ${JSON.stringify(args[op])}`;
      break;
    }
    default:
      break;
  }
  for (const key of ["path", "command", "query", "pattern", "url", "name", "goal", "text"]) {
    const value = str(args[key]);
    if (value) return oneLine(value);
  }
  const first = Object.values(args).find((value) => typeof value === "string" && value.trim());
  return first ? oneLine(first as string) : oneLine(input === "{}" ? "" : input);
}

/** For an approval: the lines of an edit's change, `-`/`+` prefixed, bounded. */
export function diffSummary(tool: string, input: string, maxLines = 8): { lines: string[]; hidden: number } {
  const args = parseInput(input);
  if (!args) return { lines: [], hidden: 0 };
  const lines: string[] = [];
  const add = (prefix: string, text: unknown): void => {
    if (typeof text !== "string") return;
    for (const line of text.replace(/\n$/, "").split("\n")) lines.push(`${prefix} ${line}`);
  };
  if (tool === "edit") {
    const edits = Array.isArray(args.edits) ? args.edits as Array<Record<string, unknown>> : [args];
    for (const edit of edits) {
      if (edits.length > 1 && str(edit.path)) lines.push(`@ ${String(edit.path)}`);
      add("-", edit.old);
      add("+", edit.new);
    }
  } else if (tool === "write") {
    add("+", args.content);
  }
  if (lines.length <= maxLines) return { lines, hidden: 0 };
  return { lines: lines.slice(0, maxLines), hidden: lines.length - maxLines };
}

/**
 * Join segments with `sep`, dropping the lowest-priority ones (highest
 * number) until the line fits `max` columns; the last survivor is truncated.
 */
export function fitSegments(segments: Array<{ text: string; priority: number }>, max: number, sep = " · "): string {
  let kept = segments.filter((segment) => segment.text);
  const joined = () => kept.map((segment) => segment.text).join(sep);
  while (kept.length > 1 && width(joined()) > max) {
    const worst = kept.reduce((a, b) => (b.priority >= a.priority ? b : a));
    kept = kept.filter((segment) => segment !== worst);
  }
  return truncate(joined(), max);
}

/** A path shortened from the left to fit, keeping its end: "…/src/tui/index.ts". */
export function shortPath(path: string, max: number): string {
  if (width(path) <= max) return path;
  if (max <= 2) return truncate(path, max);
  const chars = [...path];
  let out = "";
  for (let i = chars.length - 1; i >= 0; i--) {
    if (width(`…${chars[i]}${out}`) > max) break;
    out = chars[i] + out;
  }
  return `…${out}`;
}
