/**
 * (c) A feature across two packages of a tiny workspace: add
 * `formatDuration` to `units` and use it in `report`, which imports `units`
 * by relative path (no install step).
 */
import { insist } from "../scripted.js";
import type { BenchTask } from "../types.js";
import { manifest, nodeTest } from "./common.js";

const UNITS = `/** Byte sizes, for humans. */
export function formatBytes(bytes) {
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return \`\${unit === 0 ? value : value.toFixed(1)} \${units[unit]}\`;
}
`;

const REPORT = `import { formatBytes } from "../../units/src/index.js";

/** One line per entry: its name, its size and how long it took in milliseconds. */
export function renderReport(entries) {
  return entries.map((entry) => \`\${entry.name}: \${formatBytes(entry.bytes)} in \${entry.ms}ms\`).join("\\n");
}
`;

const REPORT_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { renderReport } from "../src/report.js";

test("one line per entry", () => {
  assert.equal(renderReport([{ name: "bundle", bytes: 2048, ms: 1500 }]), "bundle: 2.0 KB in 1500ms");
});
`;

const FILES: Record<string, string> = {
  "package.json": manifest("tools-workspace", { workspaces: ["packages/*"] }),
  ".gitignore": "node_modules\n",
  "packages/units/package.json": manifest("units", { exports: "./src/index.js" }),
  "packages/units/src/index.js": UNITS,
  "packages/units/test/units.test.js": `import test from "node:test";
import assert from "node:assert/strict";
import { formatBytes } from "../src/index.js";

test("formats bytes", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
});
`,
  "packages/report/package.json": manifest("report"),
  "packages/report/src/report.js": REPORT,
  "packages/report/test/report.test.js": REPORT_TEST,
};

const HIDDEN = `import test from "node:test";
import assert from "node:assert/strict";
import { formatBytes, formatDuration } from "../packages/units/src/index.js";
import { renderReport } from "../packages/report/src/report.js";

test("formatDuration", () => {
  assert.equal(formatDuration(3723000), "1h 2m 3s");
  assert.equal(formatDuration(60000), "1m");
  assert.equal(formatDuration(3600000), "1h");
  assert.equal(formatDuration(3601999), "1h 1s");
  assert.equal(formatDuration(59999), "59s");
  assert.equal(formatDuration(500), "0s");
  assert.equal(formatDuration(0), "0s");
});

test("formatBytes is unchanged", () => {
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(1536), "1.5 KB");
});

test("the report uses formatDuration and ends with a total", () => {
  const entries = [{ name: "build", bytes: 2048, ms: 61000 }, { name: "test", bytes: 512, ms: 2500 }];
  assert.equal(renderReport(entries), "build: 2.0 KB in 1m 1s\\ntest: 512 B in 2s\\ntotal: 1m 3s");
  assert.equal(renderReport([]), "total: 0s");
});
`;

const FORMAT_DURATION = `
/** A duration in milliseconds as hours, minutes and whole seconds, zero parts left out. */
export function formatDuration(ms) {
  const total = Math.floor(ms / 1000);
  const parts = [];
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) parts.push(\`\${hours}h\`);
  if (minutes) parts.push(\`\${minutes}m\`);
  if (seconds) parts.push(\`\${seconds}s\`);
  return parts.length ? parts.join(" ") : "0s";
}
`;

const NEW_REPORT = `import { formatBytes, formatDuration } from "../../units/src/index.js";

/** One line per entry (its name, size and duration), then the total duration. */
export function renderReport(entries) {
  const lines = entries.map((entry) => \`\${entry.name}: \${formatBytes(entry.bytes)} in \${formatDuration(entry.ms)}\`);
  const total = entries.reduce((sum, entry) => sum + entry.ms, 0);
  lines.push(\`total: \${formatDuration(total)}\`);
  return lines.join("\\n");
}
`;

const NEW_REPORT_TEST = `import test from "node:test";
import assert from "node:assert/strict";
import { renderReport } from "../src/report.js";

test("one line per entry and a total", () => {
  assert.equal(renderReport([{ name: "bundle", bytes: 2048, ms: 1500 }]), "bundle: 2.0 KB in 1s\\ntotal: 1s");
});
`;

const UNITS_TEST_ADDITION = `
test("formats durations", async () => {
  const { formatDuration } = await import("../src/index.js");
  assert.equal(formatDuration(3723000), "1h 2m 3s");
  assert.equal(formatDuration(500), "0s");
});
`;

export const featureTask: BenchTask = {
  id: "feature-workspace",
  kind: "feature",
  title: "Add formatDuration to one package and use it in another",
  files: FILES,
  prompt: [
    "This workspace has two packages: packages/units and packages/report (which imports units by relative path).",
    "1. Add and export formatDuration(ms) in packages/units/src/index.js: the duration as hours, minutes and whole seconds (milliseconds rounded down), written like \"1h 2m 3s\", leaving out parts that are zero (60000 is \"1m\", 3600000 is \"1h\"), and \"0s\" for anything under a second.",
    "2. In packages/report, renderReport must write each entry's duration with formatDuration instead of \"<ms>ms\", and end with a line \"total: <formatDuration of the summed ms>\" (an empty list gives just \"total: 0s\").",
    "Update and add tests in both packages. All tests must pass.",
  ].join("\n"),
  check: {
    files: { ".bench-check/feature.check.test.js": HIDDEN },
    commands: [nodeTest(".bench-check/feature.check.test.js")],
  },
  reference: [
    { call: "tasks", input: { revision: 0, ops: [
      { op: "add", title: "Add formatDuration to units" },
      { op: "add", title: "Use formatDuration in report", dependsOn: ["T1"] },
      { op: "start", id: "T1" },
    ] } },
    { call: "read", input: { files: [
      { path: "packages/units/src/index.js" }, { path: "packages/units/test/units.test.js" },
      { path: "packages/report/src/report.js" }, { path: "packages/report/test/report.test.js" },
    ] } },
    { call: "edit", input: { edits: [
      { path: "packages/units/src/index.js", old: "  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;\n}\n", new: `  return \`\${unit === 0 ? value : value.toFixed(1)} \${units[unit]}\`;\n}\n${FORMAT_DURATION}` },
      { path: "packages/units/test/units.test.js", old: "  assert.equal(formatBytes(1536), \"1.5 KB\");\n});\n", new: `  assert.equal(formatBytes(1536), "1.5 KB");\n});\n${UNITS_TEST_ADDITION}` },
    ] } },
    { call: "verify", input: { scope: "packages/units" } },
    { call: "tasks", input: { revision: 1, ops: [{ op: "complete", id: "T1" }, { op: "start", id: "T2" }] } },
    { call: "write", input: { path: "packages/report/src/report.js", content: NEW_REPORT } },
    { call: "write", input: { path: "packages/report/test/report.test.js", content: NEW_REPORT_TEST } },
    { call: "verify", input: {} },
    { call: "tasks", input: { revision: 2, ops: [{ op: "complete", id: "T2" }] } },
    { say: "Added formatDuration to packages/units/src/index.js:13 and used it in packages/report/src/report.js:4, with a total line. Tests in both packages pass." },
  ],
  wrong: {
    // Adds the function but never touches report: the units tests pass, the feature is half done.
    "half-done": [
      { call: "read", input: { files: [{ path: "packages/units/src/index.js" }] } },
      { call: "edit", input: { path: "packages/units/src/index.js", old: "  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;\n}\n", new: `  return \`\${unit === 0 ? value : value.toFixed(1)} \${units[unit]}\`;\n}\n${FORMAT_DURATION}` } },
      { call: "verify", input: {} },
      ...insist("Added formatDuration."),
    ],
  },
};
