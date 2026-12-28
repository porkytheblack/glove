/**
 * Vaults in the runtime, the one process that stays. A run asks here for every
 * use of a secret. Whose vault it is, which agent asks, for which task, and
 * whether the work is the owner's own is worked out here, from what the
 * runtime knows of the run. The person may answer long after the run has
 * ended, and then the conversation it belonged to is told.
 */
import { createHash } from "node:crypto";
import { Effect } from "effect";
import { createVault, isVaultError, outcomeText, VaultError, type Awaiting, type OwnerAccess, type Untold, type Vault, type VaultTool } from "glove-vault";
import { sealSave } from "glove-vault/keyholder";
import { beganOutside, chainToKeep, type FoundryCause } from "./chain.js";
import type { FoundryVaultDelivery } from "./delegation.js";
import { ownerOf, shownAs } from "./owners.js";
import type { AgentInstance, FoundryDataAdapter } from "./primitives.js";
import type { FoundryVaultedSecret } from "./terminals.js";
import { VaultProcesses } from "./vault-processes.js";
import { LONGEST_VAULT_WAIT_MS, type VaultAnswer, type VaultApplication, type VaultWork } from "./vaults.js";

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 300_000;
/** A vault keeps 10,000 characters of a context, and this many of them are for the chain. */
const LONGEST_CHAIN = 8_000;

export interface VaultHostOptions {
  readonly application: VaultApplication;
  readonly data: FoundryDataAdapter;
  /** Every tool that takes a secret, for the executor. */
  readonly tools: ReadonlyArray<VaultTool>;
  /** What led to a run, and so to everything it does. */
  readonly causeOf: (runId: string) => Promise<FoundryCause>;
  /**
   * Hand a conversation what became of something its agent waits for. Resolves
   * once that can't be lost any more, and the same `deliveryId` twice is one.
   * False when the conversation is gone.
   */
  readonly deliver: (conversationId: string, delivery: FoundryVaultDelivery & FoundryCause) => Promise<boolean>;
  /** Whether any other work that began with this link is still going, or waits to go on. */
  readonly goesOn: (task: string) => Promise<boolean>;
  /** Something to see in the event log. */
  readonly report: (event: { readonly type: string; readonly data: Readonly<Record<string, unknown>> }) => void;
}

/** The run that asks for something. */
export interface VaultAsker {
  readonly runId: string;
  readonly agent: AgentInstance;
  readonly conversationId: string;
}

/**
 * Where a call or a save belongs. The vault gives it back with the prompt, so
 * an application finds the conversation, and with what became of it.
 */
export interface FoundryVaultContext extends FoundryCause {
  readonly conversationId: string;
}

/** The vault of one owner. */
interface Kept {
  readonly vault: Vault;
  /** Something may have ended since the last look. */
  again: boolean;
  work?: Promise<void>;
  failures: number;
  retry?: ReturnType<typeof setTimeout>;
  /** Stops listening. Set while an agent waits for something. */
  unwatch?: () => void;
}

export class VaultHost {
  private readonly processes: VaultProcesses;
  private readonly kept = new Map<string, Kept>();
  /** The runs that asked for something and are still going. */
  private readonly runs = new Map<string, AbortController>();
  /** Tasks that used a vault, with the owners whose vaults those were. */
  private readonly tasks = new Map<string, Set<string>>();
  private stopped = false;

  constructor(private readonly options: VaultHostOptions) {
    this.processes = new VaultProcesses(options.application.vault, options.tools);
  }

  // ─── For the application ───────────────────────────────────────────────────

  /** What the owner does with their vault, and what shows it to them. */
  of(owner: string): OwnerAccess {
    return this.keep(owner).vault;
  }

  // ─── For runs ──────────────────────────────────────────────────────────────

  /** Do what a run asks for. A call it was not told to wait for ends with `signal`, or with the run. */
  async answer(work: VaultWork, asker: VaultAsker, signal: AbortSignal): Promise<VaultAnswer> {
    try {
      return { ok: true, value: await this.carryOut(work, asker, signal) ?? null };
    } catch (error) {
      if (isVaultError(error)) return { ok: false, code: error.code, message: error.message };
      throw error;
    }
  }

  private async carryOut(work: VaultWork, { runId, agent, conversationId }: VaultAsker, signal: AbortSignal): Promise<unknown> {
    const { application, causeOf } = this.options;
    const owner = ownerOf(application, agent);
    const { vault } = this.keep(owner);
    if (work.operation === "list") return vault.list(agent.id);
    if (work.operation === "outcome") return vault.outcome(work.uid);

    const cause = await causeOf(runId);
    const context = contextOf(conversationId, cause);
    if (work.operation === "save") {
      const asked = await vault.requestSave({ ...work.save, agent: agent.id, context });
      void this.follow(owner);
      return asked;
    }

    const task = cause.chain?.[0];
    if (task !== undefined) this.remember(task, owner);
    const run = this.runs.get(runId) ?? new AbortController();
    this.runs.set(runId, run);
    const { name } = shownAs(application, agent);
    const reply = await vault.call({
      ...work.call,
      agent: { id: agent.id, ...(name ? { name } : {}) },
      ...(task === undefined ? {} : { task }),
      context,
      // The run says who began it. What reached it from outside is known here as well.
      ownerStarted: work.call.ownerStarted === true && !cause.outside && !beganOutside(cause.chain),
    }, { waitMs: Math.min(work.waitMs, LONGEST_VAULT_WAIT_MS), signal: AbortSignal.any([signal, run.signal]) });
    if (!reply.ok && reply.code === "release_pending") void this.follow(owner);
    return reply;
  }

  /** A run has ended. So has what it still waited for, and perhaps its task. */
  async settled(runId: string): Promise<void> {
    this.runs.get(runId)?.abort();
    this.runs.delete(runId);
    if (this.tasks.size) await this.endIfOver((await this.options.causeOf(runId)).chain?.[0]);
  }

  // ─── For terminals ─────────────────────────────────────────────────────────

  /** Keep a secret that somebody typed for the agent, and give back a reference to it. The same `key` is the same item, so trying again makes no second one. */
  async save(agent: AgentInstance, value: string, key: string, { title, origins = [], tools = [] }: FoundryVaultedSecret): Promise<string> {
    const { testing, isSharedSuffix } = this.options.application.vault;
    const vault = this.of(ownerOf(this.options.application, agent));
    const service = await vault.keyService();
    if (!service) throw new VaultError("no_key_service", "A secret from a terminal can only be kept by a key service. Start the executor with keyService: true, or give the vault a key service of its own.");
    const id = `vlt_${createHash("sha256").update(key).digest("hex")}`;
    await vault.completeSave(await sealSave({ id, labels: { kind: "secret", title, binds: { origins, tools } }, values: { value } }, service, { testing, isSharedSuffix }));
    return `vault://${id}/value`;
  }

  // ─── For the runtime ───────────────────────────────────────────────────────

  /** Start the executor, so that a tool it can't load shows when the runtime starts. */
  start(): Promise<void> {
    return this.processes.start();
  }

  /** Go on with what an earlier process left: outcomes nobody was told of, and what was allowed for tasks that are over by now. */
  async resume(): Promise<void> {
    const agents = await Effect.runPromise(this.options.data.listAgents());
    for (const owner of new Set(agents.map((agent) => ownerOf(this.options.application, agent)))) {
      if (this.stopped) return;
      for (const { task } of await this.keep(owner).vault.grants()) if (task !== null) this.remember(task, owner);
      await this.follow(owner);
    }
    for (const task of [...this.tasks.keys()]) await this.endIfOver(task);
  }

  /** The agent is gone. What it was allowed and what it asked for goes with it. */
  async forget(agent: AgentInstance): Promise<void> {
    const { vault } = this.keep(ownerOf(this.options.application, agent));
    for (const { id, agent: holder } of await vault.grants()) if (holder === agent.id) await vault.deleteGrant(id);
    for (const { id, agent: asker } of await vault.saves()) if (asker === agent.id) await vault.declineSave(id);
  }

  stop(): void {
    this.stopped = true;
    for (const run of this.runs.values()) run.abort();
    for (const { retry, unwatch } of this.kept.values()) {
      clearTimeout(retry);
      unwatch?.();
    }
  }

  /** Resolves when nobody is being told of anything. */
  async idle(): Promise<void> {
    await Promise.all([...this.kept.values()].map(({ work }) => work));
  }

  /** The last thing. A call that still waits for somebody ends, and its agent hears of that after the next start. */
  async close(): Promise<void> {
    await Promise.all([...this.kept.values()].map(({ vault }) => vault.close()));
    await this.processes.close();
  }

  private keep(owner: string): Kept {
    const before = this.kept.get(owner);
    if (before) return before;
    const { store, testing, isSharedSuffix } = this.options.application.vault;
    const { executor, keyService } = this.processes;
    const kept: Kept = {
      vault: createVault({
        owner, store, executor,
        ...(keyService ? { keyService } : {}),
        ...(testing === undefined ? {} : { testing }), ...(isSharedSuffix ? { isSharedSuffix } : {}),
        onError: (error) => { this.failed(error); },
      }),
      again: false, failures: 0,
    };
    this.kept.set(owner, kept);
    return kept;
  }

  // ─── Telling conversations ─────────────────────────────────────────────────

  /**
   * Tell the owner's agents what they wait for, as it ends. A vault is watched
   * only while there is something, since each look at the store costs a little
   * and an application may have thousands of owners.
   */
  private follow(owner: string): Promise<void> {
    const kept = this.keep(owner);
    if (this.stopped) return Promise.resolve();
    kept.unwatch ??= kept.vault.watch((event) => {
      if (event.type === "open" || event.type === "save.closed" || (event.type === "call.settled" && event.late)) void this.tellSoon(kept);
    }, { open: true });
    return this.tellSoon(kept);
  }

  private tellSoon(kept: Kept): Promise<void> {
    kept.again = true;
    return kept.work ??= this.tell(kept);
  }

  private async tell(kept: Kept): Promise<void> {
    const { vault } = kept;
    try {
      while (kept.again && !this.stopped) {
        kept.again = false;
        for (const news of await vault.untold()) {
          if (this.stopped) return;
          const tasks = await this.pass(news);
          await vault.told(news.id);
          for (const task of tasks) await this.endIfOver(task);
        }
        kept.failures = 0;
        const waits = (await vault.awaited()).length > 0;
        // Nothing may come between the two, or something that is asked for in between would not be heard of.
        if (!waits && !kept.again) {
          kept.unwatch?.();
          kept.unwatch = undefined;
        }
      }
    } catch (error) {
      this.failed(error);
      if (this.stopped || kept.retry) return;
      kept.retry = setTimeout(() => {
        kept.retry = undefined;
        void this.tellSoon(kept);
      }, Math.min(FIRST_RETRY_MS * 2 ** kept.failures++, LONGEST_RETRY_MS));
      kept.retry.unref();
    } finally {
      kept.work = undefined;
    }
  }

  /** Hand it to every conversation that waits for it. Gives back the tasks of those that are gone, which nothing else ends. */
  private async pass(news: Untold): Promise<ReadonlyArray<string>> {
    const over: string[] = [];
    for (const { conversationId, chain, outside } of contextsOf(news)) {
      const delivered = await this.options.deliver(conversationId, {
        kind: "vault", deliveryId: `vault:${news.id}`, about: news.about, id: news.id,
        ...(news.about === "call" ? { tool: news.tool } : {}),
        // What the call returned is left out: a delivery is kept.
        note: outcomeText(news, { result: false }),
        ...(chain ? { chain } : {}), ...(outside ? { outside } : {}),
      });
      if (delivered) continue;
      this.options.report({ type: "vault.undeliverable", data: { about: news.about, id: news.id, agentId: news.agent, conversationId } });
      over.push(...chain?.slice(0, 1) ?? []);
    }
    return over;
  }

  // ─── Tasks ─────────────────────────────────────────────────────────────────

  private remember(task: string, owner: string): void {
    this.tasks.set(task, (this.tasks.get(task) ?? new Set()).add(owner));
  }

  /** What a person allowed for a task ends with the last piece of its work. */
  private async endIfOver(task: string | undefined): Promise<void> {
    const owners = task === undefined ? undefined : this.tasks.get(task);
    if (task === undefined || !owners || this.stopped || await this.options.goesOn(task)) return;
    const vaults = [...owners].map((owner) => this.keep(owner).vault);
    for (const vault of vaults) {
      const waiting = [...await vault.awaited(), ...await vault.untold()].flatMap(contextsOf);
      if (waiting.some(({ chain }) => chain?.[0] === task)) return;
    }
    this.tasks.delete(task);
    for (const vault of vaults) await vault.endTask(task);
  }

  private failed(error: unknown): void {
    this.options.report({ type: "vault.failed", data: { error: error instanceof Error ? error.message : String(error) } });
  }
}

function contextOf(conversationId: string, { chain, outside }: FoundryCause): FoundryVaultContext {
  const kept = chainToKeep(chain, LONGEST_CHAIN);
  return { conversationId, ...(kept.length ? { chain: kept } : {}), ...(outside ? { outside } : {}) };
}

/** The conversations that something belongs to. */
function contextsOf(waiting: Awaiting | Untold): ReadonlyArray<FoundryVaultContext> {
  const contexts = waiting.about === "save" ? waiting.contexts : [waiting.context];
  return contexts.filter((context): context is FoundryVaultContext => typeof (context as Partial<FoundryVaultContext> | null)?.conversationId === "string");
}
