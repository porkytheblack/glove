/**
 *   analyse <dir or trace.json>... [--out summary.json] [--markdown summary.md]
 *
 * Prints the Markdown table and narratives; writes the JSON summary with --out.
 */
import { parseArgs } from "node:util";
import { analyse, readTraces, toMarkdown, writeSummary } from "./analyse.js";

const argv = process.argv.slice(2).filter((arg, index) => !(arg === "--" && index === 0));
const { values, positionals } = parseArgs({ args: argv, allowPositionals: true, options: { out: { type: "string" }, markdown: { type: "string" } } });
if (!positionals.length) {
  process.stderr.write("Usage: analyse <dir or trace.json>... [--out summary.json] [--markdown summary.md]\n");
  process.exit(2);
}
const traces = readTraces(positionals);
if (!traces.length) {
  process.stderr.write(`No traces found in ${positionals.join(", ")}. Record some with the trace command first.\n`);
  process.exit(1);
}
const summary = analyse(traces);
writeSummary(summary, values.out, values.markdown);
process.stdout.write(toMarkdown(summary));
if (values.out) process.stderr.write(`Wrote ${values.out}\n`);
