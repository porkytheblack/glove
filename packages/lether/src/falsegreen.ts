/**
 * Changes that can make checks pass without the code being right (spec
 * 10.4): a deleted test file, a new skip or only marker, a changed check
 * command. They are allowed; the gateway records them so the host-written
 * report lists them.
 */
import { fileInTree, treeDiff } from "./diff.js";
import type { HostWorkbench } from "./workbench.js";

export type CheckFlagKind = "deleted-test" | "skip-marker" | "check-changed";

export interface CheckFlag {
  kind: CheckFlagKind;
  path: string;
  /** One line for the report. */
  detail: string;
  thread: string;
  tool: string;
  at: string;
}

const TEST_PATH = [
  /(^|\/)(tests?|__tests__|specs?)\//,
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /(^|\/)test_[^/]+\.py$/,
  /_test\.(py|go)$/,
];

export function isTestPath(path: string): boolean {
  return TEST_PATH.some((pattern) => pattern.test(path));
}

/** Markers by the files they mean something in. JavaScript markers count in test files only: `.only` is common elsewhere. */
const MARKERS: ReadonlyArray<{ name: string; pattern: RegExp; applies: (path: string) => boolean }> = [
  { name: ".skip", pattern: /\b(?:describe|it|test|suite|context)\.skip\b/g, applies: isTestPath },
  { name: ".only", pattern: /\b(?:describe|it|test|suite|context)\.only\b/g, applies: isTestPath },
  { name: "xit/xdescribe", pattern: /\b(?:xit|xdescribe|xtest|xcontext)\s*\(/g, applies: isTestPath },
  { name: "skip option", pattern: /\{\s*skip\s*:\s*(?:true|["'`])/g, applies: isTestPath },
  { name: "@pytest.mark.skip", pattern: /@pytest\.mark\.(?:skip|skipif)\b/g, applies: (path) => path.endsWith(".py") },
  { name: "xfail", pattern: /@pytest\.mark\.xfail\b|\bpytest\.xfail\s*\(/g, applies: (path) => path.endsWith(".py") },
  { name: "pytest.skip", pattern: /\bpytest\.skip\s*\(|@unittest\.skip/g, applies: (path) => path.endsWith(".py") },
  { name: "#[ignore]", pattern: /#\[ignore\b/g, applies: (path) => path.endsWith(".rs") },
  { name: "t.Skip", pattern: /\bt\.Skip(?:Now|f)?\s*\(/g, applies: (path) => path.endsWith(".go") },
];

const CHECK_SCRIPTS = ["test", "test:unit", "typecheck", "type-check", "tsc", "check-types", "lint", "build"];

function scripts(manifest: string | undefined): Record<string, string> {
  if (manifest === undefined) return {};
  try {
    const parsed = JSON.parse(manifest) as { scripts?: Record<string, unknown> };
    return Object.fromEntries(Object.entries(parsed.scripts ?? {}).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

function count(lines: ReadonlyArray<string>, pattern: RegExp): number {
  return lines.reduce((total, line) => total + (line.match(pattern)?.length ?? 0), 0);
}

/**
 * Inspect the change between two trees. `changes` are `changedBetween`
 * lines (`M path`, `A path`, `D path`).
 */
export async function inspectChange(
  workbench: HostWorkbench,
  before: string,
  after: string,
  changes: ReadonlyArray<string>,
): Promise<Array<Pick<CheckFlag, "kind" | "path" | "detail">>> {
  const flags: Array<Pick<CheckFlag, "kind" | "path" | "detail">> = [];
  const entries = changes.map((line) => ({ status: line[0]!, path: line.slice(2) }));
  const added = new Set(entries.filter((entry) => entry.status === "A").map((entry) => entry.path.split("/").pop()));

  // One git diff per file: a command that rewrites thousands of files must not stall the call.
  let diffs = 0;
  for (const { status, path } of entries) {
    if (status === "D" && isTestPath(path)) {
      // A test moved to another directory is not a deleted test.
      if (!added.has(path.split("/").pop())) flags.push({ kind: "deleted-test", path, detail: `${path}: test file deleted` });
      continue;
    }
    const markers = MARKERS.filter((marker) => marker.applies(path));
    if (markers.length && status !== "D" && diffs++ < 200) {
      const diff = await treeDiff(workbench, before, after, { paths: [path], maxChars: 400_000 });
      const lines = diff.split("\n");
      const plus = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1));
      const minus = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).map((line) => line.slice(1));
      for (const marker of markers) {
        const more = count(plus, marker.pattern) - count(minus, marker.pattern);
        if (more > 0) flags.push({ kind: "skip-marker", path, detail: `${path}: ${more} ${marker.name} marker${more === 1 ? "" : "s"} added` });
      }
    }
    if (path === "package.json" || path.endsWith("/package.json")) {
      const old = scripts(await fileInTree(workbench, before, path));
      const now = scripts(status === "D" ? undefined : await fileInTree(workbench, after, path));
      for (const name of CHECK_SCRIPTS) {
        if (old[name] === now[name]) continue;
        const describe = (value: string | undefined) => (value === undefined ? "(none)" : JSON.stringify(value));
        flags.push({ kind: "check-changed", path, detail: `${path}: script "${name}" changed from ${describe(old[name])} to ${describe(now[name])}` });
      }
    }
    if (/^(?:\.lether|\.claude)\/settings(?:\.local)?\.json$/.test(path)) {
      flags.push({ kind: "check-changed", path, detail: `${path}: settings that can define checks changed` });
    }
  }
  return flags;
}
