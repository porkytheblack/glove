/**
 * Paths and positions at the boundary between the semantic contract and the
 * tools behind it.
 *
 * The contract speaks in root-relative paths and 1-based lines and columns,
 * where a column counts Unicode code points (what a person or a model counts
 * when reading a line). The TypeScript compiler and language servers count
 * UTF-16 code units from 0, so an emoji before a position is one column to
 * us and two units to them.
 */
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export class OutsideRootError extends Error {
  override readonly name = "OutsideRootError";
}

/** The link-resolved absolute form of a project root. */
export function realRoot(root: string): string {
  return realpathSync(resolve(root));
}

function inside(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(root + sep);
}

/**
 * Resolve a caller's path against the root, refusing one that lands outside
 * it, directly or through a link. `root` must already be link-resolved.
 */
export function confine(root: string, path: string): string {
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  if (!inside(root, absolute)) throw new OutsideRootError(`${path} is outside the project root.`);
  let existing = absolute;
  while (!existsSync(existing) && existing !== root) existing = dirname(existing);
  if (!inside(root, realpathSync(existing))) throw new OutsideRootError(`${path} leaves the project root through a link.`);
  return absolute;
}

/** Cheap and side-effect free: false for a path that obviously leaves the root. Links are checked later, by `confine`. */
export function looksInside(root: string, path: string): boolean {
  const absolute = isAbsolute(path) ? resolve(path) : resolve(root, path);
  return inside(root, absolute);
}

/** A root-relative path with forward slashes, or undefined for one outside the root. */
export function toRelative(root: string, absolute: string): string | undefined {
  const normal = resolve(absolute);
  if (!inside(root, normal)) return undefined;
  return relative(root, normal).split(sep).join("/") || ".";
}

export function toUri(absolute: string): string {
  return pathToFileURL(absolute).href;
}

/** The absolute path of a `file:` URI, or undefined for any other scheme. */
export function fromUri(uri: string): string | undefined {
  if (!uri.startsWith("file:")) return undefined;
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}

/** UTF-16 units before the 1-based code-point `column` of `lineText`. A column past the end clamps to the end. */
export function columnToUtf16(lineText: string, column: number): number {
  let units = 0;
  let points = 1;
  for (const char of lineText) {
    if (points >= column) break;
    units += char.length;
    points++;
  }
  return units;
}

/** The 1-based code-point column at UTF-16 offset `units` of `lineText`. */
export function utf16ToColumn(lineText: string, units: number): number {
  let consumed = 0;
  let column = 1;
  for (const char of lineText) {
    if (consumed >= units) break;
    consumed += char.length;
    column++;
  }
  return column;
}

/** Lines of a text, split the way editors and servers count them. */
export function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/** A bounded, trimmed preview of one source line. */
export function preview(lineText: string | undefined): string | undefined {
  if (lineText === undefined) return undefined;
  const trimmed = lineText.trim();
  return trimmed.length > 200 ? `${trimmed.slice(0, 200)}…` : trimmed;
}
