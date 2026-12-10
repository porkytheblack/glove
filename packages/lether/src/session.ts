/**
 * The session: the state every tool and thread of one Lether run shares.
 */
import { EvidenceStore, detectCheckProfile, type CheckProfile } from "./evidence.js";
import { HookBus } from "./hooks.js";
import { Ledger, type Acceptance } from "./ledger.js";
import { PermissionPolicy, type CallDescriptor, type Mode, type Rules, type Verdict } from "./permissions.js";
import { ThreadRegistry, type LetherThread, type ThreadLimits } from "./threads.js";
import { HostWorkbench } from "./workbench.js";

/** Asked when a call needs a person's approval. Resolve true to let it run. */
export type Approver = (request: { thread: string; call: CallDescriptor; input: unknown; verdict: Verdict }) => boolean | Promise<boolean>;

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
  /** Acceptance for a task added with none. Default: the profile's test check, when there is one. */
  defaultAcceptance?: (profile: CheckProfile) => Acceptance[];
}

export class Session {
  readonly workbench: HostWorkbench;
  readonly evidence = new EvidenceStore();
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
    this.threads = new ThreadRegistry(options.threads);
    this.root = this.threads.createRoot({ checkout: this.workbench.root, mode: this.policy.mode });
    this.profile = detectCheckProfile(this.workbench.root, options.checks);
    const defaults = options.defaultAcceptance ?? ((profile: CheckProfile) => (profile.test ? [{ kind: "check", check: "test" } as const] : []));
    this.ledger = new Ledger({
      evidenceFor: async (acceptance) => this.evidence.satisfies(acceptance, await this.tree()),
      defaultAcceptance: () => defaults(this.profile),
      mayActFor: (actor, owner) => actor === owner || this.threads.isAncestor(actor, owner),
    });
    this.ledger.onChange(() => this.threads.noteProgress());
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
