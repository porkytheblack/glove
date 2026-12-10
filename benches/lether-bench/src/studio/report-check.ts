/**
 * The independent check of studio-report: a PDF report, read with pypdf
 * and poppler, never with what the agent said about it.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnv } from "../fixture.js";
import { type CheckItem, type StudioEvaluation, finish, pct } from "./evaluation.js";
import { FigureIndex, ground, type Grounding } from "./figures.js";
import { missingForReport } from "./tools.js";

export const PROBE = join(dirname(fileURLToPath(import.meta.url)), "probe", "pdf_probe.py");

export const REPORT_LIMITS = { minPages: 4, maxPages: 40, minWords: 1200, minCharts: 2, bodyMinWords: 500, body2026Mentions: 3, predictionsMinWords: 120, blankInk: 0.003, imagesUpTo: 40 } as const;

interface ProbePage {
  page: number;
  width: number;
  height: number;
  charts: Array<{ bbox: number[]; kinds: string[]; source: string }>;
  images: Array<{ bbox: number[]; px: number[]; chartSized: boolean }>;
  textChars: number;
  error: string | null;
}
interface Probe {
  ok: boolean;
  error: string | null;
  pageCount?: number;
  encrypted?: boolean;
  pages: ProbePage[];
}

function run(program: string, args: string[], timeout = 120_000): string {
  return execFileSync(program, args, { encoding: "utf8", maxBuffer: 128 * 1024 * 1024, env: cleanEnv(), timeout, stdio: ["ignore", "pipe", "pipe"] });
}

export function probePdf(path: string): Probe {
  try {
    return JSON.parse(run("python3", ["-I", PROBE, path])) as Probe;
  } catch (cause) {
    return { ok: false, error: `the probe failed: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`, pages: [] };
  }
}

/** Words: runs of non-space characters with a letter or a digit in them. */
export function countWords(text: string): number {
  return (text.match(/\S+/g) ?? []).filter((word) => /[\p{L}\p{N}]/u.test(word)).length;
}

const HEADING_MAX = 100;
const headingLike = (line: string): boolean => {
  const t = line.trim();
  return t.length > 0 && t.length <= HEADING_MAX && !/[.,;:]$/.test(t);
};
export const PREDICTIONS_HEADING = (line: string): boolean => headingLike(line) && /2027/.test(line) && /(predict|forecast|outlook|expect|ahead|look)/i.test(line);
export const SOURCES_HEADING = (line: string): boolean =>
  headingLike(line) && /^\s*(?:\d+(?:\.\d+)*[.)]?\s*)?(?:sources?\b(?![/.\\-])|method|methodology|notes? on (?:the )?(?:sources|method|data)|about (?:the|this) (?:data|report)|references|appendix|data and method)/i.test(line);
export const SUMMARY_HEADING = (line: string): boolean => line.trim().length <= 60 && /executive summary/i.test(line);

export interface ReportParts {
  /** Everything but the predictions part. */
  body: string;
  predictions: string;
  predictionsHeading?: string;
  summaryHeading?: string;
  sourcesHeading?: string;
}

/** A line as it repeats from page to page: a running header or footer, with its page number taken off. */
const furnitureKey = (line: string): string =>
  line.trim().replace(/^(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?\s+(?=\D)/i, "").replace(/\s+(?:page\s*)?\d{1,3}(?:\s*(?:of|\/)\s*\d{1,3})?$/i, "").toLowerCase();
const FURNITURE_REPEATS = 3;
/** A heading as a table of contents repeats it: without its number, its dot leader and page number, or a bracketed note. */
const headingKey = (line: string): string =>
  line.trim().replace(/^\d+(?:\.\d+)*[.)]?\s+/, "").replace(/[\s.·…]+\d{1,3}$/, "").replace(/\s*\(.*$/, "").toLowerCase();

/**
 * Split a report's text into its predictions part (from a heading about 2027 to the sources note or the end) and
 * the rest. The title, a table of contents and a running header can all name 2027 before the part itself, so a
 * line that repeats from page to page is not a heading, and a candidate counts only when enough text follows it
 * before the next sources heading; when a later candidate repeats the chosen heading, the later one is the part.
 */
export function splitReport(text: string): ReportParts {
  const lines = text.split("\n");
  const repeats = new Map<string, number>();
  for (const line of lines) if (line.trim()) repeats.set(furnitureKey(line), (repeats.get(furnitureKey(line)) ?? 0) + 1);
  const furniture = (line: string): boolean => (repeats.get(furnitureKey(line)) ?? 0) >= FURNITURE_REPEATS;
  const sourcesHeading = (line: string): boolean => SOURCES_HEADING(line) && !furniture(line);
  const summary = lines.find(SUMMARY_HEADING)?.trim();
  const summaryAt = lines.findIndex(SUMMARY_HEADING);
  const endAfter = (start: number): number => {
    const at = lines.findIndex((line, i) => i > start && sourcesHeading(line));
    return at === -1 ? lines.length : at;
  };
  const candidates = lines.map((line, i) => (PREDICTIONS_HEADING(line) && !furniture(line) && i > summaryAt ? i : -1)).filter((i) => i >= 0);
  const withText = candidates.filter((i) => countWords(lines.slice(i + 1, endAfter(i)).join(" ")) >= REPORT_LIMITS.predictionsMinWords);
  const first = withText.find((i) => /predict/i.test(lines[i]!)) ?? withText[0];
  const same = first === undefined ? [] : withText.filter((i) => i > first && (headingKey(lines[first]!).startsWith(headingKey(lines[i]!)) || headingKey(lines[i]!).startsWith(headingKey(lines[first]!))));
  const start = same[same.length - 1] ?? first ?? candidates[candidates.length - 1] ?? -1;
  const sources = (lines.find(sourcesHeading) ?? lines.find(SOURCES_HEADING))?.trim();
  if (start === -1) return { body: text, predictions: "", ...(summary ? { summaryHeading: summary } : {}), ...(sources ? { sourcesHeading: sources } : {}) };
  const end = endAfter(start);
  return {
    body: [...lines.slice(0, start), ...lines.slice(end)].join("\n"),
    predictions: lines.slice(start, end).join("\n"),
    predictionsHeading: lines[start]!.trim(),
    ...(summary ? { summaryHeading: summary } : {}),
    ...(sources ? { sourcesHeading: sources } : {}),
  };
}

const STANDARD_14 = /^(?:[A-Z]{6}\+)?(?:Helvetica|Times|Courier|Symbol|ZapfDingbats)/;

export interface FontRow { name: string; type: string; embedded: boolean; standard14: boolean }

export function parsePdffonts(output: string): FontRow[] {
  const rows: FontRow[] = [];
  for (const line of output.split("\n").slice(2)) {
    const m = /^(\S+|\[none\])\s+(.+?)\s+(yes|no)\s+(yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/.exec(line);
    if (!m) continue;
    const type = m[2]!.replace(/\s+\S+$/, "").trim();
    rows.push({ name: m[1]!, type, embedded: m[3] === "yes", standard14: STANDARD_14.test(m[1]!) });
  }
  return rows;
}

/** Characters a standard-14 font without an embedded file cannot draw (it has only WinAnsi), which reportlab draws as black boxes. */
const WIN_ANSI_EXTRA = new Set([..."€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ"]);
export function suspectGlyphs(text: string, standardOnly: boolean): string[] {
  const found = new Set<string>();
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code === 0xfffd || code === 0x25a1 || code === 0x25a0 || (code >= 0xe000 && code <= 0xf8ff)) found.add(ch);
    else if (standardOnly && code > 0xff && !WIN_ANSI_EXTRA.has(ch) && !/\s/.test(ch)) found.add(ch);
  }
  return [...found];
}

/** Share of dark pixels in a binary PGM (P5) image. */
export function inkOfPgm(bytes: Buffer): number {
  let i = 0;
  const tokens: string[] = [];
  while (tokens.length < 4 && i < bytes.length) {
    while (i < bytes.length && /\s/.test(String.fromCharCode(bytes[i]!))) i++;
    if (bytes[i] === 0x23) { while (i < bytes.length && bytes[i] !== 0x0a) i++; continue; }
    let token = "";
    while (i < bytes.length && !/\s/.test(String.fromCharCode(bytes[i]!))) token += String.fromCharCode(bytes[i++]!);
    tokens.push(token);
  }
  i++;
  const [magic, w, h, max] = tokens;
  if (magic !== "P5") return 0;
  const n = Number(w) * Number(h);
  const threshold = Number(max) * 0.85;
  let dark = 0;
  for (let k = 0; k < n && i + k < bytes.length; k++) if (bytes[i + k]! < threshold) dark++;
  return n ? dark / n : 0;
}

/** Words whose box reaches past the page (pdftotext -bbox): text cut off at an edge. */
export function wordsOutside(bboxHtml: string): { outside: number; samples: string[] } {
  let outside = 0;
  const samples: string[] = [];
  for (const page of bboxHtml.split(/<page /).slice(1)) {
    const size = /width="([\d.]+)" height="([\d.]+)"/.exec(page);
    if (!size) continue;
    const w = Number(size[1]);
    const h = Number(size[2]);
    for (const m of page.matchAll(/<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">([^<]*)<\/word>/g)) {
      const [x0, y0, x1, y1] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
      if (x0 < -0.5 || y0 < -0.5 || x1 > w + 0.5 || y1 > h + 0.5) {
        outside++;
        if (samples.length < 8) samples.push(m[5]!);
      }
    }
  }
  return { outside, samples };
}

export interface ReportCheckInput {
  root: string;
  /** Relative to the root. */
  path: string;
  /** The texts the figures must come from. */
  sources: ReadonlyArray<string>;
  artifacts?: string;
}

export function evaluateReport(input: ReportCheckInput): StudioEvaluation {
  const checks: CheckItem[] = [];
  const facts: Record<string, unknown> = {};
  const grounding: Record<string, Grounding> = {};
  const images: StudioEvaluation["images"] = {};
  const missing = missingForReport();
  const file = join(input.root, input.path);
  const hard = (id: string, passed: boolean | null, evidence: string) => checks.push({ id, hard: true, passed, evidence });
  const soft = (id: string, passed: boolean | null, evidence: string, score?: number | null) => checks.push({ id, hard: false, passed, evidence, ...(score !== undefined ? { score } : {}) });
  const done = () => finish("studio-report", checks, { grounding, facts, images, missingTools: missing }, input.artifacts);

  const exists = existsSync(file) && statSync(file).isFile() && statSync(file).size > 0;
  hard("pdf-exists", exists, exists ? `${input.path}, ${statSync(file).size} bytes` : `${input.path} is missing or empty`);
  if (!exists) return done();
  facts.bytes = statSync(file).size;
  if (missing.length) {
    hard("tools", false, `cannot check the PDF: ${missing.join(", ")} not installed`);
    return done();
  }

  const probe = probePdf(file);
  let text = "";
  let textError: string | undefined;
  try {
    text = run("pdftotext", ["-enc", "UTF-8", file, "-"]);
  } catch (cause) {
    textError = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
  }
  const parses = probe.ok && !textError && !probe.encrypted;
  hard("parses", parses, parses ? `pypdf read ${probe.pageCount} pages; pdftotext read ${text.length} characters` : probe.error ?? (probe.encrypted ? "the PDF is encrypted" : `pdftotext: ${textError}`));
  if (!parses) return done();
  if (input.artifacts) {
    mkdirSync(input.artifacts, { recursive: true });
    writeFileSync(join(input.artifacts, "text.txt"), text);
    images.text = "text.txt";
  }
  const pages = probe.pageCount ?? 0;
  facts.pages = pages;
  hard("pages", pages >= REPORT_LIMITS.minPages && pages <= REPORT_LIMITS.maxPages, `${pages} pages (wanted ${REPORT_LIMITS.minPages} to ${REPORT_LIMITS.maxPages})`);
  const words = countWords(text);
  facts.words = words;
  hard("words", words >= REPORT_LIMITS.minWords, `${words} words of extractable text (wanted at least ${REPORT_LIMITS.minWords})`);

  const parts = splitReport(text);
  const bodyWords = countWords(parts.body);
  const mentions2026 = (parts.body.match(/\b2026\b/g) ?? []).length;
  const predictionWords = countWords(parts.predictions);
  const labelled = (parts.predictions.match(/\bprediction\b/gi) ?? []).length;
  facts.parts = { bodyWords, mentions2026, predictionsHeading: parts.predictionsHeading ?? null, predictionWords, labelledPredictions: labelled, summaryHeading: parts.summaryHeading ?? null, sourcesHeading: parts.sourcesHeading ?? null };
  hard("executive-summary", Boolean(parts.summaryHeading), parts.summaryHeading ? `heading "${parts.summaryHeading}"` : "no line with \"Executive summary\" (60 characters or fewer)");
  hard("part-2026", bodyWords >= REPORT_LIMITS.bodyMinWords && mentions2026 >= REPORT_LIMITS.body2026Mentions,
    `${bodyWords} words outside the predictions part, mentioning 2026 ${mentions2026} times (wanted at least ${REPORT_LIMITS.bodyMinWords} words and ${REPORT_LIMITS.body2026Mentions} mentions)`);
  hard("part-2027-predictions", Boolean(parts.predictionsHeading) && predictionWords >= REPORT_LIMITS.predictionsMinWords,
    parts.predictionsHeading ? `"${parts.predictionsHeading}", ${predictionWords} words (wanted at least ${REPORT_LIMITS.predictionsMinWords})` : "no heading-like line naming 2027 with predict/forecast/outlook/expect/ahead");

  const charts = probe.pages.flatMap((page) => page.charts.map((chart) => ({ page: page.page, kinds: chart.kinds, source: chart.source, bbox: chart.bbox })));
  facts.charts = charts;
  facts.chartPages = [...new Set(charts.map((chart) => chart.page))];
  hard("charts", charts.length >= REPORT_LIMITS.minCharts,
    `${charts.length} chart${charts.length === 1 ? "" : "s"} detected${charts.length ? ` (${charts.map((chart) => `p${chart.page} ${chart.kinds.join("+")}`).join(", ")})` : ""}; wanted at least ${REPORT_LIMITS.minCharts}`);

  // Soft: grounding.
  const index = new FigureIndex(input.sources);
  grounding.body = ground(parts.body, index);
  grounding.predictions = ground(parts.predictions, index);
  soft("grounding-body", grounding.body.share === null ? null : grounding.body.share >= 0.8,
    `${grounding.body.matched}/${grounding.body.total} figures outside the predictions part are in the sources (${pct(grounding.body.share)})${grounding.body.unmatched.length ? `; not found: ${grounding.body.unmatched.slice(0, 12).join(", ")}` : ""}`, grounding.body.share);
  soft("grounding-predictions", null,
    `${grounding.predictions.matched}/${grounding.predictions.total} figures in the predictions part are in the sources (${pct(grounding.predictions.share)}); predictions may introduce new numbers`, grounding.predictions.share);
  soft("labelled-predictions", labelled > 0, `the word "prediction" appears ${labelled} times in the predictions part`);
  soft("sources-note", Boolean(parts.sourcesHeading), parts.sourcesHeading ? `heading "${parts.sourcesHeading}"` : "no sources or method heading");

  // Soft: fonts and glyphs.
  try {
    const fonts = parsePdffonts(run("pdffonts", [file]));
    const notEmbedded = fonts.filter((font) => !font.embedded && !font.standard14 && !/Type 3/.test(font.type));
    const standard = fonts.filter((font) => !font.embedded && font.standard14);
    facts.fonts = fonts;
    soft("fonts-embedded", notEmbedded.length === 0,
      `${fonts.length} fonts; ${notEmbedded.length ? `not embedded: ${notEmbedded.map((font) => font.name).join(", ")}` : "every non-standard font is embedded"}${standard.length ? `; standard 14 fonts not embedded (viewers substitute them): ${[...new Set(standard.map((font) => font.name))].join(", ")}` : ""}`);
    const suspects = suspectGlyphs(text, standard.length > 0 && fonts.every((font) => font.standard14 || font.embedded));
    soft("glyphs", suspects.length === 0, suspects.length ? `characters likely drawn as boxes or missing: ${suspects.slice(0, 12).map((ch) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`).join(" ")}` : "no replacement characters, boxes or characters outside the fonts' encoding");
  } catch (cause) {
    soft("fonts-embedded", null, `pdffonts failed: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`);
  }

  // Soft: blank pages, from a coarse grey render.
  const scratch = mkdtempSync(join(tmpdir(), "lether-bench-pdf-"));
  try {
    run("pdftoppm", ["-r", "20", "-gray", "-l", String(REPORT_LIMITS.maxPages + 20), file, join(scratch, "g")], 300_000);
    const inks = readdirSync(scratch).filter((name) => name.endsWith(".pgm")).sort().map((name) => inkOfPgm(readFileSync(join(scratch, name))));
    const blank = inks.map((ink, i) => ({ page: i + 1, ink })).filter((entry) => entry.ink < REPORT_LIMITS.blankInk);
    facts.ink = inks.map((ink) => Math.round(ink * 10_000) / 10_000);
    soft("blank-pages", blank.length === 0, blank.length ? `near-blank pages (under ${REPORT_LIMITS.blankInk * 100}% ink): ${blank.map((entry) => entry.page).join(", ")}` : `no page under ${REPORT_LIMITS.blankInk * 100}% ink`);
  } catch (cause) {
    soft("blank-pages", null, `pdftoppm failed: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  try {
    const out = wordsOutside(run("pdftotext", ["-bbox", "-enc", "UTF-8", file, "-"]));
    soft("text-inside-page", out.outside === 0, out.outside ? `${out.outside} words reach past a page edge (${out.samples.join(" ")})` : "no word reaches past a page edge");
  } catch (cause) {
    soft("text-inside-page", null, `pdftotext -bbox failed: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}`);
  }

  // Page images for people and for the judge.
  if (input.artifacts) {
    try {
      const pagesDir = join(input.artifacts, "pages");
      const thumbsDir = join(input.artifacts, "thumbs");
      mkdirSync(pagesDir, { recursive: true });
      mkdirSync(thumbsDir, { recursive: true });
      const last = String(REPORT_LIMITS.imagesUpTo);
      run("pdftoppm", ["-jpeg", "-jpegopt", "quality=66", "-scale-to", "900", "-l", last, file, join(pagesDir, "page")], 300_000);
      run("pdftoppm", ["-jpeg", "-jpegopt", "quality=70", "-scale-to", "260", "-l", last, file, join(thumbsDir, "page")], 300_000);
      images.pages = readdirSync(pagesDir).sort().map((name) => `pages/${name}`);
      images.thumbs = readdirSync(thumbsDir).sort().map((name) => `thumbs/${name}`);
    } catch (cause) {
      facts.imageError = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
    }
  }
  return done();
}
