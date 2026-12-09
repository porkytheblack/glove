/**
 * Renders the social cards into public/.
 *
 * Each card is a page of the site itself (/og-card?id=…, see lib/og.ts and
 * app/og-card), drawn with the landing page's shaders, the site's fonts and
 * its light palette. This script opens each one in a real browser and takes
 * its picture: public/og.jpg for the site, public/og/<id>.jpg for the rest.
 * JPEG, because film grain is the one thing PNG cannot compress: the same
 * card is over a megabyte as a PNG.
 * The images are committed, so nothing is rendered at request time.
 *
 * Run it when a blog post is added or a card's words change:
 *
 *   pnpm --filter glove-site dev            # in one terminal
 *   node packages/site/scripts/og/render.mjs [id …]
 *
 * With no ids it renders every card. OG_BASE points it at another origin.
 *
 * It needs Playwright (or playwright-core with CHROMIUM_PATH) and, for the
 * sharper 2× → 1× downscale, sharp. Neither is a dependency of glove-site:
 * they would be installed on every Vercel build for a script run by hand.
 * Without sharp the cards are shot at 1×. The script resolves both from the
 * directory it is run in, so run it from somewhere that has them. In this
 * workspace glove-env-motion has playwright-core (give it a browser with
 * CHROMIUM_PATH):
 *
 *   CHROMIUM_PATH=/path/to/chrome pnpm --filter glove-env-motion exec node ../site/scripts/og/render.mjs
 */
import { createRequire } from "node:module";
import { mkdir, unlink } from "node:fs/promises";
import { statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = resolve(here, "../../public");
const base = process.env.OG_BASE ?? "http://localhost:4000";
// Resolve from where the script is run, so a workspace package can lend its dependencies.
const require = createRequire(resolve(process.cwd(), "noop.js"));

function optional(...names) {
  for (const name of names) {
    try { return require(name); } catch { /* try the next one */ }
  }
  return undefined;
}

const playwright = optional("playwright", "playwright-core");
if (!playwright) throw new Error("Playwright is not installed where this script was run from.");
const sharp = optional("sharp");

const wanted = process.argv.slice(2);
const ids = wanted.length ? wanted : await (await fetch(`${base}/og-card/list`)).json();

const browser = await playwright.chromium.launch(
  process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
);
const context = await browser.newContext({
  viewport: { width: 1200, height: 630 },
  deviceScaleFactor: sharp ? 2 : 1,
  colorScheme: "light",
});

for (const id of ids) {
  const out = resolve(publicDir, id === "home" ? "og.jpg" : `og/${id}.jpg`);
  await mkdir(dirname(out), { recursive: true });

  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  const response = await page.goto(`${base}/og-card?id=${encodeURIComponent(id)}`, { waitUntil: "networkidle" });
  if (!response?.ok()) throw new Error(`${id}: the card page answered ${response?.status()}`);
  // The dev server's own overlay is not part of the card.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  await page.evaluate(() => document.fonts.ready);

  // Fail loudly rather than commit a card set in a fallback font or with no backdrop.
  const ready = await page.evaluate(() => {
    const title = document.querySelector("#og-card h1");
    const canvas = document.querySelector("#og-card canvas");
    if (!title || !canvas) return false;
    // The computed family is the declared list whatever was drawn, so ask the
    // document whether the first family's face actually loaded.
    const bare = (name) => name.trim().replace(/^["']|["']$/g, "");
    const family = bare(getComputedStyle(title).fontFamily.split(",")[0]);
    return [...document.fonts].some((face) => bare(face.family) === family && face.status === "loaded");
  });
  if (!ready) throw new Error(`${id}: the card did not render (missing title, shader canvas or font).`);
  if (errors.length) throw new Error(`${id}: ${errors.join("; ")}`);
  await page.waitForTimeout(800); // one settled shader frame

  const card = page.locator("#og-card");
  if (sharp) {
    const tmp = `${out}.2x.tmp.png`;
    await card.screenshot({ path: tmp });
    await sharp(tmp).resize(1200, 630, { kernel: "lanczos3" }).jpeg({ quality: 88, mozjpeg: true }).toFile(out);
    await unlink(tmp);
  } else {
    await card.screenshot({ path: out, type: "jpeg", quality: 90 });
  }
  await page.close();
  console.log(`${id.padEnd(54)} ${(statSync(out).size / 1024).toFixed(0)}KB`);
}

await browser.close();
