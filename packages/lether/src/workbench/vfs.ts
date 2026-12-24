/**
 * The checkout as a glove-vfs `Vfs`: writes go straight to disk, so a test
 * runner started by the shell sees them at once (glove-vfs's `hostDirectory`
 * keeps writes in an overlay until commit, which a coding agent cannot use).
 */
import { lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { AccessError, PathError, accessFor, normalizePath, withAccess, type AccessPolicy, type Vfs, type VfsEntry, type VfsStat } from "glove-vfs";
import { physicalPath, rootRelative, within } from "../physical.js";
import type { HostWorkbench } from "../workbench.js";

/**
 * The default fence for a checkout: no reads (or writes) of `.env` files,
 * key and credential files, or git's internals. `.env.example` and its kind
 * stay readable. Writes outside the checkout need no rule: the tree has no
 * path outside it, and links that lead out are refused below.
 */
export const DEFAULT_WORKBENCH_ACCESS: AccessPolicy = {
  default: "write",
  rules: [
    { path: "/**/.env", access: "none", note: "environment files hold secrets" },
    { path: "/**/.env.*", access: "none", note: "environment files hold secrets" },
    { path: "/**/.env.example", access: "read" },
    { path: "/**/.env.sample", access: "read" },
    { path: "/**/.env.template", access: "read" },
    { path: "/**/*.pem", access: "none", note: "key file" },
    { path: "/**/*.key", access: "none", note: "key file" },
    { path: "/**/*.p12", access: "none", note: "key file" },
    { path: "/**/*.pfx", access: "none", note: "key file" },
    { path: "/**/id_rsa*", access: "none", note: "key file" },
    { path: "/**/id_ed25519*", access: "none", note: "key file" },
    { path: "/**/id_ecdsa*", access: "none", note: "key file" },
    { path: "/**/.npmrc", access: "none", note: "may hold a registry token" },
    { path: "/**/.pypirc", access: "none", note: "may hold a registry token" },
    { path: "/**/.netrc", access: "none", note: "holds passwords" },
    { path: "/.git", access: "none", note: "git internals; use git commands" },
    { path: "/**/.git/**", access: "none", note: "git internals; use git commands" },
  ],
};

export class WorkbenchFs implements Vfs {
  private readonly root: string;

  /**
   * `fence`: the access policy `withAccess` applies by name, applied here
   * again to where a link leads, so `notes.txt` linked to `.env` is not a
   * way round it.
   */
  constructor(root: string, private readonly bench?: HostWorkbench, private readonly fence?: AccessPolicy) {
    this.root = realpathSync(root);
  }

  /** Where a host path really leads, as a virtual path; undefined when it leads nowhere inside. */
  private physicalVirtual(host: string, followFinal = true): string | undefined {
    const physical = followFinal ? physicalPath(host) : (() => {
      const parent = physicalPath(dirname(host));
      return parent === undefined ? undefined : join(parent, basename(host));
    })();
    if (physical === undefined || !within(this.root, physical)) return undefined;
    const relative = rootRelative(this.root, physical);
    return relative === "." ? "/" : `/${relative}`;
  }

  /** Refuse an operation whose path leads, through a link, to one the fence keeps from it. */
  private fenced(path: string, host: string, need: "read" | "write", op: string, followFinal = true): void {
    if (!this.fence) return;
    const named = normalizePath(path);
    const real = this.physicalVirtual(host, followFinal);
    if (real === undefined || real === named) return;
    const access = accessFor(this.fence, real);
    if (access === "none" || (need === "write" && access === "read")) {
      throw new AccessError(`cannot ${op} ${named}: it leads through a link to ${real}, which is ${access === "none" ? "not readable" : "read-only"} under this filesystem's access policy`);
    }
  }

  /** The host path for a virtual path, refusing any that leaves the root, through a link or otherwise. */
  private async host(path: string, options: { followFinal?: boolean } = {}): Promise<string> {
    const p = normalizePath(path);
    const absolute = p === "/" ? this.root : join(this.root, ...p.slice(1).split("/"));
    const within = (candidate: string) => candidate === this.root || candidate.startsWith(this.root + sep);
    // The nearest existing ancestor is what a link would have to subvert.
    let probe = options.followFinal === false ? dirname(absolute) : absolute;
    for (;;) {
      try {
        const real = await realpath(probe);
        if (!within(real)) throw new PathError(`${p} leaves the checkout through a link`);
        break;
      } catch (cause) {
        if (cause instanceof PathError) throw cause;
        if (probe === this.root) break;
        probe = dirname(probe);
      }
    }
    return absolute;
  }

  async read(path: string): Promise<Uint8Array> {
    const host = await this.host(path);
    this.fenced(path, host, "read", "read");
    return new Uint8Array(await readFile(host));
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const host = await this.host(path);
    if (host === this.root) throw new PathError("cannot write to the root directory");
    this.fenced(path, host, "write", "write");
    await mkdir(dirname(host), { recursive: true });
    // A dangling link at the target would otherwise be followed on write.
    const existing = await lstat(host).catch(() => undefined);
    if (existing?.isSymbolicLink()) throw new PathError(`${normalizePath(path)} is a link; write to its target instead`);
    this.bench?.noteOwnWrite(host, data);
    await writeFile(host, data);
  }

  async rm(path: string): Promise<void> {
    const p = normalizePath(path);
    if (p === "/") throw new PathError("cannot remove the root directory");
    // The link itself is removed, never what it points to.
    const host = await this.host(p, { followFinal: false });
    this.fenced(p, host, "write", "rm", false);
    this.bench?.noteOwnWrite(host, null);
    await rm(host, { recursive: true, force: true });
  }

  async mkdir(path: string): Promise<void> {
    const host = await this.host(path);
    this.fenced(path, host, "write", "mkdir");
    await mkdir(host, { recursive: true });
  }

  async exists(path: string): Promise<boolean> {
    return (await this.stat(path)) !== null;
  }

  async stat(path: string): Promise<VfsStat | null> {
    const host = await this.host(path);
    // What a link names is as invisible through the link as by its own name.
    try { this.fenced(path, host, "read", "stat"); } catch { return null; }
    try {
      const info = await stat(host);
      return { kind: info.isDirectory() ? "dir" : "file", size: info.isDirectory() ? 0 : info.size, mtime: info.mtimeMs };
    } catch {
      return null;
    }
  }

  async list(path: string): Promise<VfsEntry[]> {
    const p = normalizePath(path);
    const host = await this.host(p);
    const info = await stat(host).catch(() => undefined);
    if (!info) throw new PathError(`no such directory: ${p}`);
    if (!info.isDirectory()) throw new PathError(`not a directory: ${p}`);
    const out: VfsEntry[] = [];
    for (const entry of await readdir(host, { withFileTypes: true })) {
      const child = join(host, entry.name);
      if (entry.isSymbolicLink()) {
        // A link is listed by what it points to, and only when that is inside.
        const real = await realpath(child).catch(() => undefined);
        if (!real || !(real === this.root || real.startsWith(this.root + sep))) continue;
        if (this.fence && accessFor(this.fence, `/${rootRelative(this.root, real)}`) === "none") continue;
      }
      const target = await stat(child).catch(() => undefined);
      if (!target) continue;
      out.push({ name: entry.name, kind: target.isDirectory() ? "dir" : "file", size: target.isDirectory() ? 0 : target.size });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async files(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (dir: string, virtual: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        // Linked directories are not descended: a cycle would never end.
        if (entry.isSymbolicLink()) continue;
        const child = virtual === "/" ? `/${entry.name}` : `${virtual}/${entry.name}`;
        if (entry.isDirectory()) await walk(join(dir, entry.name), child);
        else if (entry.isFile()) out.push(child);
      }
    };
    await walk(this.root, "/");
    return out.sort();
  }

  async totalSize(): Promise<number> {
    let total = 0;
    for (const file of await this.files()) total += (await this.stat(file))?.size ?? 0;
    return total;
  }
}

/**
 * A `Vfs` over a checkout, writing through to disk. Given a `HostWorkbench`,
 * its writes are Lether's own to the change watcher. Pass `access: false` for
 * the bare tree; by default `DEFAULT_WORKBENCH_ACCESS` fences it.
 */
export function workbenchFs(checkout: HostWorkbench | string, options: { access?: AccessPolicy | false } = {}): Vfs {
  const access = options.access === false ? undefined : options.access ?? DEFAULT_WORKBENCH_ACCESS;
  const fs = typeof checkout === "string" ? new WorkbenchFs(checkout, undefined, access) : new WorkbenchFs(checkout.root, checkout, access);
  return access ? withAccess(fs, access) : fs;
}
