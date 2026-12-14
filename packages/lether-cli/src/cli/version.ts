import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** The version in the nearest package.json named `name`, walking up from `start`. */
function versionFrom(start: string, name: string): string | undefined {
  let dir = start;
  for (let depth = 0; depth < 8; depth++) {
    try {
      const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string; version?: string };
      if (manifest.name === name) return manifest.version;
    } catch {
      // No manifest here; keep walking.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

function dependencyVersion(name: string): string {
  try {
    const entry = createRequire(import.meta.url).resolve(name);
    return versionFrom(dirname(entry), name) ?? "unknown";
  } catch {
    // `lether` exports only ESM ("import"), which require.resolve may refuse; look beside this package instead.
    return versionFrom(join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", name), name)
      ?? versionFrom(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "node_modules", name), name)
      ?? "unknown";
  }
}

export function versions(): Record<string, string> {
  return {
    "lether-cli": versionFrom(dirname(fileURLToPath(import.meta.url)), "lether-cli") ?? "unknown",
    lether: dependencyVersion("lether"),
    "glove-core": dependencyVersion("glove-core"),
    node: process.versions.node,
  };
}

export function versionText(): string {
  const all = versions();
  return `lether ${all["lether-cli"]} (lether ${all.lether}, glove-core ${all["glove-core"]}, node ${all.node})\n`;
}
