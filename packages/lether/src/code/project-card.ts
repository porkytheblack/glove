/**
 * The project card: what kind of project this is and how to check it, read
 * from its manifests and CI configuration, in about 300 tokens for the
 * system prompt.
 *
 * Everything here is read, never run. Manifest text is repository content,
 * so what reaches the prompt is short, single-line and bounded.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { detectCheckProfile, type CheckProfile } from "../evidence.js";
import { matchPath } from "../permissions.js";
import { HostWorkbench } from "../workbench.js";

export interface WorkspacePackage {
  name: string;
  /** Relative to the project root; "." for the root package. */
  dir: string;
  manifest: string;
}

export interface ProjectCard {
  name?: string;
  /** By number of files, most first. */
  languages: Array<{ language: string; files: number }>;
  packageManager?: string;
  workspace?: { kind: string; packages: WorkspacePackage[] };
  entryPoints: string[];
  /** Root-level commands: the session's check profile first, then what other manifests name. */
  checks: CheckProfile;
  /** Makefile targets that look like checks or builds. */
  make: string[];
  /** Commands CI runs that look like checks, by workflow file. */
  ci: Array<{ file: string; commands: string[] }>;
  /** The hash of every manifest the card was read from. */
  manifestHash: string;
}

export interface PackageInfo {
  /** Relative to the project root; "." for the root. */
  dir: string;
  name?: string;
  /** The manifest that defines it, relative to the root. */
  manifest: string;
  /** Commands that check only this package. */
  checks: CheckProfile;
  /** Where to run `checks`: the root for workspace filters, the package directory otherwise. */
  runIn: string;
}

const LANGUAGES: Record<string, string> = {
  ".ts": "TypeScript", ".tsx": "TypeScript", ".mts": "TypeScript", ".cts": "TypeScript",
  ".js": "JavaScript", ".jsx": "JavaScript", ".mjs": "JavaScript", ".cjs": "JavaScript",
  ".py": "Python", ".go": "Go", ".rs": "Rust", ".java": "Java", ".kt": "Kotlin", ".swift": "Swift",
  ".rb": "Ruby", ".php": "PHP", ".cs": "C#", ".c": "C", ".h": "C", ".cc": "C++", ".cpp": "C++", ".hpp": "C++",
  ".scala": "Scala", ".ex": "Elixir", ".exs": "Elixir", ".sh": "Shell", ".lua": "Lua", ".dart": "Dart",
  ".vue": "Vue", ".svelte": "Svelte", ".zig": "Zig", ".sql": "SQL",
};

const MANIFESTS = new Set(["package.json", "pnpm-workspace.yaml", "pyproject.toml", "Cargo.toml", "go.mod", "go.work", "Makefile", "setup.py", "deno.json"]);
const LOCKFILES = ["pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "package-lock.json", "uv.lock", "poetry.lock", "Cargo.lock", "go.sum"];
const CHECK_WORDS = /\b(test|tests|lint|typecheck|type-check|tsc|check|build|vet|clippy|pytest|ruff|mypy|pyright|eslint|biome|vitest|jest)\b/;

/** One line, bounded: manifest text is repository content. */
function clean(text: string, max = 100): string {
  const flat = text.replace(/[\u0000-\u001f<>]+/g, " ").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function readText(root: string, path: string): string | undefined {
  try { return readFileSync(join(root, path), "utf8"); } catch { return undefined; }
}

function readJson(root: string, path: string): Record<string, unknown> | undefined {
  const text = readText(root, path);
  if (text === undefined) return undefined;
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The keys of one TOML table, values as raw text. Enough for names,
 * members and scripts; not a TOML parser.
 */
export function tomlTable(text: string, table: string): Map<string, string> {
  const values = new Map<string, string>();
  let inTable = false;
  let pendingKey: string | undefined;
  let pending = "";
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (pendingKey) {
      pending += ` ${line}`;
      if (line.includes("]")) { values.set(pendingKey, pending.trim()); pendingKey = undefined; }
      continue;
    }
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) { inTable = header[1]!.trim() === table; continue; }
    if (!inTable) continue;
    const pair = /^("?[\w.-]+"?)\s*=\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1]!.replace(/"/g, "");
    const value = pair[2]!;
    if (value.startsWith("[") && !value.includes("]")) { pendingKey = key; pending = value; continue; }
    values.set(key, value);
  }
  return values;
}

function tomlStrings(value: string | undefined): string[] {
  if (!value) return [];
  return [...value.matchAll(/"([^"]*)"|'([^']*)'/g)].map((match) => match[1] ?? match[2] ?? "").filter(Boolean);
}

function tomlString(value: string | undefined): string | undefined {
  return tomlStrings(value)[0];
}

function tomlHas(text: string, table: string): boolean {
  return new RegExp(`^\\[${table.replace(/\./g, "\\.")}(\\.|\\])`, "m").test(text);
}

/** The `packages:` list of a pnpm-workspace.yaml. */
export function pnpmWorkspaceGlobs(text: string): string[] {
  const globs: string[] = [];
  let inPackages = false;
  for (const raw of text.split("\n")) {
    if (/^packages\s*:/.test(raw)) { inPackages = true; continue; }
    if (inPackages && /^\S/.test(raw)) inPackages = false;
    if (!inPackages) continue;
    const item = /^\s*-\s*["']?([^"'#]+?)["']?\s*(#.*)?$/.exec(raw);
    if (item) globs.push(item[1]!.trim());
  }
  return globs;
}

function inGlobs(dir: string, globs: ReadonlyArray<string>): boolean {
  const clean = (glob: string) => glob.replace(/^\.\//, "").replace(/\/$/, "");
  const positive = globs.filter((glob) => !glob.startsWith("!")).map(clean);
  const negative = globs.filter((glob) => glob.startsWith("!")).map((glob) => clean(glob.slice(1)));
  // A pattern with no slash would match at any depth in matchPath; a workspace glob is anchored.
  const match = (glob: string) => (glob.includes("/") ? matchPath(glob, dir) : dir === glob || (glob === "*" && !dir.includes("/")));
  return positive.some(match) && !negative.some(match);
}

function packageManagerOf(root: string, manifest: Record<string, unknown> | undefined): string | undefined {
  const declared = typeof manifest?.packageManager === "string" ? /^(\w+)@/.exec(manifest.packageManager)?.[1] : undefined;
  if (declared) return declared;
  if (existsSync(join(root, "pnpm-lock.yaml")) || existsSync(join(root, "pnpm-workspace.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lockb")) || existsSync(join(root, "bun.lock"))) return "bun";
  if (manifest) return "npm";
  if (existsSync(join(root, "uv.lock"))) return "uv";
  if (existsSync(join(root, "poetry.lock"))) return "poetry";
  if (existsSync(join(root, "Cargo.toml"))) return "cargo";
  if (existsSync(join(root, "go.mod"))) return "go";
  return undefined;
}

function manifestName(root: string, manifest: string): string | undefined {
  const base = posix.basename(manifest);
  if (base === "package.json") {
    const name = readJson(root, manifest)?.name;
    return typeof name === "string" ? name : undefined;
  }
  const text = readText(root, manifest);
  if (!text) return undefined;
  if (base === "Cargo.toml") return tomlString(tomlTable(text, "package").get("name"));
  if (base === "pyproject.toml") return tomlString(tomlTable(text, "project").get("name")) ?? tomlString(tomlTable(text, "tool.poetry").get("name"));
  if (base === "go.mod") return /^module\s+(\S+)/m.exec(text)?.[1];
  return undefined;
}

function workspaceOf(root: string, files: ReadonlyArray<string>, rootManifest: Record<string, unknown> | undefined, pm: string | undefined): ProjectCard["workspace"] {
  const manifestsNamed = (base: string) => files.filter((file) => posix.basename(file) === base && file !== base);
  const collect = (kind: string, base: string, globs: string[]) => {
    const packages: WorkspacePackage[] = [];
    for (const manifest of manifestsNamed(base)) {
      const dir = posix.dirname(manifest);
      if (!inGlobs(dir, globs)) continue;
      packages.push({ name: manifestName(root, manifest) ?? dir, dir, manifest });
    }
    return packages.length ? { kind, packages: packages.sort((a, b) => a.dir.localeCompare(b.dir)) } : undefined;
  };
  const pnpm = readText(root, "pnpm-workspace.yaml");
  if (pnpm !== undefined) return collect("pnpm", "package.json", pnpmWorkspaceGlobs(pnpm));
  const declared = rootManifest?.workspaces;
  const globs = Array.isArray(declared) ? declared : Array.isArray((declared as { packages?: unknown })?.packages) ? (declared as { packages: unknown[] }).packages : undefined;
  if (globs) return collect(pm ?? "npm", "package.json", globs.filter((glob): glob is string => typeof glob === "string"));
  const cargo = readText(root, "Cargo.toml");
  if (cargo && tomlHas(cargo, "workspace")) return collect("cargo", "Cargo.toml", tomlStrings(tomlTable(cargo, "workspace").get("members")));
  const work = readText(root, "go.work");
  if (work) {
    const uses = [...work.matchAll(/^\s*(?:use\s+)?(\.\/?[\w./-]*)\s*$/gm)].map((match) => match[1]!.replace(/^\.\/?/, "") || ".");
    return collect("go", "go.mod", uses);
  }
  return undefined;
}

function entryPoints(root: string, files: ReadonlyArray<string>, manifest: Record<string, unknown> | undefined): string[] {
  const entries: string[] = [];
  const add = (value: unknown, label?: string) => {
    if (typeof value === "string" && value) entries.push(label ? `${label} ${clean(value, 60)}` : clean(value, 60));
  };
  if (manifest) {
    const bin = manifest.bin;
    if (typeof bin === "string") add(bin, "bin");
    else if (bin && typeof bin === "object") for (const [name, path] of Object.entries(bin)) add(path, `bin ${clean(name, 30)}:`);
    const exports = manifest.exports as unknown;
    const dot = typeof exports === "string" ? exports : (exports as Record<string, unknown> | undefined)?.["."];
    const resolved = typeof dot === "string" ? dot : (dot as Record<string, unknown> | undefined)?.import ?? (dot as Record<string, unknown> | undefined)?.default;
    if (typeof resolved === "string") add(resolved, "exports");
    else add(manifest.module ?? manifest.main, "main");
  }
  const has = (path: string) => files.includes(path);
  for (const path of ["src/main.rs", "src/lib.rs", "main.go", "main.py", "app.py", "manage.py", "src/index.ts", "src/main.ts", "index.ts", "index.js"]) {
    if (has(path) && !entries.some((entry) => entry.endsWith(path))) entries.push(path);
  }
  for (const file of files) if (/^cmd\/[^/]+\/main\.go$/.test(file) || /^src\/bin\/[^/]+\.rs$/.test(file)) entries.push(file);
  const pyproject = readText(root, "pyproject.toml");
  if (pyproject) for (const [name, target] of tomlTable(pyproject, "project.scripts")) entries.push(`script ${clean(name, 30)}: ${clean(tomlString(target) ?? target, 60)}`);
  return [...new Set(entries)].slice(0, 6);
}

function extraChecks(root: string, pm: string | undefined): CheckProfile {
  const checks: CheckProfile = {};
  const run = pm === "uv" ? "uv run " : pm === "poetry" ? "poetry run " : "";
  const pyproject = readText(root, "pyproject.toml");
  if (pyproject) {
    if (tomlHas(pyproject, "tool.pytest") || existsSync(join(root, "tests"))) checks.test = `${run}pytest`;
    if (tomlHas(pyproject, "tool.ruff")) checks.lint = `${run}ruff check .`;
    if (tomlHas(pyproject, "tool.mypy")) checks.typecheck = `${run}mypy .`;
    else if (tomlHas(pyproject, "tool.pyright")) checks.typecheck = `${run}pyright`;
  }
  if (existsSync(join(root, "Cargo.toml"))) Object.assign(checks, { build: "cargo build", test: "cargo test", lint: "cargo clippy", typecheck: "cargo check" });
  if (existsSync(join(root, "go.mod"))) Object.assign(checks, { build: "go build ./...", test: "go test ./...", lint: "go vet ./..." });
  return checks;
}

function makeTargets(root: string): string[] {
  const text = readText(root, "Makefile") ?? readText(root, "makefile");
  if (!text) return [];
  const targets = [...text.matchAll(/^([A-Za-z0-9][\w.-]*)\s*:(?!=)/gm)].map((match) => match[1]!);
  return [...new Set(targets.filter((target) => CHECK_WORDS.test(target) || /^(all|fmt|format|ci|install|dev|run)$/.test(target)))].slice(0, 10);
}

/** Commands in CI configuration that look like checks. */
export function ciCommands(text: string): string[] {
  const commands: string[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)(?:-\s*)?(?:run|script)\s*:\s*(.*)$/.exec(lines[i]!);
    if (!match) continue;
    const value = match[2]!.trim();
    if (value && !/^[|>][-+]?$/.test(value)) {
      commands.push(value.replace(/^["']|["']$/g, ""));
      continue;
    }
    // A block scalar: the more-indented lines that follow.
    const indent = match[1]!.length;
    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]!;
      if (line.trim() && line.search(/\S/) <= indent) break;
      const command = line.trim().replace(/^-\s+/, "");
      if (command && !command.startsWith("#")) commands.push(command);
    }
  }
  return [...new Set(commands.map((command) => clean(command)).filter((command) => CHECK_WORDS.test(command) && !/^(echo|cd)\b/.test(command) && !command.includes("${{")))];
}

function ciFiles(files: ReadonlyArray<string>): string[] {
  return files.filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file) || file === ".gitlab-ci.yml" || file === ".circleci/config.yml" || file === "azure-pipelines.yml");
}

function languages(files: ReadonlyArray<string>): ProjectCard["languages"] {
  const counts = new Map<string, number>();
  for (const file of files) {
    if (file.endsWith(".d.ts") || /(^|\/)(vendor|third_party|dist|build)\//.test(file)) continue;
    const dot = file.lastIndexOf(".");
    const language = dot >= 0 ? LANGUAGES[file.slice(dot).toLowerCase()] : undefined;
    if (language) counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([language, count]) => ({ language, files: count }));
}

const memory = new Map<string, Omit<ProjectCard, "languages">>();

/**
 * Read the project card. The manifest-derived part is cached by a hash of
 * every manifest and CI file, in memory and under `stateDir` when given;
 * languages are counted from the file list each time.
 */
export async function buildProjectCard(root: string, options: { files?: ReadonlyArray<string>; stateDir?: string; workbench?: HostWorkbench } = {}): Promise<ProjectCard> {
  const files = options.files ?? await (options.workbench ?? new HostWorkbench({ root, ...(options.stateDir ? { stateDir: options.stateDir } : {}) })).listFiles();
  const sources = files.filter((file) => MANIFESTS.has(posix.basename(file)) && !file.includes("node_modules/")).concat(ciFiles(files), LOCKFILES.filter((file) => files.includes(file))).sort();
  const hash = createHash("sha256");
  for (const file of sources) hash.update(`${file}\u0000${readText(root, file) ?? ""}\u0000`);
  const manifestHash = hash.digest("hex").slice(0, 16);
  const key = `${root}\u0000${manifestHash}`;
  const cacheFile = options.stateDir ? join(options.stateDir, `project-card-${manifestHash}.json`) : undefined;

  let cached = memory.get(key);
  if (!cached && cacheFile && existsSync(cacheFile)) {
    try { cached = JSON.parse(readFileSync(cacheFile, "utf8")) as Omit<ProjectCard, "languages">; } catch { /* rebuilt below */ }
  }
  if (!cached || cached.manifestHash !== manifestHash) {
    const manifest = readJson(root, "package.json");
    const pm = packageManagerOf(root, manifest);
    const workspace = workspaceOf(root, files, manifest, pm);
    const checks: CheckProfile = { ...extraChecks(root, pm), ...detectCheckProfile(root) };
    const make = makeTargets(root);
    for (const target of make) {
      const check = target === "check" ? "typecheck" : target;
      if (["test", "lint", "build", "typecheck"].includes(check) && !checks[check]) checks[check] = `make ${target}`;
    }
    const ci = ciFiles(files).map((file) => ({ file, commands: ciCommands(readText(root, file) ?? "").slice(0, 6) })).filter((entry) => entry.commands.length);
    const name = manifestName(root, "package.json") ?? manifestName(root, "Cargo.toml") ?? manifestName(root, "pyproject.toml") ?? manifestName(root, "go.mod");
    cached = {
      ...(name ? { name } : {}),
      ...(pm ? { packageManager: pm } : {}),
      ...(workspace ? { workspace } : {}),
      entryPoints: entryPoints(root, files, manifest),
      checks, make, ci, manifestHash,
    };
    memory.set(key, cached);
    if (cacheFile) {
      try { mkdirSync(dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify(cached)); } catch { /* the cache is an optimisation */ }
    }
  }
  return { ...cached, languages: languages(files) };
}

/**
 * The card as the system prompt shows it, within `maxChars` (about 300
 * tokens by default). `checks` overrides the card's own root checks: pass the
 * session's profile so the card and `verify` agree.
 */
export function renderProjectCard(card: ProjectCard, options: { maxChars?: number; checks?: CheckProfile } = {}): string {
  const max = options.maxChars ?? 1200;
  const lines: string[] = [];
  const kind = card.workspace ? `${card.workspace.kind} workspace, ${card.workspace.packages.length} packages` : card.packageManager;
  lines.push(`project   ${clean(card.name ?? "(unnamed)", 60)}${kind ? ` (${kind})` : ""}`);
  if (card.languages.length) lines.push(`languages ${card.languages.slice(0, 5).map((entry) => `${entry.language} ${entry.files}`).join(", ")}`);
  const checks = { ...card.checks, ...options.checks };
  const order = ["build", "test", "lint", "typecheck"];
  const named = Object.entries(checks).sort((a, b) => (order.indexOf(a[0]) + 1 || 99) - (order.indexOf(b[0]) + 1 || 99));
  if (named.length) lines.push(`checks    ${named.map(([name, command]) => `${name}: ${clean(command, 60)}`).join("; ")}`);
  if (card.workspace?.kind === "pnpm") lines.push("package   checks one package with pnpm --filter <name> <script>; code map and the package line in <location> say which");
  if (card.entryPoints.length) lines.push(`entry     ${card.entryPoints.join(", ")}`);
  if (card.make.length) lines.push(`make      ${card.make.join(", ")}`);
  for (const entry of card.ci.slice(0, 2)) lines.push(`ci        ${entry.file}: ${entry.commands.slice(0, 4).join(" · ")}`);
  const head = `<project-card source="manifests">`;
  const tail = `</project-card>`;
  let body = lines.join("\n");
  if (card.workspace?.packages.length) {
    const room = max - head.length - tail.length - body.length - 30;
    const shown: string[] = [];
    let used = 0;
    for (const pkg of card.workspace.packages) {
      const entry = pkg.name === pkg.dir ? pkg.dir : `${clean(pkg.name, 40)} (${pkg.dir})`;
      if (used + entry.length + 2 > room) break;
      shown.push(entry);
      used += entry.length + 2;
    }
    const rest = card.workspace.packages.length - shown.length;
    if (shown.length) body += `\npackages  ${shown.join(", ")}${rest ? `, +${rest} more` : ""}`;
  }
  if (head.length + body.length + tail.length + 2 > max) body = body.slice(0, max - head.length - tail.length - 3) + "…";
  return `${head}\n${body}\n${tail}`;
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

const PACKAGE_MANIFESTS = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml"];

/** The script a command from `detectCheckProfile` runs: `npm test` → test, `pnpm run lint` → lint. */
function scriptOf(command: string): string | undefined {
  const words = command.trim().split(/\s+/);
  if (words.length === 2 && words[1] === "test") return "test";
  if (words.length === 3 && words[1] === "run") return words[2];
  return undefined;
}

/**
 * The package a path belongs to: the nearest manifest at or above it, its
 * name, and the commands that check only that package.
 */
export function packageFor(root: string, path: string, card?: Pick<ProjectCard, "workspace" | "packageManager">): PackageInfo | undefined {
  const normal = path.replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/\/$/, "");
  // Only a path already relative to the root (as HostWorkbench.relative gives it) is looked up.
  if (normal.startsWith("/") || normal.split("/").includes("..")) return undefined;
  let dir = normal === "" || normal === "." ? "." : isDirectory(join(root, normal)) ? normal : posix.dirname(normal);
  for (;;) {
    const manifest = PACKAGE_MANIFESTS.find((name) => existsSync(join(root, dir, name)));
    if (manifest) return describePackage(root, dir, dir === "." ? manifest : `${dir}/${manifest}`, card);
    if (dir === "." || dir === "" || dir === "/") return undefined;
    dir = posix.dirname(dir);
  }
}

function describePackage(root: string, dir: string, manifest: string, card?: Pick<ProjectCard, "workspace" | "packageManager">): PackageInfo {
  const name = manifestName(root, manifest);
  const base = posix.basename(manifest);
  const withName = (info: Omit<PackageInfo, "name">): PackageInfo => ({ ...info, ...(name ? { name } : {}) });
  if (dir === ".") return withName({ dir, manifest, checks: detectCheckProfile(root), runIn: "." });
  const rootManifest = readJson(root, "package.json");
  const pm = card?.packageManager ?? packageManagerOf(root, rootManifest);
  const inWorkspace = card?.workspace
    ? card.workspace.packages.some((pkg) => pkg.dir === dir)
    : existsSync(join(root, "pnpm-workspace.yaml")) || Boolean(rootManifest?.workspaces) || /\[workspace\]/.test(readText(root, "Cargo.toml") ?? "");
  if (base === "package.json" && inWorkspace && name) {
    // The scripts are the ones detectCheckProfile finds; only the way to run them changes.
    const checks: CheckProfile = {};
    for (const [check, command] of Object.entries(detectCheckProfile(join(root, dir)))) {
      const script = scriptOf(command);
      if (!script) continue;
      checks[check] = pm === "pnpm" ? `pnpm --filter ${name} ${script}`
        : pm === "yarn" ? `yarn workspace ${name} run ${script}`
        : pm === "bun" ? `bun run --filter ${name} ${script}`
        : `npm run ${script} --workspace=${dir}`;
    }
    return withName({ dir, manifest, checks, runIn: "." });
  }
  if (base === "Cargo.toml" && inWorkspace && name) {
    return withName({ dir, manifest, checks: { build: `cargo build -p ${name}`, test: `cargo test -p ${name}`, lint: `cargo clippy -p ${name}`, typecheck: `cargo check -p ${name}` }, runIn: "." });
  }
  // A package of its own (a nested module, a standalone project): its checks run in its directory.
  const checks = { ...extraChecks(join(root, dir), packageManagerOf(join(root, dir), readJson(root, `${dir}/package.json`))), ...detectCheckProfile(join(root, dir)) };
  return withName({ dir, manifest, checks, runIn: dir });
}
