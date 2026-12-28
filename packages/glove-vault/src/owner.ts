// One owner's part of the store, as one process sees it: reading and changing
// the state, telling listeners what happened in any process, and saying that
// this process is alive while it has calls open.

import { randomBytes, toBase64url } from "./bytes.js";
import { newId } from "./ids.js";
import type { VaultEvent, VaultLogAction, VaultLogEntry } from "./protocol.js";
import { lastEvent } from "./state.js";
import { emptyState, type NumberedEvent, type StateChange, type VaultState, type VaultStore } from "./store.js";
import { unref } from "./timers.js";

export type Listener = (event: VaultEvent) => void | Promise<void>;

interface Listening {
  readonly listener: Listener;
  /** Makes the first event from the state, and does so again when events were missed. */
  readonly first: ((state: VaultState) => Promise<VaultEvent>) | undefined;
  /** The number of the last event it doesn't have to hear of any more. */
  since: number;
}

/** How long a process counts as alive after it last said so. Longer than a pause for collecting garbage, shorter than a person's patience. */
const ALIVE_FOR = 15_000;
/** How long to wait before the first event is tried again, the first time and at most. */
const FIRST_AGAIN = 1000;
const FIRST_AGAIN_AT_MOST = 30_000;

export class OwnerStore {
  readonly owner: string;
  readonly store: VaultStore;
  /** This process, by a name nobody had before. */
  readonly host = toBase64url(randomBytes(12));
  private readonly aliveFor: number;
  private readonly onError: (error: unknown) => void;
  private readonly listeners = new Set<Listening>();
  private readonly followers = new Set<(state: VaultState) => void>();
  private starting: Promise<void> | undefined;
  private unsubscribe: (() => void) | undefined;
  private seen = 0;
  private saying: { readonly until: number; readonly written: Promise<void> } | undefined;
  private looking = false;
  private lookAgain = false;
  private telling: Promise<void> = Promise.resolve();

  constructor(owner: string, store: VaultStore, onError: (error: unknown) => void, aliveFor = ALIVE_FOR) {
    this.owner = owner;
    this.store = store;
    this.onError = onError;
    this.aliveFor = aliveFor;
  }

  /** Everything waits for this, so that no event falls between "before" and "since". */
  ready(): Promise<void> {
    this.starting ??= this.store.read(this.owner).then((state) => {
      this.seen = lastEvent(state);
      if (state) this.notice(state);
    }).catch((error: unknown) => {
      this.starting = undefined;
      throw error;
    });
    return this.starting;
  }

  async read(): Promise<VaultState> {
    await this.ready();
    return await this.store.read(this.owner) ?? emptyState(this.owner);
  }

  async change<R>(change: (state: VaultState) => StateChange<R>): Promise<R> {
    await this.ready();
    let after: VaultState | undefined;
    const result = await this.store.update(this.owner, (state) => {
      const outcome = change(state ?? emptyState(this.owner));
      after = outcome.next;
      return outcome;
    });
    if (after) this.notice(after);
    return result;
  }

  async log(what: VaultLogAction, who: string, details: Omit<VaultLogEntry, "id" | "at" | "what" | "who"> = {}): Promise<void> {
    await this.store.append(this.owner, { id: newId("log"), at: new Date().toISOString(), what, who, ...details });
  }

  /** Tell the outside about a problem that an agent is only told the outline of. */
  problem(error: unknown): void {
    try {
      this.onError(error);
    } catch {
      // A listener for problems can't have one of its own.
    }
  }

  // ─── Hearing of changes ─────────────────────────────────────────────────────

  /** With `first`, a listener is given what that makes of the present state before anything else. */
  watch(listener: Listener, first?: Listening["first"]): () => void {
    const listening: Listening = { listener, first, since: first ? Number.POSITIVE_INFINITY : 0 };
    this.listeners.add(listening);
    this.listen();
    if (first) this.begin(listening);
    return () => {
      this.listeners.delete(listening);
      this.listenLess();
    };
  }

  /** In line with the events, so that nothing newer is told before it and nothing older after it. */
  private begin(listening: Listening, again = FIRST_AGAIN): void {
    this.telling = this.telling.then(async () => {
      if (!this.listeners.has(listening)) return;
      try {
        const state = await this.read();
        const event = await listening.first!(state);
        listening.since = lastEvent(state);
        this.give(listening, event);
      } catch (error) {
        this.problem(error);
        unref(setTimeout(() => this.begin(listening, Math.min(again * 2, FIRST_AGAIN_AT_MOST)), again));
      }
    });
  }

  /** Something happened that can't be told any more. What it led to is in the state. */
  private beginAgain(): void {
    for (const listening of this.listeners) if (listening.first) this.begin(listening);
  }

  private give({ listener }: Listening, event: VaultEvent): void {
    // Not waited for: one slow listener must not keep the others from hearing that somebody has to answer.
    Promise.resolve().then(() => listener(event)).catch((error: unknown) => this.problem(error));
  }

  /** Be given every state this process gets to know of. */
  follow(follower: (state: VaultState) => void): () => void {
    this.followers.add(follower);
    this.listen();
    return () => {
      this.followers.delete(follower);
      this.listenLess();
    };
  }

  private listen(): void {
    this.ready().catch((error: unknown) => this.problem(error));
    this.unsubscribe ??= this.store.onChange(this.owner, () => void this.look());
  }

  private listenLess(): void {
    if (this.listeners.size + this.followers.size) return;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Read the state because it may have changed. Any number of reasons to look while looking make one more look. */
  private async look(): Promise<void> {
    if (this.looking) {
      this.lookAgain = true;
      return;
    }
    this.looking = true;
    try {
      do {
        this.lookAgain = false;
        this.notice(await this.read());
      } while (this.lookAgain);
    } catch (error) {
      this.problem(error);
    } finally {
      this.looking = false;
    }
  }

  private notice(state: VaultState): void {
    const news = state.events.filter((entry) => entry.n > this.seen);
    if (news.length) {
      const missed = news[0]!.n > this.seen + 1;
      this.seen = news.at(-1)!.n;
      if (missed) this.beginAgain();
      // One after the other, so that a listener hears of things in the order they happened.
      for (const entry of news) this.telling = this.telling.then(() => this.tell(entry));
    }
    for (const follower of [...this.followers]) follower(state);
  }

  private async tell({ n, event }: NumberedEvent): Promise<void> {
    if (![...this.listeners].some(({ since }) => since < n)) return;
    try {
      let full: VaultEvent;
      if (event.type === "call.settled") {
        const call = await this.store.getCall(this.owner, event.uid);
        if (!call?.reply) return;
        full = { type: "call.settled", uid: call.uid, tool: call.tool, agent: call.agent, late: event.late, reply: call.reply };
      } else if (event.type === "release.ask") {
        full = { ...event, ...await this.contextOf(event.release.call) };
      } else {
        full = event;
      }
      for (const listening of [...this.listeners]) if (listening.since < n) this.give(listening, full);
    } catch (error) {
      this.problem(error);
      this.beginAgain();
    }
  }

  /** What the host said about a call, to go with its prompt. */
  async contextOf(uid: string): Promise<{ readonly context?: unknown }> {
    const context = (await this.store.getCall(this.owner, uid))?.context;
    return context === undefined ? {} : { context };
  }

  // ─── Being alive ────────────────────────────────────────────────────────────

  isAlive(state: VaultState, host: string): boolean {
    return host === this.host || Date.parse(state.hosts[host] ?? "") > Date.now();
  }

  /** Say that this process is there for its calls. Written down only when the last word is getting old. */
  alive(): Promise<void> {
    const now = Date.now();
    // A second call that comes while the first one's word is being written waits for that same word.
    if (this.saying && this.saying.until - now > this.aliveFor * 0.7) return this.saying.written;
    const until = now + this.aliveFor;
    const written = this.change((state) => {
      // Those that were silent for long are left out, or they would be kept for ever.
      const others = Object.entries(state.hosts).filter(([host, time]) => host !== this.host && Date.parse(time) > now - 10 * this.aliveFor);
      return { next: { ...state, hosts: { ...Object.fromEntries(others), [this.host]: new Date(until).toISOString() } }, result: undefined };
    });
    const saying = { until, written };
    this.saying = saying;
    written.catch(() => {
      if (this.saying === saying) this.saying = undefined;
    });
    return written;
  }

  /** How often to call `alive` while calls are open. */
  get aliveEvery(): number {
    return this.aliveFor / 5;
  }
}
