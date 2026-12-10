/**
 * Which package a path belongs to. The default looks for the nearest
 * manifest; a code index can supply a better answer through `PackageLocator`.
 */
import { existsSync, statSync } from "node:fs";
import { join, posix } from "node:path";

export interface PackageLocator {
  /**
   * The package directory that owns `path` (relative to the project root,
   * forward slashes), as a path relative to the root: "." for the root.
   */
  packageFor(path: string): string | Promise<string>;
}

const MANIFESTS = ["package.json", "Cargo.toml", "go.mod", "pyproject.toml"];

function isDirectory(absolute: string): boolean {
  try { return statSync(absolute).isDirectory(); } catch { return false; }
}

/** The nearest directory at or above `path` that holds a manifest. */
export function manifestLocator(root: string): PackageLocator {
  return {
    packageFor(path: string): string {
      const clean = path.replace(/^\.\//, "") || ".";
      // A file, or one that no longer exists, belongs to the directory that holds it.
      let dir = clean === "." || isDirectory(join(root, clean)) ? clean : posix.dirname(clean);
      for (;;) {
        if (MANIFESTS.some((name) => existsSync(join(root, dir, name)))) return dir || ".";
        if (dir === "." || dir === "" || dir === "/") return ".";
        dir = posix.dirname(dir);
      }
    },
  };
}

/**
 * The one package that owns every path, or "." when they span several or
 * there are none.
 */
export async function commonPackage(locator: PackageLocator, paths: ReadonlyArray<string>): Promise<string> {
  const packages = new Set<string>();
  for (const path of paths) packages.add(await locator.packageFor(path));
  return packages.size === 1 ? [...packages][0]! : ".";
}
