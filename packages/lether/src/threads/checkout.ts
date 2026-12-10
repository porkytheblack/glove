/**
 * A thread's own checkout, seen through the session's contract.
 *
 * Tools, the gateway, the context block and the completion gate all take a
 * `Session` and read the working tree, the evidence and what was read through
 * it. A child that works in a worktree needs all of that to mean its own
 * checkout, while the ledger, the thread registry, hooks, permissions, usage
 * and the turn records stay the session's. So the view is the session itself
 * with the checkout-bound parts replaced: everything not replaced here reads
 * through to the one session object.
 */
import { treeDiff } from "../diff.js";
import { EvidenceStore, type Evidence } from "../evidence.js";
import type { Checkpoint, Rewind, Session } from "../session.js";
import type { HostWorkbench } from "../workbench.js";

/** What a checkout view keeps that is not on disk, for a later process. */
export interface CheckoutSnapshot {
  evidence: Evidence[];
  /** Path to the hash of the content last read or written there. */
  reads: Record<string, string>;
  focus: string[];
  checkpoints: Checkpoint[];
  startTree?: string;
  cwd: string;
  mutations: number;
}

/**
 * Evidence recorded in a worktree. Its ids carry the thread (`th_2.E1`) so
 * they cannot be mistaken for the session's own, and it is a separate store
 * so nothing recorded there is a cache hit for another checkout, even one
 * whose tree oid is the same: files git ignores (installed dependencies,
 * build output) differ between checkouts, and the oid does not see them.
 */
export class CheckoutEvidence extends EvidenceStore {
  /** The highest number among this store's ids: a new record is numbered after it. */
  private last = 0;

  constructor(private readonly prefix: string, saved: ReadonlyArray<Evidence> = []) {
    super();
    // Each saved record keeps the id (and time) it had; ids that later records point at stay valid.
    for (const record of saved) {
      const stored = super.record({ ...record });
      stored.id = record.id;
      this.last = Math.max(this.last, this.numberOf(record.id));
    }
  }

  override record(evidence: Omit<Evidence, "id" | "at"> & { at?: string }): Evidence {
    const stored = super.record(evidence);
    stored.id = `${this.prefix}E${++this.last}`;
    return stored;
  }

  private numberOf(id: string): number {
    const match = /E(\d+)$/.exec(id.startsWith(this.prefix) ? id.slice(this.prefix.length) : id);
    return match ? Number(match[1]) : 0;
  }
}

export interface CheckoutView extends Session {
  /** The thread whose checkout this is. */
  readonly checkoutThread: string;
  checkoutSnapshot(): CheckoutSnapshot;
}

/**
 * The session as `thread` sees it when its tools act on `bench`. The tree
 * oid is read one call at a time through the bench's own private index, so
 * two checkouts never share an index and never wait for each other.
 */
export function checkoutView(session: Session, thread: string, bench: HostWorkbench, saved?: CheckoutSnapshot): CheckoutView {
  const evidence = new CheckoutEvidence(`${thread}.`, saved?.evidence);
  const reads = new Map(Object.entries(saved?.reads ?? {}));
  const focus = [...(saved?.focus ?? [])];
  const checkpoints: Checkpoint[] = (saved?.checkpoints ?? []).map((checkpoint) => ({ ...checkpoint }));
  let mutations = saved?.mutations ?? 0;
  let cache: string | undefined;
  let start = saved?.startTree;
  let queue: Promise<unknown> = Promise.resolve();
  if (saved?.cwd) {
    try { bench.setCwd(saved.cwd); } catch { /* the directory is gone; start at the root */ }
  }

  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };
  const tree = (fresh = false): Promise<string> => serial(async () => {
    if (fresh || cache === undefined) cache = await bench.treeOid();
    start ??= cache;
    return cache;
  });

  const view = Object.create(session) as CheckoutView;
  const own: Record<string, unknown> = {
    checkoutThread: thread,
    workbench: bench,
    evidence,
    tree,
    async treeAtStart() {
      if (start === undefined) await tree();
      return start!;
    },
    touched() {
      cache = undefined;
      mutations++;
    },
    noteRead(path: string, hash: string) {
      reads.set(path, hash);
      view.noteFocus(path);
    },
    readHash: (path: string) => reads.get(path),
    noteFocus(path: string) {
      const at = focus.indexOf(path);
      if (at >= 0) focus.splice(at, 1);
      focus.push(path);
      if (focus.length > 12) focus.shift();
    },
    focusSet: () => focus,
    async checkpointBefore(by: string, tool: string): Promise<Checkpoint | undefined> {
      if (!session.firstChangeOfTurn(by)) return undefined;
      // Taken in the queue: the checkpoint reads the tree through the same private index.
      return serial(async () => {
        const id = `${thread}.C${checkpoints.length + 1}`;
        try {
          // Its own ref: the worktree shares the repository's refs with the main checkout.
          const recorded = await bench.checkpoint(`${id}: before ${tool} in ${by}`, `${session.id}-${thread}`);
          const checkpoint: Checkpoint = { id, thread: by, tool, tree: recorded.tree, commit: recorded.commit, at: new Date().toISOString() };
          checkpoints.push(checkpoint);
          return checkpoint;
        } catch {
          return undefined;
        }
      });
    },
    checkpoints: () => checkpoints,
    async rewind(id: string, options: { dryRun?: boolean } = {}): Promise<Rewind> {
      const checkpoint = checkpoints.find((entry) => entry.id === id);
      if (!checkpoint) throw new Error(`There is no checkpoint ${id} in this worktree. Known: ${checkpoints.map((entry) => entry.id).join(", ") || "none"}.`);
      if (options.dryRun) {
        const now = await tree(true);
        return { checkpoint: { ...checkpoint }, changes: await bench.changedBetween(now, checkpoint.tree), diff: await treeDiff(bench, now, checkpoint.tree), applied: false };
      }
      // One section, as in the session's own rewind: the tree as it is becomes a checkpoint
      // before the files are put back, so the rewind can be undone.
      const result = await serial(async (): Promise<Rewind> => {
        const now = await bench.treeOid();
        cache = now;
        start ??= now;
        const changes = await bench.changedBetween(now, checkpoint.tree);
        const diff = await treeDiff(bench, now, checkpoint.tree);
        if (now === checkpoint.tree) return { checkpoint: { ...checkpoint }, changes, diff, applied: false };
        let undo = checkpoints.at(-1);
        if (undo?.tree !== now) {
          const undoId = `${thread}.C${checkpoints.length + 1}`;
          const recorded = await bench.checkpoint(`${undoId}: before rewind to ${checkpoint.id}`, `${session.id}-${thread}`);
          undo = { id: undoId, thread, tool: "rewind", tree: recorded.tree, commit: recorded.commit, at: new Date().toISOString() };
          checkpoints.push(undo);
        }
        await bench.restore(checkpoint.tree);
        return { checkpoint: { ...checkpoint }, changes, diff, applied: true, undo: { ...undo! } };
      });
      if (result.applied) view.touched();
      return result;
    },
    checkoutSnapshot(): CheckoutSnapshot {
      return {
        evidence: evidence.toJSON(),
        reads: Object.fromEntries(reads),
        focus: [...focus],
        checkpoints: checkpoints.map((checkpoint) => ({ ...checkpoint })),
        ...(start !== undefined ? { startTree: start } : {}),
        cwd: bench.cwd,
        mutations,
      };
    },
  };
  for (const [key, value] of Object.entries(own)) Object.defineProperty(view, key, { value, enumerable: true });
  Object.defineProperty(view, "mutations", { get: () => mutations, set: (value: number) => { mutations = value; }, enumerable: true });
  return view;
}
