import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LspServerSpec } from "../src/lsp/index.js";

export const FAKE_SERVER = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "lsp", "fake-server.mjs");

/** A table with only the fake server, for `.fk` files. */
export function fakeServers(env: Record<string, string> = {}): LspServerSpec[] {
  return [{ language: "fake", extensions: [".fk"], command: process.execPath, args: [FAKE_SERVER], env }];
}

/** True while a process runs. A zombie, which a container's init may never reap, counts as gone. */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  const stat = `/proc/${pid}/stat`;
  if (!existsSync(stat)) return true;
  try {
    const state = readFileSync(stat, "utf8").replace(/^.*\)\s*/, "")[0];
    return state !== "Z" && state !== "X";
  } catch {
    return false;
  }
}

export async function until(condition: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (condition()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return condition();
}

export function logLines(path: string): string[] {
  return existsSync(path) ? readFileSync(path, "utf8").trim().split("\n").filter(Boolean) : [];
}
