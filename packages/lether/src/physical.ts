/**
 * Where a path really leads, for permission decisions: links followed, even
 * a link whose target does not exist yet (writing through it creates the
 * target, so it is the target that is written).
 */
import { lstatSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** Links followed before a path is given up on, as the kernel's own limit. */
const MAX_LINKS = 40;

/**
 * The absolute path `absolute` leads to once every link in it is followed,
 * dangling ones included. Undefined when it cannot be worked out (a loop,
 * too many links, an unreadable directory).
 */
export function physicalPath(absolute: string): string | undefined {
  let current = resolve(absolute);
  for (let hops = 0; hops <= MAX_LINKS; hops++) {
    // The nearest ancestor that exists as an entry; a dangling link exists as one.
    let existing = current;
    let rest = "";
    for (;;) {
      try { lstatSync(existing); break; } catch { /* not there */ }
      const parent = dirname(existing);
      if (parent === existing) return current;
      rest = rest ? join(basename(existing), rest) : basename(existing);
      existing = parent;
    }
    try {
      const real = realpathSync(existing);
      return rest ? join(real, rest) : real;
    } catch {
      // A dangling link: follow it by hand and go round again.
      try {
        const dir = realpathSync(dirname(existing));
        current = resolve(dir, readlinkSync(join(dir, basename(existing))), rest);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** True when `absolute` is `root` or inside it. */
export function within(root: string, absolute: string): boolean {
  return absolute === root || absolute.startsWith(root + sep);
}

/** `absolute` relative to `root` with forward slashes, "." for the root itself. */
export function rootRelative(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join("/") || ".";
}

/**
 * Read roots as the directories they are: absolute, links resolved, existing
 * directories only. A root given through a link means the directory it names
 * now; a link swapped in later leads somewhere this list does not hold.
 */
export function physicalRoots(roots: ReadonlyArray<string> | undefined): string[] {
  const out: string[] = [];
  for (const root of roots ?? []) {
    if (!isAbsolute(root)) continue;
    try {
      const real = realpathSync(resolve(root));
      if (statSync(real).isDirectory() && !out.includes(real)) out.push(real);
    } catch { /* missing: nothing to read there */ }
  }
  return out;
}

/** The read root `absolute` leads into, once its links are followed; undefined when none. */
export function readRootOf(roots: ReadonlyArray<string>, absolute: string): string | undefined {
  if (!roots.length || !isAbsolute(absolute)) return undefined;
  const physical = physicalPath(absolute);
  if (physical === undefined) return undefined;
  return roots.find((root) => within(root, physical));
}
