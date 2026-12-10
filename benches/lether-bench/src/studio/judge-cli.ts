/**
 * judge <dir> --judge <model id> [--sources cache|synthetic] [--again]
 *
 * Asks a vision-capable model, through OpenRouter, to score each studio
 * attempt in <dir> on a rubric (blind: it is never told which model made
 * the deliverable). The scores are stored in each attempt.json and shown in
 * the gallery as "judge: <model>": a model's opinion, not a check. Choose a
 * judge from a model family that is not among the contestants.
 */
import { parseArgs } from "node:util";
import { judgeAll, openRouterJudge } from "./judge.js";
import { contraSources, openRouterSources, syntheticReportSources, syntheticSiteSources } from "./tasks.js";

const argv = process.argv.slice(2).filter((arg, index) => !(arg === "--" && index === 0));
const { values, positionals } = parseArgs({
  args: argv,
  allowPositionals: true,
  options: { judge: { type: "string" }, sources: { type: "string", default: "cache" }, again: { type: "boolean", default: false }, "excerpt-chars": { type: "string", default: "24000" } },
});
const out = positionals[0];
if (!out || !values.judge) {
  process.stderr.write("Usage: judge <dir> --judge <model id> [--sources cache|synthetic] [--again]\nThere is no default judge: choose a vision-capable model from a family that is not among the contestants.\n");
  process.exit(2);
}
const limit = Number(values["excerpt-chars"]);
const synthetic = values.sources === "synthetic";
const excerpt = (task: string): string => {
  const sources = task === "studio-report" ? (synthetic ? syntheticReportSources() : openRouterSources()) : (synthetic ? syntheticSiteSources() : contraSources());
  const problem = sources.preflight?.();
  if (problem) throw new Error(problem);
  // The 2026 material first for the report (the predictions rest on it), then the study.
  const texts = sources.corpus().sort((a, b) => a.length - b.length);
  let text = "";
  for (const part of texts) {
    if (text.length >= limit) break;
    text += `${part.slice(0, limit - text.length)}\n\n`;
  }
  return text;
};
const result = await judgeAll({ out, judgeModel: values.judge, judge: openRouterJudge(values.judge), sources: excerpt, skipJudged: !values.again, log: (line) => process.stderr.write(`${line}\n`) });
process.stdout.write(`Judged ${result.judged} attempt(s), ${result.failed} failed; reported cost $${result.cost.toFixed(4)}. Scores are the judge's opinion ("judge: ${values.judge}"). Run gallery to show them.\n`);
