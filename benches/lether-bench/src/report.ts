/**
 * Writing results (JSON and Markdown) and comparing two runs.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { SCHEMA, SCHEMA_VERSION, SCRIPTED_LABEL, type SuiteReport, type TaskResult } from "./schema.js";

/** `results/` inside the bench, which git ignores. */
export const DEFAULT_RESULTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "results");

const pct = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const secs = (ms: number) => (ms / 1000).toFixed(1);

function sourceLine(report: SuiteReport): string {
  return report.source.kind === "scripted"
    ? `**Source: ${SCRIPTED_LABEL}.** Model: ${report.source.model}. Token counts are estimates the script reports (characters / 4, with a simulated prompt cache); they say nothing about any model.`
    : `Source: model measurement. Model: ${report.source.model}. Input tokens counted as \`${report.source.inputConvention}\`.`;
}

function tools(byTool: Record<string, number>): string {
  return Object.entries(byTool).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tool, count]) => `${tool}×${count}`).join(" ");
}

function row(result: TaskResult): string {
  const t = result.tokens;
  return [
    result.task,
    result.solved ? "yes" : "**no**",
    result.gateComplete ? "yes" : "no",
    String(result.gateRounds),
    String(t.input), String(t.output), String(t.cacheRead), pct(t.cacheReadShare),
    String(result.modelCalls),
    `${result.toolCalls.total} (${tools(result.toolCalls.byTool)})`,
    secs(result.wallMs),
    `${result.largestToolResult.chars} (${result.largestToolResult.tool ?? "-"})`,
  ].join(" | ");
}

/** The report as Markdown: one table per variant, totals, targets, and notes on unsolved tasks. */
export function toMarkdown(report: SuiteReport): string {
  const out: string[] = [`# lether-bench results`, "", sourceLine(report), "", `Run at ${report.createdAt}. Schema ${report.schema} v${report.schemaVersion}.`, ""];
  for (const variant of report.variants) {
    const results = report.results.filter((result) => result.variant === variant);
    const totals = report.totals[variant]!;
    out.push(`## Variant \`${variant}\`${report.source.kind === "scripted" ? ` — ${SCRIPTED_LABEL}` : ""}`, "");
    out.push("| Task | Solved | Gate complete | Gate rounds | Input tok | Output tok | Cache read tok | Cache-read share | Model calls | Tool calls (by tool) | Wall s | Largest tool result, chars |");
    out.push("|---|---|---|---|---|---|---|---|---|---|---|---|");
    for (const result of results) out.push(`| ${row(result)} |`);
    out.push(`| **total** | ${totals.solved}/${totals.tasks} | ${totals.gateComplete}/${totals.tasks} | median ${totals.gateRoundsMedian ?? "n/a"} | ${totals.input} | ${totals.output} | ${totals.cacheRead} | ${pct(totals.cacheReadShare)} | ${totals.modelCalls} | ${totals.toolCalls} | ${secs(totals.wallMs)} | ${totals.largestToolResultChars} |`);
    out.push("", "Targets (spec 16.4):", "");
    for (const target of report.targets[variant] ?? []) out.push(`- ${target.status.toUpperCase()}: ${target.description}. Measured: ${target.measured}.`);
    const notes = results.filter((result) => !result.solved || result.flags.length || result.error);
    if (notes.length) {
      out.push("", "Notes:", "");
      for (const result of notes) {
        if (!result.solved) out.push(`- ${result.task}: not solved — ${result.checkFailures.join("; ").replace(/\n/g, " ")}`);
        if (result.flags.length) out.push(`- ${result.task}: Lether flagged ${result.flags.map((flag) => flag.detail).join("; ")}`);
      }
    }
    out.push("");
  }
  return out.join("\n");
}

export interface Written {
  json: string;
  markdown: string;
}

/** Write `<name>.json` and `<name>.md` into `dir`. The name defaults to the variants and the time. */
export function writeReport(report: SuiteReport, dir: string = DEFAULT_RESULTS_DIR, name?: string): Written {
  mkdirSync(dir, { recursive: true });
  const base = name ?? `${report.source.kind}-${report.variants.join("+")}-${report.createdAt.replace(/[:.]/g, "-")}`;
  const json = join(dir, `${base}.json`);
  const markdown = join(dir, `${base}.md`);
  writeFileSync(json, `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(markdown, toMarkdown(report));
  return { json, markdown };
}

export function readReport(path: string): SuiteReport {
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<SuiteReport>;
  if (parsed.schema !== SCHEMA) throw new Error(`${path} is not a lether-bench result (schema ${String(parsed.schema)}).`);
  const version = parsed.schemaVersion as number | undefined;
  if (version !== SCHEMA_VERSION && version !== 1 && version !== 2) throw new Error(`${path} has schema version ${String(version)}; this harness reads versions 1 to ${SCHEMA_VERSION}.`);
  return parsed as SuiteReport;
}

export interface CompareOptions {
  /** Which variant of `a` to compare. Default: its only variant, or each variant against the same name in `b`. */
  variantA?: string;
  variantB?: string;
}

function delta(a: number, b: number): string {
  const d = b - a;
  const rel = a !== 0 ? ` (${d >= 0 ? "+" : ""}${((d / a) * 100).toFixed(0)}%)` : "";
  return `${a} → ${b}${d === 0 ? "" : ` [${d > 0 ? "+" : ""}${Number.isInteger(d) ? d : d.toFixed(1)}${rel}]`}`;
}

function sharePoints(a: number | null, b: number | null): string {
  if (a === null || b === null) return `${pct(a)} → ${pct(b)}`;
  const d = (b - a) * 100;
  return `${pct(a)} → ${pct(b)}${Math.abs(d) < 0.05 ? "" : ` [${d > 0 ? "+" : ""}${d.toFixed(1)} pt]`}`;
}

/** Per-task deltas from `a` to `b`, as a Markdown table. */
export function compare(a: SuiteReport, b: SuiteReport, options: CompareOptions = {}): string {
  const pairs: Array<[string, string]> = options.variantA || options.variantB
    ? [[options.variantA ?? a.variants[0]!, options.variantB ?? b.variants[0]!]]
    : a.variants.length === 1 && b.variants.length === 1
      ? [[a.variants[0]!, b.variants[0]!]]
      : a.variants.filter((name) => b.variants.includes(name)).map((name) => [name, name]);
  const out: string[] = [
    "# lether-bench comparison", "",
    `A: ${a.source.kind === "scripted" ? SCRIPTED_LABEL : `model measurement (${a.source.model})`}, ${a.createdAt}`,
    `B: ${b.source.kind === "scripted" ? SCRIPTED_LABEL : `model measurement (${b.source.model})`}, ${b.createdAt}`,
  ];
  if (a.source.kind === "scripted" || b.source.kind === "scripted") out.push("", "At least one side is scripted: its token numbers are estimates, not model measurements.");
  if (a.source.inputConvention !== b.source.inputConvention) out.push("", "Warning: the two runs count input tokens differently; total input and cache-read share are comparable, raw input is not.");
  if (!pairs.length) out.push("", "No variant appears in both runs; pass variantA and variantB.");
  for (const [va, vb] of pairs) {
    out.push("", `## ${va} → ${vb}`, "", "| Task | Solved | Gate rounds | Total input tok | Output tok | Cache-read share | Model calls | Tool calls | Wall ms | Largest result chars |", "|---|---|---|---|---|---|---|---|---|---|");
    const left = new Map(a.results.filter((r) => r.variant === va).map((r) => [r.task, r]));
    const right = new Map(b.results.filter((r) => r.variant === vb).map((r) => [r.task, r]));
    for (const task of [...new Set([...left.keys(), ...right.keys()])]) {
      const x = left.get(task);
      const y = right.get(task);
      if (!x || !y) {
        out.push(`| ${task} | only in ${x ? "A" : "B"} | | | | | | | | |`);
        continue;
      }
      out.push(`| ${[
        task,
        `${x.solved ? "yes" : "no"} → ${y.solved ? "yes" : "no"}`,
        delta(x.gateRounds, y.gateRounds),
        delta(x.tokens.totalInput, y.tokens.totalInput),
        delta(x.tokens.output, y.tokens.output),
        sharePoints(x.tokens.cacheReadShare, y.tokens.cacheReadShare),
        delta(x.modelCalls, y.modelCalls),
        delta(x.toolCalls.total, y.toolCalls.total),
        delta(x.wallMs, y.wallMs),
        delta(x.largestToolResult.chars, y.largestToolResult.chars),
      ].join(" | ")} |`);
    }
    const ta = a.totals[va];
    const tb = b.totals[vb];
    if (ta && tb) {
      out.push(`| **total** | ${ta.solved}/${ta.tasks} → ${tb.solved}/${tb.tasks} | median ${ta.gateRoundsMedian ?? "n/a"} → ${tb.gateRoundsMedian ?? "n/a"} | ${delta(ta.totalInput, tb.totalInput)} | ${delta(ta.output, tb.output)} | ${sharePoints(ta.cacheReadShare, tb.cacheReadShare)} | ${delta(ta.modelCalls, tb.modelCalls)} | ${delta(ta.toolCalls, tb.toolCalls)} | ${delta(ta.wallMs, tb.wallMs)} | ${delta(ta.largestToolResultChars, tb.largestToolResultChars)} |`);
    }
  }
  return `${out.join("\n")}\n`;
}

/** `compare` on two result files. */
export function compareFiles(a: string, b: string, options: CompareOptions = {}): string {
  return compare(readReport(a), readReport(b), options);
}
