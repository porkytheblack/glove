/**
 * Playwright and Chromium, when this machine has them.
 *
 * The bench does not depend on Playwright: it is loaded the way a script on
 * this machine would load it (`require('playwright')`, which honours
 * NODE_PATH), so a machine without it skips the site checks instead of
 * failing to install.
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { machineNodePath } from "../fixture.js";

/** The small part of Playwright's API the checks use. */
export interface PwRequest {
  url(): string;
  resourceType(): string;
  failure(): { errorText: string } | null;
}
export interface PwResponse {
  url(): string;
  status(): number;
}
export interface PwRoute {
  request(): PwRequest;
  abort(code?: string): Promise<void>;
  continue(): Promise<void>;
}
export interface PwConsoleMessage {
  type(): string;
  text(): string;
}
export interface PwPage {
  goto(url: string, options?: { waitUntil?: string; timeout?: number }): Promise<PwResponse | null>;
  setContent(html: string, options?: { waitUntil?: string }): Promise<void>;
  route(pattern: string, handler: (route: PwRoute) => Promise<void> | void): Promise<void>;
  on(event: "console", handler: (message: PwConsoleMessage) => void): void;
  on(event: "pageerror", handler: (error: Error) => void): void;
  on(event: "requestfailed", handler: (request: PwRequest) => void): void;
  on(event: "response", handler: (response: PwResponse) => void): void;
  on(event: "websocket", handler: (socket: { url(): string }) => void): void;
  evaluate<T>(fn: string | ((arg: never) => T), arg?: unknown): Promise<T>;
  screenshot(options: { path?: string; fullPage?: boolean; type?: "png" | "jpeg"; quality?: number; clip?: { x: number; y: number; width: number; height: number } }): Promise<Buffer>;
  pdf(options: { path?: string; format?: string; printBackground?: boolean }): Promise<Buffer>;
  waitForTimeout(ms: number): Promise<void>;
  close(): Promise<void>;
}
export interface PwContext {
  newPage(): Promise<PwPage>;
  close(): Promise<void>;
}
export interface PwBrowser {
  newContext(options?: Record<string, unknown>): Promise<PwContext>;
  newPage(): Promise<PwPage>;
  version(): string;
  close(): Promise<void>;
}
interface Playwright {
  chromium: { launch(options?: Record<string, unknown>): Promise<PwBrowser> };
}

let loaded: { playwright?: Playwright; version?: string; reason?: string } | undefined;

export function loadPlaywright(): { playwright?: Playwright; version?: string; reason?: string } {
  if (loaded) return loaded;
  try {
    // Resolved as a script in a fixture resolves it: from the machine's NODE_PATH, then from
    // outside any project. A copy in this repository's node_modules may be another version
    // whose browser is not installed.
    const require = createRequire(join(tmpdir(), "lether-bench-resolve.cjs"));
    const entry = machineNodePath().split(":").map((dir) => join(dir, "playwright")).find((dir) => existsSync(join(dir, "package.json")));
    const name = entry ?? "playwright";
    const playwright = require(name) as Playwright;
    let version: string | undefined;
    try {
      version = (JSON.parse(readFileSync(join(entry ?? dirname(require.resolve("playwright")), "package.json"), "utf8")) as { version?: string }).version;
    } catch {
      version = undefined;
    }
    loaded = { playwright, ...(version ? { version } : {}) };
  } catch (cause) {
    loaded = { reason: `Playwright is not installed where node can require it (${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)})` };
  }
  return loaded;
}

/** A launched Chromium, or the reason there is none. */
export async function launchChromium(): Promise<{ browser?: PwBrowser; reason?: string }> {
  const { playwright, reason } = loadPlaywright();
  if (!playwright) return { reason: reason ?? "Playwright is not installed" };
  try {
    return { browser: await playwright.chromium.launch() };
  } catch (cause) {
    return { reason: `Chromium did not start: ${cause instanceof Error ? cause.message.split("\n")[0] : String(cause)}` };
  }
}
