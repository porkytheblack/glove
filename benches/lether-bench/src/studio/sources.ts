/**
 * The third-party material the studio tasks are built from: fetched into a
 * git-ignored cache (`benches/lether-bench/.cache/`), converted to text
 * beside each original, and recorded in a manifest. Nothing fetched is ever
 * written into the repository.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanEnv } from "../fixture.js";
import { htmlToText } from "./html-text.js";

/** The bench's own directory. */
export const BENCH_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
/** The default cache; `LETHER_BENCH_CACHE` points elsewhere. */
export const DEFAULT_CACHE = join(BENCH_DIR, ".cache");
export const MANIFEST_SCHEMA = "lether-bench/sources";

export function cacheDir(): string {
  return process.env.LETHER_BENCH_CACHE ?? DEFAULT_CACHE;
}

export type SourceGroup = "openrouter" | "contra";

export interface SourceSpec {
  id: string;
  group: SourceGroup;
  url: string;
  kind: "pdf" | "html";
  /** Where the original goes, relative to the cache's `sources/`. The text goes beside it (`.txt` for a PDF, `.md` for a page). */
  file: string;
  /** Put in the task's fixture (some pages are fetched for the record only). */
  fixture: boolean;
}

/** The fixed sources. 2026 data posts are found at fetch time (see `discoverOpenRouter2026`). */
export const FIXED_SOURCES: ReadonlyArray<SourceSpec> = [
  { id: "openrouter-state-of-ai", group: "openrouter", kind: "pdf", url: "https://openrouter.ai/assets/State-of-AI.pdf", file: "openrouter/state-of-ai.pdf", fixture: true },
  // The study's web page holds the same text as the PDF, so it is kept for the record and left out of the fixture.
  { id: "openrouter-state-of-ai-page", group: "openrouter", kind: "html", url: "https://openrouter.ai/state-of-ai", file: "openrouter/state-of-ai-page.html", fixture: false },
  { id: "openrouter-october-2026", group: "openrouter", kind: "html", url: "https://openrouter.ai/data/october-2026", file: "openrouter/2026/october-2026.html", fixture: true },
  { id: "contra-creative-intelligence-2026", group: "contra", kind: "html", url: "https://contralabs.com/creative-intelligence-report-2026", file: "contra/creative-intelligence-report-2026.html", fixture: true },
  ...[
    "ai-is-not-replacing-creative-professionals",
    "ai-impact-on-solo-creative-earnings",
    "three-phases-of-the-creative-process",
    "undifferentiated-work-problem",
    "no-model-owns-aesthetics",
  ].map((slug): SourceSpec => ({ id: `contra-research-${slug}`, group: "contra", kind: "html", url: `https://contralabs.com/research/${slug}`, file: `contra/research/${slug}.html`, fixture: true })),
];

/** Index pages under which OpenRouter lists its data posts (monthly recaps and the weekly "Inferred" editions). */
export const OPENROUTER_INDEXES = ["https://openrouter.ai/data", "https://openrouter.ai/data/newsletter"];
/** At most this many discovered OpenRouter pages besides the fixed ones. */
export const DISCOVERY_LIMIT = 12;

/** The skills the tasks give the agent, from github.com/anthropics/skills. pptx and xlsx are left out: they are not needed for a PDF or a site. */
export const SKILL_NAMES = ["pdf", "docx", "frontend-design"] as const;
export type SkillName = (typeof SKILL_NAMES)[number];
export const SKILLS_REPO = "https://github.com/anthropics/skills";

export interface ManifestEntry {
  id: string;
  group: SourceGroup;
  kind: "pdf" | "html";
  url: string;
  /** The URL the bytes came from (after a rewrite for tests, or a redirect). */
  fetchedFrom: string;
  fetchedAt: string;
  bytes: number;
  sha256: string;
  /** Relative to the cache's `sources/`. */
  file: string;
  text: string;
  textChars: number;
  fixture: boolean;
  /** How the page was found: listed in the bench, or discovered on an index page. */
  found: "fixed" | "discovered";
}

export interface SkillsRecord {
  /** Where they were taken from: a directory given with --skills-dir, or the repository cloned. */
  from: string;
  commit?: string;
  skills: Array<{ name: SkillName; files: number; bytes: number; license: string }>;
}

export interface Manifest {
  schema: typeof MANIFEST_SCHEMA;
  createdAt: string;
  sources: ManifestEntry[];
  skills?: SkillsRecord;
  /** Pages that could not be fetched or converted. */
  problems: string[];
}

export interface FetchOptions {
  cache?: string;
  /** Origin rewrites, for tests: `{ "https://openrouter.ai": "http://127.0.0.1:4000" }`. */
  origins?: Record<string, string>;
  /** Take the skills from this checkout of github.com/anthropics/skills instead of cloning it. */
  skillsDir?: string;
  /** Clone from here instead (tests). */
  skillsRepo?: string;
  /** Leave the skills alone (tests that only need the documents). */
  noSkills?: boolean;
  log?: (line: string) => void;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function rewrite(url: string, origins: Record<string, string>): string {
  for (const [from, to] of Object.entries(origins)) if (url.startsWith(from)) return `${to.replace(/\/$/, "")}${url.slice(from.length)}`;
  return url;
}

async function get(url: string, origins: Record<string, string>): Promise<{ bytes: Uint8Array; from: string }> {
  const target = rewrite(url, origins);
  const response = await fetch(target, { redirect: "follow", headers: { "user-agent": "lether-bench-sources/1", accept: "*/*" }, signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return { bytes: new Uint8Array(await response.arrayBuffer()), from: response.url || target };
}

/** pdftotext -layout, the reading order poppler gives. */
export function pdfToText(pdf: string): string {
  return execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", pdf, "-"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: cleanEnv() });
}

function header(url: string, at: string): string {
  return `Source: ${url}\nFetched: ${at}\n\n`;
}

/** Links on an OpenRouter index page to 2026 data posts: monthly recaps (`/data/<month>-2026`) and newsletter editions. */
export function openRouterLinks(html: string): string[] {
  const found = new Set<string>();
  for (const match of html.matchAll(/href="((?:https:\/\/openrouter\.ai)?\/data\/(?:[a-z]+-20\d\d|newsletter\/[a-z0-9-]+))"/g)) {
    const path = match[1]!.replace(/^https:\/\/openrouter\.ai/, "");
    found.add(`https://openrouter.ai${path}`);
  }
  return [...found].sort();
}

/** Fetch every source (and the skills) into the cache and write the manifest. */
export async function fetchSources(options: FetchOptions = {}): Promise<Manifest> {
  const cache = options.cache ?? cacheDir();
  const origins = options.origins ?? {};
  const log = options.log ?? (() => undefined);
  const sourcesDir = join(cache, "sources");
  mkdirSync(sourcesDir, { recursive: true });
  const entries: ManifestEntry[] = [];
  const problems: string[] = [];

  const specs: Array<SourceSpec & { found: "fixed" | "discovered" }> = FIXED_SOURCES.map((spec) => ({ ...spec, found: "fixed" }));
  const known = new Set(specs.map((spec) => spec.url));
  let discovered = 0;
  for (const index of OPENROUTER_INDEXES) {
    try {
      const { bytes } = await get(index, origins);
      for (const url of openRouterLinks(Buffer.from(bytes).toString("utf8"))) {
        if (known.has(url) || discovered >= DISCOVERY_LIMIT) continue;
        known.add(url);
        discovered++;
        const slug = url.slice(url.lastIndexOf("/") + 1);
        const sub = url.includes("/newsletter/") ? "newsletter" : "monthly";
        specs.push({ id: `openrouter-${sub}-${slug}`, group: "openrouter", kind: "html", url, file: `openrouter/2026/${sub}-${slug}.html`, fixture: true, found: "discovered" });
      }
    } catch (cause) {
      problems.push(`index ${index}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  for (const spec of specs) {
    try {
      const { bytes, from } = await get(spec.url, origins);
      const at = new Date().toISOString();
      const file = join(sourcesDir, spec.file);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
      const textFile = spec.kind === "pdf" ? spec.file.replace(/\.pdf$/, ".txt") : spec.file.replace(/\.html$/, ".md");
      const body = spec.kind === "pdf" ? pdfToText(file) : htmlToText(Buffer.from(bytes).toString("utf8"));
      const text = header(spec.url, at) + body;
      // Discovered pages must be 2026 data posts; anything else found on an index page is dropped.
      // The body is tested, not the header, whose fetch date may itself be in 2026.
      if (spec.found === "discovered" && !/\b2026\b/.test(body)) {
        rmSync(file, { force: true });
        log(`skipped ${spec.url}: no 2026 in it`);
        continue;
      }
      writeFileSync(join(sourcesDir, textFile), text);
      entries.push({
        id: spec.id, group: spec.group, kind: spec.kind, url: spec.url, fetchedFrom: from, fetchedAt: at,
        bytes: bytes.length, sha256: sha256(bytes), file: spec.file, text: textFile, textChars: text.length, fixture: spec.fixture, found: spec.found,
      });
      log(`${spec.id}: ${bytes.length} bytes, ${text.length} characters of text`);
    } catch (cause) {
      problems.push(`${spec.url}: ${cause instanceof Error ? cause.message : String(cause)}`);
      log(`FAILED ${spec.url}: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  let skills: SkillsRecord | undefined;
  if (!options.noSkills) {
    try {
      skills = takeSkills(cache, options);
      log(`skills: ${skills.skills.map((skill) => skill.name).join(", ")} from ${skills.from}${skills.commit ? ` at ${skills.commit.slice(0, 7)}` : ""}`);
    } catch (cause) {
      problems.push(`skills: ${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }
  const manifest: Manifest = { schema: MANIFEST_SCHEMA, createdAt: new Date().toISOString(), sources: entries, ...(skills ? { skills } : {}), problems };
  writeFileSync(join(cache, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const stat = statSync(full);
    if (stat.isDirectory()) out.push(...filesUnder(full));
    else if (stat.isFile()) out.push(full);
  }
  return out;
}

function takeSkills(cache: string, options: FetchOptions): SkillsRecord {
  let repo = options.skillsDir;
  let from = repo ?? options.skillsRepo ?? SKILLS_REPO;
  if (!repo) {
    repo = join(cache, "skills-repo");
    rmSync(repo, { recursive: true, force: true });
    execFileSync("git", ["clone", "--quiet", "--depth", "1", options.skillsRepo ?? SKILLS_REPO, repo], { stdio: "pipe", env: cleanEnv() });
    from = options.skillsRepo ?? SKILLS_REPO;
  }
  let commit: string | undefined;
  try {
    commit = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8", stdio: "pipe", env: cleanEnv() }).trim();
  } catch {
    commit = undefined;
  }
  const target = join(cache, "skills");
  rmSync(target, { recursive: true, force: true });
  const record: SkillsRecord = { from, ...(commit ? { commit } : {}), skills: [] };
  for (const name of SKILL_NAMES) {
    const dir = join(repo, "skills", name);
    if (!existsSync(join(dir, "SKILL.md"))) throw new Error(`${dir} has no SKILL.md`);
    cpSync(dir, join(target, name), { recursive: true, filter: (path) => !/(^|\/)(\.git|__pycache__)(\/|$)/.test(path) });
    const files = filesUnder(join(target, name));
    const licenseFile = join(target, name, "LICENSE.txt");
    const license = existsSync(licenseFile) ? (readFileSync(licenseFile, "utf8").split("\n").map((line) => line.trim()).find(Boolean) ?? "unknown") : "no LICENSE.txt";
    record.skills.push({ name, files: files.length, bytes: files.reduce((sum, file) => sum + statSync(file).size, 0), license });
  }
  return record;
}

export function readManifest(cache: string = cacheDir()): Manifest | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(cache, "manifest.json"), "utf8")) as Manifest;
    return parsed.schema === MANIFEST_SCHEMA ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** The one line a person sees when the cache is not there. */
export function missingCacheLine(cache: string = cacheDir()): string {
  return `The studio sources are not in ${relative(process.cwd(), cache) || cache}: run \`pnpm --filter lether-bench sources\` first (it fetches them; nothing is committed).`;
}

/** Every file of a skill in the cache, as fixture paths under `.claude/skills/<name>/`. */
export function cachedSkill(name: SkillName, cache: string = cacheDir()): Record<string, Uint8Array> {
  const dir = join(cache, "skills", name);
  if (!existsSync(dir)) throw new Error(missingCacheLine(cache));
  const out: Record<string, Uint8Array> = {};
  for (const file of filesUnder(dir)) out[`.claude/skills/${name}/${relative(dir, file).split("\\").join("/")}`] = readFileSync(file);
  return out;
}
