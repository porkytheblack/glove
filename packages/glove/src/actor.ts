// Who a tool call runs for, what it may touch, and the record of what it did.
//
// A single-player agent acts for one person and never needs any of this. Once
// an agent acts among other people, through a scoped child instance or across
// a mesh, every call has to say which instance made it and who asked, so a
// tool can tell its own records from everyone else's, refuse what is not
// granted, and leave a trail. The host (Foundry, or your own) fills these in;
// Glove passes them to the tool, applies the access dials it can check
// itself, and reports what it refused.

import type { SubscriberAdapter, Tool, ToolCallContext, ToolCallSeed, ToolResultData } from "./core";

// ─── Access dials ─────────────────────────────────────────────────────────────

/**
 * How far one dial reaches. `mine` means records the acting instance created
 * (see {@link recordOwnership}); `all` means every record the tool can reach.
 */
export type AccessScope = "none" | "mine" | "all";

/**
 * What a call may do with a tool's records: two dials. Write is never wider
 * than read. The six valid positions are no access, read mine, read all,
 * read mine and write mine, read all and write mine, and full access.
 */
export interface AccessGrant {
  readonly read: AccessScope;
  readonly write: AccessScope;
}

const SCOPE_RANK: Record<AccessScope, number> = { none: 0, mine: 1, all: 2 };
const SCOPES: ReadonlyArray<AccessScope> = ["none", "mine", "all"];

export const FULL_ACCESS: AccessGrant = Object.freeze({ read: "all", write: "all" });
export const NO_ACCESS: AccessGrant = Object.freeze({ read: "none", write: "none" });

export function isAccessScope(value: unknown): value is AccessScope {
  return typeof value === "string" && (SCOPES as ReadonlyArray<string>).includes(value);
}

/**
 * A grant from its shorthand: a scope sets both dials (`"mine"` is read mine,
 * write mine); an object sets each, and a missing `write` is `none`. Throws
 * when write is wider than read, or a dial is not a scope.
 */
export function accessGrant(input: AccessScope | { readonly read: AccessScope; readonly write?: AccessScope }): AccessGrant {
  const grant = typeof input === "string"
    ? { read: input, write: input }
    : { read: input.read, write: input.write ?? "none" };
  if (!isAccessScope(grant.read) || !isAccessScope(grant.write)) {
    throw new Error(`An access grant takes "none", "mine" or "all" for read and write; got ${JSON.stringify(input)}.`);
  }
  if (SCOPE_RANK[grant.write] > SCOPE_RANK[grant.read]) {
    throw new Error(`Write access ("${grant.write}") cannot be wider than read access ("${grant.read}").`);
  }
  return Object.freeze(grant);
}

/** The narrower of two grants, dial by dial. */
export function narrowAccess(a: AccessGrant, b: AccessGrant | undefined): AccessGrant {
  if (!b) return a;
  const min = (x: AccessScope, y: AccessScope): AccessScope => SCOPE_RANK[x] <= SCOPE_RANK[y] ? x : y;
  return Object.freeze({ read: min(a.read, b.read), write: min(a.write, b.write) });
}

/** Whether a tool call reads records or changes them. */
export type ToolAccessKind = "read" | "write";

// ─── Who is acting ────────────────────────────────────────────────────────────

/**
 * Who asked for the turn a call runs in.
 *
 * - `person` — the instance's owner, or someone they let in.
 * - `instance` — another agent instance, over delegation, the mesh or a direct message.
 * - `report` — the run acts on a report a child instance sent up. A report
 *   carries words from outside, so it informs and never authorizes: standing
 *   grants do not cover what a run does because of one.
 * - `system` — a schedule, an activation or the host itself.
 *
 * `outside` is true when the words that started the turn came from beyond
 * the owner's trust boundary: someone else, or their agent.
 */
export type ToolCallAuthority =
  | { readonly kind: "person"; readonly id?: string; readonly outside?: boolean }
  | { readonly kind: "instance"; readonly id: string; readonly via?: string; readonly outside?: boolean }
  | { readonly kind: "report"; readonly id: string; readonly from: string; readonly outside?: boolean }
  | { readonly kind: "system"; readonly id?: string; readonly via?: string; readonly outside?: boolean };

/**
 * Who a tool call runs for. Identity belongs to the instance, not the agent
 * definition: two instances of one definition are as distinct as two people
 * with the same job title.
 */
export interface ToolCallActor {
  /** The instance making the call. */
  readonly instanceId: string;
  /** The instances it was spawned from, nearest first. */
  readonly parents?: ReadonlyArray<string>;
  /** Who asked for the turn this call is in. */
  readonly authority?: ToolCallAuthority;
  /** The mesh thread the turn answers, when it answers one. */
  readonly thread?: string;
  /**
   * The dials for the tool this call is to. Absent means the host set none:
   * the call is not limited by access. Glove refuses a call when `read` is
   * `none`, or when `write` is `none` and the tool declares the call a write;
   * telling "mine" from others is the tool's job, through `redact` and its
   * own checks.
   */
  readonly access?: AccessGrant;
}

/** The call an actor source is asked about. */
export type ToolCallActorSeed = ToolCallSeed & { readonly uid: string };

/**
 * Where a call's actor comes from: one value for every call, or a function
 * asked once per call (so access can differ by tool).
 */
export type ToolCallActorSource =
  | ToolCallActor
  | ((call: ToolCallActorSeed) => ToolCallActor | undefined | Promise<ToolCallActor | undefined>);

export async function resolveToolCallActor(
  source: ToolCallActorSource | undefined,
  call: ToolCallActorSeed,
): Promise<ToolCallActor | undefined> {
  if (!source) return undefined;
  return typeof source === "function" ? await source(call) : source;
}

// ─── Mine and not mine ────────────────────────────────────────────────────────

/**
 * What a tool writes onto an external record it creates, so a later read can
 * tell whose it is. Where it goes (an event's private properties, a column,
 * file metadata) is the tool's choice.
 */
export interface RecordStamp {
  /** The instance that made the record. */
  readonly instance: string;
  /** Who asked for it. */
  readonly authority?: ToolCallAuthority;
  /** The tool call uid that made it. */
  readonly call?: string;
}

/** The stamp for a record the call in `context` creates. Without an actor there is nothing to stamp. */
export function recordStamp(context: Pick<ToolCallContext, "uid" | "actor"> | undefined): RecordStamp | undefined {
  const actor = context?.actor;
  if (!actor) return undefined;
  return {
    instance: actor.instanceId,
    ...(actor.authority ? { authority: actor.authority } : {}),
    ...(context?.uid ? { call: context.uid } : {}),
  };
}

/**
 * - `mine` — the acting instance made it.
 * - `others` — another instance did.
 * - `undetermined` — it carries no stamp: it predates the pairing, or the
 *   owner made it. Only the owner's own instance should see it in full.
 */
export type RecordOwnership = "mine" | "others" | "undetermined";

/**
 * Whose a record is, to `actor`. `stamp` is the record's {@link RecordStamp},
 * or just the instance id it carries. With no actor the caller is acting for
 * itself, single player, and every record counts as its own.
 */
export function recordOwnership(
  actor: Pick<ToolCallActor, "instanceId"> | undefined,
  stamp: RecordStamp | string | null | undefined,
): RecordOwnership {
  if (!actor) return "mine";
  const instance = typeof stamp === "string" ? stamp : stamp?.instance;
  if (!instance) return "undetermined";
  return instance === actor.instanceId ? "mine" : "others";
}

function within(scope: AccessScope, ownership: RecordOwnership): boolean {
  if (scope === "all") return true;
  if (scope === "mine") return ownership === "mine";
  return false;
}

/** May a call with `access` read a record of this ownership? No access set means yes. */
export function canRead(access: AccessGrant | undefined, ownership: RecordOwnership): boolean {
  return access ? within(access.read, ownership) : true;
}

/** May a call with `access` change a record of this ownership? No access set means yes. */
export function canWrite(access: AccessGrant | undefined, ownership: RecordOwnership): boolean {
  return access ? within(access.write, ownership) : true;
}

/** What `redact` does with a record the call may not read in full. */
export type RedactTreatment = "show" | "redact" | "omit";

/** What a tool's `redact` is given beside the result. */
export interface ToolRedactContext<I = unknown> {
  readonly input: I;
  readonly call: ToolCallContext;
}

/**
 * Filters what a tool returns before the model sees it. Runs on every result
 * the tool's own run produced, success or error. If it throws, the result is
 * withheld: the model gets an error instead.
 */
export type ToolRedact<I = unknown> = (
  result: ToolResultData,
  context: ToolRedactContext<I>,
) => ToolResultData | Promise<ToolResultData>;

// ─── Who made a record, kept for you ──────────────────────────────────────────

/** An external record, by the app it lives in and its id there. */
export interface RecordRef {
  readonly app?: string;
  readonly id: string;
}

/** A record and the stamp of the call that created it. */
export interface RecordClaim extends RecordRef {
  readonly stamp: RecordStamp;
}

/**
 * Where Glove keeps who created each external record, so tools need not
 * stamp records themselves. Glove claims every record a call reports in
 * `result.records` with `action: "created"`, for the acting instance; a
 * tool asks with {@link recordOwnershipOf}. `scope` separates tenants (Foundry
 * passes the workspace); records are matched by app and id within it.
 */
export interface RecordOwnerStore {
  claim(claims: ReadonlyArray<RecordClaim>, scope?: string): void | Promise<void>;
  owners(refs: ReadonlyArray<RecordRef>, scope?: string): ReadonlyArray<RecordStamp | undefined> | Promise<ReadonlyArray<RecordStamp | undefined>>;
}

/** The key a record is kept under: scope, app and id. */
export function recordKey(ref: RecordRef, scope?: string): string {
  return JSON.stringify([scope ?? "", ref.app ?? "", ref.id]);
}

/**
 * A record owner store in memory. The first claim on a record wins: a later
 * call cannot take over a record another instance created.
 */
export class MemoryRecordOwnerStore implements RecordOwnerStore {
  protected readonly owned = new Map<string, RecordStamp>();

  claim(claims: ReadonlyArray<RecordClaim>, scope?: string): void {
    for (const claim of claims) {
      const key = recordKey(claim, scope);
      if (!this.owned.has(key)) this.owned.set(key, claim.stamp);
    }
  }

  owners(refs: ReadonlyArray<RecordRef>, scope?: string): ReadonlyArray<RecordStamp | undefined> {
    return refs.map((ref) => this.owned.get(recordKey(ref, scope)));
  }
}

/** What a call's context offers to look records up: present when the Glove has a record owner store and an actor. */
export type RecordOwnershipLookup = (refs: ReadonlyArray<RecordRef>) => Promise<ReadonlyArray<RecordOwnership>>;

/**
 * Whose records these are, to the call: `mine` when the acting instance
 * created them, `others` when another did, `undetermined` when no one
 * claimed them (they predate the pairing, or the owner made them outside
 * Glove). With no actor every record is the caller's own. Without a record
 * owner store, only a stamp the record carries can tell: pass `stamps`.
 */
export async function recordOwnershipOf(
  call: Pick<ToolCallContext, "actor" | "ownership"> | undefined,
  refs: ReadonlyArray<RecordRef>,
  stamps?: ReadonlyArray<RecordStamp | string | null | undefined>,
): Promise<ReadonlyArray<RecordOwnership>> {
  if (!call?.actor) return refs.map(() => "mine");
  const claimed = call.ownership ? await call.ownership(refs) : refs.map((): RecordOwnership => "undetermined");
  return claimed.map((ownership, index) => ownership !== "undetermined" ? ownership : recordOwnership(call.actor, stamps?.[index]));
}

/** The records a result says it created, as claims for the call in `context`. */
export function createdRecordClaims(result: ToolResultData, context: Pick<ToolCallContext, "uid" | "actor">): ReadonlyArray<RecordClaim> {
  const stamp = recordStamp(context);
  if (!stamp || result.status !== "success") return [];
  return (result.records ?? [])
    .filter((record) => record.action === "created" && typeof record.id === "string" && record.id)
    .map((record) => ({ ...(record.app ? { app: record.app } : {}), id: record.id, stamp }));
}

// ─── Refusals ─────────────────────────────────────────────────────────────────

/**
 * Why a call did not run.
 *
 * - `permission` — the permission gate said no.
 * - `access` — the actor's access dials rule the call out.
 * - `unavailable` — the tool exists but was not offered to the request
 *   that made the call (hidden, or filtered out).
 * - `guard` — a {@link ToolCallGuard} the host added said no.
 * - `tool` — the tool itself refused, by throwing {@link ToolCallRefused}.
 */
export type ToolRefusalReason = "permission" | "access" | "unavailable" | "guard" | "tool";

/** A call a guard is asked about, before it runs. */
export interface GuardedToolCall {
  readonly tool: Tool<unknown>;
  /** The arguments as the model wrote them: the tool's schema has not checked them yet. */
  readonly input: unknown;
  readonly call: ToolCallContext;
}

/** Why a guard stopped a call. `message` goes to the model; `data`, when given, is the result's data. */
export interface ToolCallGuardRefusal {
  readonly message: string;
  readonly data?: unknown;
}

/**
 * A rule the host applies to every tool call, whichever tool it is for:
 * return a refusal to stop the call, or nothing to let it go on. Asked after
 * the actor's access and before the permission gate, so a person is never
 * asked to approve a call that would be refused anyway. It is asked once per
 * call, retries included. A guard that throws stops the call too: a check
 * that could not be made has not been passed.
 */
export type ToolCallGuard = (call: GuardedToolCall) =>
  | ToolCallGuardRefusal | string | undefined | void
  | Promise<ToolCallGuardRefusal | string | undefined | void>;

/** Ask each guard in turn; the first refusal wins. For runtimes that run tools without the Executor. */
export async function guardRefusal(guards: Iterable<ToolCallGuard>, call: GuardedToolCall): Promise<ToolCallGuardRefusal | undefined> {
  for (const guard of guards) {
    let answer: Awaited<ReturnType<ToolCallGuard>>;
    try {
      answer = await guard(call);
    } catch (error) {
      return { message: `Refused: a check on calls to "${call.tool.name}" failed: ${error instanceof Error ? error.message : String(error)}` };
    }
    if (answer) return typeof answer === "string" ? { message: answer } : answer;
  }
  return undefined;
}

/**
 * Throw from a tool's run to refuse the call: for a call outside a partial
 * grant, such as editing an event that is not the actor's own. It is not
 * retried, the model is told `message`, and a `tool_use_refused` event
 * reports it, so a host can tell the owner.
 */
export class ToolCallRefused extends Error {
  readonly detail?: unknown;
  constructor(message: string, detail?: unknown) {
    super(message);
    this.name = "ToolCallRefused";
    this.detail = detail;
  }
}

/** True for a ToolCallRefused from any copy of glove-core. */
export function isToolCallRefused(error: unknown): error is ToolCallRefused {
  return error instanceof ToolCallRefused || (error instanceof Error && error.name === "ToolCallRefused");
}

// ─── Ledger ───────────────────────────────────────────────────────────────────

/** An external record a call touched, by the app's own id. */
export interface ExternalRecordRef {
  /** The app the record lives in: "google-calendar", "drive". */
  readonly app?: string;
  /** The record's id in that app. */
  readonly id: string;
  readonly action?: "created" | "read" | "updated" | "deleted";
}

/** One row per tool call: who did what, for whom, with what. */
export interface ToolCallLedgerEntry {
  /** Glove's id for the call. */
  readonly uid: string;
  readonly tool: string;
  /** The provider's id for the call. */
  readonly callId?: string;
  /** The app the tool belongs to, when the host knows it. */
  readonly app?: string;
  readonly actor?: ToolCallActor;
  readonly input: unknown;
  readonly status: ToolResultData["status"] | "refused";
  readonly refusal?: ToolRefusalReason;
  /** The result's message, or the refusal's. */
  readonly message?: string;
  /** External records the call touched, as the tool reported them. */
  readonly records?: ReadonlyArray<ExternalRecordRef>;
  /** True when `redact` filtered the result. */
  readonly redacted?: boolean;
  /** When the call was made, ISO-8601. */
  readonly at: string;
  readonly durationMs?: number;
}

export interface ToolCallLedgerQuery {
  readonly instanceId?: string;
  readonly uid?: string;
  /** Newest first, at most this many. */
  readonly limit?: number;
}

/**
 * Where ledger rows go. Optional: nothing in Glove reads it, so it needs no
 * redaction of its own; it is for the people who audit what agents did.
 */
export interface ToolCallLedger {
  record(entry: ToolCallLedgerEntry): void | Promise<void>;
  list?(query?: ToolCallLedgerQuery): Promise<ReadonlyArray<ToolCallLedgerEntry>>;
}

function matchesQuery(entry: ToolCallLedgerEntry, query?: ToolCallLedgerQuery): boolean {
  if (query?.uid && entry.uid !== query.uid) return false;
  if (query?.instanceId && entry.actor?.instanceId !== query.instanceId) return false;
  return true;
}

/** A ledger in memory, for tests and single processes. */
export class MemoryToolCallLedger implements ToolCallLedger {
  readonly entries: ToolCallLedgerEntry[] = [];
  record(entry: ToolCallLedgerEntry): void {
    const at = this.entries.findIndex((existing) => existing.uid === entry.uid);
    if (at >= 0) this.entries[at] = entry;
    else this.entries.push(entry);
  }
  async list(query?: ToolCallLedgerQuery): Promise<ReadonlyArray<ToolCallLedgerEntry>> {
    const rows = this.entries.filter((entry) => matchesQuery(entry, query)).reverse();
    return query?.limit !== undefined ? rows.slice(0, query.limit) : rows;
  }
}

export interface ToolCallLedgerSubscriberOptions {
  /** The app a tool belongs to, for the `app` column. */
  readonly app?: (toolName: string) => string | undefined;
}

/**
 * A subscriber that writes one ledger row per finished tool call, from the
 * executor's own events. Add it with `addSubscriber`. A call to a `deferred`
 * tool is written when it runs, not when it is queued.
 */
export function toolCallLedgerSubscriber(
  ledger: ToolCallLedger,
  options: ToolCallLedgerSubscriberOptions = {},
): SubscriberAdapter {
  const open = new Map<string, { input: unknown; actor?: ToolCallActor; refusal?: ToolRefusalReason; at: string }>();
  const note = (uid: string | undefined, patch: { input?: unknown; actor?: ToolCallActor; refusal?: ToolRefusalReason }) => {
    if (!uid) return;
    const current = open.get(uid) ?? { input: undefined, at: new Date().toISOString() };
    open.set(uid, {
      ...current,
      ...(patch.input !== undefined ? { input: patch.input } : {}),
      ...(patch.actor ? { actor: patch.actor } : {}),
      ...(patch.refusal ? { refusal: patch.refusal } : {}),
    });
  };
  return {
    async record(type, data) {
      const event = data as Record<string, unknown>;
      const uid = typeof event.uid === "string" ? event.uid : undefined;
      if (type === "tool_use" || type === "tool_use_start" || type === "tool_use_deferred") {
        note(uid, { input: event.input, actor: event.actor as ToolCallActor | undefined });
        return;
      }
      if (type === "tool_use_refused") {
        note(uid, { input: event.input, actor: event.actor as ToolCallActor | undefined, refusal: event.reason as ToolRefusalReason });
        return;
      }
      if (type === "model_request_retry") {
        // The failed attempt's calls never run and get no result.
        for (const call of event.discarded_tool_calls as ReadonlyArray<{ uid?: string }>) if (call.uid) open.delete(call.uid);
        return;
      }
      if (type !== "tool_use_result" || !uid || event.deferred) return;
      const seen = open.get(uid);
      open.delete(uid);
      const result = event.result as ToolResultData;
      const actor = (event.actor as ToolCallActor | undefined) ?? seen?.actor;
      const tool = String(event.name ?? event.tool_name);
      const app = options.app?.(tool);
      const message = result.message ?? (typeof result.data === "string" && result.status !== "success" ? result.data : undefined);
      await ledger.record({
        uid,
        tool,
        ...(typeof event.id === "string" ? { callId: event.id } : {}),
        ...(app ? { app } : {}),
        ...(actor ? { actor } : {}),
        input: seen?.input,
        status: seen?.refusal ? "refused" : result.status,
        ...(seen?.refusal ? { refusal: seen.refusal } : {}),
        ...(message ? { message } : {}),
        ...(result.records?.length ? { records: result.records } : {}),
        ...(event.redacted ? { redacted: true } : {}),
        at: seen?.at ?? new Date().toISOString(),
        ...(typeof event.duration_ms === "number" ? { durationMs: event.duration_ms } : {}),
      });
    },
  };
}
