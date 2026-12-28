/**
 * Caches in the runtime, the one process that stays. Runs write to an agent's
 * caches directly, and people who press buttons, playbooks and the application
 * do it here. Whoever wrote, the store keeps the change until this has passed
 * it on: to the terminals that show the records, and to the playbooks that
 * follow them.
 */
import { Effect } from "effect";
import { escapeXml } from "glove-core";
import {
  createCaches,
  type CacheCause, type CacheChanged, type CacheDefineReply, type CacheDefinition, type CacheQueryInput, type CacheQueryReply, type CacheStore, type CacheSummary, type CacheWrite, type CacheWriteReply, type Caches,
} from "glove-caches";
import { fillWrite } from "glove-terminals";
import type { FoundryCaches } from "./caches.js";
import type { FoundryChain } from "./chain.js";
import type { AgentPlaybook } from "./playbook.js";
import type { FoundryDataAdapter } from "./primitives.js";

const FIRST_RETRY_MS = 1_000;
const LONGEST_RETRY_MS = 300_000;

export interface CacheHostOptions {
  readonly store: CacheStore;
  readonly data: FoundryDataAdapter;
  /** What an agent's open terminals would lose with this design. Anything it says refuses the design. */
  readonly checkDesign?: (agentId: string, design: CacheDefinition) => Promise<ReadonlyArray<string>>;
  /** Records changed: read them again wherever they are shown. */
  readonly show: (agentId: string, cache: string) => void;
  /** Run the playbooks that follow a change. The change comes again when this rejects, so twice has to be the same as once. */
  readonly follow: (agentId: string, change: CacheChanged) => Promise<void>;
  readonly failed: (agentId: string, error: unknown) => void;
}

/** The caches of one agent. */
interface Kept {
  readonly caches: Caches;
  /** Something changed since the last look at what the store holds. */
  again: boolean;
  work?: Promise<void>;
  failures: number;
  retry?: ReturnType<typeof setTimeout>;
}

/** One write of a playbook, and what came of it. */
export interface PlaybookWritten {
  readonly playbookId: string;
  readonly cache: string;
  /** Why it was refused. It went through when this is missing. */
  readonly refused?: string;
}

export class CacheHost implements FoundryCaches {
  private readonly kept = new Map<string, Kept>();
  private stopped = false;

  constructor(private readonly options: CacheHostOptions) {}

  // ─── For the application ───────────────────────────────────────────────────

  list(agentId: string): Promise<ReadonlyArray<CacheSummary>> {
    return this.of(agentId).list();
  }

  definition(agentId: string, cache: string): Promise<CacheDefinition | undefined> {
    return this.of(agentId).definition(cache);
  }

  async define(agentId: string, definition: Readonly<Record<string, unknown>>): Promise<CacheDefineReply> {
    if (!await Effect.runPromise(this.options.data.getAgent(agentId))) throw new Error(`Foundry agent instance "${agentId}" was not found.`);
    return this.of(agentId).define(definition);
  }

  query(agentId: string, query: CacheQueryInput): Promise<CacheQueryReply> {
    return this.of(agentId).query(query);
  }

  write(agentId: string, write: CacheWrite): Promise<CacheWriteReply> {
    return this.of(agentId).write(write);
  }

  remove(agentId: string, cache: string): Promise<boolean> {
    return this.options.store.remove(agentId, cache);
  }

  // ─── For the runtime ───────────────────────────────────────────────────────

  /** The caches of an agent, to read and write from here. */
  of(agentId: string): Caches {
    return this.keep(agentId).caches;
  }

  /** Records changed, here or in a run. Resolves when every change so far has been passed on, or waits to be tried again. */
  changed(agentId: string, cache: string): Promise<void> {
    this.options.show(agentId, cache);
    return this.passOnSoon(agentId);
  }

  /** Go on with the changes an earlier process didn't get to. */
  async resume(): Promise<void> {
    const waiting = new Map((await this.options.store.events()).map(({ agent, event }) => [JSON.stringify([agent, event.cache]), { agent, cache: event.cache }]));
    await Promise.all([...waiting.values()].map(({ agent, cache }) => this.changed(agent, cache)));
  }

  /**
   * Make the writes of a playbook. `claim` stands for the event: the key of
   * each write comes from it and the playbook, so an event that arrives twice
   * is written once.
   */
  async writeFor(agentId: string, playbook: AgentPlaybook, { claim, event, cause, chain }: {
    readonly claim: string;
    readonly event: unknown;
    readonly cause: CacheCause;
    readonly chain: FoundryChain;
  }): Promise<ReadonlyArray<PlaybookWritten>> {
    const { caches } = this.keep(agentId);
    const values = { $event: JSON.parse(JSON.stringify(event ?? null)) };
    const written: PlaybookWritten[] = [];
    for (const [index, { cache, write }] of (playbook.caches ?? []).entries()) {
      const reply = await caches.write(
        { cache, key: `${claim}:${playbook.id}:${index}`, write: fillWrite(write.map((operation) => ({ ...operation })), values) },
        { cause, chain },
      );
      written.push({ playbookId: playbook.id, cache, ...(reply.ok ? {} : { refused: reply.problems.map(({ at, problem }) => `${at}: ${problem}`).join(" ") }) });
    }
    return written;
  }

  /** The agent is gone, and its records with it. */
  async forget(agentId: string): Promise<void> {
    clearTimeout(this.kept.get(agentId)?.retry);
    this.kept.delete(agentId);
    for (const { cache } of await this.options.store.list(agentId)) await this.options.store.remove(agentId, cache);
  }

  stop(): void {
    this.stopped = true;
    for (const { retry } of this.kept.values()) clearTimeout(retry);
  }

  /** Resolves when nothing is being passed on. */
  async idle(): Promise<void> {
    await Promise.all([...this.kept.values()].map(({ work }) => work));
  }

  private keep(agentId: string): Kept {
    const before = this.kept.get(agentId);
    if (before) return before;
    const { store, checkDesign } = this.options;
    const caches = createCaches({ store, agent: agentId, keepEvents: true, ...(checkDesign ? { checkDesign: (next) => checkDesign(agentId, next) } : {}) });
    // Whoever writes doesn't wait for what follows from it.
    caches.watch(({ cache }) => { void this.changed(agentId, cache); });
    const kept: Kept = { caches, again: false, failures: 0 };
    this.kept.set(agentId, kept);
    return kept;
  }

  private passOnSoon(agentId: string): Promise<void> {
    const kept = this.keep(agentId);
    kept.again = true;
    return kept.work ??= this.passOn(agentId, kept);
  }

  /** Oldest first. One that fails holds back those after it, so that playbooks hear of changes in the order they were made. */
  private async passOn(agentId: string, kept: Kept): Promise<void> {
    const { store, follow, failed } = this.options;
    try {
      while (kept.again && !this.stopped) {
        kept.again = false;
        for (const { event } of await store.events(agentId)) {
          if (this.stopped) return;
          await follow(agentId, event);
          await store.settle(agentId, event.id);
        }
        kept.failures = 0;
      }
    } catch (error) {
      failed(agentId, error);
      if (this.stopped || kept.retry) return;
      kept.retry = setTimeout(() => {
        kept.retry = undefined;
        void this.passOnSoon(agentId);
      }, Math.min(FIRST_RETRY_MS * 2 ** kept.failures++, LONGEST_RETRY_MS));
      kept.retry.unref();
    } finally {
      kept.work = undefined;
    }
  }
}

/** What playbooks wrote, for the agent that is told of their event. */
export function renderPlaybookWrites(written: ReadonlyArray<PlaybookWritten>): string {
  const writes = written.map(({ playbookId, cache, refused }) => {
    const about = `playbook="${escapeXml(playbookId)}" cache="${escapeXml(cache)}"`;
    return refused === undefined ? `  <write ${about} status="done"/>` : `  <write ${about} status="refused">${escapeXml(refused)}</write>`;
  });
  return `<cache-writes note="Your playbooks made these before you were started. What is done is done. What was refused is not, and is for you to settle.">\n${writes.join("\n")}\n</cache-writes>`;
}
