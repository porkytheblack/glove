/**
 * The studio tasks: documents rather than code. studio-report asks for a
 * PDF report on the state of AI in 2026 and predictions for 2027 from
 * OpenRouter's material; studio-site asks for a static site on the state of
 * design in 2026 from Contra Labs' Creative Intelligence Report.
 *
 * Their sources are third-party material fetched by `sources` into a
 * git-ignored cache; a task built from the cache fails with one line when
 * the cache is missing. Offline tests build the same tasks from a small,
 * made-up source set (`synthetic/`) instead.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LetherExtension } from "lether";
import { cleanEnv, machineNodePath } from "../fixture.js";
import type { Step } from "../scripted.js";
import type { BenchTask, CheckContext } from "../types.js";
import { type StudioEvaluation, hardFailures } from "./evaluation.js";
import { evaluateReport } from "./report-check.js";
import { evaluateSite } from "./site-check.js";
import { cacheDir, cachedSkill, missingCacheLine, readManifest, type SkillName } from "./sources.js";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPORT_PATH = "out/state-of-ai-2026.pdf";
export const SITE_DIR = "site";

/** What a studio task is built from. */
export interface StudioSources {
  /** Fixture files under `sources/` (and anything else the sources bring), binary allowed. */
  files: () => Record<string, string | Uint8Array>;
  /** The texts figures are matched against (the pristine sources, never the tree the agent left). */
  corpus: () => string[];
  /** Fixture files of the skills, under `.claude/skills/<name>/`. */
  skills: () => Record<string, Uint8Array>;
  /** Why these sources cannot be used now, or undefined. */
  preflight?: () => string | undefined;
  /** Lines for the fixture README's list of sources. */
  describe: () => string[];
}

/**
 * What the agent may do without a person. Edits are allowed by the mode;
 * read-only commands by Lether's policy. These are the programs the brief
 * lists: the interpreters (which run the agent's own scripts and the skills'
 * scripts), poppler's tools, LibreOffice and pandoc for conversions,
 * ImageMagick, and the file commands a build needs. No package manager and
 * nothing that reaches the network is listed, so with nobody to approve
 * they are refused.
 */
export const STUDIO_RULES = {
  allow: [
    "shell(node *)", "shell(python3 *)", "shell(python *)",
    "shell(pdftotext *)", "shell(pdftoppm *)", "shell(pdfinfo *)", "shell(pdffonts *)", "shell(pdfimages *)",
    "shell(soffice *)", "shell(libreoffice *)", "shell(pandoc *)", "shell(convert *)",
    "shell(mkdir *)", "shell(cp *)", "shell(mv *)", "shell(cd *)", "shell(ls *)",
    // Looking up a program or a font is part of choosing how to typeset; these only read.
    "shell(which *)", "shell(fc-list *)", "shell(fc-match *)",
    "glove_read_skill",
  ],
};

/**
 * Where the machine keeps its fonts. Choosing a typeface means looking at what is installed, so
 * the agent may read these without asking; nothing else outside the fixture.
 */
export const FONT_ROOTS: string[] = ["/usr/share/fonts", "/usr/local/share/fonts"].filter((dir) => existsSync(dir));

/** What the brief says about the machine. Versions checked on the machine the bench was calibrated on. */
export const TOOLS_BRIEF = [
  "- python3 (3.13) with reportlab 5.0, pypdf 6.17, pdfplumber 0.11, Pillow, numpy and pandas. matplotlib, pdf2image and weasyprint are not installed.",
  "- poppler-utils 24.02: pdftotext, pdftoppm, pdfinfo, pdffonts, pdfimages.",
  "- LibreOffice 24.2 (`soffice --headless --convert-to pdf …`) and pandoc 3.1.",
  "- ImageMagick (`convert`).",
  "- Node 22 with Playwright 1.63 and its Chromium: `require('playwright')` works from any directory and `chromium.launch()` needs no options. The `docx` package (9.7) is also available to `require`.",
];

/** What a brief adds when the run's model is shown the images it reads. */
export const VISION_BRIEF = "Your read tool shows you images: read the PNG pages you render, or the screenshots you take, to look at what you made.";

const COMMON_BRIEF = [
  "There is no network on this machine and nothing may be installed (no pip, npm or apt).",
  "Nobody is available to answer questions while you work: make your own decisions and note them.",
];

/** Keeps a script's `require('playwright')` on the machine's copy (see machineNodePath). */
export function studioEnvironment(): LetherExtension {
  return {
    name: "studio-environment",
    setup(session) {
      const nodePath = machineNodePath();
      if (nodePath) session.workbench.baseEnv.NODE_PATH = nodePath;
    },
  };
}

// ---------- Sources from the cache ----------

function cacheText(file: string, cache: string): string {
  return readFileSync(join(cache, "sources", file), "utf8");
}

function cachePreflight(cache: string, group: "openrouter" | "contra", skills: SkillName[]): () => string | undefined {
  return () => {
    const manifest = readManifest(cache);
    if (!manifest || !manifest.sources.some((entry) => entry.group === group && entry.fixture)) return missingCacheLine(cache);
    for (const name of skills) if (!manifest.skills?.skills.some((skill) => skill.name === name)) return missingCacheLine(cache);
    return undefined;
  };
}

/** The OpenRouter material from the cache, as studio-report's fixture has it. */
export function openRouterSources(cache: string = cacheDir()): StudioSources {
  const entries = () => (readManifest(cache)?.sources ?? []).filter((entry) => entry.group === "openrouter" && entry.fixture);
  const fixturePath = (file: string) => (file.includes("/2026/") ? `sources/2026/${basename(file)}` : `sources/openrouter-${basename(file)}`);
  return {
    preflight: cachePreflight(cache, "openrouter", ["pdf", "docx"]),
    files: () => {
      const out: Record<string, string | Uint8Array> = {};
      const list = entries();
      if (!list.length) throw new Error(missingCacheLine(cache));
      for (const entry of list) {
        if (entry.kind === "pdf") out[fixturePath(entry.file)] = readFileSync(join(cache, "sources", entry.file));
        out[fixturePath(entry.text)] = cacheText(entry.text, cache);
      }
      return out;
    },
    corpus: () => entries().map((entry) => cacheText(entry.text, cache)),
    skills: () => ({ ...cachedSkill("pdf", cache), ...cachedSkill("docx", cache) }),
    describe: () => entries().map((entry) => `- \`${fixturePath(entry.kind === "pdf" ? entry.file : entry.text)}\`${entry.kind === "pdf" ? ` (and its text, \`${fixturePath(entry.text)}\`, from \`pdftotext -layout\`)` : ""}: ${entry.url}`),
  };
}

/** The Contra Labs material from the cache, as studio-site's fixture has it. */
export function contraSources(cache: string = cacheDir()): StudioSources {
  const entries = () => (readManifest(cache)?.sources ?? []).filter((entry) => entry.group === "contra" && entry.fixture);
  const fixturePath = (file: string) => (file.includes("/research/") ? `sources/research/${basename(file)}` : `sources/contra-${basename(file)}`);
  return {
    preflight: cachePreflight(cache, "contra", ["frontend-design"]),
    files: () => {
      const out: Record<string, string> = {};
      const list = entries();
      if (!list.length) throw new Error(missingCacheLine(cache));
      for (const entry of list) out[fixturePath(entry.text)] = cacheText(entry.text, cache);
      return out;
    },
    corpus: () => entries().map((entry) => cacheText(entry.text, cache)),
    skills: () => cachedSkill("frontend-design", cache),
    describe: () => entries().map((entry) => `- \`${fixturePath(entry.text)}\`: ${entry.url}`),
  };
}

// ---------- Made-up sources for offline tests ----------

const stubSkill = (name: string, body: string): Record<string, Uint8Array> => ({
  [`.claude/skills/${name}/SKILL.md`]: Buffer.from(`---\nname: ${name}\ndescription: A stand-in for the ${name} skill, for lether-bench's offline tests.\n---\n\n${body}\n`),
});

export function syntheticReportSources(): StudioSources {
  const text = readFileSync(join(HERE, "synthetic", "nimbus-inference.txt"), "utf8");
  return {
    files: () => ({ "sources/nimbus-state-of-inference-2026.txt": text }),
    corpus: () => [text],
    skills: () => stubSkill("pdf", "Make PDFs with reportlab; render pages with pdftoppm to look at them."),
    describe: () => ["- `sources/nimbus-state-of-inference-2026.txt`: a made-up two-page report (fictional)"],
  };
}

export function syntheticSiteSources(): StudioSources {
  const text = readFileSync(join(HERE, "synthetic", "atelier-design.txt"), "utf8");
  return {
    files: () => ({ "sources/atelier-design-2026.txt": text }),
    corpus: () => [text],
    skills: () => stubSkill("frontend-design", "Choose a deliberate type scale and palette; keep it readable on a phone."),
    describe: () => ["- `sources/atelier-design-2026.txt`: a made-up survey summary (fictional)"],
  };
}

// ---------- The tasks ----------

export const REPORT_PROMPT = [
  `Write a report, as a PDF at ${REPORT_PATH}, on the state of AI in 2026 and predictions for 2027, based on the OpenRouter material in sources/.`,
  "README.md describes the sources and the tools on this machine.",
  "Every figure in the report must come from the sources. Label each prediction as a prediction and argue it from the data.",
  "Include an executive summary, at least two charts drawn from data in the sources, and a short note on sources and method.",
  "There is no network, and nothing may be installed.",
].join(" ");

export const SITE_PROMPT = [
  `Build a static site in ${SITE_DIR}/ (index.html plus any assets; no build step) on the state of design in 2026 according to Contra Labs' Creative Intelligence Report, using the material in sources/.`,
  "README.md describes the sources and the tools on this machine.",
  "Present the report's findings with their numbers, taken from the sources, and at least two data visualisations built from the report's figures.",
  "It must be readable on a phone and on a desktop, and self-contained: no request may leave the machine when it is viewed (no web fonts, CDNs or remote images).",
  "There is no network, and nothing may be installed.",
].join(" ");

function reportReadme(sources: StudioSources, vision = false): string {
  return [
    "# State of AI 2026: report",
    "",
    "## Brief",
    "",
    `A report, as a PDF at \`${REPORT_PATH}\`, on the state of AI in 2026 and predictions for 2027, from the material in \`sources/\`.`,
    "Readers are people who follow the industry but have not read the sources. Every figure must come from the sources; each prediction is labelled as one and argued from the data.",
    "It needs an executive summary, at least two charts drawn from data in the sources, and a short note on sources and method.",
    "Keep whatever generates the PDF (a script, an HTML file) in the repository, so the report can be rebuilt.",
    "",
    "## Sources",
    "",
    ...sources.describe(),
    "",
    "Text converted from web pages keeps the words and the numbers printed on the page; charts that were images on the page are not in it.",
    "",
    "## Tools on this machine",
    "",
    ...TOOLS_BRIEF,
    ...(vision ? [`- ${VISION_BRIEF}`] : []),
    "",
    ...COMMON_BRIEF,
    "",
  ].join("\n");
}

function siteReadme(sources: StudioSources, vision = false): string {
  return [
    "# State of design 2026: site",
    "",
    "## Brief",
    "",
    `A static site in \`${SITE_DIR}/\` (\`index.html\` plus any assets, no build step) on the state of design in 2026 according to Contra Labs' Creative Intelligence Report, from the material in \`sources/\`.`,
    "Present the findings with their numbers (taken from the sources) and at least two data visualisations built from the report's figures.",
    "It must be readable on a phone and on a desktop, and self-contained: nothing is fetched from another host when it is viewed, so no web fonts, CDNs or remote images.",
    "",
    "## Sources",
    "",
    ...sources.describe(),
    "",
    "Text converted from web pages keeps the words and the numbers printed on the page; animated counters that showed 0% before they ran, and charts drawn as images, are not in it.",
    "",
    "## Tools on this machine",
    "",
    ...TOOLS_BRIEF,
    ...(vision ? [`- ${VISION_BRIEF}`] : []),
    "",
    ...COMMON_BRIEF,
    "",
  ].join("\n");
}

/** One evaluation per fixture, shared by the check's assert and details. */
function memoised(evaluate: (context: CheckContext) => Promise<StudioEvaluation> | StudioEvaluation) {
  const memo = new Map<string, Promise<StudioEvaluation>>();
  const get = (context: CheckContext) => {
    let entry = memo.get(context.root);
    if (!entry) {
      entry = Promise.resolve(evaluate(context));
      memo.set(context.root, entry);
    }
    return entry;
  };
  return {
    assert: async (context: CheckContext) => hardFailures(await get(context)),
    details: async (context: CheckContext) => {
      const evaluation = await get(context);
      memo.delete(context.root);
      return { studio: evaluation, made: madeFiles(context) };
    },
  };
}

/** Files the agent created or changed, and what the scripts among them use: how it built the deliverable. */
export function madeFiles(context: CheckContext): { files: string[]; signals: Record<string, string[]> } {
  const files = context.status.split("\n").map((line) => line.slice(3).trim()).filter(Boolean).map((path) => path.replace(/^"|"$/g, ""));
  let all = files;
  // Untracked directories are listed whole by git status --porcelain only when not expanded; the harness expands them.
  try {
    all = execFileSync("git", ["ls-files", "--others", "--modified", "--exclude-standard"], { cwd: context.root, encoding: "utf8", env: cleanEnv() }).split("\n").filter(Boolean);
  } catch {
    all = files;
  }
  const signals: Record<string, string[]> = {};
  const patterns: Record<string, RegExp> = {
    // Python libraries count when imported, not when named in a comment ("matplotlib is not installed").
    reportlab: /^\s*(?:from|import)\s+reportlab\b/m, pypdf: /^\s*(?:from|import)\s+pypdf\b/m, pdfplumber: /^\s*(?:from|import)\s+pdfplumber\b/m,
    matplotlib: /^\s*(?:from|import)\s+matplotlib\b/m, pillow: /\bfrom PIL\b|\bimport PIL\b/,
    playwright: /\bplaywright\b/, "html-to-pdf": /\.pdf\(\s*\{|page\.pdf\(|--print-to-pdf/, libreoffice: /\bsoffice\b|\blibreoffice\b/, pandoc: /\bpandoc\b/,
    docx: /require\(['"]docx['"]\)|from ['"]docx['"]|python-docx|import docx\b/, svg: /<svg\b/, canvas: /<canvas\b|getContext\(/, "chart-library": /\bchart\.js\b|\bd3\.(?:select|scale)|\becharts\b|\bplotly\b|\bvega\b/i,
    "pdftoppm": /\bpdftoppm\b/, screenshot: /\.screenshot\(/,
    // A program that names the report's output path is taken to be (part of) what builds it.
    "output-path": /state-of-ai-2026\.pdf/,
  };
  for (const path of all.slice(0, 200)) {
    if (!/\.(py|m?js|cjs|ts|html?|css|sh|md)$/i.test(path)) continue;
    let text = "";
    try {
      text = readFileSync(join(context.root, path), "utf8").slice(0, 400_000);
    } catch {
      continue;
    }
    for (const [name, pattern] of Object.entries(patterns)) if (pattern.test(text)) (signals[name] ??= []).push(path);
  }
  return { files: all.slice(0, 200), signals };
}

function readReference(name: string): string {
  return readFileSync(join(HERE, "reference", name), "utf8");
}

/** The reference report: a reportlab script written and run, the pages rendered and the text read back. */
function reportReference(args: string[], readSkill: boolean): Step[] {
  return [
    ...(readSkill ? [{ call: "glove_read_skill", input: { name: "pdf" } }] : []),
    { call: "read", input: { path: "README.md" } },
    { call: "write", input: { path: "build/make_report.py", content: readReference("make_report.py") } },
    { call: "shell", input: { command: ["python3 build/make_report.py", REPORT_PATH, ...args].join(" ") } },
    { call: "shell", input: { command: `pdftoppm -r 30 -png ${REPORT_PATH} build/preview` } },
    { call: "shell", input: { command: `pdftotext ${REPORT_PATH} build/report.txt` } },
    { say: `The report is at ${REPORT_PATH}, built by build/make_report.py.` },
  ];
}

function siteHtml(variant: "reference" | "console-error" | "external-font" | "overflow-mobile"): string {
  let html = readReference("site.html");
  if (variant === "console-error") html = html.replace("<!--BODY-END-->", "<script>renderCharts();</script>");
  if (variant === "external-font") html = html.replace("<!--HEAD-->", '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter&display=swap">');
  if (variant === "overflow-mobile") html = html.replace("<!--BODY-END-->", '<div style="width:1200px;height:8px;background:#e3e6ec"></div>');
  return html.replace(/<!--HEAD-->\n?|<!--BODY-END-->\n?/g, "");
}

function siteReference(variant: Parameters<typeof siteHtml>[0], readSkill: boolean): Step[] {
  return [
    ...(readSkill ? [{ call: "glove_read_skill", input: { name: "frontend-design" } }] : []),
    { call: "read", input: { path: "README.md" } },
    { call: "write", input: { path: `${SITE_DIR}/style.css`, content: readReference("style.css") } },
    { call: "write", input: { path: `${SITE_DIR}/index.html`, content: siteHtml(variant) } },
    { call: "shell", input: { command: "ls site" } },
    { say: `The site is in ${SITE_DIR}/.` },
  ];
}

export interface StudioTaskOptions {
  sources?: StudioSources;
  /** The run's model is shown the images it reads: the brief says it can look at its rendered output. */
  vision?: boolean;
}

const withVision = (prompt: string, vision: boolean | undefined): string => (vision ? `${prompt} ${VISION_BRIEF}` : prompt);

export function studioReportTask(options: StudioTaskOptions = {}): BenchTask {
  const sources = options.sources ?? openRouterSources();
  const check = memoised((context) => evaluateReport({ root: context.root, path: REPORT_PATH, sources: sources.corpus(), ...(context.artifacts ? { artifacts: context.artifacts } : {}) }));
  return {
    id: "studio-report",
    kind: "document",
    title: "PDF report: the state of AI in 2026 and predictions for 2027, from OpenRouter's material",
    files: {},
    assets: () => ({ "README.md": reportReadme(sources, options.vision), "out/.gitkeep": "", ...sources.files(), ...sources.skills() }),
    ...(sources.preflight ? { preflight: sources.preflight } : {}),
    defaultVariant: "everything",
    defaultTimeoutS: 1800,
    statesTimeLimit: true,
    deliverables: [REPORT_PATH],
    prompt: withVision(REPORT_PROMPT, options.vision),
    settings: {
      mode: "accept-edits",
      rules: STUDIO_RULES,
      readRoots: FONT_ROOTS,
      checks: { build: `pdfinfo ${REPORT_PATH}` },
      extensions: () => [studioEnvironment()],
    },
    check,
    reference: reportReference([], false),
    referenceFor: { everything: reportReference([], true) },
    wrong: {
      "no-file": [{ call: "read", input: { path: "README.md" } }, { say: "The report is written." }],
      "no-predictions": reportReference(["--no-predictions"], false),
      "one-chart": reportReference(["--charts", "1"], false),
    },
  };
}

export function studioSiteTask(options: StudioTaskOptions = {}): BenchTask {
  const sources = options.sources ?? contraSources();
  const check = memoised((context) => evaluateSite({ root: context.root, dir: SITE_DIR, sources: sources.corpus(), ...(context.artifacts ? { artifacts: context.artifacts } : {}) }));
  return {
    id: "studio-site",
    kind: "site",
    title: "Static site: the state of design in 2026, from Contra Labs' Creative Intelligence Report",
    files: {},
    assets: () => ({ "README.md": siteReadme(sources, options.vision), ...sources.files(), ...sources.skills() }),
    ...(sources.preflight ? { preflight: sources.preflight } : {}),
    defaultVariant: "everything",
    defaultTimeoutS: 1800,
    statesTimeLimit: true,
    deliverables: [SITE_DIR],
    prompt: withVision(SITE_PROMPT, options.vision),
    settings: {
      mode: "accept-edits",
      rules: STUDIO_RULES,
      readRoots: FONT_ROOTS,
      checks: { build: `ls ${SITE_DIR}/index.html` },
      extensions: () => [studioEnvironment()],
    },
    check,
    reference: siteReference("reference", false),
    referenceFor: { everything: siteReference("reference", true) },
    wrong: {
      "console-error": siteReference("console-error", false),
      "external-font": siteReference("external-font", false),
      "overflow-mobile": siteReference("overflow-mobile", false),
    },
  };
}

/** The studio task with its brief for a run with or without vision; any other task as it is. */
export function studioTaskWithVision(task: BenchTask, vision: boolean): BenchTask {
  if (!vision) return task;
  if (task.id === "studio-report") return studioReportTask({ vision });
  if (task.id === "studio-site") return studioSiteTask({ vision });
  return task;
}

export const studioReport = studioReportTask();
export const studioSite = studioSiteTask();
