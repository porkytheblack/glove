/**
 * The session: the state every tool and thread of one Lether run shares.
 */
import { EvidenceStore, detectCheckProfile, type CheckProfile, type Evidence } from "./evidence.js";
import { HookBus } from "./hooks.js";
import { Ledger, type Acceptance, type LedgerSnapshot } from "./ledger.js";
import { PermissionPolicy, type CallDescriptor, type Mode, type Rules, type Verdict } from "./permissions.js";
import { ThreadRegistry, type LetherThread, type ThreadLimits, type ThreadMessage } from "./threads.js";
import { HostWorkbench } from "./workbench.js";

/** Asked when a call needs a person's approval. Resolve true to let it run. */
export type Approver = (request: { thread: string; call: CallDescriptor; input: unknown; verdict: Verdict }) => boolean | Promise<boolean>;

/** Everything a session knows that is not on disk in the checkout, as plain data. */
export interface SessionSnapshot {
  version: 1;
  ledger: LedgerSnapshot;
  evidence: Evidence[];
  threads: { threads: LetherThread[]; messages: ThreadMessage[] };
  /** Path to the hash of the content last read or written there. */
  reads: Record<string, string>;
  focus: string[];
  /** The root thread's shell directory, relative to the project root. */
  cwd: string;
  startTree?: string;
  mutations: number;
}

export interface SessionOptions {
  root: string;
  stateDir?: string;
  mode?: Mode;
  rules?: Rules;
  /** Absent means nobody can approve: a call that would ask is refused. */
  approve?: Approver;
  hooks?: HookBus;
  /** Check commands that override what the manifests say. */
  checks?: CheckProfile;
  threads?: Partial<ThreadLimits>;
  /** Continue a session saved with `Session.toJSON()`, in a new process. */
  restore?: SessionSnapshot;
  /** Acceptance for a task added with none. Default: the profile's test check, when there is one. */
  defaultAcceptance?: (profile: CheckProfile) => Acceptance[];
}

export class Session {
  readonly workbench: HostWorkbench;
  readonly evidence: EvidenceStore;
  readonly hooks: HookBus;
  readonly policy: PermissionPolicy;
  readonly threads: ThreadRegistry;
  readonly ledger: Ledger;
  readonly root: LetherThread;
  readonly profile: CheckProfile;
  readonly approve: Approver | undefined;
  /** Path to the hash of the content a thread last read or wrote there. */
  private readonly reads = new Map<string, string>();
  /** Files recently read or changed, newest last. */
  private readonly focus: string[] = [];
  private treeCache: string | undefined;
  private treeQueue: Promise<unknown> = Promise.resolve();
  private readonly benches = new Map<string, HostWorkbench>();
  /** The tree when the session started. */
  private startTree: string | undefined;
  /** How many tool calls changed, or may have changed, the tree. */
  mutations = 0;

  constructor(options: SessionOptions) {
    this.workbench = new HostWorkbench({ root: options.root, ...(options.stateDir ? { stateDir: options.stateDir } : {}) });
    this.hooks = options.hooks ?? new HookBus();
    this.approve = options.approve;
    this.policy = new PermissionPolicy({ ...(options.rules ? { rules: options.rules } : {}), mode: options.mode ?? "default", headless: !options.approve });
    const saved = options.restore;
    this.threads = saved ? ThreadRegistry.from(saved.threads, options.threads) : new ThreadRegistry(options.threads);
    const savedRoot = this.threads.rootThread();
    if (savedRoot) {
      // The checkout may have moved, and the mode is this process's to choose.
      savedRoot.checkout = this.workbench.root;
      savedRoot.mode = this.policy.mode;
    }
    this.root = savedRoot ?? this.threads.createRoot({ checkout: this.workbench.root, mode: this.policy.mode });
    this.evidence = saved ? EvidenceStore.from(saved.evidence) : new EvidenceStore();
    this.profile = detectCheckProfile(this.workbench.root, options.checks);
    const defaults = options.defaultAcceptance ?? ((profile: CheckProfile) => (profile.test ? [{ kind: "check", check: "test" } as const] : []));
    const deps = {
      evidenceFor: async (acceptance: Acceptance) => this.evidence.satisfies(acceptance, await this.tree()),
      defaultAcceptance: () => defaults(this.profile),
      mayActFor: (actor: string, owner: string) => actor === owner || this.threads.isAncestor(actor, owner),
    };
    this.ledger = saved ? Ledger.from(saved.ledger, deps) : new Ledger(deps);
    this.ledger.onChange(() => this.threads.noteProgress());
    if (saved) {
      for (const [path, hash] of Object.entries(saved.reads)) this.reads.set(path, hash);
      this.focus.push(...saved.focus);
      this.startTree = saved.startTree;
      this.mutations = saved.mutations;
      try { this.workbench.setCwd(saved.cwd); } catch { /* the directory is gone; start at the root */ }
    }
  }

  /** The session as plain data, for `restore` in another process. Conversations are the stores' to keep. */
  toJSON(): SessionSnapshot {
    return {
      version: 1,
      ledger: this.ledger.toJSON(),
      evidence: this.evidence.toJSON(),
      threads: this.threads.toJSON(),
      reads: Object.fromEntries(this.reads),
      focus: [...this.focus],
      cwd: this.workbench.cwd,
      ...(this.startTree !== undefined ? { startTree: this.startTree } : {}),
      mutations: this.mutations,
    };
  }

  /**
   * The working tree's oid. Cached until a tool reports a change; `fresh`
   * reads it again. Reads run one at a time: they share one git index.
   */
  tree(fresh = false): Promise<string> {
    const next = this.treeQueue.then(async () => {
      if (fresh || this.treeCache === undefined) this.treeCache = await this.workbench.treeOid();
      this.startTree ??= this.treeCache;
      return this.treeCache;
    });
    this.treeQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * The workbench a thread's tools use. Every thread has its own working
   * directory; the root's is the session's.
   */
  workbenchFor(thread: LetherThread): HostWorkbench {
    if (thread.depth === 0) return this.workbench;
    let bench = this.benches.get(thread.id);
    if (!bench) {
      bench = new HostWorkbench({ root: thread.checkout, stateDir: this.workbench.stateDir });
      this.benches.set(thread.id, bench);
    }
    return bench;
  }

  /** The tree at the first look, for "what changed in this run". */
  async treeAtStart(): Promise<string> {
    if (this.startTree === undefined) await this.tree();
    return this.startTree!;
  }

  /** A tool changed, or may have changed, files. */
  touched(): void {
    this.treeCache = undefined;
    this.mutations++;
  }

  noteRead(path: string, hash: string): void {
    this.reads.set(path, hash);
    this.noteFocus(path);
  }

  readHash(path: string): string | undefined {
    return this.reads.get(path);
  }

  noteFocus(path: string): void {
    const at = this.focus.indexOf(path);
    if (at >= 0) this.focus.splice(at, 1);
    this.focus.push(path);
    if (this.focus.length > 12) this.focus.shift();
  }

  focusSet(): ReadonlyArray<string> {
    return this.focus;
  }

  /** The policy a thread runs under: the session's rules in the thread's mode. */
  policyFor(thread: LetherThread): PermissionPolicy {
    return thread.mode === this.policy.mode ? this.policy : this.policy.withMode(thread.mode);
  }
}
