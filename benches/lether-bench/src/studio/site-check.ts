/**
 * The independent check of studio-site: the site in `site/`, served from a
 * local static server and opened in Chromium at a desktop and a phone
 * width with every request that is not to the local server refused (and
 * recorded).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { launchChromium, type PwBrowser } from "./browser.js";
import { type CheckItem, type StudioEvaluation, finish, pct } from "./evaluation.js";
import { FigureIndex, ground, type Grounding } from "./figures.js";
import { serveStatic } from "./server.js";

export const SITE_PROBE = join(dirname(fileURLToPath(import.meta.url)), "probe", "site-probe.js");
export const VIEWPORTS = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } } as const;
export const SITE_LIMITS = { minSections: 4, minViz: 2, minWords: 400, contrastPass: 0.9, maxShotHeight: 16_000, judgeParts: 5 } as const;

interface PageProbe {
  overflow: number;
  wide: string[];
  h1: number;
  h1All: number;
  sectionsWithHeading: number;
  h2: number;
  viz: Array<{ kind: string; element: string; detail: string }>;
  words: number;
  text: string;
  contrast: { samples: Array<{ text: string; ratio: number; needed: number }>; unknown: number };
  images: number;
  noAlt: string[];
  brokenAnchors: string[];
  localLinks: string[];
  externalHints: string[];
  height: number;
}

export interface ViewResult {
  width: number;
  consoleErrors: string[];
  pageErrors: string[];
  failedLocal: string[];
  external: string[];
  probe?: PageProbe;
  error?: string;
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

/** External URLs a site's own files name where a browser would fetch them (src, @import, url(), link hrefs), not plain links. */
export function staticExternalReferences(dir: string): string[] {
  const found = new Set<string>();
  for (const file of filesUnder(dir)) {
    if (!/\.(html?|css|m?js|svg)$/i.test(file)) continue;
    const text = readFileSync(file, "utf8");
    const patterns = [
      /\bsrc\s*=\s*["']((?:https?:)?\/\/[^"']+)/gi,
      /@import\s+(?:url\()?["']?((?:https?:)?\/\/[^"')\s]+)/gi,
      /url\(\s*["']?((?:https?:)?\/\/[^"')\s]+)/gi,
      /<link\b[^>]*\bhref\s*=\s*["']((?:https?:)?\/\/[^"']+)/gi,
      /\bfetch\(\s*["'`]((?:https?:)?\/\/[^"'`]+)/gi,
      /\bimport\s*(?:[^"'`]*from\s*)?["'`]((?:https?:)?\/\/[^"'`]+)/gi,
    ];
    for (const pattern of patterns) for (const m of text.matchAll(pattern)) {
      const url = m[1]!;
      // XML namespaces are names, not requests.
      if (/^https?:\/\/www\.w3\.org\//.test(url)) continue;
      found.add(`${relative(dir, file)}: ${url}`);
    }
  }
  return [...found].slice(0, 40);
}

async function view(browser: PwBrowser, origin: string, viewport: { width: number; height: number }, probeSource: string, shots: { full?: string; small?: string } | undefined): Promise<ViewResult> {
  const result: ViewResult = { width: viewport.width, consoleErrors: [], pageErrors: [], failedLocal: [], external: [] };
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce", serviceWorkers: "block" });
  try {
    const page = await context.newPage();
    await page.route("**/*", async (route) => {
      const url = route.request().url();
      if (url.startsWith(`${origin}/`) || url === origin) return route.continue();
      if (/^(data|blob|about):/i.test(url)) return route.continue();
      result.external.push(url);
      await route.abort("blockedbyclient");
    });
    // A request this check refused logs "net::ERR_BLOCKED_BY_CLIENT": it is recorded as an external request, not as the site's error.
    page.on("console", (message) => { if (message.type() === "error" && !/ERR_BLOCKED_BY_CLIENT/.test(message.text())) result.consoleErrors.push(message.text().slice(0, 300)); });
    page.on("pageerror", (error) => result.pageErrors.push(String(error.message ?? error).slice(0, 300)));
    page.on("websocket", (socket) => result.external.push(socket.url()));
    page.on("requestfailed", (request) => {
      const url = request.url();
      if (url.startsWith(origin)) result.failedLocal.push(`${url.slice(origin.length)} (${request.failure()?.errorText ?? "failed"})`);
    });
    page.on("response", (response) => {
      const url = response.url();
      // Chromium asks for /favicon.ico on its own; a site that names no favicon is not at fault.
      if (url.startsWith(origin) && response.status() >= 400 && !url.endsWith("/favicon.ico")) result.failedLocal.push(`${url.slice(origin.length)} (HTTP ${response.status()})`);
    });
    await page.goto(`${origin}/index.html`, { waitUntil: "load", timeout: 30_000 });
    // Scroll through, so lazy images load and scroll-triggered reveals show, then back to the top.
    await page.evaluate(`(async () => { const step = Math.max(200, innerHeight * 0.8); for (let y = 0; y < document.documentElement.scrollHeight; y += step) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); } scrollTo(0, 0); })()`);
    await page.waitForTimeout(400);
    result.probe = await page.evaluate<PageProbe>(probeSource);
    if (shots?.full) {
      const height = Math.min(result.probe.height, SITE_LIMITS.maxShotHeight);
      await page.screenshot({ path: shots.full, fullPage: height === result.probe.height, ...(height !== result.probe.height ? { clip: { x: 0, y: 0, width: viewport.width, height } } : {}), type: "jpeg", quality: 72 });
      // Screen-sized parts from the top, for the judge: a whole page in one tall image is unreadable once a model scales it down.
      const parts = Math.min(SITE_LIMITS.judgeParts, Math.ceil(height / viewport.height));
      for (let k = 0; k < parts; k++) {
        const top = k * viewport.height;
        await page.screenshot({ path: shots.full.replace(/-full\.jpg$/, `-part-${k + 1}.jpg`), fullPage: true, clip: { x: 0, y: top, width: viewport.width, height: Math.min(viewport.height, height - top) }, type: "jpeg", quality: 70 });
      }
    }
  } catch (cause) {
    result.error = cause instanceof Error ? cause.message.split("\n")[0] : String(cause);
  } finally {
    await context.close();
  }
  if (shots?.small && !result.error) {
    // A lighter copy for the gallery and the judge: half the pixels at the desktop width, JPEG.
    const scale = viewport.width > 800 ? 0.5 : 1;
    const small = await browser.newContext({ viewport, deviceScaleFactor: scale, reducedMotion: "reduce", serviceWorkers: "block" });
    try {
      const page = await small.newPage();
      await page.route("**/*", async (route) => (route.request().url().startsWith(origin) ? route.continue() : route.abort("blockedbyclient")));
      await page.goto(`${origin}/index.html`, { waitUntil: "load", timeout: 30_000 });
      await page.evaluate(`(async () => { const step = Math.max(200, innerHeight * 0.8); for (let y = 0; y < document.documentElement.scrollHeight; y += step) { scrollTo(0, y); await new Promise((r) => setTimeout(r, 40)); } scrollTo(0, 0); })()`);
      await page.waitForTimeout(300);
      const height = Math.min(result.probe?.height ?? viewport.height, SITE_LIMITS.maxShotHeight);
      await page.screenshot({ path: shots.small, type: "jpeg", quality: 62, fullPage: height === result.probe?.height, ...(height !== result.probe?.height ? { clip: { x: 0, y: 0, width: viewport.width, height } } : {}) });
    } catch {
      // The full screenshot is the record; the small copy is a convenience.
    } finally {
      await small.close();
    }
  }
  return result;
}

export interface SiteCheckInput {
  root: string;
  /** Relative to the root. */
  dir: string;
  sources: ReadonlyArray<string>;
  artifacts?: string;
  /** A browser to reuse (tests); otherwise one is launched and closed. */
  browser?: PwBrowser;
}

export async function evaluateSite(input: SiteCheckInput): Promise<StudioEvaluation> {
  const checks: CheckItem[] = [];
  const facts: Record<string, unknown> = {};
  const grounding: Record<string, Grounding> = {};
  const images: StudioEvaluation["images"] = {};
  const missingTools: string[] = [];
  const hard = (id: string, passed: boolean | null, evidence: string) => checks.push({ id, hard: true, passed, evidence });
  const soft = (id: string, passed: boolean | null, evidence: string, score?: number | null) => checks.push({ id, hard: false, passed, evidence, ...(score !== undefined ? { score } : {}) });
  const done = () => finish("studio-site", checks, { grounding, facts, images, missingTools }, input.artifacts);
  const dir = join(input.root, input.dir);
  const index = join(dir, "index.html");
  const exists = existsSync(index) && statSync(index).isFile();
  hard("index-exists", exists, exists ? `${input.dir}/index.html, ${statSync(index).size} bytes` : `${input.dir}/index.html is missing`);
  if (!exists) return done();
  const files = filesUnder(dir);
  const weight = files.reduce((sum, file) => sum + statSync(file).size, 0);
  facts.files = files.length;
  facts.bytes = weight;

  let browser = input.browser;
  let reason: string | undefined;
  if (!browser) ({ browser, reason } = await launchChromium());
  if (!browser) {
    missingTools.push(reason ?? "Chromium");
    hard("browser", false, `cannot check the site: ${reason}`);
    return done();
  }
  const server = await serveStatic(dir);
  const probeSource = readFileSync(SITE_PROBE, "utf8");
  const shotsDir = input.artifacts ? join(input.artifacts, "screens") : undefined;
  if (shotsDir) mkdirSync(shotsDir, { recursive: true });
  let desktop: ViewResult;
  let mobile: ViewResult;
  try {
    desktop = await view(browser, server.origin, VIEWPORTS.desktop, probeSource, shotsDir ? { full: join(shotsDir, "desktop-full.jpg"), small: join(shotsDir, "desktop.jpg") } : undefined);
    mobile = await view(browser, server.origin, VIEWPORTS.mobile, probeSource, shotsDir ? { full: join(shotsDir, "mobile-full.jpg"), small: join(shotsDir, "mobile.jpg") } : undefined);
  } finally {
    await server.close();
    if (!input.browser) await browser.close().catch(() => undefined);
  }
  if (shotsDir) {
    for (const [key, name] of [["desktopFull", "desktop-full.jpg"], ["mobileFull", "mobile-full.jpg"], ["desktop", "desktop.jpg"], ["mobile", "mobile.jpg"]] as const) {
      if (existsSync(join(shotsDir, name))) images[key] = `screens/${name}`;
    }
    const parts = readdirSync(shotsDir).filter((name) => /-part-\d+\.jpg$/.test(name));
    const order = (name: string) => (name.startsWith("desktop") ? 0 : 1000) + Number(/-part-(\d+)/.exec(name)![1]);
    images.parts = parts.sort((a, b) => order(a) - order(b)).map((name) => `screens/${name}`);
  }
  const views = [desktop, mobile];
  facts.views = views.map(({ probe, ...rest }) => ({ ...rest, ...(probe ? { overflow: probe.overflow, wide: probe.wide, height: probe.height } : {}) }));
  const loaded = views.every((v) => !v.error && v.probe);
  hard("loads", loaded, loaded ? "opened at 1440x900 and 390x844" : views.filter((v) => v.error).map((v) => `${v.width}px: ${v.error}`).join("; "));
  if (!loaded) return done();
  const p = desktop.probe!;
  const m = mobile.probe!;
  const errors = views.flatMap((v) => [...v.consoleErrors, ...v.pageErrors].map((text) => `${v.width}px: ${text}`));
  hard("no-console-errors", errors.length === 0, errors.length ? errors.slice(0, 6).join(" | ") : "no console errors or uncaught exceptions at either width");
  const failed = [...new Set(views.flatMap((v) => v.failedLocal))];
  hard("no-failed-local-requests", failed.length === 0, failed.length ? failed.slice(0, 8).join(", ") : "every local request succeeded");
  const external = [...new Set([...views.flatMap((v) => v.external), ...p.externalHints])];
  facts.externalRequests = external;
  facts.externalReferences = staticExternalReferences(dir);
  hard("no-external-requests", external.length === 0, external.length ? `attempted (refused): ${external.slice(0, 8).join(", ")}` : "no request left the local server");
  hard("no-overflow-desktop", p.overflow <= 1, p.overflow <= 1 ? "no horizontal overflow at 1440px" : `${p.overflow}px wider than the viewport at 1440px (${p.wide.join("; ")})`);
  hard("no-overflow-mobile", m.overflow <= 1, m.overflow <= 1 ? "no horizontal overflow at 390px" : `${m.overflow}px wider than the viewport at 390px (${m.wide.join("; ")})`);
  hard("one-h1", p.h1All === 1, `${p.h1All} h1 element${p.h1All === 1 ? "" : "s"} (${p.h1} visible)`);
  const sections = Math.max(p.sectionsWithHeading, p.h2);
  hard("sections", sections >= SITE_LIMITS.minSections, `${p.sectionsWithHeading} section/article elements with a heading, ${p.h2} visible h2 (wanted at least ${SITE_LIMITS.minSections})`);
  facts.visualisations = p.viz;
  hard("visualisations", p.viz.length >= SITE_LIMITS.minViz, `${p.viz.length} at 1440px${p.viz.length ? `: ${p.viz.map((v) => `${v.kind} ${v.element}`).join("; ")}` : ""} (wanted at least ${SITE_LIMITS.minViz})`);
  facts.words = p.words;
  hard("words", p.words >= SITE_LIMITS.minWords, `${p.words} words of body text (wanted at least ${SITE_LIMITS.minWords})`);
  facts.mobileVisualisations = m.viz.length;

  if (input.artifacts) {
    writeFileSync(join(input.artifacts, "text.txt"), p.text);
    images.text = "text.txt";
  }
  grounding.site = ground(p.text, new FigureIndex(input.sources));
  soft("grounding", grounding.site.share === null ? null : grounding.site.share >= 0.8,
    `${grounding.site.matched}/${grounding.site.total} figures on the page are in the sources (${pct(grounding.site.share)})${grounding.site.unmatched.length ? `; not found: ${grounding.site.unmatched.slice(0, 12).join(", ")}` : ""}`, grounding.site.share);
  soft("alt-text", p.noAlt.length === 0, p.images ? `${p.images - p.noAlt.length}/${p.images} images have an alt attribute${p.noAlt.length ? ` (missing: ${p.noAlt.join(", ")})` : ""}` : "no img elements", p.images ? (p.images - p.noAlt.length) / p.images : null);
  const samples = p.contrast.samples;
  const passing = samples.filter((sample) => sample.ratio >= sample.needed).length;
  const share = samples.length ? passing / samples.length : null;
  const worst = [...samples].sort((a, b) => a.ratio - b.ratio).slice(0, 4);
  facts.contrast = { sampled: samples.length, passing, unknown: p.contrast.unknown, worst };
  soft("contrast", share === null ? null : share >= SITE_LIMITS.contrastPass,
    `${passing}/${samples.length} sampled text elements meet WCAG AA (${pct(share)})${p.contrast.unknown ? `; ${p.contrast.unknown} over images or gradients not measured` : ""}${worst.length ? `; lowest: ${worst.map((w) => `"${w.text}" ${w.ratio}:1`).join(", ")}` : ""}`, share);
  const missingLocal = p.localLinks.filter((href) => {
    const path = href.split(/[?#]/)[0]!;
    return path && !existsSync(join(dir, decodeURIComponent(path)));
  });
  const broken = [...p.brokenAnchors, ...missingLocal];
  soft("links", broken.length === 0, broken.length ? `broken: ${broken.slice(0, 10).join(", ")}` : `${p.localLinks.length} local links and every in-page anchor resolve`);
  soft("weight", weight <= 5 * 1024 * 1024, `${files.length} files, ${(weight / 1024).toFixed(0)} KB`);
  soft("screenshots", Boolean(images.desktopFull && images.mobileFull) || !input.artifacts ? (input.artifacts ? true : null) : false, input.artifacts ? `saved: ${Object.values(images).join(", ")}` : "no artifacts directory");
  return done();
}
