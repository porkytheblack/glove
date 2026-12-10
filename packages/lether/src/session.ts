/**
 * The session: the state every tool and thread of one Lether run shares.
 */
import { randomBytes } from "node:crypto";
import type { TokenConsumptionCounter } from "glove-core";
import { treeDiff } from "./diff.js";
import { EvidenceStore, detectCheckProfile, type CheckProfile, type Evidence } from "./evidence.js";
import type { CheckFlag } from "./falsegreen.js";
import { promptTokens, type CacheAccounting } from "./store/pressure.js";
import { HookBus } from "./hooks.js";
import { Ledger, type Acceptance, type LedgerSnapshot, type LedgerTask } from "./ledger.js";
import { commonPackage, manifestLocator, type PackageLocator } from "./location.js";
import { PermissionPolicy, type CallDescriptor, type Mode, type Rules, type Verdict } from "./permissions.js";
import { physicalRoots } from "./physical.js";
import { ThreadRegistry, type LetherThread, type ThreadLimits, type ThreadMessage } from "./threads.js";
import { checkoutView, type CheckoutSnapshot, type CheckoutView } from "./threads/checkout.js";
import { HostWorkbench } from "./workbench.js";
import { EnvSecrets } from "./workbench/secrets.js";
import { IMAGE_ALLOWANCE, ImageShelf, canvasResizer, type ImageResizer } from "./vision.js";

/** What the session keeps about one thread's current turn. */
interface TurnState {
  questions: string[];
  checkpointed: boolean;
  /** A source file changed in this turn. */
  sourceChanged: boolean;
  /** Assertion lines changed in each test file this turn, by path. */
  assertions: Map<string, { count: number; tool: string; flag?: CheckFlag }>;
  /** Flags raised in this turn, for the strict gate. */
  flags: CheckFlag[];
  /** Flags the strict gate has already held the turn for once. */
  held: Set<CheckFlag>;
  /** The tree before the turn's first change, to tell whether a flagged change was undone. */
  startTree?: string;
}

const newTurn = (): TurnState => ({ questions: [], checkpointed: false, sourceChanged: false, assertions: new Map(), flags: [], held: new Set() });

/** Asked when a call needs a person's approval. Resolve true to let it run. */
export type Approver = (request: { thread: string; call: CallDescriptor; input: unknown; verdict: Verdict }) => ApproverAnswer | Promise<ApproverAnswer>;

/**
 * An approval: a plain yes or no, or one with the reason the model is told
 * (why it was declined, say). `answeredBy` says who answered when it was not
 * a person (a policy, a timeout, a cancellation): the model is then not told
 * to ask anyone, since nobody is there to ask.
 */
export type ApproverAnswer = boolean | { allow: boolean; reason?: string; answeredBy?: "user" | "policy" | "timeout" | "cancelled" };

/** A question for the user, from the `ask` tool. */
export interface UserQuestion {
  thread: string;
  question: string;
  /** Answers to offer; the user may still answer in their own words. */
  options?: string[];
}

/**
 * Answers the `ask` tool. Resolve the user's answer, or undefined when they
 * gave none (dismissed the prompt).
 */
export type Asker = (question: UserQuestion) => Promise<string | undefined>;

/** The working tree recorded before the first change of a turn. */
export interface Checkpoint {
  /** C1, C2 … */
  id: string;
  thread: string;
  /** The tool whose call came next. */
  tool: string;
  tree: string;
  commit: string;
  at: string;
}

/** What `Session.rewind` did, or would do with `dryRun`. */
export interface Rewind {
  checkpoint: Checkpoint;
  /** Paths the rewind changes, as `M path`, `A path` (brought back), `D path` (removed). */
  changes: string[];
  /** A bounded `git diff` from the tree now to the checkpoint's. */
  diff: string;
  /** False with `dryRun`, or when the tree already matched. */
  applied: boolean;
  /**
   * When applied: the checkpoint holding the tree as it was just before, so
   * `rewind(undo.id)` undoes this one. Taken by the rewind (`… before rewind
   * to C1`), unless the latest checkpoint already held that tree.
   */
  undo?: Checkpoint;
}

/**
 * Token use, as the `token_consumption` events reported it, plus two figures
 * that mean the same whatever the provider: `input_total`, every input token
 * counted once (providers disagree on whether `tokens_in` includes cached
 * input; see `CacheAccounting`), and `model_calls`, compaction included.
 * Budgets count `input_total + tokens_out`.
 */
export type Usage = Required<TokenConsumptionCounter> & {
  input_total: number;
  model_calls: number;
};

const emptyUsage = (): Usage => ({ tokens_in: 0, tokens_out: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, input_total: 0, model_calls: 0 });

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
  /** Absent in snapshots written before these were kept. */
  id?: string;
  checkpoints?: Checkpoint[];
  flags?: CheckFlag[];
  usage?: Record<string, Usage>;
  /** Thread id to files it changed, newest last. */
  worked?: Record<string, string[]>;
  /** Thread id to the state of its own checkout (a worktree), for threads that have one. */
  checkouts?: Record<string, CheckoutSnapshot>;
  /**
   * The root shell's exported variables that differ from the host's (null:
   * unset). Variables that look like credentials are not kept.
   */
  shellEnv?: Record<string, string | null>;
}

/**
 * Where symbols are, for labelling a range of a file with what holds it
 * (`RefundService.create`). Set by whatever indexes the code.
 */
export interface SymbolSource {
  /** The innermost symbol around lines `line`-`endLine` of `path` (relative to the root), if one holds them. */
  enclosing(path: string, line: number, endLine?: number): Promise<string | undefined>;
}

export interface SessionOptions {
  root: string;
  stateDir?: string;
  mode?: Mode;
  rules?: Rules;
  /**
   * Directories outside the project that the read tools and read-only shell commands may
   * read without asking (system fonts, a toolchain's headers). Absolute paths; links in them
   * resolved now, and a path counts as inside one only when where it leads is. Deny and ask
   * rules still apply in them. Default: none.
   */
  readRoots?: ReadonlyArray<string>;
  /**
   * Images a thread is shown before anything changes; a write, an edit or a command by any
   * thread refills it. It bounds what looking costs when nothing is being changed, not how often
   * a thread may look at what it rebuilds. Default 24. One call still shows at most 4 images, and
   * 4 are attached at once.
   */
  imageAllowance?: number;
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
  /**
   * Answers the `ask` tool. Absent (headless): `ask` tells the thread nobody
   * is there and that it should block its task with the question.
   */
  ask?: Asker;
  /**
   * Applied by the gateway to every tool result, before hooks, the model or
   * any store see it. Use it to strip secrets. Must not throw.
   */
  redact?: (text: string) => string;
  /**
   * Mask the values of credential-named environment variables (KEY, TOKEN,
   * SECRET, PASSWORD, CREDENTIALS, AUTH; 8 characters or more, not a plain
   * short word) wherever `redact` applies: tool results the model reads,
   * events, stored conversations. It covers the host's environment, the
   * settings' `env` and what the shell session exported. Runs after `redact`.
   * Default true; false turns it off.
   */
  redactEnvironment?: boolean;
  /**
   * Whether a model's `tokens_in` includes cached input: "separate" (Anthropic),
   * "included" (OpenAI-style `prompt_tokens`), or "auto" (default: cache tokens are
   * added when they exceed `tokens_in`). Decides `Usage.input_total` and so budgets.
   */
  cacheAccounting?: CacheAccounting;
  /**
   * Which package owns a path, for `verify` with no scope and for the
   * `package` line. Default: the nearest manifest above the path.
   */
  packages?: PackageLocator;
}

/** The calls that would produce evidence for acceptance criteria, as a model would write them. */
export function verifyCalls(missing: ReadonlyArray<Acceptance>, task: Pick<LedgerTask, "id">): string {
  const calls: string[] = [];
  const checks = missing.filter((acceptance): acceptance is Extract<Acceptance, { kind: "check" }> => acceptance.kind === "check");
  const scopes = [...new Set(checks.map((acceptance) => acceptance.scope ?? ""))];
  for (const scope of scopes) {
    const names = [...new Set(checks.filter((acceptance) => (acceptance.scope ?? "") === scope).map((acceptance) => acceptance.check))];
    calls.push(`verify ${JSON.stringify({ checks: names, ...(scope && scope !== "." ? { scope } : {}) })}`);
  }
  for (const acceptance of missing) {
    if (acceptance.kind === "command") calls.push(`shell ${JSON.stringify({ command: acceptance.command })} from the project root`);
    if (acceptance.kind === "review") calls.push(`agent ${JSON.stringify({ runs: [{ agent: "verifier", task: task.id, goal: "Review the change." }] })}`);
  }
  return `Run ${calls.join(", then ")}`;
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
  readonly ask: Asker | undefined;
  readonly packages: PackageLocator;
  /** Labels ranges in `read` and `grep` results with their enclosing symbol, when something set it. */
  symbols: SymbolSource | undefined;
  /**
   * Whether the model a thread runs on now takes images. Lether sets it from
   * `vision`, `visionModels` and the thread's model; false until then.
   */
  visionFor: (thread: LetherThread) => boolean = () => false;
  /** Loads what downscales an image for `read`. Default: `@napi-rs/canvas` when it is installed. */
  imageResizer: () => Promise<ImageResizer | undefined> = canvasResizer;
  /** Per thread, the images `read` has attached to its model input. In memory only. */
  private readonly shelves = new Map<string, ImageShelf>();
  private readonly redactor: ((text: string) => string) | undefined;
  private readonly envSecrets: EnvSecrets | undefined;
  private readonly cacheAccounting: CacheAccounting;
  /** Names this session's checkpoint chain. */
  readonly id: string;
  private readonly checkpointList: Checkpoint[] = [];
  private readonly flagList: CheckFlag[] = [];
  private readonly usageBy = new Map<string, Usage>();
  private readonly workedBy = new Map<string, string[]>();
  /** Per thread, for the turn in progress: questions put to the user, and whether a checkpoint was taken. */
  private readonly turns = new Map<string, TurnState>();
  /** Path to the hash of the content a thread last read or wrote there. */
  private readonly reads = new Map<string, string>();
  /** Files recently read or changed, newest last. */
  private readonly focus: string[] = [];
  private treeCache: string | undefined;
  private treeQueue: Promise<unknown> = Promise.resolve();
  private readonly benches = new Map<string, HostWorkbench>();
  /** Threads that work in a checkout of their own, and the session as each of them sees it. */
  private readonly checkoutViews = new Map<string, CheckoutView>();
  /** Checkout state from a restored snapshot, kept until its thread's worktree is found again. */
  private readonly savedCheckouts = new Map<string, CheckoutSnapshot>();
  /** The tree when the session started. */
  private startTree: string | undefined;
  /** How many tool calls changed, or may have changed, the tree. */
  mutations = 0;
  /** Images a thread is shown before anything changes: see `SessionOptions.imageAllowance`. */
  readonly imageAllowance: number;
  /**
   * Aborted when the session is being disposed. Approvals and questions still
   * waiting are then answered as cancelled, so no thread is held by a person
   * who will not answer, and each call still gets its result.
   */
  readonly ending = new AbortController();

  constructor(options: SessionOptions) {
    this.workbench = new HostWorkbench({ root: options.root, ...(options.stateDir ? { stateDir: options.stateDir } : {}) });
    this.hooks = options.hooks ?? new HookBus();
    this.approve = options.approve;
    this.ask = options.ask;
    this.redactor = options.redact;
    this.envSecrets = options.redactEnvironment === false
      ? undefined
      : new EnvSecrets(() => this.workbench.shellEnv.apply({ ...process.env, ...this.workbench.baseEnv }));
    this.cacheAccounting = options.cacheAccounting ?? "auto";
    this.imageAllowance = options.imageAllowance !== undefined && options.imageAllowance >= 0 ? Math.floor(options.imageAllowance) : IMAGE_ALLOWANCE;
    this.packages = options.packages ?? manifestLocator(this.workbench.root);
    this.workbench.readRoots = physicalRoots(options.readRoots);
    this.policy = new PermissionPolicy({ ...(options.rules ? { rules: options.rules } : {}), mode: options.mode ?? "default", headless: !options.approve, projectRoot: this.workbench.root, readRoots: this.workbench.readRoots });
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
      evidenceFor: async (acceptance: Acceptance, task: LedgerTask) => {
        // A task is checked in its owner's checkout: a worktree's evidence holds there and nowhere else.
        const where = this.sessionFor(task.owner);
        const tree = await where.tree();
        const found = where.evidence.satisfies(acceptance, tree);
        if (found || acceptance.kind !== "check" || acceptance.scope !== undefined) return found;
        // An unscoped check is also met where verify runs it by default: the package the work is in.
        const scope = await this.defaultScope(task.owner);
        return scope === "." ? undefined : where.evidence.fresh(acceptance.check, scope, tree)?.id;
      },
      defaultAcceptance: () => defaults(this.profile),
      mayActFor: (actor: string, owner: string) => actor === owner || this.threads.isAncestor(actor, owner),
      howToVerify: (missing: ReadonlyArray<Acceptance>, task: LedgerTask) => verifyCalls(missing, task),
      beforeComplete: async (task: LedgerTask, by: string) => {
        const outcome = await this.hooks.emit("TaskCompleted", { thread: by, task: { ...task, status: "completed" } });
        return outcome.decision === "deny" ? outcome.reason ?? "A TaskCompleted hook refused it." : undefined;
      },
    };
    this.ledger = saved ? Ledger.from(saved.ledger, deps) : new Ledger(deps);
    this.ledger.onChange(() => this.threads.noteProgress());
    this.threads.meter = (id) => {
      const usage = this.usageBy.get(id);
      const maxTokens = this.threads.get(id)?.overrides.maxTokens;
      return { tokens: usage ? this.tokensUsed(id) : 0, ...(maxTokens !== undefined ? { maxTokens } : {}) };
    };
    this.id = saved?.id ?? randomBytes(6).toString("hex");
    if (saved) {
      for (const [path, hash] of Object.entries(saved.reads)) this.reads.set(path, hash);
      this.focus.push(...saved.focus);
      this.startTree = saved.startTree;
      this.mutations = saved.mutations;
      this.checkpointList.push(...(saved.checkpoints ?? []));
      this.flagList.push(...(saved.flags ?? []));
      for (const [thread, usage] of Object.entries(saved.usage ?? {})) {
        // A session saved before input_total was kept: the rule applied to its sums is the best estimate.
        this.usageBy.set(thread, { ...usage, input_total: usage.input_total ?? promptTokens(usage, this.cacheAccounting), model_calls: usage.model_calls ?? 0 });
      }
      for (const [thread, paths] of Object.entries(saved.worked ?? {})) this.workedBy.set(thread, [...paths]);
      for (const [thread, checkout] of Object.entries(saved.checkouts ?? {})) this.savedCheckouts.set(thread, checkout);
      try { this.workbench.setCwd(saved.cwd); } catch { /* the directory is gone; start at the root */ }
      if (saved.shellEnv) this.workbench.shellEnv.restore(saved.shellEnv);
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
      id: this.id,
      checkpoints: this.checkpointList.map((checkpoint) => ({ ...checkpoint })),
      flags: this.flagList.map((flag) => ({ ...flag })),
      usage: Object.fromEntries([...this.usageBy].map(([thread, usage]) => [thread, { ...usage }])),
      worked: Object.fromEntries([...this.workedBy].map(([thread, paths]) => [thread, [...paths]])),
      shellEnv: this.workbench.shellEnv.persistable(),
      ...this.checkoutsJSON(),
    };
  }

  private checkoutsJSON(): { checkouts?: Record<string, CheckoutSnapshot> } {
    const all: Record<string, CheckoutSnapshot> = Object.fromEntries(this.savedCheckouts);
    for (const [thread, view] of this.checkoutViews) all[thread] = view.checkoutSnapshot();
    return Object.keys(all).length ? { checkouts: all } : {};
  }

  /**
   * The working tree's oid. Cached until a tool reports a change; `fresh`
   * reads it again. Reads run one at a time: they share one git index.
   */
  tree(fresh = false): Promise<string> {
    return this.serial(async () => {
      if (fresh || this.treeCache === undefined) this.treeCache = await this.workbench.treeOid();
      this.startTree ??= this.treeCache;
      return this.treeCache;
    });
  }

  /** Work on the private index, one piece at a time: tree reads, checkpoints and rewinds share it. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.treeQueue.then(work);
    this.treeQueue = next.catch(() => undefined);
    return next;
  }

  /**
   * The workbench a thread's tools use. Every thread has its own working
   * directory; the root's is the session's. A thread with a worktree of its
   * own works there, with that worktree's own state directory and index.
   */
  workbenchFor(thread: LetherThread): HostWorkbench {
    const own = this.checkoutViews.get(thread.id);
    if (own) return own.workbench;
    if (thread.depth === 0) return this.workbench;
    if (thread.worktree?.state === "open") {
      throw new Error(`Thread ${thread.id} works in worktree ${thread.worktree.name}, which is not open in this process.`);
    }
    let bench = this.benches.get(thread.id);
    if (!bench) {
      bench = new HostWorkbench({ root: thread.checkout, stateDir: this.workbench.stateDir });
      // Settings env applies in every checkout of the session, not only the root's.
      bench.baseEnv = this.workbench.baseEnv;
      bench.readRoots = this.workbench.readRoots;
      this.benches.set(thread.id, bench);
    }
    return bench;
  }

  /**
   * The session as a thread's tools see it: the thread's own checkout when it
   * has one, otherwise this session. Threads under a worktree thread see its
   * checkout too.
   */
  sessionFor(thread: LetherThread | string): Session {
    for (let id: string | undefined = typeof thread === "string" ? thread : thread.id; id !== undefined; id = this.threads.get(id)?.parent) {
      const view = this.checkoutViews.get(id);
      if (view) return view;
    }
    return this;
  }

  /** The checkout view of a thread that has its own, if it does. */
  checkoutOf(thread: string): CheckoutView | undefined {
    return this.checkoutViews.get(thread);
  }

  /**
   * Give a thread a checkout of its own. State saved for it by an earlier
   * process (evidence, reads, checkpoints) is picked up again.
   */
  adoptCheckout(thread: string, bench: HostWorkbench): CheckoutView {
    const existing = this.checkoutViews.get(thread);
    if (existing && existing.workbench === bench) return existing;
    const view = checkoutView(this, thread, bench, this.savedCheckouts.get(thread));
    this.savedCheckouts.delete(thread);
    this.checkoutViews.set(thread, view);
    return view;
  }

  /** The thread's checkout is gone (integrated, discarded or missing): forget its state. */
  releaseCheckout(thread: string): void {
    this.checkoutViews.delete(thread);
    this.savedCheckouts.delete(thread);
    this.benches.delete(thread);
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

  /** A tool result as it may be shown or stored: the `redact` option, then environment secrets, applied. */
  redact(text: string): string {
    const out = this.redactor ? this.redactor(text) : text;
    return this.envSecrets ? this.envSecrets.mask(out) : out;
  }

  // ── turns ──────────────────────────────────────────────────────────────

  /** A thread starts a turn (one request, gate rounds included). */
  beginTurn(thread: string): void {
    this.turns.set(thread, newTurn());
    this.shelves.get(thread)?.clear();
  }

  /** The images a thread has attached to its model input. */
  imageShelf(thread: string): ImageShelf {
    let shelf = this.shelves.get(thread);
    if (!shelf) this.shelves.set(thread, (shelf = new ImageShelf()));
    return shelf;
  }

  private turn(thread: string): TurnState {
    let turn = this.turns.get(thread);
    if (!turn) this.turns.set(thread, (turn = newTurn()));
    return turn;
  }

  /** The thread put a question to the user in this turn and has no answer: it asked and nobody answered, or it blocked a task on it. */
  noteQuestion(thread: string, question: string): void {
    const { questions } = this.turn(thread);
    // Asked and then blocked on is one question.
    if (!questions.includes(question)) questions.push(question);
  }

  /** Questions this turn is waiting on. A turn that ends on one is an honest ending. */
  questionsThisTurn(thread: string): ReadonlyArray<string> {
    return this.turns.get(thread)?.questions ?? [];
  }

  // ── checkpoints ────────────────────────────────────────────────────────

  /**
   * Record the working tree before a thread's first change of the turn.
   * Later calls in the same turn return undefined. A failure to record is
   * not a reason to refuse the change, so it is swallowed.
   */
  async checkpointBefore(thread: string, tool: string): Promise<Checkpoint | undefined> {
    if (!this.firstChangeOfTurn(thread)) return undefined;
    // In the queue: concurrent threads would otherwise share the index mid-write and take the same id.
    return this.serial(async () => {
      try {
        const id = `C${this.checkpointList.length + 1}`;
        const recorded = await this.workbench.checkpoint(`${id}: before ${tool} in ${thread}`, this.id);
        const checkpoint: Checkpoint = { id, thread, tool, tree: recorded.tree, commit: recorded.commit, at: new Date().toISOString() };
        this.checkpointList.push(checkpoint);
        return checkpoint;
      } catch {
        return undefined;
      }
    });
  }

  /** True the first time it is asked in a thread's turn: that is when a checkpoint is taken. */
  firstChangeOfTurn(thread: string): boolean {
    const turn = this.turn(thread);
    if (turn.checkpointed) return false;
    turn.checkpointed = true;
    return true;
  }

  checkpoints(): ReadonlyArray<Checkpoint> {
    return this.checkpointList;
  }

  /**
   * Put the files back as they were at a checkpoint. The conversation is
   * untouched. With `dryRun`, only say what would change.
   */
  async rewind(id: string, options: { dryRun?: boolean } = {}): Promise<Rewind> {
    const checkpoint = this.checkpointList.find((entry) => entry.id === id);
    if (!checkpoint) throw new Error(`There is no checkpoint ${id}. Known: ${this.checkpointList.map((entry) => entry.id).join(", ") || "none"}.`);
    if (options.dryRun) {
      const now = await this.tree(true);
      const changes = await this.workbench.changedBetween(now, checkpoint.tree);
      const diff = await treeDiff(this.workbench, now, checkpoint.tree);
      return { checkpoint: { ...checkpoint }, changes, diff, applied: false };
    }
    // One section: the tree read, the checkpoint of it and the restore share the index, and no
    // change may slip in between the checkpoint and the restore.
    const result = await this.serial(async (): Promise<Rewind> => {
      const now = await this.workbench.treeOid();
      this.treeCache = now;
      this.startTree ??= now;
      const changes = await this.workbench.changedBetween(now, checkpoint.tree);
      const diff = await treeDiff(this.workbench, now, checkpoint.tree);
      if (now === checkpoint.tree) return { checkpoint: { ...checkpoint }, changes, diff, applied: false };
      // The tree as it is, so the rewind can be undone; not again when the latest checkpoint holds it.
      let undo = this.checkpointList.at(-1);
      if (undo?.tree !== now) {
        const undoId = `C${this.checkpointList.length + 1}`;
        const recorded = await this.workbench.checkpoint(`${undoId}: before rewind to ${checkpoint.id}`, this.id);
        undo = { id: undoId, thread: this.root.id, tool: "rewind", tree: recorded.tree, commit: recorded.commit, at: new Date().toISOString() };
        this.checkpointList.push(undo);
      }
      await this.workbench.restore(checkpoint.tree);
      return { checkpoint: { ...checkpoint }, changes, diff, applied: true, undo: { ...undo! } };
    });
    if (result.applied) this.touched();
    return result;
  }

  // ── what threads changed ───────────────────────────────────────────────

  /** A change that can make checks pass without the code being right (spec 10.4). */
  noteFlag(flag: CheckFlag): void {
    this.flagList.push(flag);
    this.turn(flag.thread).flags.push(flag);
  }

  /**
   * Assertion lines a change altered or removed in test files, and whether
   * it changed source. One flag per test file per turn ("assertions changed
   * in <file>"), its count kept up to date for the rest of the turn and its
   * detail saying so when the same turn changed source too. A renamed
   * function inside an assertion is not a change (see `inspectChangeFully`).
   */
  noteTestChange(thread: string, tool: string, change: { assertions: ReadonlyArray<{ path: string; count: number }>; sourceChanged: boolean }, treeBefore?: string): void {
    const turn = this.turn(thread);
    turn.startTree ??= treeBefore;
    if (change.sourceChanged) turn.sourceChanged = true;
    for (const { path, count } of change.assertions) {
      const entry = turn.assertions.get(path);
      if (entry) entry.count += count;
      else turn.assertions.set(path, { count, tool });
    }
    for (const [path, entry] of turn.assertions) {
      const detail = `assertions changed in ${path} (${entry.count} line${entry.count === 1 ? "" : "s"})${turn.sourceChanged ? ", in the turn that changed the code it checks" : ""}`;
      if (entry.flag) {
        entry.flag.count = entry.count;
        entry.flag.detail = detail;
        continue;
      }
      entry.flag = { kind: "assertion-changed", path, detail, count: entry.count, thread, tool: entry.tool, at: new Date().toISOString() };
      this.noteFlag(entry.flag);
    }
  }

  /** Flags a thread raised in its current turn that it has not given a reason for. */
  unexplainedFlags(thread: string): ReadonlyArray<CheckFlag> {
    return (this.turns.get(thread)?.flags ?? []).filter((flag) => flag.reason === undefined);
  }

  /**
   * For the strict gate: the flags of this turn it must hold for (raised and
   * not yet held), and those it held once already and must now settle.
   * Asking marks the first group held.
   */
  flagsToSettle(thread: string): { hold: CheckFlag[]; settle: CheckFlag[]; startTree?: string } {
    const turn = this.turn(thread);
    const open = turn.flags.filter((flag) => flag.reason === undefined);
    const hold = open.filter((flag) => !turn.held.has(flag));
    const settle = open.filter((flag) => turn.held.has(flag));
    for (const flag of hold) turn.held.add(flag);
    return { hold, settle, ...(turn.startTree !== undefined ? { startTree: turn.startTree } : {}) };
  }

  /** Flags raised by a thread and the threads under it; every flag when `thread` is absent. */
  flags(thread?: string): ReadonlyArray<CheckFlag> {
    if (thread === undefined) return this.flagList;
    return this.flagList.filter((flag) => flag.thread === thread || this.threads.isAncestor(thread, flag.thread));
  }

  /** Files a thread changed, for choosing the package `verify` runs in. */
  noteWorked(thread: string, paths: ReadonlyArray<string>): void {
    let list = this.workedBy.get(thread);
    if (!list) this.workedBy.set(thread, (list = []));
    for (const path of paths) {
      const at = list.indexOf(path);
      if (at >= 0) list.splice(at, 1);
      list.push(path);
    }
    if (list.length > 50) list.splice(0, list.length - 50);
  }

  /** Files changed by a thread and the threads under it. */
  worked(thread: string): string[] {
    const paths = new Set<string>();
    for (const [owner, list] of this.workedBy) {
      if (owner === thread || this.threads.isAncestor(thread, owner)) for (const path of list) paths.add(path);
    }
    return [...paths];
  }

  /** The package `verify` runs in when it is given no scope: the one the thread's changes are in, or the root. */
  async defaultScope(thread: string): Promise<string> {
    return commonPackage(this.packages, this.worked(thread));
  }

  // ── usage ──────────────────────────────────────────────────────────────

  addUsage(thread: string, counter: TokenConsumptionCounter): void {
    const usage = this.usageBy.get(thread) ?? emptyUsage();
    usage.tokens_in += counter.tokens_in;
    usage.tokens_out += counter.tokens_out;
    usage.cache_creation_input_tokens += counter.cache_creation_input_tokens ?? 0;
    usage.cache_read_input_tokens += counter.cache_read_input_tokens ?? 0;
    // Per request: whether cached tokens are inside tokens_in can only be told one report at a time.
    usage.input_total += promptTokens(counter, this.cacheAccounting);
    usage.model_calls += 1;
    this.usageBy.set(thread, usage);
  }

  /** Tokens a thread has used, compaction included, across every process this session ran in. */
  usageOf(thread: string): Usage {
    return { ...(this.usageBy.get(thread) ?? emptyUsage()) };
  }

  /** What a token budget counts: every input token once, plus output. */
  tokensUsed(thread: string): number {
    const usage = this.usageBy.get(thread);
    return usage ? usage.input_total + usage.tokens_out : 0;
  }

  /** Token use per thread id. */
  usage(): Record<string, Usage> {
    return Object.fromEntries([...this.usageBy].map(([thread, usage]) => [thread, { ...usage }]));
  }
}
