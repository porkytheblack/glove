// The way of one tool call: from the agent's arguments to a release for each
// secret, to the answers, to the executor, and back with a result. The host
// checks and carries. It never holds a value or a key that opens one.

import { randomBytes, toBase64url } from "./bytes.js";
import { isPlainObject } from "./canonical.js";
import { checkContext } from "./context.js";
import { destinationName } from "./destinations.js";
import { isVaultError, sentenceFor, VaultError } from "./errors.js";
import { canBeGranted, grantCovers, grantStands } from "./grants.js";
import { fieldsOf } from "./items.js";
import { trustNotes, type KeyServiceLink } from "./key-service-link.js";
import { checkMarks } from "./marks.js";
import type { ChannelEvent, ChannelReply, ExecutorChannel, OpenedCall } from "./messages.js";
import type { OwnerStore } from "./owner.js";
import type { Grant, ItemLabels, Release, ReleaseAnswer, ReleaseState, VaultCall, VaultCallReply, VaultErrorCode } from "./protocol.js";
import { readArguments } from "./references.js";
import { answerSignedBy, checkAnswer, checkVia } from "./releases.js";
import { closeCall, endReleases, entryOf, isAwaited, isOpen, moveRelease, withEvents, without, withWaiting } from "./state.js";
import type { StoredCall, StoredRelease, VaultState } from "./store.js";
import { unref } from "./timers.js";
import { oneLine } from "./words.js";

export type Decision = { readonly allow: "once" | "task" | "always" } | { readonly decline: true };

interface OpenCall {
  readonly call: VaultCall;
  readonly outcome: Promise<VaultCallReply>;
  readonly settle: (reply: VaultCallReply) => void;
  /** Done when the call was looked at once: it runs, somebody was asked, or it is over. */
  raised: Promise<void>;
  releases: ReadonlyArray<string>;
  phase: "opening" | "asking" | "running" | "over";
  /** Its steps, one after the other. Answers, time limits and changes in the store arrive whenever they like. */
  turn: Promise<unknown>;
  timer: ReturnType<typeof setTimeout> | undefined;
  /** Somebody was told to wait for the outcome. */
  promised: boolean;
  /** Releases a grant could not answer after all, so the person is asked. */
  readonly askPerson: Set<string>;
}

/** A release that can be answered now, and why. */
type Way = { readonly release: Release; readonly approval: NonNullable<StoredRelease["approval"]> } | { readonly release: Release; readonly grant: Grant };

const DEFAULT_WAIT = 20_000;
/** Timers hold no more than this, and take anything larger for no time at all. */
const LONGEST_TIMER = 2 ** 31 - 1;
/** How long after its time a release is given up here, in case the executor never says so. */
const GRACE = 3000;

const NOTHING_USED = "Nothing was used.";
const UNSURE = "It may or may not have gone through.";

export class Calls {
  private readonly owner: OwnerStore;
  private readonly executor: ExecutorChannel;
  private readonly service: KeyServiceLink;
  private readonly open = new Map<string, OpenCall>();
  /** Calls this process is claiming at the moment, so that the same one sent twice at once waits for the first. */
  private readonly claiming = new Map<string, Promise<unknown>>();
  private stopListening: (() => void) | undefined;

  constructor(owner: OwnerStore, executor: ExecutorChannel, service: KeyServiceLink) {
    this.owner = owner;
    this.executor = executor;
    this.service = service;
  }

  // ─── The agent's side ───────────────────────────────────────────────────────

  async call(input: VaultCall, options: { readonly waitMs?: number; readonly signal?: AbortSignal } = {}): Promise<VaultCallReply> {
    const waitMs = Math.min(LONGEST_TIMER, Math.max(0, options.waitMs ?? DEFAULT_WAIT));
    let call: VaultCall;
    try {
      call = checkCall(input);
    } catch (error) {
      // What is wrong with the host's part of it isn't something the agent can put right.
      if (isVaultError(error) && !AGENTS_CODES.has(error.code)) this.owner.problem(error);
      return replyFor(error);
    }
    if (options.signal?.aborted) return { ok: false, code: "expired", message: `The call was stopped. ${NOTHING_USED}` };
    try {
      // Nothing may come between the last look and the claim, or the same call sent twice at once would be claimed twice.
      for (let claiming; (claiming = this.claiming.get(call.uid));) await claiming;
      const here = this.open.get(call.uid);
      if (here) return await this.wait(here, waitMs, options.signal);
      const claimed = this.claim(call);
      this.claiming.set(call.uid, claimed.catch(() => {}));
      const got = await claimed.finally(() => this.claiming.delete(call.uid));
      return "outcome" in got ? await this.wait(got, waitMs, options.signal) : await this.waitForAnother(got, waitMs, options.signal);
    } catch (error) {
      this.owner.problem(error);
      return { ok: false, code: "failed", message: `The call could not be made. ${NOTHING_USED}` };
    }
  }

  /** Keep the call under its uid. When it was kept before, this one doesn't run. */
  private async claim(call: VaultCall): Promise<OpenCall | StoredCall> {
    await this.owner.alive();
    const claim = toBase64url(randomBytes(12));
    const kept = await this.owner.store.keepCall(this.owner.owner, {
      uid: call.uid, tool: call.tool, agent: call.agent.id, host: this.owner.host, claim, at: new Date().toISOString(),
      ...(call.context === undefined ? {} : { context: call.context }),
    });
    if (kept.claim !== claim) return kept;

    let settle!: (reply: VaultCallReply) => void;
    const outcome = new Promise<VaultCallReply>((done) => { settle = done; });
    const open: OpenCall = {
      call, outcome, settle, raised: Promise.resolve(), releases: [], phase: "opening", turn: Promise.resolve(), timer: undefined,
      promised: false, askPerson: new Set(),
    };
    this.open.set(call.uid, open);
    this.listenWhileOpen();
    open.raised = this.step(open, () => this.raise(open));
    return open;
  }

  private async wait(open: OpenCall, waitMs: number, signal: AbortSignal | undefined): Promise<VaultCallReply> {
    const stop = () => void this.stop(open);
    signal?.addEventListener("abort", stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // The time counts from here. Before, nobody knows yet whether there is anything to wait for.
      await open.raised;
      const settled = await Promise.race([open.outcome, new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), waitMs); })]);
      if (settled) return settled;
      const { uid, context } = open.call;
      open.promised = true;
      const added = await this.promise(uid, this.owner.host, context !== undefined);
      if (open.phase !== "over") return pending(open.phase === "running", open.releases[0]);
      // It ended while that was written down, so there is nothing to wait for.
      const reply = await open.outcome;
      if (added) await this.unpromise(uid);
      return reply;
    } finally {
      clearTimeout(timer);
      // Whoever was told to wait goes on with other work, and stopping that work doesn't stop this.
      signal?.removeEventListener("abort", stop);
    }
  }

  /**
   * Write down that somebody waits for a call, before they are told to. Then
   * its outcome is found even when this process isn't there any more. True
   * when nobody waited for it yet.
   */
  private promise(uid: string, host: string, keep: boolean): Promise<boolean> {
    return this.owner.change((state) => entryOf(state.waiting, uid) ? { result: false }
      : { next: withWaiting(state, uid, { about: "call", host, keep, over: false }), result: true },
    ).catch((error: unknown) => {
      // The call is on its way in any case, and whoever waits has to know that.
      this.owner.problem(error);
      return false;
    });
  }

  private unpromise(uid: string): Promise<void> {
    return this.owner.change((state) => ({ next: { ...state, waiting: without(state.waiting, [uid]) }, result: undefined }))
      .catch((error: unknown) => this.owner.problem(error));
  }

  /** The same call came before, and another process has it or had it. */
  private async waitForAnother({ uid, host, reply, context }: StoredCall, waitMs: number, signal: AbortSignal | undefined): Promise<VaultCallReply> {
    if (reply) return reply;
    let promised = false;
    const outcome = (async (): Promise<VaultCallReply> => {
      for (;;) {
        const kept = await this.owner.store.getCall(this.owner.owner, uid);
        if (kept?.reply) {
          // The one that ran it may have ended it before it could see that somebody waits here.
          if (promised) await this.owner.change((state) => isAwaited(state, uid) ? { next: closeCall(state, uid, true), result: undefined } : { result: undefined });
          return kept.reply;
        }
        const state = await this.owner.read();
        if (!this.owner.isAlive(state, host) || (host === this.owner.host && !this.open.has(uid))) return await this.bury(uid, state);
        await new Promise<void>((next) => unref(setTimeout(next, 500)));
      }
    })();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tooLong!: () => void;
    const limit = new Promise<undefined>((done) => { tooLong = () => done(undefined); });
    timer = setTimeout(tooLong, waitMs);
    signal?.addEventListener("abort", tooLong, { once: true });
    try {
      const settled = await Promise.race([outcome, limit]);
      if (settled) return settled;
      await this.promise(uid, host, context !== undefined);
      promised = true;
      outcome.catch((error: unknown) => this.owner.problem(error));
      return pending(false, releasesOf(await this.owner.read(), uid)[0]?.release.id);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", tooLong);
    }
  }

  /** The person or the application stopped the agent. A call that isn't running yet is withdrawn. */
  private stop(open: OpenCall): Promise<unknown> {
    return this.step(open, async () => {
      if (open.phase === "running") await this.executor.request({ type: "call.close", owner: this.owner.owner, uid: open.call.uid });
      else await this.finish(open, { ok: false, code: "expired", message: `The call was stopped. ${NOTHING_USED}` }, "expired");
    });
  }

  // ─── The way of a call ──────────────────────────────────────────────────────

  private async raise(open: OpenCall): Promise<void> {
    const { call } = open;
    const state = await this.owner.read();
    const read = readArguments(call.args, call.marks);
    if (!read.ok) {
      const card = read.item !== undefined && entryOf(state.items, read.item)?.labels.kind === "card";
      return this.finish(open, card ? refusal("pay_only") : { ok: false, code: read.code, message: read.message }, "failed");
    }
    const items: Record<string, { readonly labels: ItemLabels; readonly fields: ReadonlyArray<string> }> = {};
    for (const reference of read.references) {
      const item = entryOf(state.items, reference.item);
      if (!item) return this.finish(open, refusal("no_such_item"), "failed");
      items[item.id] = { labels: item.labels, fields: fieldsOf(item) };
    }

    const { releases } = await this.executor.request({ type: "call.open", owner: this.owner.owner, items, call: openedCall(call, read.args) });
    if (!releases.length) return this.run(open);

    open.releases = releases.map((release) => release.id);
    open.phase = "asking";
    if (!await this.canAnswer(state)) return this.finish(open, refusal("no_keyholder"), "failed");
    const last = Math.max(...releases.map((release) => Date.parse(release.expires_at)));
    open.timer = setTimeout(() => void this.step(open, () => this.finish(open, refusal("expired"), "expired")), last - Date.now() + GRACE);
    unref(open.timer);

    const covering = new Map<string, Grant | undefined>();
    for (const release of releases) covering.set(release.id, await this.grantFor(state, release));
    const service = await this.service.keyholder(state);
    const itemGone = await this.owner.change((now) => {
      if (Object.keys(items).some((id) => !entryOf(now.items, id))) return { result: true };
      // Nobody is asked about what the key service may answer by itself.
      const asks = releases.filter((release) => !service || !covering.get(release.id));
      const raised = Object.fromEntries(releases.map((release): readonly [string, StoredRelease] =>
        [release.id, { release, host: this.owner.host, ...(asks.includes(release) ? { asked: true } : {}) }]));
      return {
        next: withEvents({ ...now, releases: { ...now.releases, ...raised } }, ...asks.map((release) => ask(release, covering.get(release.id)))),
        result: false,
      };
    });
    if (itemGone) return this.finish(open, refusal("no_such_item"), "failed");
    for (const release of releases) await this.owner.log("release.asked", call.agent.id, await about(release));
    await this.advance(open);
  }

  /** Go as far as the answers allow. */
  private async advance(open: OpenCall): Promise<void> {
    if (open.phase !== "asking") return;
    const state = await this.owner.read();
    const kept = open.releases.map((id) => entryOf(state.releases, id));
    const ended = kept.find((entry) => entry && !isOpen(entry.release.state));
    if (ended?.release.state === "declined") return this.finish(open, refusal("declined"), "expired");
    // An item that was deleted in the meantime ends its releases too, and the agent can do more with this answer.
    if (kept.some((entry) => entry && !entryOf(state.items, entry.release.item))) return this.finish(open, refusal("no_such_item"), "expired");
    if (ended || kept.some((entry) => !entry)) return this.finish(open, refusal("expired"), "expired");

    const waiting: StoredRelease[] = [];
    for (const entry of kept as StoredRelease[]) {
      if (entry.release.state !== "pending") continue;
      if (!entry.answer || !await this.deliverStored(state, entry, entry.answer)) waiting.push(entry);
    }
    if (waiting.length) {
      // The key service is asked when everything else is there, so that a one-time code is still good when it is used.
      const ways: Way[] = [];
      for (const { release, approval } of waiting) {
        const grant = approval || open.askPerson.has(release.id) ? undefined : await this.grantFor(state, release);
        if (approval) ways.push({ release, approval });
        else if (grant) ways.push({ release, grant });
      }
      if (ways.length < waiting.length) return;
      if (!await this.service.keyholder(state)) {
        // A grant can wait for a device. A person who said yes here has done their part, and nothing else will come of it.
        if (ways.some((way) => "approval" in way)) await this.finish(open, refusal("no_keyholder"), "failed");
        return;
      }
      for (const way of ways) if (!await this.askService(open, state, way)) return;
    }
    this.run(open);
  }

  /** Have the key service answer. False when the call has ended, or the person has to be asked after all. */
  private async askService(open: OpenCall, state: VaultState, way: Way): Promise<boolean> {
    const { release } = way;
    let said: ChannelReply<"release.ask">;
    try {
      said = await this.service.answer(state, release, state.items[release.item]!, "grant" in way ? { grant: way.grant } : way.approval);
    } catch (error) {
      await this.withoutService(open, way, error);
      return false;
    }
    // The person said yes to this use in any case. A task that ended in the meantime only means that nothing is remembered.
    if (said.grant) await this.addGrant(said.grant).catch((error: unknown) => this.owner.problem(error));
    try {
      await this.deliver(state, release, said.answer, "grant" in way ? { who: way.grant.created_by, grant: way.grant.id } : { who: way.approval.by });
      return true;
    } catch (error) {
      await this.fail(open, error);
      return false;
    }
  }

  /** The key service did not answer. Where a grant would have, the person is asked, and one of their devices can. */
  private async withoutService(open: OpenCall, way: Way, error: unknown): Promise<void> {
    const code = isVaultError(error) ? error.code : "failed";
    const stopped = code === "executor_unavailable";
    // In the executor's own process it did not stop alone, and the one-time key is gone too.
    if (stopped && !this.service.apart) return this.fail(open, error);
    const ungranted = code === "bad_grant" || code === "untrusted_keyholder";
    if (!("grant" in way && ungranted)) this.owner.problem(error);
    if ("grant" in way && (ungranted || stopped)) {
      const { release } = way;
      open.askPerson.add(release.id);
      await this.owner.change((now) => {
        const kept = entryOf(now.releases, release.id);
        const releases = kept ? { ...now.releases, [release.id]: { ...kept, asked: true as const } } : now.releases;
        return { next: withEvents({ ...now, releases }, ask(release, undefined)), result: undefined };
      });
      return;
    }
    await this.finish(open, stopped ? refusal("no_keyholder")
      : AGENTS_CODES.has(code) && code !== "failed" ? refusal(code as VaultErrorCode)
      : { ok: false, code: "failed", message: `The secret could not be opened. ${NOTHING_USED}` }, "failed");
  }

  /** Give an answer to the executor. It is written down before the value can be used. */
  private async deliver(state: VaultState, release: Release, answer: ReleaseAnswer, by: { readonly who: string; readonly grant?: string }): Promise<void> {
    await this.executor.request({ type: "release.answer", answer, ...trustNotes(state) });
    const { who, ...rest } = by;
    await this.owner.log("release.allowed", who, { ...await about(release), how: answer.via, keyholder: answer.keyholder, ...rest });
    await this.owner.change((now) => {
      // Another process may have given this one up for dead. Then the agent was told that nothing was used, and nothing may be.
      if (entryOf(now.releases, release.id)?.release.state !== "pending") throw new VaultError("release_over", "That release is over.");
      return { next: moveRelease(now, release.id, "sealed"), result: undefined };
    });
  }

  /** Take an answer that was left in the store. A wrong one is taken away again, so that a right one can come. */
  private async deliverStored(state: VaultState, { release }: StoredRelease, answer: ReleaseAnswer): Promise<boolean> {
    try {
      await this.deliver(state, release, answer, { who: answer.keyholder });
      return true;
    } catch (error) {
      if (!isAnswersFault(error)) throw error;
      this.owner.problem(error);
      await this.owner.change((now) => {
        const kept = entryOf(now.releases, release.id);
        if (!kept?.answer) return { result: undefined };
        const { answer: _, ...rest } = kept;
        return { next: { ...now, releases: { ...now.releases, [release.id]: rest } }, result: undefined };
      });
      return false;
    }
  }

  private run(open: OpenCall): void {
    open.phase = "running";
    clearTimeout(open.timer);
    // Not waited for here. Whoever answered wants to know that the answer counts, not how the call ends.
    this.executor.request({ type: "call.run", owner: this.owner.owner, uid: open.call.uid }).then(
      ({ reply, state }) => this.step(open, () => this.finish(open, reply, state)),
      (error: unknown) => {
        this.owner.problem(error);
        return this.step(open, () => this.finish(open, { ok: false, code: "failed", message: `The call was cut off. ${UNSURE}` }, "failed"));
      },
    ).catch((error: unknown) => this.owner.problem(error));
  }

  /** Write down how a call ended, then tell whoever waits. */
  private async finish(open: OpenCall, reply: VaultCallReply, as: ReleaseState): Promise<void> {
    const wasRunning = open.phase === "running";
    open.phase = "over";
    clearTimeout(open.timer);
    // The executor has forgotten a call that ran. Any other it still holds a key for.
    if (!wasRunning && open.releases.length) {
      this.executor.request({ type: "call.close", owner: this.owner.owner, uid: open.call.uid }).catch(() => {});
    }
    try {
      reply = (await this.owner.store.settleCall(this.owner.owner, open.call.uid, reply)).reply ?? reply;
      if (open.releases.length || open.promised) await this.closeReleases(open.call.uid, open.releases, as, open.promised);
    } catch (error) {
      // The agent still has to hear what really happened.
      this.owner.problem(error);
    }
    // Only now. Until its outcome is kept, the same call sent again has to find it here and not take it for lost.
    this.open.delete(open.call.uid);
    this.listenWhileOpen();
    open.settle(reply);
  }

  private async closeReleases(uid: string, ids: ReadonlyArray<string>, as: ReleaseState, late: boolean): Promise<void> {
    const ended = await this.owner.change((state) => {
      const still = ids.flatMap((id) => entryOf(state.releases, id)?.release ?? []).filter((release) => isOpen(release.state));
      return { next: closeCall(endReleases(state, ids, as), uid, late), result: still };
    });
    for (const release of ended) await this.owner.log(`release.${as as "used" | "failed" | "expired"}`, release.agent, await about(release));
  }

  // ─── Answers ────────────────────────────────────────────────────────────────

  async answer(input: unknown): Promise<Release> {
    const answer = checkAnswer(input);
    const state = await this.owner.read();
    const { release } = openRelease(state, answer.release);
    const keyholder = state.keyholders.find((entry) => entry.id === answer.keyholder);
    if (!keyholder) throw new VaultError("untrusted_keyholder", "That is not one of this vault's keyholders.");
    if (!await answerSignedBy(answer, keyholder.signing_key)) throw new VaultError("bad_answer", "The answer's signature is not the keyholder's.");
    if (answer.decision === "decline") return this.decline(release, keyholder.id, answer.via);

    const open = this.holding(release.id);
    if (open) {
      await this.stepFor(open, async () => {
        const now = await this.owner.read();
        openRelease(now, release.id);
        await this.deliver(now, release, answer, { who: answer.keyholder });
        await this.advance(open);
      });
    } else {
      await this.owner.change((now) => {
        const kept = openRelease(now, release.id);
        return { next: { ...now, releases: { ...now.releases, [release.id]: { ...kept, answer } } }, result: undefined };
      });
    }
    return this.release(release.id);
  }

  async decide(id: string, decision: Decision, by: { readonly id: string; readonly via: string }): Promise<Release> {
    if (typeof by?.id !== "string" || !by.id.trim()) throw new VaultError("bad_answer", "Say who decided.");
    const via = checkVia(by.via);
    const state = await this.owner.read();
    const { release } = openRelease(state, id);
    if ("decline" in decision) return this.decline(release, by.id, via);
    if (!["once", "task", "always"].includes(decision.allow)) throw new VaultError("bad_answer", "A yes is once, for the task, or always.");
    const remember = decision.allow === "once" ? undefined : decision.allow;
    if (remember === "task" && release.task === null) throw new VaultError("no_task", "This work has no task to allow it for.");
    const kind = entryOf(state.items, release.item)?.labels.kind;
    if (remember && kind && !canBeGranted(kind)) throw new VaultError("bad_grant", "This has to be approved each time.");
    if (!state.keyholders.some((entry) => entry.kind === "service")) {
      throw new VaultError("no_key_service", "This vault has no key service, so only one of the owner's devices can say yes.");
    }
    await this.owner.change((now) => {
      const kept = openRelease(now, id);
      return { next: { ...now, releases: { ...now.releases, [id]: { ...kept, approval: { by: by.id, via, ...(remember ? { remember } : {}) } } } }, result: undefined };
    });
    const open = this.holding(id);
    if (open) await this.step(open, () => this.advance(open));
    return this.release(id);
  }

  private async decline(release: Release, who: string, via: string): Promise<Release> {
    await this.owner.change((state) => {
      openRelease(state, release.id);
      return { next: moveRelease(state, release.id, "declined"), result: undefined };
    });
    await this.owner.log("release.declined", who, { ...await about(release), how: via });
    const open = this.holding(release.id);
    if (open) await this.step(open, () => this.advance(open));
    return this.release(release.id);
  }

  async release(id: string): Promise<Release> {
    const kept = entryOf((await this.owner.read()).releases, id);
    if (!kept) throw new VaultError("no_such_release", "There is no such release, or it was over long ago.");
    return kept.release;
  }

  /** Add a grant that a keyholder made. A device that can answer by itself hears which open releases it covers. */
  async addGrant(grant: Grant): Promise<void> {
    const added = await this.owner.change((state) => {
      if (grant.task !== null && state.ended_tasks.includes(grant.task)) throw new VaultError("bad_grant", "That task is over.");
      const item = entryOf(state.items, grant.item);
      if (!item) throw new VaultError("no_such_item", "The item of this grant was deleted.");
      if (entryOf(state.grants, grant.id)) return { result: undefined };
      return {
        next: withEvents({ ...state, grants: { ...state.grants, [grant.id]: grant } }, { type: "grant.changed", id: grant.id, deleted: false }),
        result: { title: item.labels.title },
      };
    });
    if (!added) return;
    await this.owner.log("grant.added", grant.created_by, {
      item: grant.item, title: added.title, field: grant.field, where: grant.destinations.join(", "), grant: grant.id,
      ...(grant.task === null ? {} : { task: grant.task }),
    });
    const state = await this.owner.read();
    const covered: Release[] = [];
    for (const { release, answer, approval } of Object.values(state.releases)) {
      if (release.state === "pending" && !answer && !approval && await this.covers(state, grant, release)) covered.push(release);
    }
    if (covered.length) await this.owner.change((now) => ({ next: withEvents(now, ...covered.map((release) => ask(release, grant))), result: undefined }));
  }

  /** A standing grant that answers this release. Its signature is checked here, and again by whoever opens the value. */
  async grantFor(state: VaultState, release: Release): Promise<Grant | undefined> {
    for (const grant of Object.values(state.grants)) if (await this.covers(state, grant, release)) return grant;
    return undefined;
  }

  private async covers(state: VaultState, grant: Grant, release: Release): Promise<boolean> {
    const item = entryOf(state.items, release.item);
    return item !== undefined && canBeGranted(item.labels.kind) && grantCovers(grant, release, await destinationName(release.destination))
      && await grantStands(grant, state.keyholders);
  }

  /** Whether anybody could say yes. A recovery code opens a vault but doesn't answer releases. */
  private async canAnswer(state: VaultState): Promise<boolean> {
    return state.keyholders.some((keyholder) => keyholder.kind === "device" || keyholder.kind === "passkey")
      || await this.service.keyholder(state) !== undefined;
  }

  // ─── Other processes ────────────────────────────────────────────────────────

  /** What the executor says by itself. */
  private heard(event: ChannelEvent): void {
    if (event.type === "executor.gone") {
      // What runs is told by its own request. What waits has lost its one-time key.
      for (const open of this.open.values()) this.expire(open);
      return;
    }
    const open = this.holding(event.release);
    if (!open) return;
    if (event.state === "expired") return this.expire(open);
    // Written down as soon as it happened. The call may still run for a while, and this process may not live to see its end.
    void this.step(open, async () => {
      const release = await this.owner.change((state) => {
        const kept = entryOf(state.releases, event.release)?.release;
        return kept && isOpen(kept.state) ? { next: moveRelease(state, event.release, "used"), result: kept } : { result: undefined };
      });
      if (release) await this.owner.log("release.used", release.agent, await about(release));
    });
  }

  private expire(open: OpenCall): void {
    if (open.phase !== "asking") return;
    void this.step(open, () => open.phase === "asking" ? this.finish(open, refusal("expired"), "expired") : undefined);
  }

  /**
   * Hear of the executor and the store while calls are open here, and say that
   * this process is alive. With nothing open it holds on to nothing, so a
   * vault can be made for one request and forgotten.
   */
  private listenWhileOpen(): void {
    if (this.open.size && !this.stopListening) {
      const stops = [
        this.executor.on((event) => this.heard(event)),
        // Answers may arrive in another process.
        this.owner.follow((state) => {
          for (const open of this.open.values()) {
            if (open.phase === "asking" && open.releases.some((id) => hasNews(entryOf(state.releases, id)))) void this.step(open, () => this.advance(open));
          }
        }),
      ];
      const pulse = setInterval(() => void this.owner.alive().catch((error: unknown) => this.owner.problem(error)), this.owner.aliveEvery);
      unref(pulse);
      this.stopListening = () => {
        clearInterval(pulse);
        for (const stop of stops) stop();
      };
    } else if (!this.open.size) {
      this.stopListening?.();
      this.stopListening = undefined;
    }
  }

  /** End the calls of processes that are gone. Nobody can use their releases any more: the keys are lost. */
  async sweep(): Promise<void> {
    const state = await this.owner.read();
    const isLost = (uid: string, host: string) => !this.open.has(uid) && (host === this.owner.host || !this.owner.isAlive(state, host));
    const lost = [
      ...Object.values(state.releases).flatMap(({ release, host }) => isOpen(release.state) && isLost(release.call, host) ? [release.call] : []),
      ...Object.entries(state.waiting).flatMap(([uid, waiting]) => waiting.about === "call" && !waiting.over && isLost(uid, waiting.host) ? [uid] : []),
    ];
    for (const uid of new Set(lost)) await this.bury(uid, state);
  }

  /** Settle a call whose process is gone. */
  private async bury(uid: string, state: VaultState): Promise<VaultCallReply> {
    const releases = releasesOf(state, uid);
    // Only when a release still waited for its answer is it certain that nothing was sent: a call runs with all of them or not at all.
    const unused = releases.some(({ release }) => release.state !== "sealed" && release.state !== "used" && release.state !== "failed");
    const reply: VaultCallReply = unused
      ? { ok: false, code: "expired", message: `The program that made this call stopped before it was allowed. ${NOTHING_USED} You can make the same call again.` }
      : { ok: false, code: "failed", message: `The program that made this call stopped. ${UNSURE}` };
    const settled = await this.owner.store.settleCall(this.owner.owner, uid, reply);
    await this.closeReleases(uid, releases.map(({ release }) => release.id), unused ? "expired" : "failed", true);
    return settled.reply ?? reply;
  }

  /** Withdraw every open call. For a program that is about to end. */
  async close(): Promise<void> {
    await Promise.all([...this.open.values()].map(async (open) => {
      await this.stop(open);
      await open.outcome;
    }));
  }

  // ─── Steps ──────────────────────────────────────────────────────────────────

  private holding(release: string): OpenCall | undefined {
    for (const open of this.open.values()) if (open.releases.includes(release)) return open;
    return undefined;
  }

  /** Do something with a call when nothing else is being done with it. A failure ends the call and is not passed on. */
  private step(open: OpenCall, work: () => Promise<void> | undefined): Promise<void> {
    return this.stepFor(open, async () => { await work(); }).catch(() => {});
  }

  /** The same for somebody who wants to know. An answer that is wrong is their problem and leaves the call as it was. */
  private stepFor(open: OpenCall, work: () => Promise<void>): Promise<void> {
    const turn = open.turn.then(async () => {
      if (open.phase === "over") throw new VaultError("release_over", "That release is over.");
      try {
        await work();
      } catch (error) {
        if (!isAnswersFault(error)) await this.fail(open, error);
        throw error;
      }
    });
    open.turn = turn.catch(() => {});
    return turn;
  }

  private async fail(open: OpenCall, error: unknown): Promise<void> {
    if (open.phase === "over") return;
    if (open.phase === "running") {
      this.owner.problem(error);
      return this.finish(open, { ok: false, code: "failed", message: `The call failed. ${UNSURE}` }, "failed");
    }
    // The time ran out at this very moment, or the executor stopped and took the one-time key along.
    const over = open.phase === "asking" && isVaultError(error) && (error.code === "release_over" || error.code === "executor_unavailable");
    const reply = over ? refusal("expired") : replyFor(error);
    if (!reply.ok && reply.code === "failed") this.owner.problem(error);
    await this.finish(open, reply, over ? "expired" : "failed");
  }
}

// ─── Small things ─────────────────────────────────────────────────────────────

const AGENTS_CODES: ReadonlySet<string> = new Set<VaultErrorCode>([
  "declined", "expired", "wrong_destination", "wrong_field", "not_accepted", "pay_only", "no_keyholder", "no_such_item", "malformed", "failed",
]);

/** What an agent is told of an error that stopped a call before anything was used. */
function replyFor(error: unknown): VaultCallReply {
  if (isVaultError(error) && AGENTS_CODES.has(error.code)) return { ok: false, code: error.code as VaultErrorCode, message: error.message };
  return { ok: false, code: "failed", message: `The call could not be made. ${NOTHING_USED}` };
}

/** Errors that are about an answer and not about the call it was for. */
function isAnswersFault(error: unknown): boolean {
  return isVaultError(error) && ["bad_answer", "untrusted_keyholder", "release_over"].includes(error.code);
}

function refusal(code: VaultErrorCode): VaultCallReply {
  return { ok: false, code, message: sentenceFor(code) };
}

function pending(running: boolean, release: string | undefined): VaultCallReply {
  return {
    ok: false, code: "release_pending", ...(release ? { release } : {}),
    message: running ? "The call is still running. Carry on with other work. You will be told how it ends." : sentenceFor("release_pending"),
  };
}

function ask(release: Release, grant: Grant | undefined): { readonly type: "release.ask"; readonly release: Release; readonly grant?: Grant } {
  return { type: "release.ask", release, ...(grant ? { grant } : {}) };
}

/** Whether something happened to a release that its call has not seen. */
function hasNews(kept: StoredRelease | undefined): boolean {
  return !kept || !isOpen(kept.release.state) || kept.answer !== undefined || kept.approval !== undefined;
}

function releasesOf(state: VaultState, uid: string): ReadonlyArray<StoredRelease> {
  return Object.values(state.releases).filter(({ release }) => release.call === uid);
}

/** A release that can still be answered. */
function openRelease(state: VaultState, id: string): StoredRelease {
  const kept = entryOf(state.releases, id);
  if (!kept) throw new VaultError("no_such_release", "There is no such release.");
  if (kept.release.state !== "pending" || kept.answer || kept.approval) throw new VaultError("release_over", "That release was answered already, or is over.");
  if (Date.parse(kept.release.expires_at) <= Date.now()) throw new VaultError("release_over", "That release ran out.");
  return kept;
}

/** What the log says about a release. */
async function about(release: Release): Promise<{ item: string; title: string; field: string; where: string; release: string; task?: string }> {
  return {
    item: release.item, title: release.title, field: release.field, where: await destinationName(release.destination), release: release.id,
    ...(release.task === null ? {} : { task: release.task }),
  };
}

/** The call as the executor takes it. The marks stay behind: it has its own. */
function openedCall({ uid, tool, agent, ownerStarted, task, purpose }: VaultCall, args: unknown): OpenedCall {
  return { uid, tool, args, agent, ownerStarted, ...(task === undefined ? {} : { task }), ...(purpose === undefined ? {} : { purpose }) };
}

/** The call in the shape everything after this relies on. It may come from another process. */
function checkCall(input: VaultCall): VaultCall {
  const text = (value: unknown, longest: number): value is string => typeof value === "string" && value.trim() !== "" && value.length <= longest;
  if (!isPlainObject(input) || !text(input.uid, 500) || !text(input.tool, 200) || !isPlainObject(input.agent) || !text(input.agent.id, 500)) {
    throw new VaultError("malformed", "The call isn't complete.");
  }
  checkMarks(input.marks);
  const name = text(input.agent.name, 10_000) ? oneLine(input.agent.name, 100) : undefined;
  return {
    uid: input.uid, tool: input.tool, args: input.args, marks: input.marks, ownerStarted: input.ownerStarted === true,
    agent: { id: input.agent.id, ...(name ? { name } : {}) },
    ...(text(input.task, 500) ? { task: input.task } : {}),
    ...(text(input.purpose, 1_000_000) ? { purpose: oneLine(input.purpose, 500) } : {}),
    ...(input.context === undefined ? {} : { context: checkContext(input.context) }),
  };
}
