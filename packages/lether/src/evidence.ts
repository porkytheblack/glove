/**
 * Evidence: the record of a check that ran, keyed on the tree it ran against.
 *
 * Evidence is fresh when its `tree` equals the working tree's oid now. Any
 * write changes the oid, so older evidence goes stale with nothing tracking
 * it, and a check that already passed on the same tree is a cache hit.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Acceptance } from "./ledger.js";

export interface Evidence {
  id: string;
  /** "test", "typecheck", or a command. */
  check: string;
  /** Package path relative to the project root, or ".". */
  scope: string;
  /** Tree oid of the working tree when the check ran. */
  tree: string;
  exit: number;
  /** "128 passed, 0 failed" */
  summary: string;
  /** Path to the full output, when it was kept. */
  log?: string;
  at: string;
  durationMs: number;
}

export class EvidenceStore {
  private records: Evidence[] = [];
  private counter = 0;

  record(evidence: Omit<Evidence, "id" | "at"> & { at?: string }): Evidence {
    const stored: Evidence = { ...evidence, id: `E${++this.counter}`, at: evidence.at ?? new Date().toISOString() };
    this.records.push(stored);
    return stored;
  }

  /** The newest record for a check on a tree, passing or not. */
  latest(check: string, scope: string, tree: string): Evidence | undefined {
    for (let i = this.records.length - 1; i >= 0; i--) {
      const record = this.records[i]!;
      if (record.check === check && record.scope === scope && record.tree === tree) return record;
    }
    return undefined;
  }

  /** Passing evidence for a check on this exact tree. */
  fresh(check: string, scope: string, tree: string): Evidence | undefined {
    const record = this.latest(check, scope, tree);
    return record && record.exit === 0 ? record : undefined;
  }

  /** Every record made on a tree. */
  onTree(tree: string): Evidence[] {
    return this.records.filter((record) => record.tree === tree);
  }

  get(id: string): Evidence | undefined {
    return this.records.find((record) => record.id === id);
  }

  all(): ReadonlyArray<Evidence> {
    return this.records;
  }

  /** The id of fresh passing evidence for one acceptance criterion. */
  satisfies(acceptance: Acceptance, tree: string): string | undefined {
    switch (acceptance.kind) {
      case "check": return this.fresh(acceptance.check, acceptance.scope ?? ".", tree)?.id;
      case "command": return this.fresh(acceptance.command, ".", tree)?.id;
      case "review": return this.fresh("review", ".", tree)?.id;
      case "stated": return undefined;
    }
  }

  toJSON(): Evidence[] {
    return this.records.map((record) => ({ ...record }));
  }

  static from(records: ReadonlyArray<Evidence>): EvidenceStore {
    const store = new EvidenceStore();
    store.records = records.map((record) => ({ ...record }));
    store.counter = records.reduce((max, record) => Math.max(max, Number(record.id.slice(1)) || 0), 0);
    return store;
  }
}

/** The commands that check a package: name to command. */
export type CheckProfile = Record<string, string>;

/** Check names and the package.json scripts that provide them, in order of preference. */
export const SCRIPT_CHECKS: ReadonlyArray<readonly [check: string, scripts: ReadonlyArray<string>]> = [
  ["test", ["test", "test:unit"]],
  ["typecheck", ["typecheck", "type-check", "tsc", "check-types"]],
  ["lint", ["lint"]],
  ["build", ["build"]],
];

function packageManager(root: string): string {
  if (existsSync(join(root, "pnpm-lock.yaml")) || existsSync(join(root, "pnpm-workspace.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lockb")) || existsSync(join(root, "bun.lock"))) return "bun";
  return "npm";
}

function readText(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); } catch { return undefined; }
}

/** Whether TOML text has the table `name` or one under it (`[tool.ruff]`, `[tool.ruff.lint]`). */
function tomlHasTable(text: string, name: string): boolean {
  const escaped = name.replace(/\./g, "\\.");
  return new RegExp(`^\\s*\\[\\s*${escaped}\\s*[\\].]`, "m").test(text);
}

/** How Python tools are run: through the project's environment manager when it has one and no JavaScript manifest. */
function pythonRunner(root: string): string {
  const javascript = ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "yarn.lock", "bun.lockb", "bun.lock"].some((file) => existsSync(join(root, file)));
  if (javascript) return "";
  if (existsSync(join(root, "uv.lock"))) return "uv run ";
  if (existsSync(join(root, "poetry.lock"))) return "poetry run ";
  return "";
}

/** Makefile targets whose names are check names, as `make <target>` (`check` stands for typecheck). */
function makeChecks(root: string): CheckProfile {
  const text = readText(join(root, "Makefile")) ?? readText(join(root, "makefile"));
  if (!text) return {};
  const checks: CheckProfile = {};
  for (const match of text.matchAll(/^([A-Za-z0-9][\w.-]*)\s*:(?!=)/gm)) {
    const target = match[1]!;
    const check = target === "check" ? "typecheck" : target;
    if (["test", "lint", "build", "typecheck"].includes(check) && !checks[check]) checks[check] = `make ${target}`;
  }
  return checks;
}

/**
 * Checks that manifests other than package.json imply: cargo clippy and
 * check, go vet, ruff, mypy or pyright (through `uv run` or `poetry run`
 * where the project uses them), and Makefile targets. Read, never run.
 */
export function detectExtraChecks(root: string): CheckProfile {
  const checks: CheckProfile = {};
  const pyproject = readText(join(root, "pyproject.toml"));
  if (pyproject !== undefined) {
    const run = pythonRunner(root);
    if (tomlHasTable(pyproject, "tool.pytest") || existsSync(join(root, "tests"))) checks.test = `${run}pytest`;
    if (tomlHasTable(pyproject, "tool.ruff")) checks.lint = `${run}ruff check .`;
    if (tomlHasTable(pyproject, "tool.mypy")) checks.typecheck = `${run}mypy .`;
    else if (tomlHasTable(pyproject, "tool.pyright")) checks.typecheck = `${run}pyright`;
  }
  if (existsSync(join(root, "Cargo.toml"))) Object.assign(checks, { build: "cargo build", test: "cargo test", lint: "cargo clippy", typecheck: "cargo check" });
  if (existsSync(join(root, "go.mod"))) Object.assign(checks, { build: "go build ./...", test: "go test ./...", lint: "go vet ./..." });
  // A Makefile target fills only what no manifest answered.
  for (const [check, command] of Object.entries(makeChecks(root))) checks[check] ??= command;
  return checks;
}

/**
 * Read a project's checks from its manifests. `overrides` (from settings)
 * win over what was discovered. For a package inside a workspace, pass the
 * workspace root as `workspaceRoot`: the lockfile that names the package
 * manager is there.
 */
export function detectCheckProfile(root: string, overrides: CheckProfile = {}, workspaceRoot: string = root): CheckProfile {
  const profile: CheckProfile = {};
  const manifest = join(root, "package.json");
  if (existsSync(manifest)) {
    try {
      const scripts = (JSON.parse(readFileSync(manifest, "utf8")) as { scripts?: Record<string, string> }).scripts ?? {};
      const pm = packageManager(workspaceRoot);
      for (const [check, names] of SCRIPT_CHECKS) {
        const name = names.find((candidate) => typeof scripts[candidate] === "string" && !/no test specified/.test(scripts[candidate]!));
        if (name) profile[check] = name === "test" && pm !== "pnpm" ? `${pm} test` : `${pm} run ${name}`;
      }
    } catch {
      // An unreadable manifest contributes nothing.
    }
  }
  if (!profile.test && existsSync(join(root, "Cargo.toml"))) {
    profile.test = "cargo test";
    profile.build = "cargo build";
  }
  if (!profile.test && existsSync(join(root, "go.mod"))) {
    profile.test = "go test ./...";
    profile.build = "go build ./...";
  }
  if (!profile.test && (existsSync(join(root, "pyproject.toml")) || existsSync(join(root, "pytest.ini")))) {
    profile.test = "pytest";
  }
  // What the other manifests imply fills the gaps; the answers above stand where they have one.
  for (const [check, command] of Object.entries(detectExtraChecks(root))) profile[check] ??= command;
  return { ...profile, ...overrides };
}

/** The check a shell command is, when it is exactly one of the profile's. */
export function recogniseCheck(profile: CheckProfile, command: string): string | undefined {
  const normalised = command.trim().replace(/\s+/g, " ");
  for (const [check, expected] of Object.entries(profile)) {
    if (normalised === expected.trim().replace(/\s+/g, " ")) return check;
  }
  return undefined;
}

/** One line that says what a check's output means. */
export function summarise(output: string, exit: number): string {
  const lines = output.split("\n").map((line) => line.trim()).filter(Boolean);
  // "12 passed" (vitest, jest, pytest) and "pass 12" (TAP, node --test): the last of each wins.
  const last = (words: string): number | undefined => {
    const found = [...output.matchAll(new RegExp(`(?:(\\d+)\\s+(?:tests?\\s+)?(?:${words})\\b|\\b(?:${words})[:\\s]+(\\d+)\\b)`, "gi"))].pop();
    return found ? Number(found[1] ?? found[2]) : undefined;
  };
  const passed = last("passed|passing|pass");
  const failed = last("failed|failing|fail");
  if (passed !== undefined || failed !== undefined) {
    return `${passed ?? "?"} passed, ${failed ?? 0} failed${exit !== 0 && !failed ? ` (exit ${exit})` : ""}`;
  }
  const counts = [...lines].reverse().find((line) => /\b\d+\s+(passed|passing|failed|failing|tests?|errors?|pass|fail)\b/i.test(line));
  if (counts) return counts.slice(0, 200);
  if (exit === 0) return "exit 0";
  const firstError = lines.find((line) => /error|fail|not ok|✖|panic|exception/i.test(line));
  return `exit ${exit}${firstError ? `: ${firstError.slice(0, 180)}` : ""}`;
}
