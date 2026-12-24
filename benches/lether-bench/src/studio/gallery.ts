/**
 * One static page over a directory of studio attempts: per task, a row per
 * attempt with the deliverable's pages or screenshots, the hard checks,
 * grounding, cost in calls, tokens and time, skills on or off, and judge
 * scores when there are any (marked as a model's opinion). Images stay
 * files beside the page, so the directory can be published as it is.
 */
import { existsSync, statSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { type AttemptRecord, readAttempts } from "./attempt.js";
import { pct } from "./evaluation.js";

const esc = (text: unknown): string => String(text ?? "").replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
const href = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

const STYLE = `
body { font: 15px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1b1e24; background: #fafaf8; margin: 0; padding: 24px; }
h1 { font-size: 24px; margin: 0 0 4px; } h2 { font-size: 20px; margin: 40px 0 8px; border-bottom: 2px solid #1b1e24; padding-bottom: 4px; }
.note { color: #4a4f5a; max-width: 70em; }
.attempt { background: #fff; border: 1px solid #d9dbe0; border-radius: 6px; padding: 16px; margin: 16px 0; }
.head { display: flex; flex-wrap: wrap; gap: 8px 20px; align-items: baseline; }
.head .model { font-weight: 700; font-size: 17px; }
.ok { color: #116b2f; font-weight: 700; } .bad { color: #a4161a; font-weight: 700; } .na { color: #6b7080; }
.cols { display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 20px; margin-top: 12px; }
@media (max-width: 900px) { .cols { grid-template-columns: 1fr; } }
.thumbs { display: flex; flex-wrap: wrap; gap: 6px; }
.thumbs img { width: 96px; height: auto; border: 1px solid #c9ccd3; background: #fff; }
.shots { display: flex; gap: 12px; align-items: flex-start; }
.shot { overflow-y: auto; max-height: 520px; border: 1px solid #c9ccd3; background: #fff; }
.shot.desktop { flex: 3; } .shot.mobile { flex: 1; max-width: 200px; }
.shot img { width: 100%; height: auto; display: block; }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
td, th { text-align: left; vertical-align: top; padding: 3px 6px; border-bottom: 1px solid #eceef1; }
th { font-weight: 600; white-space: nowrap; }
.small { font-size: 13px; color: #4a4f5a; }
.judge { background: #f4f1fb; border: 1px solid #d8d0ee; padding: 8px; margin-top: 8px; font-size: 13px; }
`;

function verdict(record: AttemptRecord): string {
  // The deliverable is checked even when the run ended in an error (a timeout, say): say both.
  const ended = record.checkFailures.find((line) => /^the run failed/.test(line)) ?? (record.error ? `the run failed: ${record.error}` : undefined);
  if (record.acceptable === true && ended) return `<span class="ok">acceptable</span> <span class="bad">but ${esc(ended)}</span>`;
  if (record.acceptable === true) return `<span class="ok">acceptable</span>`;
  if (record.acceptable === false) return `<span class="bad">not acceptable</span>`;
  return `<span class="na">not checked</span>`;
}

function checksTable(record: AttemptRecord): string {
  const checks = record.check?.checks ?? [];
  if (!checks.length) return `<p class="small">${esc(record.checkFailures.join("; ") || record.error || "no check results")}</p>`;
  const rows = checks.map((check) => {
    const mark = check.passed === true ? `<span class="ok">pass</span>` : check.passed === false ? `<span class="bad">${check.hard ? "FAIL" : "no"}</span>` : `<span class="na">n/a</span>`;
    return `<tr><th>${esc(check.id)}${check.hard ? "" : " <span class=\"na\">(soft)</span>"}</th><td>${mark}</td><td>${esc(check.evidence)}</td></tr>`;
  });
  return `<table>${rows.join("")}</table>`;
}

function groundingBlock(record: AttemptRecord): string {
  const grounding = record.check?.grounding ?? {};
  const parts = Object.entries(grounding).map(([part, g]) =>
    `<p class="small"><b>Grounding (${esc(part)}):</b> ${g.matched}/${g.total} figures found in the sources (${pct(g.share)}).${g.unmatched.length ? ` Not found: ${esc(g.unmatched.join(", "))}` : ""}</p>`);
  return parts.join("");
}

function processBlock(record: AttemptRecord): string {
  const p = record.process;
  const lines = [
    `<b>Cost:</b> ${record.modelCalls} model calls, ${record.toolCalls} tool calls, ${record.tokens.input.toLocaleString("en")} input / ${record.tokens.output.toLocaleString("en")} output tokens (${record.tokens.cacheRead.toLocaleString("en")} cached), ${(record.wallMs / 1000).toFixed(0)} s.`,
    `<b>Threads:</b> ${record.threads.children} children. <b>Ledger:</b> ${record.ledger.calls ? `${record.ledger.calls} calls` : "not used"}. <b>Verify:</b> ${record.verify.calls ? `${record.verify.calls} calls` : "not used"}.`,
  ];
  if (p) {
    lines.push(`<b>Skills:</b> ${esc(p.skills.use)}${p.skills.viaTool.length ? ` (tool: ${esc(p.skills.viaTool.join(", "))})` : ""}${p.skills.scriptsRun.length ? `; scripts run: ${esc(p.skills.scriptsRun.join(", "))}` : ""}. <b>Tooling:</b> ${esc(p.tooling.join(", ") || "none seen")}; ${esc(Object.entries(p.interpreters).map(([k, v]) => `${k} ${v}`).join(", ") || "no interpreter")}.`);
    lines.push(`<b>Looked at its output:</b> ${p.looked.any ? "yes" : "no"} (rendered ${p.looked.rendered}, image reads ${p.looked.imageReads}${p.looked.imageReadsRefused ? `, ${p.looked.imageReadsRefused} not shown` : ""}, images of its output seen ${p.looked.imagesSeen ?? 0}, text read back ${p.looked.textReadBack}). <b>Builds:</b> ${p.builds}.${p.cutOff ? ` <span class="bad">${p.cutOff} model call(s) cut off at the output limit.</span>` : ""}`);
    if (p.refused.length) lines.push(`<b>Refused:</b> ${esc(p.refused.slice(0, 4).join(" | "))}`);
  }
  return lines.map((line) => `<p class="small">${line}</p>`).join("");
}

function judgeBlock(record: AttemptRecord): string {
  return (record.judge ?? []).map((judge) => {
    if (judge.error) return `<div class="judge"><b>judge: ${esc(judge.model)}</b> (a model's opinion): failed: ${esc(judge.error)}</div>`;
    const rows = Object.entries(judge.scores).map(([criterion, s]) => `<tr><th>${esc(criterion)}</th><td>${s.score}/5</td><td>${esc(s.reason)}</td></tr>`).join("");
    return `<div class="judge"><b>judge: ${esc(judge.model)}</b>, a model's opinion, not a measurement${judge.cost !== undefined ? ` (cost $${judge.cost.toFixed(4)})` : ""}<table>${rows}</table></div>`;
  }).join("");
}

function visuals(out: string, dir: string, record: AttemptRecord): string {
  const rel = (path: string) => href(relative(out, join(dir, path)));
  const images = record.check?.images ?? {};
  if (record.task === "studio-report") {
    const thumbs = images.thumbs ?? [];
    const pages = images.pages ?? [];
    const pdf = record.deliverable.find((file) => file.endsWith(".pdf"));
    const links = thumbs.map((thumb, i) => `<a href="${rel(pages[i] ?? thumb)}"><img loading="lazy" src="${rel(thumb)}" alt="page ${i + 1}"></a>`).join("");
    return `${pdf ? `<p><a href="${rel(pdf)}">Open the PDF</a></p>` : "<p class=\"bad\">No PDF.</p>"}<div class="thumbs">${links || "<span class=\"na\">no page images</span>"}</div>`;
  }
  const index = record.deliverable.find((file) => file.endsWith("site/index.html"));
  const desktop = images.desktop ?? images.desktopFull;
  const mobile = images.mobile ?? images.mobileFull;
  return `${index ? `<p><a href="${rel(index)}">Open the site</a> <span class="small">(opened from disk; the check served it from a local server)</span></p>` : "<p class=\"bad\">No site.</p>"}
<div class="shots">${desktop ? `<a class="shot desktop" href="${rel(images.desktopFull ?? desktop)}"><img loading="lazy" src="${rel(desktop)}" alt="desktop screenshot, 1440 px"></a>` : ""}${mobile ? `<a class="shot mobile" href="${rel(images.mobileFull ?? mobile)}"><img loading="lazy" src="${rel(mobile)}" alt="phone screenshot, 390 px"></a>` : ""}</div>`;
}

export function galleryHtml(out: string, title = "lether-bench studio attempts"): string {
  const attempts = readAttempts(out);
  const tasks = [...new Set(attempts.map((a) => a.record.task))].sort();
  const sections = tasks.map((task) => {
    const rows = attempts.filter((a) => a.record.task === task)
      .sort((a, b) => a.record.model.localeCompare(b.record.model) || a.record.skills.localeCompare(b.record.skills) || a.record.attempt - b.record.attempt)
      .map(({ dir, record }) => `
<div class="attempt" id="${esc(basename(dir))}">
  <div class="head"><span class="model">${esc(record.model)}</span><span>${verdict(record)}</span><span>skills ${esc(record.skills)}</span><span>vision ${record.vision ? "on" : "off"}</span><span>variant ${esc(record.variant)}</span><span>attempt ${record.attempt}</span>${record.scripted ? `<span class="na">scripted (not a model measurement)</span>` : ""}${record.maxOutputTokens ? `<span class="small">output limit ${record.maxOutputTokens}</span>` : ""}</div>
  <div class="cols"><div>${visuals(out, dir, record)}</div><div>${checksTable(record)}${groundingBlock(record)}${processBlock(record)}${judgeBlock(record)}</div></div>
</div>`).join("");
    return `<h2>${esc(task)}</h2>${rows}`;
  }).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head>
<body>
<h1>${esc(title)}</h1>
<p class="note">${attempts.length} attempts. "Acceptable" means every hard check passed; soft checks are scored beside it. Grounding is the share of figures (percentages, scaled counts, multiples, dollar amounts) found in the sources after normalisation. Judge scores, where present, are a model's opinion. Thumbnails and screenshots link to larger images.</p>
${sections || "<p>No attempts found.</p>"}
</body></html>
`;
}

export function writeGallery(out: string, file = "index.html", title?: string): { path: string; bytes: number } {
  const path = join(out, file);
  writeFileSync(path, galleryHtml(out, title));
  return { path, bytes: existsSync(path) ? statSync(path).size : 0 };
}
