/**
 * A copy-on-write filesystem backed by a real host directory.
 *
 * Reads fall through to disk; writes and deletes land in an in-memory
 * overlay; nothing on the host changes until the host calls `commit()`.
 *
 * Two things this buys that `InMemoryFs` cannot:
 *
 * 1. **A real corpus without a thousand `mount()` calls.** Pointing the
 *    environment at a directory of a thousand documents currently means a
 *    thousand round-trips and a full second copy in memory, with every byte
 *    counted against `maxVfsBytes`. Here the base is read on demand.
 * 2. **The agent cannot damage the source.** Everything it writes is an
 *    overlay entry until a human commits it. That is the property that makes
 *    an agent safe to point at real data, and it is why `commit()` is
 *    explicit rather than a default.
 *
 * What is on disk is read and written through `LiveDirectoryFs`, which keeps
 * every access inside the root and refuses links that lead out of it.
 *
 * ## One environment per directory
 *
 * Two environments opened over the same host directory will corrupt each
 * other, quietly. Each keeps its own `VersionStore` in memory but writes it
 * to the same `/.env/versions/index.json`, and blob ids come from a
 * per-environment counter — so both allocate `v1`, `v2`, `v3`, and each one's
 * `undo` eventually restores the other's content. The tree looks fine
 * throughout; only the history is wrong.
 *
 * There is no locking here to prevent it, because the fix is structural: give
 * each environment its own directory (or its own subdirectory of a shared
 * root) and commit them separately. `cachedRemote` documents the same rule
 * for key prefixes and it holds for the same reason.
 */
import type { Vfs, VfsEntry, VfsStat } from "../types";
import { PathError, ancestors, normalizePath } from "../paths";
import { LiveDirectoryFs } from "./livedir";

interface OverlayFile {
  data: Uint8Array;
  mtime: number;
}

export interface HostDirectoryOptions {
  /**
   * `"cow"` (default) keeps every write in memory until `commit()`.
   * `"readonly"` refuses writes outright — for pointing an agent at data it
   * should only ever read.
   */
  mode?: "cow" | "readonly";
}

export class HostDirectoryFs implements Vfs {
  /** VFS path → new content. */
  private overlay = new Map<string, OverlayFile>();
  /**
   * VFS paths deleted in the overlay; reads must not fall through to them.
   * One stays when something new is put there, because the new thing isn't
   * what the base has: a directory that was removed and made again is empty.
   */
  private tombstones = new Set<string>();
  /** Directories created in the overlay (the base's own are found on disk). */
  private overlayDirs = new Set<string>(["/"]);
  /** Invalidated by every mutation — see `totalSize`. */
  private sizeCache: number | null = null;
  /** The directory as it is on disk. */
  private readonly base: LiveDirectoryFs;

  constructor(
    root: string,
    private readonly options: HostDirectoryOptions = {},
  ) {
    this.base = new LiveDirectoryFs(root);
  }

  private get readOnly(): boolean {
    return this.options.mode === "readonly";
  }

  private refuseIfReadOnly(op: string, path: string): void {
    if (this.readOnly) {
      throw new PathError(`cannot ${op} ${path}: this environment is backed by a read-only host directory`);
    }
  }

  /** Is this path shadowed by a delete in the overlay (directly or by a parent)? */
  private deleted(p: string): boolean {
    if (this.tombstones.has(p)) return true;
    for (const t of this.tombstones) {
      if (p.startsWith(t === "/" ? "/" : `${t}/`)) return true;
    }
    return false;
  }

  async read(path: string): Promise<Uint8Array> {
    const p = normalizePath(path);
    const staged = this.overlay.get(p);
    if (staged) return staged.data;
    if (this.deleted(p)) throw new PathError(`no such file: ${p}`);
    return this.base.read(p);
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const p = normalizePath(path);
    this.refuseIfReadOnly("write", p);
    if ((await this.stat(p))?.kind === "dir") throw new PathError(`cannot write ${p}: it is a directory`);
    for (const a of ancestors(p)) {
      if ((await this.stat(a))?.kind === "file") throw new PathError(`cannot write ${p}: ${a} is a file`);
      this.overlayDirs.add(a);
    }
    // Read BEFORE the overlay is updated, so this is what the path held.
    const previous = (await this.stat(p))?.size ?? 0;
    this.overlay.set(p, { data, mtime: Date.now() });
    this.adjustSize(data.byteLength - previous);
  }

  async rm(path: string): Promise<void> {
    const p = normalizePath(path);
    this.refuseIfReadOnly("remove", p);
    if (p === "/") throw new PathError(`cannot remove the root directory`);
    const current = await this.stat(p);
    if (!current) throw new PathError(`no such file or directory: ${p}`);

    if (current.kind === "dir") {
      const prefix = `${p}/`;
      for (const key of [...this.overlay.keys()]) if (key.startsWith(prefix)) this.overlay.delete(key);
      for (const d of [...this.overlayDirs]) if (d === p || d.startsWith(prefix)) this.overlayDirs.delete(d);
      // A subtree hides base files whose sizes are not known from here.
      this.sizeCache = null;
    } else {
      this.overlay.delete(p);
      this.adjustSize(-current.size);
    }
    // The tombstone shadows whatever the base still has at that path.
    this.tombstones.add(p);
  }

  async mkdir(path: string): Promise<void> {
    const p = normalizePath(path);
    this.refuseIfReadOnly("mkdir", p);
    if ((await this.stat(p))?.kind === "file") throw new PathError(`cannot mkdir ${p}: it is a file`);
    for (const a of ancestors(p)) {
      if ((await this.stat(a))?.kind === "file") throw new PathError(`cannot mkdir ${p}: ${a} is a file`);
      this.overlayDirs.add(a);
    }
    this.overlayDirs.add(p);
  }

  async exists(path: string): Promise<boolean> {
    return (await this.stat(path)) !== null;
  }

  async stat(path: string): Promise<VfsStat | null> {
    const p = normalizePath(path);
    const staged = this.overlay.get(p);
    if (staged) return { kind: "file", size: staged.data.byteLength, mtime: staged.mtime };
    if (this.overlayDirs.has(p)) return { kind: "dir", size: 0, mtime: 0 };
    return this.deleted(p) ? null : this.base.stat(p);
  }

  async list(path: string): Promise<VfsEntry[]> {
    const p = normalizePath(path);
    const current = await this.stat(p);
    if (!current) throw new PathError(`no such directory: ${p}`);
    if (current.kind === "file") throw new PathError(`not a directory: ${p}`);

    const prefix = p === "/" ? "/" : `${p}/`;
    const seen = new Map<string, VfsEntry>();

    // The base, unless shadowed. A directory that exists only in the overlay
    // has nothing on disk.
    if (!this.deleted(p) && (await this.base.stat(p))?.kind === "dir") {
      for (const entry of await this.base.list(p)) {
        if (!this.deleted(`${prefix}${entry.name}`)) seen.set(entry.name, entry);
      }
    }

    // The overlay wins.
    for (const [f, node] of this.overlay) {
      if (!f.startsWith(prefix)) continue;
      const rest = f.slice(prefix.length);
      if (!rest.includes("/")) seen.set(rest, { name: rest, kind: "file", size: node.data.byteLength });
    }
    for (const d of this.overlayDirs) {
      if (d === p || !d.startsWith(prefix)) continue;
      const rest = d.slice(prefix.length);
      const name = rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : rest;
      if (!seen.has(name)) seen.set(name, { name, kind: "dir", size: 0 });
    }

    return [...seen.values()].sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1,
    );
  }

  async files(): Promise<string[]> {
    const base = (await this.base.exists("/")) ? (await this.base.files()).filter((f) => !this.deleted(f)) : [];
    return [...new Set([...base, ...this.overlay.keys()])].sort();
  }

  /**
   * Total bytes, cached.
   *
   * Every guarded write asks for this, and answering it means walking the
   * whole base tree — which on a directory of a thousand documents turns
   * every write into a full traversal.
   *
   * So the cache is *adjusted* rather than invalidated. A write knows exactly
   * what it changed: the new byte count minus whatever stood at that path,
   * which is one `stat` (an overlay lookup, or a single `fs.stat`) and not a
   * walk. Measured over 1000 writes against a 500-file base: 137ms per write
   * before, because each one re-walked and re-statted the corpus.
   *
   * Removing a *directory* is the one case still left to a re-walk — the
   * sizes of the base files it shadows are not known without looking — and
   * that is rare enough to pay for honestly rather than track approximately.
   */
  async totalSize(): Promise<number> {
    if (this.sizeCache !== null) return this.sizeCache;
    let total = 0;
    for (const f of await this.files()) total += (await this.stat(f))?.size ?? 0;
    this.sizeCache = total;
    return total;
  }

  /** Fold a known byte change into the cache, if one is being kept. */
  private adjustSize(delta: number): void {
    if (this.sizeCache !== null) this.sizeCache = Math.max(0, this.sizeCache + delta);
  }

  // ------------------------------------------------------------ host doors

  /** What the overlay currently holds, without writing any of it. */
  pending(): { written: string[]; removed: string[] } {
    const removed = [...this.tombstones].filter((t) => !this.overlay.has(t));
    return { written: [...this.overlay.keys()].sort(), removed: removed.sort() };
  }

  /**
   * Apply the overlay to the host directory. Returns what changed.
   *
   * Deletes are applied before writes: a path that was removed and then
   * written again must end up present, and applying them the other way round
   * would leave it gone.
   *
   * ## Why this clears entry by entry rather than `overlay.clear()`
   *
   * A commit is a sequence of awaited disk operations, and the environment
   * keeps accepting writes throughout — a host calls `commit()` on a Save
   * button while a `run_script` is still writing `/out`. Clearing the whole
   * overlay at the end therefore discards every write that arrived *during*
   * the commit: writes the environment accepted, version-recorded, and
   * reported to the model as successful, gone from disk and from the VFS
   * view alike, with no error anywhere.
   *
   * So each entry is removed only if it is still the same object this commit
   * wrote. A write that landed mid-commit has replaced it, and survives to
   * the next one. Same for tombstones: only the ones this commit applied are
   * dropped.
   */
  async commit(): Promise<{ written: string[]; removed: string[] }> {
    if (this.readOnly) throw new PathError(`cannot commit: this environment is backed by a read-only host directory`);
    const removed: string[] = [];
    const appliedTombstones: string[] = [];
    for (const t of [...this.tombstones].sort()) {
      const rewritten = this.overlay.has(t);
      const base = await this.base.stat(t);
      // A file that was written again is replaced by the write below. A
      // directory has to make room for it.
      if (base && !(rewritten && base.kind === "file")) {
        await this.base.rm(t);
        if (base.kind === "dir" && this.overlayDirs.has(t)) await this.base.mkdir(t);
      }
      appliedTombstones.push(t);
      if (!rewritten) removed.push(t);
    }
    const written: string[] = [];
    const applied: Array<[string, OverlayFile]> = [];
    for (const [p, node] of [...this.overlay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      await this.base.write(p, node.data);
      applied.push([p, node]);
      written.push(p);
    }
    for (const [p, node] of applied) {
      if (this.overlay.get(p) === node) this.overlay.delete(p);
    }
    // The overlay's bytes were already counted; committing only moves them
    // from memory to disk, so the total does not change.
    for (const t of appliedTombstones) {
      // A path re-deleted during the commit wants the same outcome this
      // commit already produced, so dropping it is right either way. A path
      // deleted for the FIRST time during the commit was never in this list.
      this.tombstones.delete(t);
    }
    this.sizeCache = null;
    return { written, removed };
  }

  /** Throw the overlay away. The host directory was never touched. */
  discard(): void {
    this.overlay.clear();
    this.tombstones.clear();
    this.overlayDirs = new Set<string>(["/"]);
    this.sizeCache = null;
  }
}

/**
 * Back an environment with a real host directory, copy-on-write.
 *
 * ```ts
 * const disk = hostDirectory("./workspace");
 * const env = await createWorkingEnvironment({ filesystem: disk });
 * // … agent works; the directory on disk is untouched …
 * await disk.commit();   // or disk.discard()
 * ```
 */
export function hostDirectory(root: string, options?: HostDirectoryOptions): HostDirectoryFs {
  return new HostDirectoryFs(root, options);
}
