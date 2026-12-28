/**
 * A real directory of the host's, written to directly.
 *
 * Every change is on disk when the call returns, and a file is replaced in
 * one step: whoever reads it finds the old content or the new one, also after
 * a crash. So several processes can work in one directory. When two of them
 * write the same file, the later one stays.
 *
 * Where a person should look at the changes first, use `hostDirectory`. It is
 * a copy-on-write layer over this.
 *
 * ## Containment is the whole risk surface
 *
 * The VFS path space must stay inside the root. `..` is already normalised
 * away by `normalizePath` before a path reaches here, but symlinks are not:
 * a link inside the root pointing at `/etc`, or a symlinked parent
 * directory, would read and write outside it.
 *
 * So containment is verified **after** symlink resolution, on the real path,
 * for every access, and a link that escapes is refused rather than followed.
 * Refusing is the right default: an agent pointed at a directory has been
 * given that directory, and silently following a link out of it is not
 * something the person who granted it would expect.
 */
import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, readFile, realpath, rename, rm, stat } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import type { Vfs, VfsEntry, VfsStat } from "../types";
import { PathError, ancestors, basename, dirname, normalizePath } from "../paths";

/** What a file is called until all of it is there. Nobody is shown these, nor names that no path can have. */
const HIDDEN = /^\.[0-9a-f-]{36}\.unfinished$|[\u0000-\u001f]/;

export class LiveDirectoryFs implements Vfs {
  private realRoot: string | null = null;

  constructor(private readonly root: string) {}

  async read(path: string): Promise<Uint8Array> {
    const p = normalizePath(path);
    const host = await this.hostPathOf(p);
    try {
      return new Uint8Array(await readFile(host));
    } catch {
      const isDir = (await this.stat(p))?.kind === "dir";
      throw new PathError(`no such file: ${p}${isDir ? " (it is a directory)" : ""}`);
    }
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const p = normalizePath(path);
    if ((await this.stat(p))?.kind === "dir") throw new PathError(`cannot write ${p}: it is a directory`);
    await this.assertNoFileAbove(p, "write");
    const host = await this.hostPathOf(p);
    await mkdir(resolve(host, ".."), { recursive: true });
    await writeWhole(host, data);
  }

  async rm(path: string): Promise<void> {
    const p = normalizePath(path);
    if (p === "/") throw new PathError(`cannot remove the root directory`);
    if (!(await this.stat(p))) throw new PathError(`no such file or directory: ${p}`);
    // Of a link, the link goes and not what it leads to.
    await rm(join(await this.hostPathOf(dirname(p)), basename(p)), { recursive: true, force: true });
  }

  async mkdir(path: string): Promise<void> {
    const p = normalizePath(path);
    if ((await this.stat(p))?.kind === "file") throw new PathError(`cannot mkdir ${p}: it is a file`);
    await this.assertNoFileAbove(p, "mkdir");
    await mkdir(await this.hostPathOf(p), { recursive: true });
  }

  async exists(path: string): Promise<boolean> {
    return (await this.stat(path)) !== null;
  }

  async stat(path: string): Promise<VfsStat | null> {
    const p = normalizePath(path);
    try {
      const s = await stat(await this.hostPathOf(p));
      if (s.isDirectory()) return { kind: "dir", size: 0, mtime: 0 };
      if (!s.isFile()) return null; // sockets, devices — not representable here
      return { kind: "file", size: s.size, mtime: s.mtimeMs };
    } catch {
      return null;
    }
  }

  async list(path: string): Promise<VfsEntry[]> {
    return (await this.entriesOf(normalizePath(path))).map(({ name, kind, size }) => ({ name, kind, size }));
  }

  /**
   * Every file under the path it lies at. A linked directory isn't gone into:
   * its files are listed where they are, and a link that leads up would never
   * end.
   */
  async files(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string): Promise<void> => {
      for (const { name, kind, isLink } of await this.entriesOf(dir)) {
        const child = dir === "/" ? `/${name}` : `${dir}/${name}`;
        if (kind === "file") out.push(child);
        else if (!isLink) await walk(child);
      }
    };
    await walk("/");
    return out.sort();
  }

  async totalSize(): Promise<number> {
    let total = 0;
    for (const f of await this.files()) total += (await this.stat(f))?.size ?? 0;
    return total;
  }

  private async entriesOf(p: string): Promise<Array<VfsEntry & { isLink: boolean }>> {
    const current = await this.stat(p);
    if (!current) throw new PathError(`no such directory: ${p}`);
    if (current.kind === "file") throw new PathError(`not a directory: ${p}`);
    const host = await this.hostPathOf(p);
    const found: Array<VfsEntry & { isLink: boolean }> = [];
    for (const entry of await readdir(host, { withFileTypes: true })) {
      const { name } = entry;
      if (HIDDEN.test(name)) continue;
      const isLink = entry.isSymbolicLink();
      if (entry.isDirectory()) {
        found.push({ name, kind: "dir", size: 0, isLink });
      } else if (entry.isFile()) {
        found.push({ name, kind: "file", size: (await stat(join(host, name)).catch(() => null))?.size ?? 0, isLink });
      } else if (isLink) {
        // Only when it stays inside the root, which `stat` sees to.
        const target = await this.stat(p === "/" ? `/${name}` : `${p}/${name}`);
        if (target) found.push({ name, kind: target.kind, size: target.size, isLink });
      }
    }
    return found.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1));
  }

  private async assertNoFileAbove(p: string, op: string): Promise<void> {
    for (const a of ancestors(p)) {
      if ((await this.stat(a))?.kind === "file") throw new PathError(`cannot ${op} ${p}: ${a} is a file`);
    }
  }

  /** The root, with its own symlinks resolved, so comparisons are like-for-like. */
  private async rootPath(): Promise<string> {
    if (this.realRoot === null) {
      try {
        this.realRoot = await realpath(this.root);
      } catch (e) {
        throw new PathError(`host directory ${this.root} is not readable: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return this.realRoot;
  }

  /**
   * The host path for a VFS path, verified to be inside the root.
   *
   * Resolution walks as far as the path exists — a file being *created* has
   * no real path yet, so its nearest existing ancestor is what gets checked.
   * That is the ancestor a symlink would have to subvert.
   */
  private async hostPathOf(vfsPath: string): Promise<string> {
    const root = await this.rootPath();
    const relative = vfsPath === "/" ? "" : vfsPath.slice(1);
    const naive = relative === "" ? root : join(root, relative);

    let probe = naive;
    const unresolved: string[] = [];
    for (;;) {
      try {
        const real = await realpath(probe);
        const full = unresolved.length ? join(real, ...unresolved) : real;
        if (real !== root && !real.startsWith(root + sep)) {
          throw new PathError(
            `refusing ${vfsPath}: it resolves outside the host directory (${real}). ` +
              `Symlinks that leave the root are not followed.`,
          );
        }
        return full;
      } catch (e) {
        if (e instanceof PathError) throw e;
        const parent = resolve(probe, "..");
        if (parent === probe) {
          // Walked past the filesystem root without finding anything real.
          throw new PathError(`refusing ${vfsPath}: ${this.root} does not exist`);
        }
        unresolved.unshift(probe.slice(parent.length + 1));
        probe = parent;
      }
    }
  }
}

/** Put a file in place in one step, with the permissions it had. */
async function writeWhole(path: string, data: Uint8Array): Promise<void> {
  const unfinished = join(resolve(path, ".."), `.${randomUUID()}.unfinished`);
  const before = await stat(path).catch(() => null);
  try {
    const file = await open(unfinished, "wx");
    try {
      await file.writeFile(data);
      if (before) await file.chmod(before.mode & 0o7777);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(unfinished, path);
  } catch (e) {
    await rm(unfinished, { force: true });
    throw e;
  }
}

/**
 * Back an environment with a real directory that is written to directly.
 *
 * ```ts
 * const notes = liveDirectory("./notes");
 * await notes.write("/today.md", toBytes("Call Sam."));   // it is on disk now
 * ```
 */
export function liveDirectory(root: string): LiveDirectoryFs {
  return new LiveDirectoryFs(root);
}
