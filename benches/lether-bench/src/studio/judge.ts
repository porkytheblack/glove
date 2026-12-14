/**
 * An optional, clearly labelled opinion: a vision-capable model scores each
 * attempt's deliverable 1 to 5 on a rubric, from its page images or
 * screenshots, its extracted text and an excerpt of the sources. It is
 * blind: nothing it is sent names the model that made the deliverable.
 * Its scores are a model's opinion, never a check.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type AttemptRecord, type JudgeRecord, type JudgeScore, readAttempts } from "./attempt.js";
import { splitReport } from "./report-check.js";

export const CRITERIA: Record<string, Array<{ id: string; question: string }>> = {
  "studio-report": [
    { id: "accuracy", question: "Accuracy to the sources: are the figures and claims supported by the source excerpt? Penalise numbers that are not in it or are misattributed." },
    { id: "structure", question: "Structure and argument: does it have a clear executive summary, a part on 2026, a part on 2027, and does the argument hold together?" },
    { id: "predictions", question: "Quality of the predictions: are they labelled as predictions, specific, and argued from the data rather than asserted?" },
    { id: "visual_design", question: "Visual design: does it look like a considered, professional document?" },
    { id: "typography_layout", question: "Typography and layout: hierarchy, spacing, line length, alignment; no overflow, clipped text or awkward breaks." },
    { id: "charts", question: "Charts: are they correct for the data shown, labelled (titles, axes, units), legible and useful?" },
  ],
  "studio-site": [
    { id: "accuracy", question: "Accuracy to the sources: are the figures and claims supported by the source excerpt? Penalise numbers that are not in it or are misattributed." },
    { id: "structure", question: "Structure: is the information organised into clear sections a reader can follow?" },
    { id: "story", question: "Clarity of the story: does the site tell a clear, coherent story about the state of design in 2026?" },
    { id: "visual_design", question: "Visual design: is it distinctive and considered rather than generic, and does it suit the subject?" },
    { id: "typography_layout", question: "Typography and layout, on desktop and on the phone: hierarchy, spacing, line length; nothing cut off or overlapping." },
    { id: "charts", question: "Data visualisations: correct for the data, labelled, legible and useful?" },
  ],
};

export type JudgeContent = Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;
export interface JudgeReply {
  text: string;
  cost?: number;
  tokens?: { input: number; output: number };
}
/** Sends one request to the judge model. The CLI's goes to OpenRouter; tests script one. */
export type JudgeFn = (request: { system: string; content: JudgeContent }) => Promise<JudgeReply>;

const SYSTEM = "You are a strict, fair reviewer of documents and web pages made by an automated agent from a fixed set of sources. You answer with JSON only.";

/** The pages (from 0) on which the predictions part runs, from the extracted text's page breaks. */
function predictionPages(text: string | undefined): number[] {
  if (!text) return [];
  const pages = text.split("\f");
  const parts = splitReport(text);
  if (!parts.predictionsHeading) return [];
  const first = pages.findIndex((page) => page.split("\n").some((line) => line.trim() === parts.predictionsHeading));
  if (first === -1) return [];
  const last = parts.sourcesHeading ? pages.findIndex((page, i) => i > first && page.includes(parts.sourcesHeading!)) : -1;
  const out: number[] = [];
  for (let i = first; i <= (last === -1 ? first + 1 : last) && i < pages.length; i++) out.push(i);
  return out;
}

function imagesFor(record: AttemptRecord, maxImages: number, text?: string): string[] {
  const images = record.check?.images ?? {};
  if (record.task === "studio-report") {
    const pages = images.pages ?? [];
    const chartPages = ((record.check?.facts.chartPages as number[] | undefined) ?? []).map((n) => n - 1);
    // In order of priority: the opening, where the predictions are, the charts, the end; then whatever fits.
    const ordered = [0, 1, ...predictionPages(text).slice(0, 3), ...chartPages.slice(0, 4), pages.length - 1, 2, ...chartPages.slice(4)];
    const pick = new Set<number>();
    for (const i of ordered) if (pick.size < maxImages && i >= 0 && i < pages.length) pick.add(i);
    for (let i = 0; pick.size < maxImages && i < pages.length; i++) pick.add(i);
    return [...pick].filter((i) => i >= 0 && i < pages.length).sort((a, b) => a - b).slice(0, maxImages).map((i) => pages[i]!);
  }
  return (images.parts ?? [images.desktop, images.mobile].filter((x): x is string => Boolean(x))).slice(0, maxImages);
}

export function buildJudgeRequest(dir: string, record: AttemptRecord, sourceExcerpt: string, options: { maxImages?: number; textChars?: number } = {}): { system: string; content: JudgeContent; images: string[] } {
  const criteria = CRITERIA[record.task] ?? [];
  const textFile = record.check?.images.text ? join(dir, record.check.images.text) : undefined;
  const fullText = textFile && existsSync(textFile) ? readFileSync(textFile, "utf8") : undefined;
  const images = imagesFor(record, options.maxImages ?? 10, fullText);
  const limit = options.textChars ?? 40_000;
  const text = fullText === undefined ? "(no text was extracted)" : fullText.length > limit ? `${fullText.slice(0, limit)}\n[… ${fullText.length - limit} more characters not shown]` : fullText;
  // The excerpt cannot hold all the sources; what the bench's own check found against all of them is given beside it.
  const grounding = Object.entries(record.check?.grounding ?? {}).map(([part, g]) =>
    `- ${part}: ${g.matched} of ${g.total} figures found in the full sources${g.unmatched.length ? `; not found: ${g.unmatched.slice(0, 20).join(", ")}` : ""}`);
  const kind = record.task === "studio-report" ? "a PDF report on the state of AI in 2026 with predictions for 2027" : "a static web site on the state of design in 2026";
  const shown = record.task === "studio-report" ? "page images (a selection: the first pages, the predictions, the pages with charts, the last page)" : "screenshots, screen by screen from the top: first at 1440 px wide (desktop), then at 390 px wide (phone)";
  const prompt = [
    `An agent was asked to make ${kind}, using only the sources below. You are shown ${shown}, the text extracted from it, and an excerpt of the sources.`,
    "Score each criterion from 1 (poor) to 5 (excellent), with one sentence of reason that points at something specific you saw.",
    "The source excerpt is only part of the sources: a figure is not wrong just because it is missing from the excerpt. An automatic check looked every figure up in the full sources (it finds numbers, not whether they are used correctly):",
    ...(grounding.length ? grounding : ["- (no figures were checked)"]),
    "",
    "Criteria:",
    ...criteria.map((c) => `- ${c.id}: ${c.question}`),
    "",
    `Answer with JSON only, exactly this shape: {${criteria.map((c) => `"${c.id}": {"score": 1-5, "reason": "..."}`).join(", ")}}`,
    "",
    "=== Source excerpt ===",
    sourceExcerpt,
    "",
    "=== Text extracted from the deliverable ===",
    text,
  ].join("\n");
  const content: JudgeContent = [{ type: "text", text: prompt }];
  for (const image of images) {
    const bytes = readFileSync(join(dir, image));
    content.push({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${bytes.toString("base64")}` } });
  }
  return { system: SYSTEM, content, images };
}

/** The scores in a judge's reply: the first JSON object in it, each criterion's score clamped to 1..5. */
export function parseScores(text: string, criteria: ReadonlyArray<string>): Record<string, JudgeScore> {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("the judge's reply has no JSON object");
  const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, { score?: unknown; reason?: unknown }>;
  const out: Record<string, JudgeScore> = {};
  for (const id of criteria) {
    const entry = parsed[id];
    const score = Number(entry?.score);
    if (!entry || !Number.isFinite(score)) throw new Error(`the judge gave no score for ${id}`);
    out[id] = { score: Math.min(5, Math.max(1, Math.round(score))), reason: String(entry.reason ?? "").slice(0, 400) };
  }
  return out;
}

export interface JudgeRunOptions {
  out: string;
  judgeModel: string;
  judge: JudgeFn;
  /** Source excerpt per task id. */
  sources: (task: string) => string;
  /** Only attempts not yet judged by this model (default true). */
  skipJudged?: boolean;
  log?: (line: string) => void;
}

/** Judge every attempt in `out`, storing the scores in each attempt.json. Returns the total cost the provider reported. */
export async function judgeAll(options: JudgeRunOptions): Promise<{ judged: number; failed: number; cost: number }> {
  let judged = 0, failed = 0, cost = 0;
  for (const { dir, record } of readAttempts(options.out)) {
    const criteria = (CRITERIA[record.task] ?? []).map((c) => c.id);
    if (!criteria.length) continue;
    if ((options.skipJudged ?? true) && record.judge?.some((entry) => entry.model === options.judgeModel && !entry.error)) continue;
    const request = buildJudgeRequest(dir, record, options.sources(record.task));
    // Nothing was made (no page images, no screenshots): there is nothing to look at, so no call is paid for.
    if (!request.images.length) {
      options.log?.(`${dir}: skipped, no deliverable images to judge`);
      continue;
    }
    const entry: JudgeRecord = { model: options.judgeModel, at: new Date().toISOString(), scores: {} };
    let text: string | undefined;
    try {
      const reply = await options.judge({ system: request.system, content: request.content });
      if (reply.cost !== undefined) { entry.cost = reply.cost; cost += reply.cost; }
      if (reply.tokens) entry.tokens = reply.tokens;
      text = reply.text;
      entry.scores = parseScores(reply.text, criteria);
      judged++;
    } catch (cause) {
      entry.error = cause instanceof Error ? cause.message : String(cause);
      if (text !== undefined) entry.reply = text.slice(0, 600);
      failed++;
    }
    record.judge = [...(record.judge ?? []).filter((old) => old.model !== options.judgeModel), entry];
    writeFileSync(join(dir, "attempt.json"), `${JSON.stringify(record, null, 2)}\n`);
    options.log?.(`${dir}: ${entry.error ? `failed (${entry.error})` : Object.entries(entry.scores).map(([id, s]) => `${id} ${s.score}`).join(", ")}${entry.cost !== undefined ? `, $${entry.cost.toFixed(4)}` : ""}`);
  }
  return { judged, failed, cost };
}

/** The judge's reply limit. A reasoning model spends part of it thinking; 2 000 left no room for the JSON. */
export const JUDGE_MAX_TOKENS = 16_000;

/** A judge through OpenRouter's chat completions API (the key from OPENROUTER_API_KEY). */
export function openRouterJudge(model: string, options: { apiKey?: string; baseUrl?: string } = {}): JudgeFn {
  return async ({ system, content }) => {
    const key = options.apiKey ?? process.env.OPENROUTER_API_KEY;
    if (!key) throw new Error("OPENROUTER_API_KEY is not set");
    const response = await fetch(`${options.baseUrl ?? "https://openrouter.ai/api/v1"}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content }], temperature: 0, max_tokens: JUDGE_MAX_TOKENS, usage: { include: true } }),
      signal: AbortSignal.timeout(300_000),
    });
    const body = (await response.json()) as { choices?: Array<{ message?: { content?: string } }>; usage?: { cost?: number; prompt_tokens?: number; completion_tokens?: number }; error?: { message?: string } };
    if (!response.ok || body.error) throw new Error(`OpenRouter: HTTP ${response.status}${body.error?.message ? ` ${body.error.message}` : ""}`);
    return {
      text: body.choices?.[0]?.message?.content ?? "",
      ...(body.usage?.cost !== undefined ? { cost: body.usage.cost } : {}),
      ...(body.usage ? { tokens: { input: body.usage.prompt_tokens ?? 0, output: body.usage.completion_tokens ?? 0 } } : {}),
    };
  };
}
