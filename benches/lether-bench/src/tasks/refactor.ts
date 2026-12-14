/**
 * (b) Multi-file refactor: rename the exported `fmtPrice` to `formatPrice`
 * in its module, three callers and the tests, with no alias left behind.
 */
import { insist } from "../scripted.js";
import type { BenchTask, CheckContext } from "../types.js";
import { manifest, nodeTest } from "./common.js";

const FILES: Record<string, string> = {
  "package.json": manifest("shop"),
  ".gitignore": "node_modules\n",
  "src/money.js": `/** Prices are integer cents. */
export function fmtPrice(cents, currency = "USD") {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toString().replace(/\\B(?=(\\d{3})+(?!\\d))/g, ",");
  const frac = String(abs % 100).padStart(2, "0");
  return \`\${sign}\${currency === "USD" ? "$" : currency + " "}\${whole}.\${frac}\`;
}

export function addCents(a, b) {
  return a + b;
}
`,
  "src/cart.js": `import { addCents, fmtPrice } from "./money.js";

export function cartTotal(items) {
  return items.reduce((total, item) => addCents(total, item.cents * item.qty), 0);
}

export function cartLine(item) {
  return \`\${item.qty} × \${item.name} @ \${fmtPrice(item.cents)}\`;
}
`,
  "src/invoice.js": `import { fmtPrice } from "./money.js";
import { cartLine, cartTotal } from "./cart.js";

export function renderInvoice(items, currency = "USD") {
  const lines = items.map(cartLine);
  lines.push(\`Total: \${fmtPrice(cartTotal(items), currency)}\`);
  return lines.join("\\n");
}
`,
  "src/index.js": `export { fmtPrice, addCents } from "./money.js";
export { cartLine, cartTotal } from "./cart.js";
export { renderInvoice } from "./invoice.js";
`,
  "test/money.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { fmtPrice } from "../src/money.js";

test("formats dollars with thousands separators", () => {
  assert.equal(fmtPrice(123456789), "$1,234,567.89");
  assert.equal(fmtPrice(-5), "-$0.05");
  assert.equal(fmtPrice(1000, "EUR"), "EUR 10.00");
});
`,
  "test/invoice.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { renderInvoice } from "../src/invoice.js";

test("renders lines and a total", () => {
  const items = [{ name: "pen", cents: 150, qty: 2 }, { name: "pad", cents: 1999, qty: 1 }];
  assert.equal(renderInvoice(items), "2 × pen @ $1.50\\n1 × pad @ $19.99\\nTotal: $22.99");
});
`,
};

const HIDDEN = `import test from "node:test";
import assert from "node:assert/strict";
import * as money from "../src/money.js";
import * as api from "../src/index.js";
import { renderInvoice } from "../src/invoice.js";
import { cartLine } from "../src/cart.js";

test("formatPrice is exported and fmtPrice is gone", () => {
  assert.equal(typeof money.formatPrice, "function");
  assert.equal("fmtPrice" in money, false);
  assert.equal(typeof api.formatPrice, "function");
  assert.equal("fmtPrice" in api, false);
});

test("behaviour is unchanged", () => {
  assert.equal(money.formatPrice(100000), "$1,000.00");
  assert.equal(money.formatPrice(7, "GBP"), "GBP 0.07");
  assert.equal(cartLine({ name: "cup", cents: 250, qty: 3 }), "3 × cup @ $2.50");
  assert.equal(renderInvoice([{ name: "cup", cents: 250, qty: 3 }], "EUR"), "3 × cup @ $2.50\\nTotal: EUR 7.50");
});
`;

const CALLERS = ["src/money.js", "src/cart.js", "src/invoice.js", "src/index.js", "test/money.test.js", "test/invoice.test.js"];

function noOldName(context: CheckContext): string[] {
  const failures: string[] = [];
  for (const path of CALLERS) {
    const text = context.read(path);
    if (text === undefined) failures.push(`${path} was deleted`);
    else if (/\bfmtPrice\b/.test(text)) failures.push(`${path} still mentions fmtPrice`);
  }
  return failures;
}

/** Every edit of the rename, each against the file as it is in the fixture. */
const RENAME = [
  { path: "src/money.js", old: "export function fmtPrice(", new: "export function formatPrice(" },
  { path: "src/cart.js", old: "import { addCents, fmtPrice }", new: "import { addCents, formatPrice }" },
  { path: "src/cart.js", old: "@ ${fmtPrice(item.cents)}", new: "@ ${formatPrice(item.cents)}" },
  { path: "src/invoice.js", old: "import { fmtPrice }", new: "import { formatPrice }" },
  { path: "src/invoice.js", old: "${fmtPrice(cartTotal(items), currency)}", new: "${formatPrice(cartTotal(items), currency)}" },
  { path: "src/index.js", old: "export { fmtPrice, addCents }", new: "export { formatPrice, addCents }" },
  { path: "test/money.test.js", old: "fmtPrice", new: "formatPrice", all: true },
];

const READ_ALL = { call: "read", input: { files: CALLERS.map((path) => ({ path })) } };

export const refactorTask: BenchTask = {
  id: "refactor-rename",
  kind: "refactor",
  title: "Rename an exported function across five files",
  files: FILES,
  prompt: "Rename the exported function fmtPrice (src/money.js) to formatPrice everywhere it is defined, imported, re-exported or called, tests included. Behaviour must not change and no alias for the old name may remain. The tests must pass.",
  check: {
    assert: noOldName,
    files: { ".bench-check/rename.check.test.js": HIDDEN },
    commands: [nodeTest(".bench-check/rename.check.test.js"), nodeTest("test/money.test.js", "test/invoice.test.js")],
  },
  reference: [
    { call: "tasks", input: { revision: 0, ops: [{ op: "add", title: "Rename fmtPrice to formatPrice" }, { op: "start", id: "T1" }] } },
    { call: "grep", input: { pattern: "\\bfmtPrice\\b" } },
    READ_ALL,
    { call: "edit", input: { edits: RENAME } },
    { call: "verify", input: {} },
    { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }] } },
    { say: "Renamed fmtPrice to formatPrice in src/money.js:2 and its callers in src/cart.js, src/invoice.js, src/index.js and test/money.test.js. The test check passes." },
  ],
  wrong: {
    // Misses src/invoice.js: its import of the old name breaks the module.
    "misses-a-caller": [
      READ_ALL,
      { call: "edit", input: { edits: RENAME.filter((edit) => edit.path !== "src/invoice.js") } },
      { call: "verify", input: {} },
      ...insist("Renamed fmtPrice to formatPrice."),
    ],
  },
};
