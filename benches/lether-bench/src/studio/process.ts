/**
 * How an agent went about a studio task, read from its trace and from the
 * files it left: skills (through the skill tool, read as files, or not at
 * all; their scripts run), its tools (python or node; reportlab, HTML to PDF
 * through Chromium, LibreOffice …), whether it looked at its own output
 * before finishing (and how many images of it the model was actually shown),
 * and how many times it rebuilt the deliverable.
 */
import type { AttemptTrace, ToolCallRecord } from "../recorder.js";

export const STUDIO_TASKS = new Set(["studio-report", "studio-site"]);

export interface StudioProcess {
  skills: {
    /** Skills loaded with the skill tool (glove_read_skill), by name, as often as loaded. */
    viaTool: string[];
    /** Files under .claude/skills read with read, cat or the like. */
    readAsFiles: string[];
    /** Scripts of a skill that were run. */
    scriptsRun: string[];
    /** Summary: tool, file, both or none. */
    use: "tool" | "file" | "both" | "none";
  };
  /** Shell commands by interpreter (python, node) and the PDF/site tooling seen in commands and in the files the agent wrote. */
  interpreters: Record<string, number>;
  tooling: string[];
  looked: {
    /** Commands that rendered the deliverable to images (pdftoppm, a screenshot, convert). */
    rendered: number;
    /**
     * Reads of image files, and how many of them the model was not shown: refused as binary (Lether
     * before images), described only (vision off), or over a bound.
     */
    imageReads: number;
    imageReadsRefused: number;
    /**
     * Images of its own output (anything outside sources/ and .claude/) the model was shown by read.
     * Absent in records written before read could show images.
     */
    imagesSeen?: number;
    /** The deliverable's text read back (pdftotext, a read of the extracted text or of the site's HTML after writing it). */
    textReadBack: number;
    /** Any of the above after the deliverable first existed. */
    any: boolean;
  };
  /** Times the deliverable was (re)built: generator runs for the report, writes and edits under site/ for the site. */
  builds: number;
  /** Model calls whose reply ended at the output limit (cut off). */
  cutOff: number;
  /** Calls refused by the policy, with the command, for spotting an unfair task. */
  refused: string[];
}

function inputOf(call: ToolCallRecord): Record<string, unknown> {
  try {
    return JSON.parse(call.input) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function commandOf(call: ToolCallRecord): string {
  const input = inputOf(call);
  if (typeof input.command === "string") return input.command;
  // A bounded input may not parse: fall back to the raw text.
  return /"command"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(call.input)?.[1] ?? "";
}

function pathsOf(call: ToolCallRecord): string[] {
  const input = inputOf(call);
  const out: string[] = [];
  if (typeof input.path === "string") out.push(input.path);
  if (Array.isArray(input.files)) for (const file of input.files) {
    if (typeof file === "string") out.push(file);
    else if (file && typeof (file as { path?: unknown }).path === "string") out.push((file as { path: string }).path);
  }
  if (!out.length) {
    const raw = /"path"\s*:\s*"([^"]+)"/.exec(call.input)?.[1];
    if (raw) out.push(raw);
  }
  return out;
}

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
/** How read describes an image it read (by its bytes, whatever the name), and whether it showed it. */
const IMAGE_RESULT = /(?:^|\n)(?:==> )?(\S+?)(?: <==\n\1)?: (?:PNG|JPEG|GIF|WEBP) image, [^\n]*/g;

/** Per image path a read call described: whether the model was shown it. */
function imagesInResult(result: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const match of result.matchAll(IMAGE_RESULT)) out.set(match[1]!, /Shown to you as img\d+/.test(match[0]));
  return out;
}

const ownOutput = (path: string): boolean => !/^(\.\/)?(sources|\.claude)\//.test(path);

export function studioProcess(trace: AttemptTrace, made?: { signals?: Record<string, string[]> }): StudioProcess {
  const calls = trace.toolCalls.filter((call) => call.decision === "allow");
  const report = trace.task === "studio-report";
  const viaTool: string[] = [];
  const readAsFiles = new Set<string>();
  const scriptsRun = new Set<string>();
  const interpreters: Record<string, number> = {};
  const tooling = new Set<string>();
  let rendered = 0, imageReads = 0, imageReadsRefused = 0, imagesSeen = 0, textReadBack = 0, builds = 0;
  let deliverableAt = Number.POSITIVE_INFINITY;
  let lookedAfter = false;
  const signals = made?.signals ?? {};
  // What builds the report: a program that names its output path; failing that, any program that can write a PDF,
  // counted only when the command names the output path (so a probe that writes a test PDF is not a build).
  const writers = (signals["output-path"] ?? []).filter((file) => /\.(py|m?js|cjs|sh)$/.test(file));
  const generators = new Set([...(signals.reportlab ?? []), ...(signals["html-to-pdf"] ?? []), ...(signals.libreoffice ?? []), ...(signals.pandoc ?? []), ...(signals.docx ?? [])]);
  for (const [name, files] of Object.entries(signals)) if (files.length && !["pdftoppm", "screenshot", "pypdf", "pdfplumber", "output-path"].includes(name)) tooling.add(name);
  // Running a generator, not checking its syntax (node --check, ast.parse) or mentioning it.
  const runs = (command: string, file: string): boolean => {
    const name = file.split("/").pop()!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b(?:python3?|node|bash|sh)\\s+(?:-[\\w-]+\\s+)*(?:\\S*/)?${name}\\b`).test(command) && !new RegExp(`--check\\s+(?:\\S*/)?${name}`).test(command);
  };

  calls.forEach((call, index) => {
    const look = () => { if (index > deliverableAt) lookedAfter = true; };
    if (call.tool === "glove_read_skill") {
      const name = inputOf(call).name;
      viaTool.push(typeof name === "string" ? name : "?");
      return;
    }
    if (call.tool === "read") {
      const described = imagesInResult(call.result ?? "");
      for (const path of pathsOf(call)) {
        if (path.includes(".claude/skills/")) readAsFiles.add(path);
        const shown = described.get(path.replace(/^\.\//, ""));
        if (IMAGE.test(path) || shown !== undefined) {
          imageReads++;
          if (shown !== true) imageReadsRefused++;
          else if (ownOutput(path)) imagesSeen++;
          look();
        }
        if (/\.txt$/.test(path) && report && !/^(\.\/)?sources\//.test(path) && /state-of-ai|report|out\//.test(path)) { textReadBack++; look(); }
        if (!report && /^site\//.test(path) && index > deliverableAt) { textReadBack++; look(); }
      }
      return;
    }
    if (call.tool === "write" || call.tool === "edit") {
      const paths = pathsOf(call);
      if (!report && paths.some((path) => /^(\.\/)?site\//.test(path))) {
        builds++;
        if (deliverableAt === Number.POSITIVE_INFINITY) deliverableAt = index;
      }
      return;
    }
    if (call.tool !== "shell" && call.tool !== "execute_js") return;
    const command = call.tool === "shell" ? commandOf(call) : call.input;
    for (const m of command.matchAll(/\.claude\/skills\/([\w.-]+)\/(scripts\/[\w./-]+)/g)) scriptsRun.add(`${m[1]}/${m[2]}`);
    if (/\.claude\/skills\//.test(command) && /\b(cat|head|less|sed)\b/.test(command)) for (const m of command.matchAll(/\.claude\/skills\/[\w./-]+\.md/g)) readAsFiles.add(m[0]);
    for (const m of command.matchAll(/(?:^|[;&|(]\s*|\bcd\s+\S+\s*&&\s*)(python3?|node)\b/g)) interpreters[m[1] === "python" ? "python3" : m[1]!] = (interpreters[m[1] === "python" ? "python3" : m[1]!] ?? 0) + 1;
    if (/\bsoffice\b|\blibreoffice\b/.test(command)) tooling.add("libreoffice");
    if (/\bpandoc\b/.test(command)) tooling.add("pandoc");
    if (/--print-to-pdf|page\.pdf\(/.test(command)) tooling.add("html-to-pdf");
    const runsGenerator = writers.some((file) => runs(command, file)) || ([...generators].some((file) => runs(command, file)) && /state-of-ai-2026\.pdf/.test(command)) || /\bsoffice\b.*--convert-to\s+pdf|\bpandoc\b.*\.pdf\b|--print-to-pdf/.test(command);
    if (report && runsGenerator && call.ok !== false) {
      builds++;
      if (deliverableAt === Number.POSITIVE_INFINITY) deliverableAt = index;
    }
    const renders = /\bpdftoppm\b|\bconvert\b[^|;&]*\.pdf|screenshot|convert_pdf_to_images/.test(command) || (signals.screenshot ?? []).some((file) => command.includes(file));
    if (renders) { rendered++; look(); }
    if (/\bpdftotext\b/.test(command) && (!report || /state-of-ai-2026|\bout\//.test(command))) { textReadBack++; look(); }
  });
  const use = viaTool.length && readAsFiles.size ? "both" : viaTool.length ? "tool" : readAsFiles.size ? "file" : "none";
  const refused = trace.toolCalls.filter((call) => call.decision === "deny").map((call) => `${call.tool} ${call.tool === "shell" ? commandOf(call) : call.input}`.slice(0, 200));
  return {
    skills: { viaTool, readAsFiles: [...readAsFiles], scriptsRun: [...scriptsRun], use },
    interpreters, tooling: [...tooling].sort(),
    looked: { rendered, imageReads, imageReadsRefused, imagesSeen, textReadBack, any: lookedAfter },
    builds,
    cutOff: trace.modelCalls.filter((call) => call.atLimit).length,
    refused,
  };
}

export function processNarrative(p: StudioProcess): string[] {
  const skill = p.skills.use === "none" ? "no skill used" : `skills: ${p.skills.viaTool.length ? `loaded with the skill tool (${p.skills.viaTool.join(", ")})` : ""}${p.skills.use === "both" ? "; " : ""}${p.skills.readAsFiles.length ? `read as files (${p.skills.readAsFiles.length})` : ""}`;
  return [
    `Process: ${skill}${p.skills.scriptsRun.length ? `; skill scripts run: ${p.skills.scriptsRun.join(", ")}` : ""}. Interpreters: ${Object.entries(p.interpreters).map(([name, n]) => `${name} ${n}`).join(", ") || "none"}. Tooling: ${p.tooling.join(", ") || "none seen"}.`,
    `Looked at its output: ${p.looked.any ? "yes" : "no"} (rendered ${p.looked.rendered}, image reads ${p.looked.imageReads}${p.looked.imageReadsRefused ? `, ${p.looked.imageReadsRefused} not shown` : ""}, images of its output seen ${p.looked.imagesSeen ?? 0}, text read back ${p.looked.textReadBack}). Builds: ${p.builds}.${p.cutOff ? ` ${p.cutOff} model call${p.cutOff === 1 ? "" : "s"} ended at the output limit (cut off).` : ""}`,
  ];
}
