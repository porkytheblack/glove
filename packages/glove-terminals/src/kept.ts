// Changing a terminal in its store, one change at a time.
//
// Several people, the agent and a cache can want to change one terminal at the
// same moment, from more than one process. Each change is worked out from the
// version that is stored and takes its place only if that is still the one
// there. Otherwise it is worked out again from the new one.

import { settles, withoutPlaces } from "./act";
import { changedPlaces } from "./present";
import type { TerminalStore } from "./store";
import type { StoredTerminal } from "./terminal";

/** Changes that are remembered. A tap from before the first of them counts as one on something that has changed. */
const MOST_CHANGES = 100;
/** How often to look for changes other processes made, while somebody is watching. */
const LOOK_MS = 2_000;
/** Somebody else was faster this many times in a row: something is wrong with the store. */
const MOST_ATTEMPTS = 200;

/** What a client is shown. A change to anything else is the host's own business. */
const SHOWN = ["status", "document", "state", "rows", "stack", "answers", "withdrawn"] as const;

/** The fields that change. */
export type TerminalFields = Partial<Omit<StoredTerminal, "id" | "token" | "agent" | "revision" | "changes" | "changes_from">>;

export interface Change<T> {
  /** Left out when there is nothing to change. */
  readonly fields?: TerminalFields;
  /** Who changed it: `agent`, `cache` or a person. */
  readonly by?: string;
  readonly result: T;
}

export interface KeptOptions {
  readonly store: TerminalStore;
  readonly now: () => Date;
  /** Told of every change this process stores. `shown` says whether a client sees any of it. */
  readonly changed: (terminal: StoredTerminal, before: StoredTerminal, shown: boolean) => void;
  /** Finish the tap a terminal is claimed for, whose own process has stopped. */
  readonly finish: (terminal: StoredTerminal) => Promise<void>;
}

type Listener = (terminal: StoredTerminal) => void;

export class KeptTerminals {
  /** Who watches which terminal, and the last version each of them has. */
  private readonly watchers = new Map<string, Map<Listener, number>>();
  private looking: ReturnType<typeof setTimeout> | undefined;
  private stopHearing: (() => void) | undefined;

  constructor(private readonly options: KeptOptions) {}

  /** A terminal as it stands. One whose time is up is put away as expired first. */
  async get(id: string): Promise<StoredTerminal | undefined> {
    for (;;) {
      const terminal = await this.options.store.get(id);
      // A tap that came in time still counts, however long its write takes.
      if (!terminal || terminal.status !== "open" || terminal.claim || Date.parse(terminal.expires_at) > this.time()) return terminal ?? undefined;
      const expired = await this.put(terminal, {
        status: "expired",
        ended_at: terminal.expires_at,
        ...(terminal.state ? { state: withoutPlaces(terminal, terminal.state) } : {}),
      });
      if (expired) return expired;
    }
  }

  /**
   * Change a terminal. `edit` works the change out from the version it is
   * given, and is asked again when another change got there first, so it must
   * not do anything that can't be done twice.
   */
  async change<T>(id: string, edit: (terminal: StoredTerminal) => Change<T> | Promise<Change<T>>): Promise<{ readonly terminal: StoredTerminal; readonly result: T } | undefined> {
    for (let attempt = 1; attempt <= MOST_ATTEMPTS; attempt++) {
      const terminal = await this.free(id);
      if (!terminal) return undefined;
      const { fields, by, result } = await edit(terminal);
      if (!fields) return { terminal, result };
      const changed = await this.put(terminal, fields, by);
      if (changed) return { terminal: changed, result };
      if (attempt > 5) await pause(Math.random() * 50);
    }
    throw new Error(`Terminal "${id}" is busy: its store kept refusing a change.`);
  }

  /** A terminal nobody is in the middle of changing. Waits for a tap that is still writing, and finishes one that was left. */
  async free(id: string): Promise<StoredTerminal | undefined> {
    for (let wait = 25; ; wait = Math.min(wait * 2, 250)) {
      const terminal = await this.get(id);
      if (!terminal?.claim) return terminal;
      if (Date.parse(terminal.claim.until) <= this.time()) await this.options.finish(terminal);
      else await pause(wait);
    }
  }

  /**
   * Put a new version in the place of `before`. Undefined when that isn't the
   * stored one any more. A change that leaves nothing to answer settles the
   * terminal, whoever makes it.
   */
  async put(before: StoredTerminal, fields: TerminalFields, by?: string): Promise<StoredTerminal | undefined> {
    const revision = before.revision + 1;
    const changed = { ...before, ...fields, revision };
    const after: StoredTerminal = { ...changed, ...(by === undefined ? {} : this.logged(before, changed, revision, by)), ...this.settled(changed) };
    if (!await this.options.store.replace(after, before.revision)) return undefined;
    const shown = SHOWN.some((field) => before[field] !== after[field]);
    if (shown) this.announce(after);
    this.options.changed(after, before, shown);
    return after;
  }

  /** Hear of each change after this version of a terminal, whichever process makes it. Returns a function that stops it. */
  watch({ id, revision }: Pick<StoredTerminal, "id" | "revision">, listener: Listener): () => void {
    const own = this.watchers.get(id) ?? new Map<Listener, number>();
    this.watchers.set(id, own.set(listener, revision));
    this.stopHearing ??= this.options.store.watch?.((terminal) => { this.announce(terminal); });
    this.look();
    return () => {
      own.delete(listener);
      if (!own.size && this.watchers.get(id) === own) this.watchers.delete(id);
    };
  }

  stop(): void {
    clearTimeout(this.looking);
    this.looking = undefined;
    this.stopHearing?.();
    this.stopHearing = undefined;
    this.watchers.clear();
  }

  private settled(terminal: StoredTerminal): TerminalFields | undefined {
    if (terminal.status !== "open" || terminal.claim || !settles(terminal)) return undefined;
    const at = this.options.now().toISOString();
    return {
      status: "resolved", ended_at: at, wake: { state: "pending", at, attempts: 0 },
      // The answer says more than what led to it, and holds the state.
      raised: undefined,
      ...(terminal.state ? { state: withoutPlaces(terminal, terminal.state) } : {}),
    };
  }

  private time(): number {
    return this.options.now().getTime();
  }

  /** What this change touched, for a tap by somebody who saw the terminal before it. */
  private logged(before: StoredTerminal, after: StoredTerminal, revision: number, by: string): Pick<StoredTerminal, "changes" | "changes_from"> | undefined {
    if (before.document === after.document && before.state === after.state && before.rows === after.rows) return undefined;
    const places = changedPlaces(before, after);
    if (!places.length) return undefined;
    const changes = [...before.changes, { revision, by, places }];
    const dropped = changes.length > MOST_CHANGES ? changes.splice(0, changes.length - MOST_CHANGES).at(-1) : undefined;
    return { changes, changes_from: dropped?.revision ?? before.changes_from };
  }

  private announce(terminal: StoredTerminal): void {
    const own = this.watchers.get(terminal.id);
    if (!own) return;
    for (const [listener, revision] of [...own]) {
      if (terminal.revision <= revision) continue;
      own.set(listener, terminal.revision);
      listener(terminal);
    }
  }

  /** While somebody watches, look now and then for what other processes changed, and for time that has run out. */
  private look(): void {
    if (this.looking || !this.watchers.size) return;
    this.looking = setTimeout(async () => {
      for (const id of [...this.watchers.keys()]) {
        // A store that can't be read now is asked again at the next look.
        const terminal = await this.get(id).catch(() => undefined);
        if (terminal) this.announce(terminal);
      }
      this.looking = undefined;
      this.look();
    }, LOOK_MS);
    unref(this.looking);
  }
}

export function pause(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/** Never keep a process running only for this timer. */
export function unref(timer: ReturnType<typeof setTimeout>): void {
  (timer as { unref?: () => void }).unref?.();
}
