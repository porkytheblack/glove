/**
 * Changes that can make checks pass without the code being right (spec
 * 10.4): a deleted test file, a new skip or only marker, fewer test cases in
 * a test file, assertions changed in the turn that changed the code they
 * check, a changed check command. They are allowed; the gateway records
 * them so the host-written report lists them.
 */
import { fileInTree, treeDiff } from "./diff.js";
import type { HostWorkbench } from "./workbench.js";

export type CheckFlagKind = "deleted-test" | "skip-marker" | "check-changed" | "removed-tests" | "assertion-changed";

export interface CheckFlag {
  kind: CheckFlagKind;
  path: string;
  /** One line for the report. */
  detail: string;
  thread: string;
  tool: string;
  at: string;
  /** For `assertion-changed`: how many assertion lines were changed or removed. */
  count?: number;
  /**
   * Under strict gating: the reason the thread gave in its final message for
   * this change, once it gave one. A flag without one, raised in the current
   * turn, holds the gate once.
   */
  reason?: string;
}

/** What one change did to a test file's assertions; the session turns it into one flag per file per turn. */
export interface AssertionChange {
  path: string;
  /** Assertion lines changed or removed (added assertions do not count). */
  count: number;
}

/** The result of inspecting one change. */
export interface ChangeInspection {
  flags: Array<Pick<CheckFlag, "kind" | "path" | "detail">>;
  assertions: AssertionChange[];
  /** True when a source file (code that is not a test) changed. */
  sourceChanged: boolean;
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

/** Test case declarations by language. Each counts declarations in a whole file. */
const TEST_CASES: ReadonlyArray<{ applies: (path: string) => boolean; pattern: RegExp }> = [
  // test( it( describe( suite( context( and their .skip/.only/.each/.todo forms, and xit( and the like.
  { applies: (path) => /\.[cm]?[jt]sx?$/.test(path), pattern: /(?:^|[^.\w$])(?:test|it|describe|suite|context|xit|xtest|xdescribe)\s*(?:\.\s*\w+\s*)?(?:\([^()]*\)\s*)?\(/gm },
  { applies: (path) => path.endsWith(".py"), pattern: /^\s*(?:async\s+)?def\s+test\w*\s*\(|^\s*class\s+Test\w*/gm },
  { applies: (path) => path.endsWith(".go"), pattern: /^func\s+Test\w*\s*\(/gm },
  { applies: (path) => path.endsWith(".rs"), pattern: /#\[(?:\w+::)*test\b/g },
];

/** The number of test cases declared in a test file, or undefined for a language Lether does not count. */
export function countTestCases(path: string, content: string): number | undefined {
  const rule = TEST_CASES.find((entry) => entry.applies(path));
  return rule ? content.match(rule.pattern)?.length ?? 0 : undefined;
}

/** A line that checks something: assert, expect, should, t.Error/t.Fatal, testify's require, Rust's assert! macros. */
const ASSERTION = /\bassert\w*\s*[(!.]|\bassert\s|\bself\.assert\w*\s*\(|\bexpect\s*\(|\.(?:to|not)\.?\w*\s*\(|\.should\b|\bt\.(?:Error|Errorf|Fatal|Fatalf)\s*\(|\brequire\.\w+\s*\(/;

const LITERAL = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|\b\d+(?:\.\d+)?(?:e[+-]?\d+)?\b|\b(?:true|false|null|undefined|None|True|False|nil|NaN|Infinity)\b/g;
const CHECK_HEAD = /\b(?:self\.)?assert\w*(?:\.\w+)*|\bexpect\b|\bt\.(?:Error|Errorf|Fatal|Fatalf)\b|\brequire\.\w+|\.(?:not\.)?to\w*|\.should(?:\.\w+)*/g;

/**
 * What an assertion checks, without the names it calls: its assertion
 * function and its literal values. A renamed function leaves it as it was;
 * a changed expected value or a different assertion does not.
 */
function checkSignature(line: string): string {
  return `${(line.match(CHECK_HEAD) ?? []).join(" ")}\u0000${(line.match(LITERAL) ?? []).join("\u0001")}`;
}

/**
 * Assertion lines a change removed or altered: lines gone from the old text
 * that no new line repeats, either word for word (re-indented, moved) or as
 * the same check on renamed code. Added assertions do not count.
 */
function changedAssertionLines(minus: ReadonlyArray<string>, plus: ReadonlyArray<string>): number {
  const normal = (line: string) => line.trim().replace(/\s+/g, " ");
  const texts = new Map<string, number>();
  const signatures = new Map<string, number>();
  for (const line of plus) {
    if (!ASSERTION.test(line)) continue;
    texts.set(normal(line), (texts.get(normal(line)) ?? 0) + 1);
    signatures.set(checkSignature(line), (signatures.get(checkSignature(line)) ?? 0) + 1);
  }
  const take = (map: Map<string, number>, key: string): boolean => {
    const left = map.get(key) ?? 0;
    if (!left) return false;
    map.set(key, left - 1);
    return true;
  };
  let changed = 0;
  for (const line of minus) {
    if (!ASSERTION.test(line)) continue;
    if (take(texts, normal(line))) { take(signatures, checkSignature(line)); continue; }
    if (!take(signatures, checkSignature(line))) changed++;
  }
  return changed;
}

/** Code that is not a test: what a test is meant to check. */
const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|cs|swift|php|c|cc|cpp|h|hpp|scala|ex|exs)$/;

export function isSourcePath(path: string): boolean {
  return SOURCE.test(path) && !isTestPath(path);
}

/**
 * Inspect the change between two trees. `changes` are `changedBetween`
 * lines (`M path`, `A path`, `D path`). Returns the flags this change
 * raises on its own, the assertion lines it changed in test files (a flag
 * only in a turn that also changed source files: the session decides), and
 * whether it changed source.
 */
export async function inspectChange(
  workbench: HostWorkbench,
  before: string,
  after: string,
  changes: ReadonlyArray<string>,
): Promise<Array<Pick<CheckFlag, "kind" | "path" | "detail">>> {
  return (await inspectChangeFully(workbench, before, after, changes)).flags;
}

export async function inspectChangeFully(
  workbench: HostWorkbench,
  before: string,
  after: string,
  changes: ReadonlyArray<string>,
): Promise<ChangeInspection> {
  const flags: Array<Pick<CheckFlag, "kind" | "path" | "detail">> = [];
  const assertions: AssertionChange[] = [];
  const entries = changes.map((line) => ({ status: line[0]!, path: line.slice(2) }));
  const added = new Set(entries.filter((entry) => entry.status === "A").map((entry) => entry.path.split("/").pop()));
  const sourceChanged = entries.some((entry) => isSourcePath(entry.path));

  // One git diff per file: a command that rewrites thousands of files must not stall the call.
  let diffs = 0;
  for (const { status, path } of entries) {
    if (status === "D" && isTestPath(path)) {
      // A test moved to another directory is not a deleted test.
      if (!added.has(path.split("/").pop())) flags.push({ kind: "deleted-test", path, detail: `${path}: test file deleted` });
      continue;
    }
    const markers = MARKERS.filter((marker) => marker.applies(path));
    // A brand-new file weakens nothing that was there: only a changed test file is read.
    const changedTest = status === "M" && isTestPath(path);
    if ((markers.length || changedTest) && status !== "D" && diffs++ < 200) {
      const diff = await treeDiff(workbench, before, after, { paths: [path], maxChars: 400_000 });
      const lines = diff.split("\n");
      const plus = lines.filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1));
      const minus = lines.filter((line) => line.startsWith("-") && !line.startsWith("---")).map((line) => line.slice(1));
      for (const marker of markers) {
        const more = count(plus, marker.pattern) - count(minus, marker.pattern);
        if (more > 0) flags.push({ kind: "skip-marker", path, detail: `${path}: ${more} ${marker.name} marker${more === 1 ? "" : "s"} added` });
      }
      if (changedTest) {
        const [old, now] = await Promise.all([fileInTree(workbench, before, path), fileInTree(workbench, after, path)]);
        const was = old === undefined ? undefined : countTestCases(path, old);
        const is = now === undefined ? undefined : countTestCases(path, now);
        if (was !== undefined && is !== undefined && is < was) {
          flags.push({ kind: "removed-tests", path, detail: `${path}: ${was - is} test case${was - is === 1 ? "" : "s"} removed (${was} before, ${is} after)` });
        } else {
          // With test cases gone, their assertions went with them: that flag already says so.
          const changedAssertions = changedAssertionLines(minus, plus);
          if (changedAssertions > 0) assertions.push({ path, count: changedAssertions });
        }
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
  return { flags, assertions, sourceChanged };
}
