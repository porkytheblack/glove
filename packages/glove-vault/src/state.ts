// Changes to an owner's state that several parts make. Each takes a state and
// gives the next one.

import type { Release, ReleaseState } from "./protocol.js";
import type { NumberedEvent, StoredRelease, VaultState, Waiting } from "./store.js";

/** Enough for a process that was busy for a moment. One that was away for longer reads the state itself. */
const EVENTS_KEPT = 100;
/** Releases that are over, for a screen that shows what just happened. */
const OVER_KEPT = 50;
/** For a host that gives a context and never says that somebody was told. */
const WAITING_KEPT = 1000;

export function isOpen(state: ReleaseState): boolean {
  return state === "pending" || state === "sealed";
}

export function lastEvent(state: VaultState | undefined): number {
  return state?.events.at(-1)?.n ?? 0;
}

export function withEvents(state: VaultState, ...events: ReadonlyArray<NumberedEvent["event"]>): VaultState {
  const from = lastEvent(state);
  return { ...state, events: [...state.events, ...events.map((event, at) => ({ n: from + at + 1, event }))].slice(-EVENTS_KEPT) };
}

/** Move a release to another state, and say so. A release that is over holds no answer any more. */
export function moveRelease(state: VaultState, id: string, to: ReleaseState): VaultState {
  const kept = state.releases[id];
  if (!kept || kept.release.state === to) return state;
  const release: Release = { ...kept.release, state: to };
  const { answer: _, approval: __, ...rest } = kept;
  const releases = { ...state.releases, [id]: { ...rest, release } };
  return withEvents({ ...state, releases: withoutOldest(releases) }, { type: "release.changed", release });
}

/** End those of these releases that are still open. */
export function endReleases(state: VaultState, ids: ReadonlyArray<string>, as: ReleaseState): VaultState {
  return ids.reduce((next, id) => next.releases[id] && isOpen(next.releases[id].release.state) ? moveRelease(next, id, as) : next, state);
}

/**
 * Withdraw releases nobody has answered yet. One that is sealed is left alone:
 * its value may be on its way already, and only the executor knows.
 */
export function withdrawReleases(state: VaultState, which: (release: Release) => boolean): VaultState {
  const ids = Object.values(state.releases).filter(({ release }) => release.state === "pending" && which(release)).map(({ release }) => release.id);
  return endReleases(state, ids, "expired");
}

/** The person saved what an agent asked for, or said no. */
export function closeSave(state: VaultState, id: string, saved: boolean): VaultState {
  const save = entryOf(state.saves, id);
  if (!save) return state;
  const { agent, labels: { title }, contexts } = save;
  const closed = { ...state, saves: without(state.saves, [id]) };
  return withEvents(contexts ? withWaiting(closed, id, { about: "save", title, agent, saved, contexts }) : closed, { type: "save.closed", id, saved });
}

/** Somebody waits for this, or has not heard yet how it ended. */
export function withWaiting(state: VaultState, id: string, waiting: Waiting): VaultState {
  return { ...state, waiting: Object.fromEntries([...Object.entries(without(state.waiting, [id])), [id, waiting] as const].slice(-WAITING_KEPT)) };
}

/** Whether somebody waits for a call that isn't over yet, as far as the state knows. */
export function isAwaited(state: VaultState, uid: string): boolean {
  const waiting = entryOf(state.waiting, uid);
  return waiting?.about === "call" && !waiting.over;
}

/** A call has its outcome. `late` when whoever made it may not have heard of that. */
export function closeCall(state: VaultState, uid: string, late: boolean): VaultState {
  const waiting = entryOf(state.waiting, uid);
  const awaited = isAwaited(state, uid);
  const next = !awaited ? state
    : waiting?.about === "call" && waiting.keep ? withWaiting(state, uid, { ...waiting, over: true })
    : { ...state, waiting: without(state.waiting, [uid]) };
  return withEvents(next, { type: "call.settled", uid, late: late || awaited });
}

/** End grants, and say so. */
export function endGrants(state: VaultState, ids: ReadonlyArray<string>): VaultState {
  return withEvents({ ...state, grants: without(state.grants, ids) }, ...ids.map((id) => ({ type: "grant.changed", id, deleted: true }) as const));
}

function withoutOldest(releases: Readonly<Record<string, StoredRelease>>): Readonly<Record<string, StoredRelease>> {
  const over = Object.values(releases).filter(({ release }) => !isOpen(release.state));
  if (over.length <= OVER_KEPT) return releases;
  const oldest = over.sort((a, b) => a.release.created_at < b.release.created_at ? -1 : 1).slice(0, over.length - OVER_KEPT);
  return without(releases, oldest.map(({ release }) => release.id));
}

/** A record without some of its names. */
export function without<T>(record: Readonly<Record<string, T>>, names: Iterable<string>): Readonly<Record<string, T>> {
  const gone = new Set(names);
  return Object.fromEntries(Object.entries(record).filter(([name]) => !gone.has(name)));
}

/** An entry of a record by a name that came from outside. */
export function entryOf<T>(record: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(record, name) ? record[name] : undefined;
}
