// The vault of one owner, for the application: what it shows the person, and
// what the person does. It runs in the host. Everything it keeps is sealed or
// may be read by the owner's agents, and it holds no key that opens anything.

import { canonicalJson, isPlainObject } from "./canonical.js";
import { Calls, type Decision } from "./calls.js";
import { checkContext, sameContext } from "./context.js";
import { VaultError } from "./errors.js";
import { canBeGranted, checkGrant, grantStands } from "./grants.js";
import { isId, newId } from "./ids.js";
import { checkLabels, checkSealedItem, labelOf } from "./items.js";
import { checkKeyholder, checkRemoval, mustBeVouchedFor, sameKeys } from "./keyholders.js";
import { KeyServiceLink, trustNotes } from "./key-service-link.js";
import type { ExecutorChannel, VaultChannel } from "./messages.js";
import { OwnerStore, type Listener } from "./owner.js";
import type {
  Awaiting, Grant, Keyholder, KeyholderRemoval, KeyServiceCard, Release, ReleaseAnswer, ReleaseAsk, SaveInput, SaveRequest, SealedItem, SealedSave,
  Untold, VaultAccess, VaultCall, VaultCallReply, VaultEvent, VaultItemLabel, VaultLogEntry,
} from "./protocol.js";
import type { SiteRules } from "./sites.js";
import { closeSave, endGrants, entryOf, withdrawReleases, withEvents, without } from "./state.js";
import type { LogOptions, VaultState, VaultStore } from "./store.js";
import { unref } from "./timers.js";

export interface VaultOptions extends SiteRules {
  /** Whose vault it is: your own id for the person. */
  readonly owner: string;
  readonly store: VaultStore;
  /** From `startExecutor` in `glove-vault/executor`. */
  readonly executor: ExecutorChannel;
  /** A key service in a process of its own, from `startKeyService`. Without it the executor is asked, which has one when it was started with `keyService`. */
  readonly keyService?: VaultChannel;
  /** Told of problems an agent only hears the outline of, such as a store that can't be written. They hold nothing secret. The console by default. */
  readonly onError?: (error: unknown) => void;
}

export interface ReleaseFilter {
  /** Only those somebody can still answer. */
  readonly open?: boolean;
  readonly agent?: string;
  readonly task?: string;
  /** The tool call. Releases of one call belong in one prompt. */
  readonly call?: string;
}

export interface WatchOptions {
  /** Start with an `open` event that has everything the person was asked and hasn't answered. It comes again when events may have been missed. */
  readonly open?: boolean;
}

/**
 * What the owner does with their vault, and what shows it to them. The same
 * where the vault is and over HTTP. Every method rejects with a `VaultError`
 * whose `code` says what to do about it.
 */
export interface OwnerAccess {
  /** The items as they are stored, for a device that opens them. */
  items(): Promise<ReadonlyArray<SealedItem>>;
  item(id: string): Promise<SealedItem>;
  /** Keep an item that one of the owner's devices sealed. A change carries a version one higher than the item it replaces. */
  putItem(item: SealedItem): Promise<void>;
  /** Remove an item with its sealed fields and its key. Its grants end with it. Backups you made still hold the sealed copy. */
  deleteItem(id: string): Promise<void>;

  /** What agents asked the person to save. Show the sites next to the field: the agent suggested them. */
  saves(): Promise<ReadonlyArray<SaveRequest>>;
  /** Have the key service make an item from values that `sealSave` sealed to it. For a save request, for a new item, or for a new value of an old one. */
  completeSave(save: SealedSave): Promise<SealedItem>;
  declineSave(id: string): Promise<void>;

  /** Releases, the oldest first: the open ones and the last few that are over. */
  releases(filter?: ReleaseFilter): Promise<ReadonlyArray<Release>>;
  release(id: string): Promise<Release>;
  /** Take the answer of a keyholder on one of the owner's devices. */
  answer(answer: ReleaseAnswer): Promise<Release>;
  /**
   * The person answered in the application itself, and the key service opens
   * the value. You have already checked that it is the owner who answers. `by`
   * says who and how, for the log. A no needs no key service.
   */
  decide(release: string, decision: Decision, by: { readonly id: string; readonly via: string }): Promise<Release>;

  grants(): Promise<ReadonlyArray<Grant>>;
  /** Keep a grant that a keyholder signed. */
  putGrant(grant: Grant): Promise<void>;
  /** From the next release on, the person is asked again. */
  deleteGrant(id: string): Promise<void>;

  keyholders(): Promise<ReadonlyArray<Keyholder>>;
  /** Add a way in, or all the first ones from `createVaultKeys` at once. */
  addKeyholder(keyholder: Keyholder | ReadonlyArray<Keyholder>): Promise<void>;
  /** Take ways in away, with the new vault key and every item key locked with it. Grants they made end. */
  removeKeyholder(removal: KeyholderRemoval): Promise<void>;
  /** The key service's public half, or undefined when there is none. A new vault can have it as one of its ways in. */
  keyService(): Promise<KeyServiceCard | undefined>;
  /** The executor's long-term public key. A device gets it once, when it joins, and refuses releases signed by any other. */
  executorKey(): Promise<string>;

  /** What happened, the newest first. There is no way to change it. */
  log(options?: LogOptions): Promise<ReadonlyArray<VaultLogEntry>>;
  /** Hear what happens, from now on, in any process that shares the store. Returns a function that stops it. */
  watch(listener: Listener, options?: WatchOptions): () => void;
}

/** One owner's vault, in the process that runs their agents. */
export interface Vault extends VaultAccess, OwnerAccess {
  readonly owner: string;

  /** How a call ended, by its uid, for a program that was away when it did. Undefined while it is open, and for a call that was never made. */
  outcome(uid: string): Promise<VaultCallReply | undefined>;
  /**
   * What agents were told to wait for, that is over and that they have not
   * heard of, the oldest first. Only what came with a `context`. Look after a
   * start, and after each `call.settled` and `save.closed`.
   */
  untold(): Promise<ReadonlyArray<Untold>>;
  /** The agent heard of it, or never will. Then it isn't listed any more. */
  told(id: string): Promise<void>;
  /**
   * What agents were told to wait for, that isn't over yet. Only what came
   * with a `context`. A host with many vaults needs to `watch` only those
   * where there is something.
   */
  awaited(): Promise<ReadonlyArray<Awaiting>>;
  /** End what was allowed for a task, and withdraw what it still asks for. Call it whenever a task ends. */
  endTask(task: string): Promise<void>;
  /** Withdraw the calls that are open here. The executor is yours to close after it. */
  close(): Promise<void>;
}

export function createVault(options: VaultOptions): Vault {
  if (typeof options.owner !== "string" || !options.owner.trim() || options.owner.length > 500) throw new VaultError("not_set_up", "A vault needs an owner.");
  if (!options.store) throw new VaultError("not_set_up", "A vault needs a store, such as FileVaultStore from glove-vault/file. Nothing is kept without one.");
  if (!options.executor) throw new VaultError("not_set_up", "A vault needs an executor, from startExecutor in glove-vault/executor.");
  return new OwnersVault(options);
}

/** An agent that keeps asking must not fill the person's screen. */
const MOST_SAVES = 20;
/** Places that want to hear of one save. */
const MOST_CONTEXTS = 100;
const MOST_ENDED_TASKS = 1000;
/** How often to look for calls of processes that are gone, while somebody watches. */
const SWEEP_EVERY = 15_000;

class OwnersVault implements Vault {
  readonly owner: string;
  private readonly records: OwnerStore;
  private readonly calls: Calls;
  private readonly executor: ExecutorChannel;
  private readonly service: KeyServiceLink;
  private readonly ownKeyService: VaultChannel | undefined;
  private readonly rules: SiteRules;
  private watchers = 0;
  private sweeping: ReturnType<typeof setInterval> | undefined;

  constructor({ owner, store, executor, keyService, onError, testing, isSharedSuffix }: VaultOptions) {
    this.owner = owner;
    this.executor = executor;
    this.ownKeyService = keyService;
    this.rules = { ...(testing ? { testing } : {}), ...(isSharedSuffix ? { isSharedSuffix } : {}) };
    this.records = new OwnerStore(owner, store, onError ?? ((error) => console.error("glove-vault:", error)));
    this.service = new KeyServiceLink(owner, keyService ?? executor, keyService !== undefined && keyService !== executor, (error) => this.records.problem(error));
    this.calls = new Calls(this.records, executor, this.service);
  }

  // ─── For the agent ──────────────────────────────────────────────────────────

  async list(agent: string): Promise<ReadonlyArray<VaultItemLabel>> {
    const state = await this.records.read();
    const automatic = new Set<string>();
    for (const grant of Object.values(state.grants)) {
      if (grant.agent === agent && grant.task === null && !automatic.has(grant.item) && await grantStands(grant, state.keyholders)) automatic.add(grant.item);
    }
    return Object.values(state.items).map((item) => labelOf(item, automatic.has(item.id)));
  }

  async requestSave({ agent, kind, title, origins = [], tools = [], username, context }: SaveInput): Promise<{ readonly id: string; readonly state: "asked" }> {
    if (typeof agent !== "string" || !agent) throw new VaultError("bad_item", "Say which agent asks.");
    if (kind === "card") throw new VaultError("pay_only", "Cards can only be used to pay in a browser, and that isn't available here.");
    if (kind === "passkey") throw new VaultError("not_accepted", "Passkeys can only be used to sign in in a browser, and that isn't available here.");
    const labels = checkLabels({ kind, title, ...(username ? { username } : {}), binds: { origins, tools } }, this.rules);
    const contexts = context === undefined ? undefined : [checkContext(context)];
    const request: SaveRequest = {
      id: newId("vlt"), owner: this.owner, agent, labels, state: "asked", created_at: new Date().toISOString(), ...(contexts ? { contexts } : {}),
    };
    const id = await this.records.change((state) => {
      const same = Object.values(state.saves).find((save) => save.agent === agent && canonicalJson(save.labels) === canonicalJson(labels));
      if (same) {
        const known = same.contexts ?? [];
        if (!contexts || known.some((one) => sameContext(one, contexts[0]))) return { result: same.id };
        const asked = { ...same, contexts: [...known, ...contexts].slice(-MOST_CONTEXTS) };
        return { next: { ...state, saves: { ...state.saves, [same.id]: asked } }, result: same.id };
      }
      if (Object.keys(state.saves).length >= MOST_SAVES) throw new VaultError("failed", "The person has many saves to answer already. Wait for those.");
      return { next: withEvents({ ...state, saves: { ...state.saves, [request.id]: request } }, { type: "save.asked", save: request }), result: request.id };
    });
    if (id === request.id) await this.records.log("save.asked", agent, aboutItem(request));
    return { id, state: "asked" };
  }

  call(call: VaultCall, options?: { readonly waitMs?: number; readonly signal?: AbortSignal }): Promise<VaultCallReply> {
    return this.calls.call(call, options);
  }

  // ─── Items ──────────────────────────────────────────────────────────────────

  async items(): Promise<ReadonlyArray<SealedItem>> {
    return Object.values((await this.records.read()).items);
  }

  async item(id: string): Promise<SealedItem> {
    const item = entryOf((await this.records.read()).items, id);
    if (!item) throw noSuchItem();
    return item;
  }

  async putItem(input: SealedItem): Promise<void> {
    const item = checkSealedItem(input, this.rules);
    const isNew = await this.records.change((state) => {
      mustHoldItems(state);
      const before = entryOf(state.items, item.id);
      if (item.locked_key.vault_key_version !== state.vault_key_version) throw changed("The vault has another key by now. Open it again and seal the item again.");
      if (item.version !== (before?.version ?? 0) + 1) throw changed("Somebody changed the item in the meantime. Read it again.");
      const kept = withEvents({ ...state, items: { ...state.items, [item.id]: item } }, { type: "item.changed", id: item.id, deleted: false });
      return { next: closeSave(kept, item.id, true), result: !before };
    });
    await this.records.log(isNew ? "item.saved" : "item.changed", this.owner, aboutItem(item));
  }

  async deleteItem(id: string): Promise<void> {
    const { item, grants } = await this.records.change((state) => {
      const found = entryOf(state.items, id);
      if (!found) throw noSuchItem();
      const ended = Object.values(state.grants).filter((grant) => grant.item === id);
      // The item goes first, so that a call that waits for it hears that it is gone and not that time ran out.
      const next = endGrants(withdrawReleases({ ...state, items: without(state.items, [id]) }, (release) => release.item === id), ended.map((grant) => grant.id));
      return { next: withEvents(next, { type: "item.changed", id, deleted: true }), result: { item: found, grants: ended } };
    });
    await this.records.log("item.deleted", this.owner, aboutItem(item));
    await this.logEnded(grants, item.labels.title, "the item was deleted");
  }

  // ─── Saves ──────────────────────────────────────────────────────────────────

  async saves(): Promise<ReadonlyArray<SaveRequest>> {
    return Object.values((await this.records.read()).saves);
  }

  async completeSave(input: SealedSave): Promise<SealedItem> {
    const save = checkSave(input, this.rules);
    const state = await this.records.read();
    mustHoldItems(state);
    const item = await this.service.makeItem(state, save, (entryOf(state.items, save.id)?.version ?? 0) + 1);
    await this.putItem(item);
    return item;
  }

  async declineSave(id: string): Promise<void> {
    const save = await this.records.change((state) => {
      const found = entryOf(state.saves, id);
      if (!found) throw new VaultError("no_such_save", "There is no such request, or it was answered already.");
      return { next: closeSave(state, id, false), result: found };
    });
    await this.records.log("save.declined", this.owner, aboutItem(save));
  }

  // ─── How things ended ───────────────────────────────────────────────────────

  async outcome(uid: string): Promise<VaultCallReply | undefined> {
    await this.calls.sweep();
    return (await this.records.store.getCall(this.owner, uid))?.reply;
  }

  async untold(): Promise<ReadonlyArray<Untold>> {
    await this.calls.sweep();
    const untold: Untold[] = [];
    for (const [id, waiting] of Object.entries((await this.records.read()).waiting)) {
      if (waiting.about === "save") {
        untold.push({ ...waiting, id });
      } else if (waiting.over) {
        const call = await this.records.store.getCall(this.owner, id);
        if (call?.reply) untold.push({ about: "call", id, tool: call.tool, agent: call.agent, reply: call.reply, context: call.context });
      }
    }
    return untold;
  }

  async told(id: string): Promise<void> {
    await this.records.change((state) => {
      const waiting = entryOf(state.waiting, id);
      // One that is still open is told of when it is over.
      if (!waiting || (waiting.about === "call" && !waiting.over)) return { result: undefined };
      return { next: { ...state, waiting: without(state.waiting, [id]) }, result: undefined };
    });
  }

  async awaited(): Promise<ReadonlyArray<Awaiting>> {
    const { waiting, saves } = await this.records.read();
    const calls = await Promise.all(Object.entries(waiting)
      .filter(([, entry]) => entry.about === "call" && entry.keep && !entry.over)
      .map(async ([id]): Promise<Awaiting> => ({ about: "call", id, context: undefined, ...await this.records.contextOf(id) })));
    return [...calls, ...Object.values(saves).flatMap(({ id, contexts }): Awaiting[] => contexts ? [{ about: "save", id, contexts }] : [])];
  }

  // ─── Releases ───────────────────────────────────────────────────────────────

  async releases({ open, agent, task, call }: ReleaseFilter = {}): Promise<ReadonlyArray<Release>> {
    await this.calls.sweep();
    const now = Date.now();
    return Object.values((await this.records.read()).releases)
      .filter(({ release, answer, approval }) =>
        (open === undefined || open === (release.state === "pending" && !answer && !approval && Date.parse(release.expires_at) > now))
        && (agent === undefined || release.agent === agent) && (task === undefined || release.task === task) && (call === undefined || release.call === call))
      .map(({ release }) => release)
      .sort((one, other) => Date.parse(one.created_at) - Date.parse(other.created_at));
  }

  async release(id: string): Promise<Release> {
    await this.calls.sweep();
    return this.calls.release(id);
  }

  async answer(answer: ReleaseAnswer): Promise<Release> {
    await this.calls.sweep();
    return this.calls.answer(answer);
  }

  async decide(release: string, decision: Decision, by: { readonly id: string; readonly via: string }): Promise<Release> {
    await this.calls.sweep();
    return this.calls.decide(release, decision, by);
  }

  // ─── Grants ─────────────────────────────────────────────────────────────────

  async grants(): Promise<ReadonlyArray<Grant>> {
    return Object.values((await this.records.read()).grants);
  }

  async putGrant(input: Grant): Promise<void> {
    const grant = checkGrant(input);
    const state = await this.records.read();
    if (!await grantStands(grant, state.keyholders)) throw new VaultError("bad_grant", "No keyholder of this vault made this grant. An agent can only suggest one.");
    const item = entryOf(state.items, grant.item);
    if (!item) throw noSuchItem();
    if (!canBeGranted(item.labels.kind)) throw new VaultError("bad_grant", "This has to be approved each time.");
    await this.calls.addGrant(grant);
  }

  async deleteGrant(id: string): Promise<void> {
    const { grant, title } = await this.records.change((state) => {
      const found = entryOf(state.grants, id);
      if (!found) throw new VaultError("bad_grant", "There is no such grant.");
      return { next: endGrants(state, [id]), result: { grant: found, title: state.items[found.item]?.labels.title ?? "" } };
    });
    await this.records.log("grant.removed", this.owner, aboutGrant(grant, title));
  }

  async endTask(task: string): Promise<void> {
    if (typeof task !== "string" || !task) throw new VaultError("no_task", "Say which task ended.");
    const ended = await this.records.change((state) => {
      const grants = Object.values(state.grants).filter((grant) => grant.task === task);
      const next = withdrawReleases(endGrants(state, grants.map((grant) => grant.id)), (release) => release.task === task);
      return {
        next: { ...next, ended_tasks: [...state.ended_tasks.filter((name) => name !== task), task].slice(-MOST_ENDED_TASKS) },
        result: grants.map((grant) => ({ grant, title: state.items[grant.item]?.labels.title ?? "" })),
      };
    });
    for (const { grant, title } of ended) await this.logEnded([grant], title, "the task ended");
  }

  private async logEnded(grants: ReadonlyArray<Grant>, title: string, how: string): Promise<void> {
    for (const grant of grants) await this.records.log("grant.ended", this.owner, { ...aboutGrant(grant, title), how });
  }

  // ─── Keyholders ─────────────────────────────────────────────────────────────

  async keyholders(): Promise<ReadonlyArray<Keyholder>> {
    return (await this.records.read()).keyholders;
  }

  async addKeyholder(input: Keyholder | ReadonlyArray<Keyholder>): Promise<void> {
    const added = (Array.isArray(input) ? input as ReadonlyArray<Keyholder> : [input as Keyholder]).map(checkKeyholder);
    if (!added.length) throw new VaultError("bad_keyholder", "There is no keyholder to add.");
    if (new Set(added.map((keyholder) => keyholder.id)).size !== added.length) throw new VaultError("bad_keyholder", "One keyholder is there twice.");
    const before = await this.records.read();
    const first = before.vault_key_version === 0;
    await mustBeVouchedFor(this.owner, first ? undefined : before.keyholders, added);
    const version = first ? added[0]!.vault_key.version : before.vault_key_version;
    if (added.some((keyholder) => keyholder.vault_key.version !== version)) throw changed("The vault has another key by now. Open it again and add the keyholder again.");
    await this.records.change((state) => {
      mustBeAsBefore(state, before);
      if (added.some(({ id }) => state.removed_keyholders.includes(id))) throw new VaultError("untrusted_keyholder", "That keyholder was removed. Make a new key on that device.");
      if (added.some(({ id }) => state.keyholders.some((keyholder) => keyholder.id === id))) throw new VaultError("bad_keyholder", "That keyholder is in the vault already.");
      return {
        next: withEvents(
          { ...state, vault_key_version: version, keyholders: [...state.keyholders, ...added] },
          ...added.map(({ id }) => ({ type: "keyholder.changed", id, deleted: false }) as const),
        ),
        result: undefined,
      };
    });
    for (const { id, name, voucher } of added) await this.records.log("keyholder.added", voucher.by, { keyholder: id, title: name });
    await this.noteKeyholders();
  }

  async removeKeyholder(input: KeyholderRemoval): Promise<void> {
    const removal = checkRemoval(input);
    const before = await this.records.read();
    const gone = new Set(removal.removed);
    const staying = before.keyholders.filter((keyholder) => !gone.has(keyholder.id));
    if (!removal.removed.every((id) => before.keyholders.some((keyholder) => keyholder.id === id))) throw new VaultError("no_such_keyholder", "There is no such keyholder.");
    if (!staying.every((keyholder) => removal.keyholders.some((entry) => sameKeys(entry, keyholder)))) {
      throw changed("The removal leaves out a keyholder that is in the vault now. Read them again and repeat it.");
    }
    if (removal.keyholders.some((keyholder) => gone.has(keyholder.id) || before.removed_keyholders.includes(keyholder.id))) {
      throw new VaultError("bad_keyholder", "A keyholder can't be removed and stay.");
    }
    if (removal.keyholders.length < 2) throw new VaultError("needs_two_ways_in", "Two ways in have to stay. Add another one first, or in the same step.");
    // Whoever made the removal vouches for everybody anew. That has to be one of those who stay.
    const maker = staying.filter((keyholder) => removal.keyholders.some((entry) => entry.voucher.by === keyholder.id));
    await mustBeVouchedFor(this.owner, maker, removal.keyholders);
    // An executor that never saw this vault before starts from these cards alone, so they have to hold by themselves too.
    await mustBeVouchedFor(this.owner, undefined, removal.keyholders);
    const version = removal.vault_key_version;
    if (version !== before.vault_key_version + 1 || removal.keyholders.some((keyholder) => keyholder.vault_key.version !== version)) {
      throw changed("The vault has another key by now. Open it again and repeat the removal.");
    }

    const ended = await this.records.change((state) => {
      mustBeAsBefore(state, before);
      const items: Record<string, SealedItem> = {};
      for (const item of Object.values(state.items)) {
        const key = entryOf(removal.item_keys, item.id);
        // An item that was saved or changed in between would be lost: nothing but the old vault key would open it.
        if (key?.version !== item.version || key.locked_key.vault_key_version !== version) throw changed("An item was saved in the meantime. Read the items again and repeat the removal.");
        items[item.id] = { ...item, locked_key: key.locked_key };
      }
      const grants = Object.values(state.grants).filter((grant) => gone.has(grant.created_by));
      const next = endGrants({
        ...state, items, vault_key_version: version, keyholders: removal.keyholders,
        removed_keyholders: [...state.removed_keyholders, ...removal.removed],
      }, grants.map((grant) => grant.id));
      const added = removal.keyholders.filter((keyholder) => !staying.some((entry) => entry.id === keyholder.id));
      return {
        next: withEvents(
          next,
          ...removal.removed.map((id) => ({ type: "keyholder.changed", id, deleted: true }) as const),
          ...added.map(({ id }) => ({ type: "keyholder.changed", id, deleted: false }) as const),
        ),
        result: { grants: grants.map((grant) => ({ grant, title: state.items[grant.item]?.labels.title ?? "" })), added },
      };
    });
    const by = removal.keyholders[0]!.voucher.by;
    for (const id of removal.removed) {
      await this.records.log("keyholder.removed", by, { keyholder: id, title: before.keyholders.find((keyholder) => keyholder.id === id)?.name ?? "" });
    }
    for (const { id, name } of ended.added) await this.records.log("keyholder.added", by, { keyholder: id, title: name });
    for (const { grant, title } of ended.grants) await this.logEnded([grant], title, "the keyholder that made it was removed");
    await this.noteKeyholders();
  }

  /**
   * Tell the executor and the key service who counts. They would learn it with
   * the next release too, but until they know the first keyholders, somebody
   * who controls this process could show them others.
   */
  private async noteKeyholders(): Promise<void> {
    const notes = trustNotes(await this.records.read());
    for (const channel of [this.executor, this.ownKeyService]) {
      await channel?.request({ type: "keyholder.note", owner: this.owner, ...notes }).catch((error: unknown) => this.records.problem(error));
    }
  }

  keyService(): Promise<KeyServiceCard | undefined> {
    return this.service.card();
  }

  async executorKey(): Promise<string> {
    const { executor } = await this.executor.request({ type: "executor.hello" });
    if (!executor) throw new VaultError("not_set_up", "The channel given as executor leads to a key service.");
    return executor;
  }

  // ─── The log and events ─────────────────────────────────────────────────────

  log(options?: LogOptions): Promise<ReadonlyArray<VaultLogEntry>> {
    return this.records.store.readLog(this.owner, options);
  }

  watch(listener: Listener, { open = false }: WatchOptions = {}): () => void {
    const stop = this.records.watch(listener, open ? (state) => this.openNow(state) : undefined);
    const sweep = () => void this.calls.sweep().catch((error: unknown) => this.records.problem(error));
    if (this.watchers++ === 0) {
      this.sweeping = setInterval(sweep, SWEEP_EVERY);
      unref(this.sweeping);
      sweep();
    }
    let watching = true;
    return () => {
      if (!watching) return;
      watching = false;
      stop();
      if (--this.watchers === 0) clearInterval(this.sweeping);
    };
  }

  /** What the person was asked and hasn't answered. */
  private async openNow(state: VaultState): Promise<VaultEvent> {
    const asks: ReleaseAsk[] = [];
    for (const { release, asked, answer, approval } of Object.values(state.releases)) {
      if (!asked || release.state !== "pending" || answer || approval || Date.parse(release.expires_at) <= Date.now()) continue;
      const grant = await this.calls.grantFor(state, release);
      asks.push({ release, ...(grant ? { grant } : {}), ...await this.records.contextOf(release.call) });
    }
    return { type: "open", asks, saves: Object.values(state.saves) };
  }

  close(): Promise<void> {
    return this.calls.close();
  }
}

// ─── Checks ───────────────────────────────────────────────────────────────────

/** When the only way in is lost, so is everything in the vault. */
function mustHoldItems(state: VaultState): void {
  if (state.keyholders.length < 2) throw new VaultError("needs_two_ways_in", "Set up two ways in before the first item, such as this device and a recovery code. createVaultKeys makes both.");
}

/** Signatures are checked outside the store's step, against the keyholders as they were read. They must still be the same inside it. */
function mustBeAsBefore(state: VaultState, before: VaultState): void {
  const ids = (from: VaultState) => from.keyholders.map((keyholder) => keyholder.id).join(" ");
  if (state.vault_key_version !== before.vault_key_version || ids(state) !== ids(before)) throw changed("The keyholders changed in the meantime. Read them again.");
}

function checkSave(input: unknown, rules: SiteRules): SealedSave {
  if (!isPlainObject(input) || !isId("vlt", input.id) || !isPlainObject(input.sealed_fields)) throw new VaultError("bad_item", "The save isn't complete. Make it with sealSave.");
  const base64url = (text: unknown): text is string => typeof text === "string" && /^[A-Za-z0-9_-]+$/.test(text);
  const sealed_fields = Object.fromEntries(Object.entries(input.sealed_fields).map(([name, sealed]) => {
    if (!isPlainObject(sealed) || !base64url(sealed.enc) || !base64url(sealed.ct)) throw new VaultError("bad_item", "A value isn't sealed. Never send one that isn't.");
    return [name, { enc: sealed.enc, ct: sealed.ct }];
  }));
  return { id: input.id, labels: checkLabels(input.labels, rules), sealed_fields };
}

function aboutItem({ id, labels }: Pick<SealedItem, "id" | "labels">): { item: string; title: string; where: string } {
  return { item: id, title: labels.title, where: [...labels.binds.origins, ...labels.binds.tools.map((tool) => `tool:${tool}`)].join(", ") };
}

function aboutGrant(grant: Grant, title: string): Pick<VaultLogEntry, "item" | "title" | "field" | "where" | "grant" | "task"> {
  return {
    item: grant.item, title, field: grant.field, where: grant.destinations.join(", "), grant: grant.id,
    ...(grant.task === null ? {} : { task: grant.task }),
  };
}

function noSuchItem(): VaultError {
  return new VaultError("no_such_item", "There is no such item.");
}

function changed(message: string): VaultError {
  return new VaultError("vault_changed", message);
}
