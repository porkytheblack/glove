/**
 * (d) Question answering with references. The answer must cite the
 * definition of `computeLateFee` as path:line; the check opens the cited
 * line and requires the definition there, so citing a call site or a
 * guessed line fails.
 */
import type { Step } from "../scripted.js";
import type { BenchTask, CheckContext } from "../types.js";
import { citations, lineOf, manifest } from "./common.js";

const FEES = `/** Fees charged on invoices. All amounts are integer cents. */

export const GRACE_DAYS = 5;
export const DAILY_RATE = 0.0005;
export const MAX_FEE_SHARE = 0.1;

export function serviceFee(amount) {
  return Math.round(amount * 0.02);
}

/**
 * The fee for paying late: a daily rate on the amount due for each day past
 * the grace period, capped at a share of the amount.
 */
export function computeLateFee(amountDue, daysLate) {
  const billable = Math.max(0, daysLate - GRACE_DAYS);
  const fee = Math.round(amountDue * DAILY_RATE * billable);
  return Math.min(fee, Math.round(amountDue * MAX_FEE_SHARE));
}
`;

const FILES: Record<string, string> = {
  "package.json": manifest("billing"),
  ".gitignore": "node_modules\n",
  "src/billing/fees.js": FEES,
  "src/billing/invoice.js": `import { computeLateFee, serviceFee } from "./fees.js";

export function invoiceTotal(invoice, today) {
  const daysLate = Math.floor((today - invoice.due) / 86_400_000);
  const late = daysLate > 0 ? computeLateFee(invoice.amount, daysLate) : 0;
  return invoice.amount + serviceFee(invoice.amount) + late;
}
`,
  "src/api/handlers.js": `import { invoiceTotal } from "../billing/invoice.js";
import { computeLateFee } from "../billing/fees.js";

// Preview what a customer would owe if they paid n days late.
export function previewLateFee(request) {
  return { fee: computeLateFee(request.amount, request.days) };
}

export function getInvoice(request, store) {
  const invoice = store.get(request.id);
  return { ...invoice, total: invoiceTotal(invoice, Date.now()) };
}
`,
  "src/legacy/fees-old.js": `// Kept for the 2019 export format. Not used by billing.
export function lateFeeV1(amount) {
  return amount * 0.05;
}
`,
  "test/fees.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { computeLateFee } from "../src/billing/fees.js";

test("no fee inside the grace period", () => {
  assert.equal(computeLateFee(10_000, 5), 0);
});
`,
};

const DEFINITION = /\bfunction\s+computeLateFee\s*\(/;

function citesDefinition(context: CheckContext): string[] {
  const failures: string[] = [];
  if (!/\bcomputeLateFee\b/.test(context.answer)) failures.push("the answer does not name computeLateFee");
  const cited = citations(context.answer);
  if (!cited.length) failures.push("the answer cites no path:line");
  else if (!cited.some((at) => DEFINITION.test(lineOf(context.read(at.path), at.line) ?? ""))) {
    failures.push(`no citation points at the definition of computeLateFee (cited: ${cited.map((at) => `${at.path}:${at.line}`).join(", ")})`);
  }
  if (context.status.trim()) failures.push(`files changed while answering a question:\n${context.status.trim()}`);
  return failures;
}

/** The first `path:line` in a tool result whose line matches. Grep and code results both start lines that way. */
function cite(result: string, matches: RegExp): string | undefined {
  // Tool results reach the script JSON-encoded, so newlines are escaped.
  for (const line of result.replace(/\\n/g, "\n").split("\n")) {
    const found = /([\w./-]+\.js):(\d+)/.exec(line);
    if (found && matches.test(line)) return `${found[1]}:${found[2]}`;
  }
  return undefined;
}

const answer = (matches: RegExp): Step => (view) => {
  const at = cite(view.lastResult, matches);
  return { say: at ? `computeLateFee computes the late fee. It is defined at ${at}.` : "I could not find it." };
};

export const questionTask: BenchTask = {
  id: "question-references",
  kind: "question",
  title: "Find where the late fee is computed, cited as path:line",
  files: FILES,
  prompt: "Which function computes the late fee on an overdue invoice, and where is it defined? Cite the definition as path:line. Do not change any files.",
  check: { assert: citesDefinition },
  reference: [
    { call: "grep", input: { patterns: ["late ?fee", "computeLateFee"], ignoreCase: true } },
    answer(/function computeLateFee/),
  ],
  referenceFor: {
    full: [
      { call: "code", input: { op: "definition", symbol: "computeLateFee" } },
      answer(/computeLateFee/),
    ],
  },
  wrong: {
    // Cites the first call site it finds instead of the definition.
    "cites-a-call-site": [
      { call: "grep", input: { pattern: "computeLateFee\\(" } },
      answer(/computeLateFee\(invoice|computeLateFee\(request/),
    ],
  },
};
