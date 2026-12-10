import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  FigureIndex, ScriptedModel, VARIANTS, attemptDirName, bugfixTask, buildJudgeRequest, cleanEnv, evaluateReport, extractFigures, fetchSources,
  fixtureFiles, galleryHtml, ground, htmlToText, judgeAll, missingCacheLine, openRouterLinks, openRouterSources, parseScores, probePdf, readAttempts,
  recordAttempt, referenceScripts, renderTrace, runTask, sameFigure, splitReport, studioReportTask, studioSiteTask, syntheticReportSources, syntheticSiteSources,
  writeAttemptRecord, writeGallery, analyseAttempt, type AttemptRecord, type BenchTask, type JudgeFn, type Variant,
} from "../src/index.js";
import { launchChromium } from "../src/studio/browser.js";
import { serveStatic } from "../src/studio/server.js";
import { hasPoppler, hasPypdf, hasReportlab } from "../src/studio/tools.js";

const BENCH = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = join(BENCH, "tests", "fixtures", "studio");
const scratch = (name: string) => mkdtempSync(join(tmpdir(), `lether-bench-studio-${name}-`));

// What each group of tests needs, and the reason it skips without it.
const pdfTools = hasPypdf() && hasPoppler() && hasReportlab() ? false : "needs python3 with pypdf and reportlab, and poppler-utils (pdftotext, pdftoppm, pdffonts)";
const popplerOnly = hasPoppler() ? false : "needs poppler-utils (pdftotext)";
const chromium = await launchChromium();
const browserReason = chromium.browser ? false : `needs Playwright with Chromium (${chromium.reason})`;
await chromium.browser?.close();
const browserAndPdf = pdfTools || browserReason;

const reportTask = () => studioReportTask({ sources: syntheticReportSources() });
const siteTask = () => studioSiteTask({ sources: syntheticSiteSources() });

async function runScripted(task: BenchTask, variant: Variant, script: Record<string, Parameters<typeof ScriptedModel.prototype.prompt>[0] extends never ? never : unknown>, options: { artifactsDir?: string; skills?: "on" | "off" } = {}) {
  return recordAttempt(task, { model: new ScriptedModel(script as never), label: "reference", scripted: true, variant, ...options });
}

// ---------- Figures and grounding (no tools) ----------

test("figures: percentages, multiples, dollars and scaled counts are read and normalised; years and plain numbers are not", () => {
  const figures = extractFigures("In 2026 tokens rose 37 % to 790T (790 trillion), almost 25x January; price fell from $1.21 to $0.52, 57 to 70% below; 2M+ creatives; page 12; 4.3× gap; $2.4B raised.");
  const seen = figures.map((f) => `${f.kind}:${f.value}`);
  assert.deepEqual(seen, [
    "percent:37", "count:790000000000000", "count:790000000000000", "multiple:25", "usd:1.21", "usd:0.52", "percent:57", "percent:70", "count:2000000", "multiple:4.3", "usd:2400000000",
  ]);
});

test("grounding: matched, unmatched and normalised forms", () => {
  const index = new FigureIndex(["Volume reached 790T tokens, up 37% and 13.2% of spend; agents took 76%. The gap widened to 6.2×. Price $0.52."]);
  const g = ground("We saw 790 trillion tokens (37 percent growth), about 13% of spend, a 6.2x gap at $0.52, and 81% of something invented, plus 3x more.", index);
  assert.equal(g.total, 7);
  assert.equal(g.matched, 5);
  assert.deepEqual(g.unmatched, ["81%", "3x"]);
  const [claim] = extractFigures("0.8 quadrillion");
  const [source] = extractFigures("790T");
  assert.ok(sameFigure(claim!, source!), "0.8 quadrillion is 790T at one decimal");
  assert.ok(!sameFigure(extractFigures("13.5%")[0]!, extractFigures("13.2%")[0]!), "more precision than the source must agree");
  const table = new FigureIndex(["Table 1. Model Author   Total Tokens (Trillions)\nDeepSeek   14.37\nQwen   1.5"]);
  assert.equal(ground("DeepSeek served 14.37 trillion tokens; Qwen 1.5 trillion.", table).unmatched.join(), "1.5 trillion", "three significant digits match a bare table value; two do not");
});

test("html to text: attributes never leak, scripts and styles are dropped, entities decoded, repeats collapsed", () => {
  const html = `<html><head><title>T &amp; U</title><style>.a{color:red}</style></head><body>
    <div class="x" style="--border-color:rgba(0, 0, 0, 0.4);background:url('a>b.png')"><h2>Adoption &#x2014; 71.1%</h2></div>
    <a href="./jobs" data-x='y > z' style="height:100%">Join network</a><script>var s = "<p>not text</p>";</script>
    <p>Adoption has moved past the hype cycle into daily practice for most.</p><p>Adoption has moved past the hype cycle into daily practice for most.</p>
    <div hidden>secret</div><ul><li>Cost &mdash; 41%</li></ul></body></html>`;
  const text = htmlToText(html);
  assert.ok(text.startsWith("Title: T & U"));
  assert.match(text, /## Adoption — 71\.1%/);
  assert.match(text, /Join network/);
  assert.match(text, /- Cost — 41%/);
  assert.doesNotMatch(text, /style|border-color|rgba|not text|secret|color:red|a>b/);
  assert.equal(text.match(/hype cycle/g)?.length, 1);
});

test("report parts: the predictions part runs from a heading about 2027 to the sources note, after the executive summary", () => {
  const filler = "word ".repeat(80);
  const text = ["The state of AI 2026, and what to expect in 2027", "Executive summary", filler, "The state of AI in 2026", filler, "Predictions for 2027", "Drawn from:", "sources/2026/october-2026.md", `${filler} prediction`, "Sources and method", "notes"].join("\n");
  const parts = splitReport(text);
  assert.equal(parts.predictionsHeading, "Predictions for 2027");
  assert.equal(parts.summaryHeading, "Executive summary");
  assert.equal(parts.sourcesHeading, "Sources and method");
  assert.match(parts.predictions, /prediction$/);
  assert.match(parts.body, /notes/);
  assert.doesNotMatch(parts.body, /prediction$/m);
});

test("report parts: a running header that names 2027 is not the predictions heading, nor is its sources line the end", () => {
  const filler = "word ".repeat(80);
  const header = ["The State of AI in 2026 | predictions for 2027", "Sources: the study and the 2026 data pages"];
  const page = (n: number, ...body: string[]) => [...header, ...body, `Page ${n}`];
  const text = [
    "The State of AI in 2026", "Executive summary", filler,
    ...page(2, "1. Volume in 2026", filler), ...page(3, "2. Prices in 2026", filler),
    ...page(4, "6. Predictions for 2027", "PREDICTION 1 (of 2)", filler, "PREDICTION 2 (of 2)", filler),
    ...page(5, "7. Note on sources and method", "notes"),
  ].join("\n");
  const parts = splitReport(text);
  assert.equal(parts.predictionsHeading, "6. Predictions for 2027");
  assert.equal(parts.sourcesHeading, "7. Note on sources and method");
  assert.ok(parts.predictions.split(/\s+/).length >= 160, parts.predictions);
  assert.match(parts.predictions, /PREDICTION 2 \(of 2\)/);
  assert.match(parts.body, /1\. Volume in 2026/);
});

test("report parts: a contents line that names the predictions part is not the part", () => {
  const filler = "word ".repeat(80);
  const text = [
    "The State of AI in 2026", "Executive summary", filler,
    "Contents", "1. Volume in 2026 ........ 2", "6. Predictions for 2027 (each labelled and argued from the data)", "7. Sources and method",
    "1. Volume in 2026", filler, filler,
    "6. Predictions for 2027", "PREDICTION 1", filler, "PREDICTION 2", filler,
    "7. Sources and method", "notes",
  ].join("\n");
  const parts = splitReport(text);
  assert.equal(parts.predictionsHeading, "6. Predictions for 2027");
  assert.ok(parts.predictions.split(/\s+/).length >= 160, parts.predictions);
  assert.match(parts.body, /1\. Volume in 2026\nword/);
  // With no sources line in the contents, the contents line has the whole report after it: the heading that repeats it is the part.
  const loose = splitReport(text.replace("7. Sources and method\n1. Volume", "1. Volume"));
  assert.equal(loose.predictionsHeading, "6. Predictions for 2027");
  assert.match(loose.body, /1\. Volume in 2026\nword/);
});

// ---------- Cache, skills setting, output limit (no tools) ----------

test("the cache directory is ignored by git, and a task without its cache fails with one line naming the sources command", () => {
  const ignored = execFileSync("git", ["check-ignore", "-v", join(BENCH, ".cache", "sources", "x.pdf")], { cwd: BENCH, encoding: "utf8", env: cleanEnv() });
  assert.match(ignored, /\.gitignore:\d+:\.cache\//);
  const empty = scratch("nocache");
  const task = studioReportTask({ sources: openRouterSources(empty) });
  const line = task.preflight?.();
  assert.equal(line, missingCacheLine(empty));
  assert.ok(line && !line.includes("\n") && /pnpm --filter lether-bench sources/.test(line));
  assert.throws(() => task.assets?.(), /run `pnpm --filter lether-bench sources`/);
  rmSync(empty, { recursive: true, force: true });
});

test("skills on and off: the fixture keeps or drops .claude/skills, and the result and trace record which", async () => {
  const on = Object.keys(fixtureFiles(reportTask(), "on"));
  const off = Object.keys(fixtureFiles(reportTask(), "off"));
  assert.ok(on.includes(".claude/skills/pdf/SKILL.md"));
  assert.ok(!off.some((path) => path.startsWith(".claude/skills/")));
  assert.ok(off.includes("README.md") && off.includes("sources/nimbus-state-of-inference-2026.txt"));
  const { result, trace } = await runScripted(bugfixTask, VARIANTS.baseline!, referenceScripts(bugfixTask, VARIANTS.baseline!), { skills: "off" });
  assert.equal(result.skills, "off");
  assert.equal(trace.skills, "off");
});

test("a model call that ends at the output limit is flagged in the trace and the analysis", async () => {
  const { trace } = await recordAttempt(bugfixTask, {
    model: new ScriptedModel(referenceScripts(bugfixTask, VARIANTS.baseline!) as never), label: "reference", scripted: true, variant: VARIANTS.baseline!, maxOutputTokens: 5,
  });
  assert.equal(trace.maxOutputTokens, 5);
  const cut = trace.modelCalls.filter((call) => call.atLimit);
  assert.ok(cut.length > 0 && cut.every((call) => call.tokensOut >= 5));
  const analysis = analyseAttempt(trace);
  assert.equal(analysis.cutOff.length, cut.length);
  assert.ok(analysis.narrative.some((line) => line.startsWith("Output limit:")));
});

test("a model request sent again after a cut stream is recorded in the trace, and the attempt goes on", async () => {
  const inner = new ScriptedModel(referenceScripts(bugfixTask, VARIANTS.baseline!) as never);
  let calls = 0;
  const flaky = {
    get name() { return inner.name; },
    setSystemPrompt: (text: string) => inner.setSystemPrompt(text),
    // What undici throws when a response stream is cut part way.
    prompt: async (...args: Parameters<typeof inner.prompt>) => {
      if (++calls === 2) throw new TypeError("terminated");
      return inner.prompt(...args);
    },
  };
  const { result, trace } = await recordAttempt(bugfixTask, { model: flaky as never, label: "reference", scripted: true, variant: VARIANTS.baseline! });
  assert.equal(result.solved, true);
  assert.equal(trace.retries?.length, 1);
  assert.match(trace.retries![0]!.text, /failed in transit \(terminated\); sending it again, attempt 2/);
  assert.match(renderTrace(trace), /retry on th_1 at/);
});

test("process: a build is running the program that writes the PDF, not checking its syntax; reading the sources is not reading the output back", async () => {
  const { studioProcess } = await import("../src/studio/process.js");
  const shell = (command: string, ok = true) => ({ tool: "shell", input: JSON.stringify({ command }), decision: "allow", ok });
  const trace = {
    task: "studio-report", modelCalls: [],
    toolCalls: [
      { tool: "read", input: JSON.stringify({ path: "sources/openrouter-state-of-ai.txt" }), decision: "allow", ok: true },
      shell("pdftotext -layout sources/openrouter-state-of-ai.pdf -"),
      shell("node --check render_pdf.js && python3 -c \"import ast; ast.parse(open('build_report.py').read())\""),
      shell("cd /tmp/x && python3 build_report.py; echo exit=$?"),
      shell("python3 build_report.py 2>&1 | tail -5"),
      shell("node scratch/probe.js && pdfinfo scratch/probe.pdf"),
      shell("pdftotext -layout out/state-of-ai-2026.pdf - | head"),
    ],
  };
  const made = { signals: { "output-path": ["build_report.py", "build/report.html"], "html-to-pdf": ["render_pdf.js", "scratch/probe.js"], svg: ["build/report.html"] } };
  const p = studioProcess(trace as never, made);
  assert.equal(p.builds, 2);
  assert.equal(p.looked.textReadBack, 1);
  assert.equal(p.looked.any, true);
  assert.deepEqual(p.tooling, ["html-to-pdf", "svg"]);
});

// ---------- The chart detector on PDFs from each producer ----------

test("charts in PDFs from reportlab (vector and raster), matplotlib, and Chromium printing SVG and canvas; none in tables, cards and rules", { skip: browserAndPdf }, async (t) => {
  const dir = scratch("charts");
  const made = execFileSync("python3", ["-I", join(FIXTURES, "make_pdfs.py"), dir], { encoding: "utf8", env: cleanEnv() }).split("\n").filter(Boolean);
  const { browser } = await launchChromium();
  for (const [html, pdf] of [["charts.html", "chromium-charts.pdf"], ["no-charts.html", "chromium-none.pdf"]] as const) {
    const page = await browser!.newPage();
    await page.setContent(readFileSync(join(FIXTURES, html), "utf8"), { waitUntil: "load" });
    await page.pdf({ path: join(dir, pdf), format: "A4", printBackground: true });
  }
  await browser!.close();
  const kinds = (file: string) => probePdf(join(dir, file)).pages.flatMap((page) => page.charts.flatMap((chart) => chart.kinds));
  assert.deepEqual(kinds("reportlab-vector.pdf").sort(), ["bars", "lines", "lines", "pie"].sort(), "bars, a line chart and a pie (whose wedge edges also read as lines) are three charts");
  assert.equal(probePdf(join(dir, "reportlab-vector.pdf")).pages.reduce((n, page) => n + page.charts.length, 0), 3);
  assert.deepEqual(kinds("reportlab-raster.pdf"), ["raster", "raster"]);
  assert.deepEqual(kinds("reportlab-table.pdf"), []);
  assert.deepEqual(kinds("chromium-charts.pdf"), ["bars", "lines", "raster"], "SVG bars with rounded corners, an SVG polyline, a canvas");
  assert.deepEqual(kinds("chromium-none.pdf"), []);
  if (made.includes("matplotlib.pdf")) assert.deepEqual(kinds("matplotlib.pdf"), ["raster", "raster"]);
  else t.diagnostic("matplotlib is not installed: its producer was not tested here");
  rmSync(dir, { recursive: true, force: true });
});

// ---------- studio-report: reference and wrong solvers ----------

test("studio-report: the reference is acceptable under baseline and everything; each wrong solver fails its own hard check", { skip: pdfTools }, async () => {
  for (const name of ["baseline", "everything"]) {
    const variant = VARIANTS[name]!;
    const out = scratch(`report-${name}`);
    const task = reportTask();
    const { result, trace } = await runScripted(task, variant, referenceScripts(task, variant), { artifactsDir: out });
    assert.equal(result.solved, true, `${name}: ${result.checkFailures.join("; ")}`);
    assert.equal(result.toolCalls.denied, 0, `${name}: the policy allows every call the reference makes`);
    const studio = (result.details as { studio: { acceptable: boolean; grounding: Record<string, { share: number }> } }).studio;
    assert.equal(studio.acceptable, true);
    assert.equal(studio.grounding.body!.share, 1, "every figure outside the predictions comes from the made-up source");
    assert.ok(existsSync(join(out, "deliverable", "out", "state-of-ai-2026.pdf")));
    assert.ok(readdirSync(join(out, "pages")).length >= 4 && existsSync(join(out, "checks.json")));
    const analysis = analyseAttempt(trace);
    assert.equal(analysis.studio?.skills.use, name === "everything" ? "tool" : "none");
    assert.ok(analysis.studio?.tooling.includes("reportlab"));
    assert.equal(analysis.studio?.looked.any, true, "it rendered its pages and read its text back");
    assert.equal(analysis.studio?.builds, 1);
    rmSync(out, { recursive: true, force: true });
  }
  const expected: Record<string, string[]> = { "no-file": ["pdf-exists"], "no-predictions": ["part-2027-predictions"], "one-chart": ["charts"] };
  for (const [name, failing] of Object.entries(expected)) {
    const task = reportTask();
    const result = await runTask(task, { model: new ScriptedModel({ root: task.wrong![name]! }), variant: VARIANTS.baseline! });
    assert.equal(result.solved, false, name);
    assert.deepEqual(result.checkFailures.map((line) => line.split(":")[0]), failing, `${name}: ${result.checkFailures.join("; ")}`);
  }
});

// ---------- studio-site: reference and wrong solvers ----------

test("studio-site: the reference is acceptable under baseline and everything; each wrong solver fails its own hard check", { skip: browserReason }, async () => {
  for (const name of ["baseline", "everything"]) {
    const variant = VARIANTS[name]!;
    const out = scratch(`site-${name}`);
    const task = siteTask();
    const { result } = await runScripted(task, variant, referenceScripts(task, variant), { artifactsDir: out });
    assert.equal(result.solved, true, `${name}: ${result.checkFailures.join("; ")}`);
    const studio = (result.details as { studio: { grounding: { site: { share: number } }; facts: { externalRequests: string[] } } }).studio;
    assert.equal(studio.grounding.site.share, 1);
    assert.deepEqual(studio.facts.externalRequests, []);
    for (const shot of ["desktop-full.jpg", "mobile-full.jpg", "desktop.jpg", "mobile.jpg", "desktop-part-1.jpg"]) assert.ok(existsSync(join(out, "screens", shot)), shot);
    assert.ok(existsSync(join(out, "deliverable", "site", "index.html")));
    rmSync(out, { recursive: true, force: true });
  }
  const expected: Record<string, string[]> = { "console-error": ["no-console-errors"], "external-font": ["no-external-requests"], "overflow-mobile": ["no-overflow-mobile"] };
  for (const [name, failing] of Object.entries(expected)) {
    const task = siteTask();
    const result = await runTask(task, { model: new ScriptedModel({ root: task.wrong![name]! }), variant: VARIANTS.baseline! });
    assert.equal(result.solved, false, name);
    assert.deepEqual(result.checkFailures.map((line) => line.split(":")[0]), failing, `${name}: ${result.checkFailures.join("; ")}`);
  }
});

test("studio-site: a missing site fails the first hard check without a browser", async () => {
  const root = scratch("nosite");
  const task = siteTask();
  const evaluation = await (await import("../src/studio/site-check.js")).evaluateSite({ root, dir: "site", sources: [] });
  assert.equal(evaluation.acceptable, false);
  assert.deepEqual(evaluation.checks.map((check) => [check.id, check.passed]), [["index-exists", false]]);
  assert.equal(task.id, "studio-site");
  rmSync(root, { recursive: true, force: true });
});

test("studio-report: a missing PDF fails the first hard check without any tool", () => {
  const root = scratch("nopdf");
  const evaluation = evaluateReport({ root, path: "out/state-of-ai-2026.pdf", sources: [] });
  assert.equal(evaluation.acceptable, false);
  assert.deepEqual(evaluation.checks.map((check) => [check.id, check.passed]), [["pdf-exists", false]]);
  rmSync(root, { recursive: true, force: true });
});

// ---------- Gallery and judge ----------

/** A hand-made attempt directory: a record and two small "images" (the gallery and the judge only link and read bytes). */
function handMadeAttempt(out: string, task: "studio-report" | "studio-site", model: string): string {
  const dir = join(out, attemptDirName({ model, task, skills: "on", attempt: 1, variant: "everything", defaultVariant: "everything" }));
  const images = task === "studio-report" ? { pages: ["pages/page-1.jpg"], thumbs: ["thumbs/page-1.jpg"], text: "text.txt" } : { desktop: "screens/desktop.jpg", mobile: "screens/mobile.jpg", parts: ["screens/desktop-part-1.jpg"], text: "text.txt" };
  for (const file of [...Object.values(images).flat()]) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), file.endsWith(".txt") ? "Agents took 64% of tokens." : Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  }
  const record: AttemptRecord = {
    schema: "lether-bench/studio-attempt", task, model, variant: "everything", skills: "on", attempt: 1, scripted: true, startedAt: new Date(0).toISOString(), trace: "../t.json",
    solved: true, acceptable: true, checkFailures: [], wallMs: 1000, modelCalls: 3, toolCalls: 4, tokens: { input: 10, output: 5, cacheRead: 0 },
    check: { schema: "lether-bench/studio-check", task, acceptable: true, checks: [{ id: "charts", hard: true, passed: true, evidence: "2 charts" }], grounding: { body: { total: 2, matched: 1, share: 0.5, unmatched: ["81%"], examples: [] } }, facts: {}, images, missingTools: [] },
    threads: { children: 0, kinds: {} }, ledger: { calls: 0, tasksAdded: 0, completed: 0 }, verify: { calls: 0, passed: 0 },
    deliverable: [task === "studio-report" ? "deliverable/out/state-of-ai-2026.pdf" : "deliverable/site/index.html"],
  };
  writeFileSync(join(dir, "attempt.json"), JSON.stringify(record));
  return dir;
}

test("judge: blind requests with the images and a source excerpt; scores stored per judge model; a bad reply is recorded as a failure", async () => {
  const out = scratch("judge");
  handMadeAttempt(out, "studio-report", "provider/secret-contestant");
  handMadeAttempt(out, "studio-site", "provider/secret-contestant");
  const seen: string[] = [];
  const judge: JudgeFn = async ({ content }) => {
    const text = content.filter((part) => part.type === "text").map((part) => (part as { text: string }).text).join("\n");
    seen.push(text);
    assert.ok(!text.includes("secret-contestant"), "the judge is never told the model");
    assert.ok(content.some((part) => part.type === "image_url"), "images are attached");
    assert.match(text, /SOURCE-EXCERPT/);
    const ids = /exactly this shape: \{(.*)\}$/m.exec(text)![1]!.match(/"(\w+)": \{/g)!.map((m) => m.slice(1, m.indexOf('"', 1)));
    return { text: `Here you go: {${ids.map((id) => `"${id}": {"score": 7, "reason": "fine"}`).join(", ")}}`, cost: 0.001 };
  };
  const result = await judgeAll({ out, judgeModel: "judge/model-x", judge, sources: () => "SOURCE-EXCERPT" });
  assert.deepEqual([result.judged, result.failed], [2, 0]);
  assert.ok(Math.abs(result.cost - 0.002) < 1e-9);
  for (const { record } of readAttempts(out)) {
    const entry = record.judge!.find((j) => j.model === "judge/model-x")!;
    assert.equal(Object.keys(entry.scores).length, 6);
    assert.ok(Object.values(entry.scores).every((s) => s.score === 5), "scores are clamped to 1..5");
  }
  const again = await judgeAll({ out, judgeModel: "judge/model-x", judge, sources: () => "SOURCE-EXCERPT" });
  assert.equal(again.judged, 0, "already judged by this model: skipped");
  const bad = await judgeAll({ out, judgeModel: "judge/model-y", judge: async () => ({ text: "no json here" }), sources: () => "SOURCE-EXCERPT" });
  assert.equal(bad.failed, 2);
  assert.equal(readAttempts(out)[0]!.record.judge!.find((j) => j.model === "judge/model-y")!.reply, "no json here", "an unreadable reply is kept, to see why");
  assert.throws(() => parseScores('{"accuracy": {"reason": "x"}}', ["accuracy"]), /no score/);
  const html = galleryHtml(out);
  assert.match(html, /judge: judge\/model-x/);
  assert.match(html, /a model's opinion, not a measurement/);
  const req = buildJudgeRequest(readAttempts(out)[0]!.dir, readAttempts(out)[0]!.record, "S");
  assert.ok(req.images.length >= 1);
  rmSync(out, { recursive: true, force: true });
});

test("gallery: one page with images as files beside it, per task a row per attempt with checks, grounding and costs", () => {
  const out = scratch("gallery");
  handMadeAttempt(out, "studio-report", "provider/model-a");
  handMadeAttempt(out, "studio-site", "provider/model-b");
  const written = writeGallery(out);
  const html = readFileSync(written.path, "utf8");
  assert.doesNotMatch(html, /data:image|base64/, "no inlined images");
  assert.doesNotMatch(html, /<script/, "no framework, no script");
  for (const ref of html.matchAll(/(?:src|href)="([^"#]+)"/g)) assert.ok(existsSync(join(out, decodeURIComponent(ref[1]!))) || ref[1]!.startsWith("deliverable") || /deliverable/.test(ref[1]!), `${ref[1]} exists`);
  assert.match(html, /<h2>studio-report<\/h2>[\s\S]*provider\/model-a[\s\S]*<h2>studio-site<\/h2>[\s\S]*provider\/model-b/);
  assert.match(html, /1\/2 figures found in the sources \(50%\)\. Not found: 81%/);
  assert.match(html, /3 model calls, 4 tool calls/);
  assert.match(html, /<span>vision off<\/span>/, "a record without the setting shows vision off");
  rmSync(out, { recursive: true, force: true });
});

test("gallery on recorded reference attempts of both tasks", { skip: browserAndPdf }, async () => {
  const out = scratch("gallery-ref");
  for (const task of [reportTask(), siteTask()]) {
    const variant = VARIANTS.everything!;
    const dir = join(out, attemptDirName({ model: "reference", task: task.id, skills: "on", attempt: 1, variant: variant.name, defaultVariant: task.defaultVariant }));
    const { trace } = await runScripted(task, variant, referenceScripts(task, variant), { artifactsDir: dir });
    const file = join(out, `reference__everything__${task.id}__1.json`);
    writeFileSync(file, JSON.stringify(trace));
    const record = writeAttemptRecord(dir, trace, file);
    assert.equal(record.acceptable, true);
    assert.equal(record.process?.skills.use, "tool");
  }
  const html = readFileSync(writeGallery(out).path, "utf8");
  const refs = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map((m) => decodeURIComponent(m[1]!));
  assert.ok(refs.some((ref) => /thumbs\/page-\d+\.jpg$/.test(ref)) && refs.some((ref) => /screens\/desktop\.jpg$/.test(ref)));
  for (const ref of refs) assert.ok(existsSync(join(out, ref)), `${ref} exists`);
  rmSync(out, { recursive: true, force: true });
});

// ---------- sources, against a local server standing in for the three hosts ----------

/** A one-page PDF with a line of text, written by hand (no PDF library needed). */
function minimalPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>\nstream\n${stream}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, i) => { offsets.push(body.length); body += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  body += `trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

test("sources: fetches every document through rewritten origins, converts it, records the manifest, finds 2026 posts and copies the skills", { skip: popplerOnly }, async () => {
  const site = scratch("hosts");
  const page = (title: string, body: string) => `<html><head><title>${title}</title><style>p{color:red}</style></head><body><h1>${title}</h1><p style="--x:1">${body}</p></body></html>`;
  const files: Record<string, string | Buffer> = {
    "/assets/State-of-AI.pdf": minimalPdf("Fictional: 42% of widgets"),
    "/state-of-ai": page("Study", "The made-up study page: 100T tokens."),
    "/data": `<a href="/data/october-2026">Oct</a> <a href="/data/newsletter">News</a>`,
    "/data/newsletter": `<a href="/data/newsletter/fresh-post">a</a> <a href="https://openrouter.ai/data/newsletter/old-post">b</a>`,
    "/data/october-2026": page("October 2026 recap", "Tokens rose 37% in October 2026."),
    "/data/newsletter/fresh-post": page("Fresh", "In 2026 agents took 76%."),
    "/data/newsletter/old-post": page("Old", "From 2024 only."),
    "/creative-intelligence-report-2026": page("Creative Intelligence", "Adoption 71.1%."),
  };
  for (const slug of ["ai-is-not-replacing-creative-professionals", "ai-impact-on-solo-creative-earnings", "three-phases-of-the-creative-process", "undifferentiated-work-problem", "no-model-owns-aesthetics"]) {
    files[`/research/${slug}`] = page(slug, "A made-up research post, 2026.");
  }
  const routes: Record<string, string> = {};
  for (const [path, content] of Object.entries(files)) {
    const file = join(site, `f${Object.keys(routes).length}`);
    writeFileSync(file, content);
    routes[path] = file;
  }
  const skillsRepo = scratch("skills");
  for (const name of ["pdf", "docx", "frontend-design"]) {
    mkdirSync(join(skillsRepo, "skills", name, "scripts"), { recursive: true });
    writeFileSync(join(skillsRepo, "skills", name, "SKILL.md"), `---\nname: ${name}\ndescription: stub\n---\nbody\n`);
    writeFileSync(join(skillsRepo, "skills", name, "LICENSE.txt"), "Apache License\n");
    writeFileSync(join(skillsRepo, "skills", name, "scripts", "x.py"), "print(1)\n");
  }
  const server = await serveStatic(site, routes);
  const cache = scratch("cache");
  try {
    const manifest = await fetchSources({
      cache, skillsDir: skillsRepo,
      origins: { "https://openrouter.ai": server.origin, "https://contralabs.com": server.origin },
    });
    assert.deepEqual(manifest.problems, []);
    const ids = manifest.sources.map((entry) => entry.id).sort();
    assert.ok(ids.includes("openrouter-newsletter-fresh-post"), "a 2026 post found on the index is kept");
    assert.ok(!ids.some((id) => id.includes("old-post")), "a post without 2026 in it is dropped");
    assert.equal(manifest.sources.length, 10);
    const pdf = manifest.sources.find((entry) => entry.kind === "pdf")!;
    assert.equal(pdf.bytes, (files["/assets/State-of-AI.pdf"] as Buffer).length);
    assert.match(pdf.sha256, /^[0-9a-f]{64}$/);
    assert.match(readFileSync(join(cache, "sources", pdf.text), "utf8"), /Fictional: 42% of widgets/);
    const recap = readFileSync(join(cache, "sources", manifest.sources.find((entry) => entry.id === "openrouter-october-2026")!.text), "utf8");
    assert.match(recap, /^Source: https:\/\/openrouter\.ai\/data\/october-2026\nFetched: /);
    assert.doesNotMatch(recap, /color:red|--x/);
    assert.deepEqual(manifest.skills?.skills.map((skill) => skill.name), ["pdf", "docx", "frontend-design"]);
    assert.ok(existsSync(join(cache, "skills", "pdf", "scripts", "x.py")));
    // The cached sources build the tasks' fixtures.
    const fixture = fixtureFiles(studioReportTask({ sources: openRouterSources(cache) }), "on");
    assert.ok(Buffer.isBuffer(fixture["sources/openrouter-state-of-ai.pdf"]) && "sources/2026/october-2026.md" in fixture && ".claude/skills/docx/SKILL.md" in fixture);
    assert.deepEqual(openRouterLinks(String(files["/data/newsletter"])), ["https://openrouter.ai/data/newsletter/fresh-post", "https://openrouter.ai/data/newsletter/old-post"]);
  } finally {
    await server.close();
    for (const dir of [site, skillsRepo, cache]) rmSync(dir, { recursive: true, force: true });
  }
});

test("an open-ended task states its time limit in the request; other tasks get theirs as written", async () => {
  const { requestFor } = await import("../src/harness.js");
  const asked = requestFor({ prompt: "Build the site.", statesTimeLimit: true }, 30 * 60_000);
  assert.match(asked, /^Build the site\.\n\nYou have 30 minutes from now/);
  assert.match(asked, /finish before the limit/);
  assert.equal(requestFor({ prompt: "Fix the bug." }, 15 * 60_000), "Fix the bug.");
});
