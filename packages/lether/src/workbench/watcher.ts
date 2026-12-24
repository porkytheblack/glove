/**
 * Changes made to a checkout from outside Lether: an editor saving a file, a
 * `git checkout` in another terminal.
 *
 * One recursive `fs.watch` on the root. Events under directories that are
 * never interesting (`node_modules`, `.git` internals other than HEAD) are
 * dropped as they arrive, so an install does not flood the queue; the rest
 * are batched, then filtered through the repository's ignore rules and
 * through what Lether knows it did itself.
 */
import { watch, type FSWatcher } from "node:fs";
import { basename, dirname, relative, sep } from "node:path";

export interface ExternalChange {
  kind: "files" | "branch";
  /** Changed paths, relative to the root, for `files`. */
  paths: string[];
  /** The branch checked out now, for `branch` (absent when HEAD is detached). */
  branch?: string;
  /** For `branch`: the branch before. */
  previous?: string;
  /** Paths left out of `paths` because the batch was too long. */
  more?: number;
}

export type ExternalChangeListener = (change: ExternalChange) => void;

export interface WatcherDeps {
  root: string;
  /** Absolute directories whose events are always dropped (Lether's state, when it is inside the root). */
  skip: string[];
  /** True when the change at `path` at time `at` was Lether's own doing. */
  isOwn: (path: string, at: number) => boolean | Promise<boolean>;
  /** The subset of paths the repository ignores. */
  ignored: (paths: string[]) => Promise<Set<string>>;
  /** The current branch, undefined when detached or not a repository. */
  branch: () => Promise<string | undefined>;
  /** Absolute path of the HEAD file, when it is outside the root (a worktree). */
  headFile?: () => Promise<string | undefined>;
  debounceMs: number;
  /** Lether's own git commands rewrite HEAD too; true while one of them is in its window. */
  ownWindow: (at: number) => boolean;
}

const NOISE = new Set(["node_modules", ".pnpm-store", ".turbo", ".next", ".nuxt", ".cache", ".parcel-cache", ".svelte-kit"]);
const MAX_PATHS = 200;

export class ChangeWatcher {
  private readonly listeners = new Set<ExternalChangeListener>();
  private watchers: FSWatcher[] = [];
  private pending = new Map<string, number>();
  private headTouched: number | undefined;
  private timer: NodeJS.Timeout | undefined;
  private firstPending: number | undefined;
  private lastBranch: string | undefined;
  private started: Promise<void> | undefined;
  private flushing: Promise<void> = Promise.resolve();
  private stopped = false;

  constructor(private readonly deps: WatcherDeps) {}

  subscribe(listener: ExternalChangeListener): () => void {
    this.listeners.add(listener);
    this.started ??= this.start();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.stop();
    };
  }

  /** Resolves once watching has begun, so a test knows a change will be seen. */
  ready(): Promise<void> {
    return this.started ?? Promise.resolve();
  }

  private async start(): Promise<void> {
    this.stopped = false;
    this.lastBranch = await this.deps.branch();
    if (this.stopped) return;
    const root = this.deps.root;
    try {
      const main = watch(root, { recursive: true, persistent: false }, (_event, name) => {
        if (name) this.note(String(name).split(sep).join("/"));
      });
      main.on("error", () => { /* the root went away; nothing more to report */ });
      this.watchers.push(main);
    } catch {
      return;
    }
    const head = await this.deps.headFile?.();
    if (head && !this.stopped) {
      try {
        const side = watch(dirname(head), { persistent: false }, (_event, name) => {
          if (name && String(name) === basename(head)) this.touchHead();
        });
        side.on("error", () => {});
        this.watchers.push(side);
      } catch { /* no branch events for this checkout */ }
    }
  }

  private note(path: string): void {
    const first = path.split("/", 1)[0]!;
    if (first === ".git") {
      if (path === ".git/HEAD") this.touchHead();
      return;
    }
    if (path.split("/").some((part) => NOISE.has(part))) return;
    const absolute = `${this.deps.root}/${path}`;
    if (this.deps.skip.some((dir) => absolute === dir || absolute.startsWith(dir + "/"))) return;
    this.pending.set(path, Date.now());
    this.schedule();
  }

  private touchHead(): void {
    this.headTouched = Date.now();
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped) return;
    this.firstPending ??= Date.now();
    clearTimeout(this.timer);
    // Debounced, but a steady stream still flushes every few debounce periods.
    const wait = Math.max(0, Math.min(this.deps.debounceMs, this.firstPending + this.deps.debounceMs * 4 - Date.now()));
    this.timer = setTimeout(() => {
      this.flushing = this.flushing.then(() => this.flush()).catch(() => undefined);
    }, wait);
    this.timer.unref?.();
  }

  private async flush(): Promise<void> {
    const batch = this.pending;
    const head = this.headTouched;
    this.pending = new Map();
    this.headTouched = undefined;
    this.firstPending = undefined;
    if (this.stopped) return;

    if (head !== undefined) {
      const branch = await this.deps.branch();
      if (branch !== this.lastBranch) {
        const previous = this.lastBranch;
        this.lastBranch = branch;
        if (!this.deps.ownWindow(head)) {
          this.emit({ kind: "branch", paths: [], ...(branch ? { branch } : {}), ...(previous ? { previous } : {}) });
        }
      }
    }

    const external: string[] = [];
    for (const [path, at] of batch) if (!(await this.deps.isOwn(path, at))) external.push(path);
    if (!external.length) return;
    const ignored = await this.deps.ignored(external);
    const paths = external.filter((path) => !ignored.has(path)).sort();
    if (!paths.length || this.stopped) return;
    this.emit({
      kind: "files", paths: paths.slice(0, MAX_PATHS),
      ...(paths.length > MAX_PATHS ? { more: paths.length - MAX_PATHS } : {}),
    });
  }

  private emit(change: ExternalChange): void {
    for (const listener of [...this.listeners]) {
      try { listener(change); } catch { /* one listener cannot stop the others */ }
    }
  }

  /** Wait for any batch in progress to be delivered. */
  async settle(): Promise<void> {
    await this.flushing;
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const watcher of this.watchers) watcher.close();
    this.watchers = [];
    this.pending.clear();
    this.started = undefined;
  }

  close(): void {
    this.listeners.clear();
    this.stop();
  }
}

/** A path under `root`, relative and with forward slashes, or undefined when outside it. */
export function inside(root: string, absolute: string): string | undefined {
  const rel = relative(root, absolute);
  if (!rel || rel.startsWith("..") || rel.startsWith(sep)) return undefined;
  return rel.split(sep).join("/");
}
