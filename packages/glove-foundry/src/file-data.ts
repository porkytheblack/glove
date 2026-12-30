import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, stat, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { Effect, Layer, Ref, Schema } from "effect";
import type { StoredTerminal, TerminalFilter } from "glove-terminals";
import { FileTerminalStore } from "glove-terminals/file";
import type { EnvSnapshot } from "glove-working-environment";
import type { FoundryApproval } from "./approval.js";
import {
  AgentBinding as AgentBindingSchema,
  BindingNotFound,
  Route as RouteSchema,
  RouteNotFound,
  type AgentBinding,
  type Route,
} from "./domain.js";
import { matchesEventFilter, type FoundryEventFilter } from "./event-delivery.js";
import { TopologyStore } from "./services.js";
import {
  assertEventReceipt,
  matchesReceiptFilter,
  type FoundryEventReceipt,
  type FoundryEventReceiptFilter,
} from "./event-receipts.js";
import {
  assertScheduleOccurrence,
  compareOccurrences,
  matchesOccurrenceFilter,
  prunableOccurrences,
  type FoundryScheduleOccurrence,
  type FoundryScheduleOccurrenceFilter,
} from "./schedule-occurrences.js";
import {
  createAgentInstance,
  reconstructAgentInstance,
  type AgentInstance,
  type Conversation,
  type EnvironmentValue,
  type FoundryActivationRecord,
  type FoundryDataAdapter,
  type FoundryWorkingEnvironmentSnapshotOwner,
  type FoundryPendingInbound,
  type InboundDeliveryClaim,
  type ProvisionAgentOptions,
  type SharedInboxItem,
  type FoundryTask,
  type WorkspaceEntry,
} from "./primitives.js";
import {
  reconstructPlaybookSubscription,
  type PlaybookSubscription,
} from "./subscription.js";

interface PersistedWorkingEnvironment {
  readonly owner: FoundryWorkingEnvironmentSnapshotOwner;
  readonly snapshot: EnvSnapshot;
}

/** What the file held when it had this identity. Every commit makes another file. */
interface Kept {
  readonly identity: string | undefined;
  readonly state: FileFoundryState;
}

interface WaitingMutation {
  readonly operation: (state: FileFoundryState) => unknown;
  readonly resolve: (value: never) => void;
  readonly reject: (cause: unknown) => void;
}

interface FileFoundryState {
  readonly version: 1;
  agents: AgentInstance[];
  subscriptions: PlaybookSubscription[];
  inboundDeliveries: InboundDeliveryClaim[];
  events: import("./event-delivery.js").FoundryEventRecord[];
  pendingInbound: FoundryPendingInbound[];
  approvals: FoundryApproval[];
  activations: FoundryActivationRecord[];
  occurrences: FoundryScheduleOccurrence[];
  receipts: FoundryEventReceipt[];
  conversations: Conversation[];
  workspaceEntries: WorkspaceEntry[];
  workingEnvironments: PersistedWorkingEnvironment[];
  inbox: SharedInboxItem[];
  tasks: FoundryTask[];
  environment: EnvironmentValue[];
}

export interface FileFoundryDataAdapterOptions {
  /**
   * JSON state file. Writes use a same-directory atomic rename. Terminals are
   * kept beside it, one file each: `foundry.json` has `foundry.terminals/`.
   */
  readonly file: string;
  readonly identifier?: string;
  readonly environment?: ReadonlyArray<EnvironmentValue>;
  readonly agents?: ReadonlyArray<AgentInstance>;
  readonly conversations?: ReadonlyArray<Conversation>;
  readonly subscriptions?: ReadonlyArray<PlaybookSubscription>;
  readonly activations?: ReadonlyArray<FoundryActivationRecord>;
  /** Maximum wait for another process holding the state lock. By default 10 seconds more than `staleLockMs`, so that a write outwaits a lock left by a crash. */
  readonly lockTimeoutMs?: number;
  /** A dead process's abandoned lock is recoverable after this duration. */
  readonly staleLockMs?: number;
}

function emptyState(environment: ReadonlyArray<EnvironmentValue>): FileFoundryState {
  return {
    version: 1,
    agents: [],
    subscriptions: [],
    inboundDeliveries: [],
    events: [],
    pendingInbound: [],
    approvals: [],
    activations: [],
    occurrences: [],
    receipts: [],
    conversations: [],
    workspaceEntries: [],
    workingEnvironments: [],
    inbox: [],
    tasks: [],
    environment: structuredClone([...environment]),
  };
}

function replaceById<T extends { readonly id: string }>(values: T[], value: T): void {
  const index = values.findIndex((candidate) => candidate.id === value.id);
  if (index === -1) values.push(structuredClone(value));
  else values[index] = structuredClone(value);
}

function environmentOwnerKey(owner: FoundryWorkingEnvironmentSnapshotOwner): string {
  return [
    owner.scope,
    owner.workspaceId,
    owner.definitionId,
    owner.agentId,
    owner.scope === "conversation" ? owner.conversationId : "",
  ].join("\u0000");
}

function effect<A>(operation: () => Promise<A>): Effect.Effect<A, unknown, never> {
  return Effect.tryPromise({ try: operation, catch: (cause) => cause });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function identityOf({ ino, size, mtimeNs }: { readonly ino: bigint; readonly size: bigint; readonly mtimeNs: bigint }): string {
  return `${ino}:${size}:${mtimeNs}`;
}

function errorCode(cause: unknown): string | undefined {
  return cause && typeof cause === "object" && "code" in cause
    ? String((cause as { readonly code?: unknown }).code)
    : undefined;
}

/**
 * Durable, dependency-free Foundry data for a single host.
 *
 * The adapter serializes in-process mutations, coordinates sibling Foundry
 * worker processes with an advisory lock, and commits with atomic rename.
 * Mutations that wait at the same time are committed together, and each one
 * resolves once it is on the disk. The file is parsed again only when it is
 * another one than last time.
 * Deployments with several hosts should provide a database-backed adapter.
 */
export class FileFoundryDataAdapter implements FoundryDataAdapter {
  readonly identifier: string;
  private readonly file: string;
  private readonly lockFile: string;
  private readonly lockTimeoutMs: number;
  private readonly staleLockMs: number;
  private readonly terminals: FileTerminalStore;
  private readonly seeds: Omit<FileFoundryState, "events" | "occurrences" | "receipts" | "version" | "inboundDeliveries" | "pendingInbound" | "approvals" | "workspaceEntries" | "workingEnvironments" | "inbox" | "tasks">;
  private initialized: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly waiting: WaitingMutation[] = [];
  private kept: Kept | undefined;

  constructor(options: FileFoundryDataAdapterOptions) {
    if (!options.file.trim()) throw new Error("FileFoundryDataAdapter requires a file path.");
    this.file = options.file;
    this.lockFile = `${options.file}.lock`;
    this.identifier = options.identifier ?? `foundry-file:${options.file}`;
    this.staleLockMs = options.staleLockMs ?? 30_000;
    this.lockTimeoutMs = options.lockTimeoutMs ?? this.staleLockMs + 10_000;
    this.terminals = new FileTerminalStore({ directory: `${options.file.replace(/\.json$/, "")}.terminals` });
    this.seeds = {
      agents: [...(options.agents ?? [])],
      subscriptions: [...(options.subscriptions ?? [])],
      activations: [...(options.activations ?? [])],
      conversations: [...(options.conversations ?? [])],
      environment: [...(options.environment ?? [])],
    };
  }

  private serialize<A>(operation: () => Promise<A>): Promise<A> {
    const current = this.queue.then(operation, operation);
    this.queue = current.then(() => undefined, () => undefined);
    return current;
  }

  private async acquireLock(): Promise<() => Promise<void>> {
    await mkdir(dirname(this.file), { recursive: true });
    const deadline = Date.now() + this.lockTimeoutMs;
    while (true) {
      try {
        const handle = await open(this.lockFile, "wx");
        await handle.writeFile(JSON.stringify({ pid: process.pid, acquiredAt: new Date().toISOString() }));
        await handle.close();
        return async () => {
          try {
            await unlink(this.lockFile);
          } catch (cause) {
            if (errorCode(cause) !== "ENOENT") throw cause;
          }
        };
      } catch (cause) {
        if (errorCode(cause) !== "EEXIST") throw cause;
        try {
          const lock = await stat(this.lockFile);
          if (Date.now() - lock.mtimeMs > this.staleLockMs) {
            await unlink(this.lockFile);
            continue;
          }
        } catch (staleCause) {
          if (errorCode(staleCause) === "ENOENT") continue;
          throw staleCause;
        }
        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for Foundry data lock "${this.lockFile}".`);
        }
        await sleep(20 + Math.floor(Math.random() * 30));
      }
    }
  }

  /** Tells one commit from another, or undefined when there is no file. */
  private async identity(): Promise<string | undefined> {
    try {
      return identityOf(await stat(this.file, { bigint: true }));
    } catch (cause) {
      if (errorCode(cause) === "ENOENT") return undefined;
      throw cause;
    }
  }

  private async load(): Promise<Kept> {
    let identity: string;
    let text: string;
    try {
      const handle = await open(this.file, "r");
      try {
        identity = identityOf(await handle.stat({ bigint: true }));
        text = await handle.readFile("utf8");
      } finally {
        await handle.close();
      }
    } catch (cause) {
      if (errorCode(cause) === "ENOENT") return { identity: undefined, state: emptyState(this.seeds.environment) };
      throw cause;
    }
    const parsed = JSON.parse(text) as Partial<FileFoundryState>;
    if (parsed.version !== 1) {
      throw new Error(`Unsupported Foundry data version ${String(parsed.version)} in "${this.file}".`);
    }
    return {
      identity,
      state: {
        version: 1,
        agents: parsed.agents ?? [],
        subscriptions: parsed.subscriptions ?? [],
        inboundDeliveries: parsed.inboundDeliveries ?? [],
        events: parsed.events ?? [],
        pendingInbound: parsed.pendingInbound ?? [],
        approvals: parsed.approvals ?? [],
        activations: parsed.activations ?? [],
        occurrences: parsed.occurrences ?? [],
        receipts: parsed.receipts ?? [],
        conversations: parsed.conversations ?? [],
        workspaceEntries: parsed.workspaceEntries ?? [],
        workingEnvironments: parsed.workingEnvironments ?? [],
        inbox: parsed.inbox ?? [],
        tasks: parsed.tasks ?? [],
        environment: parsed.environment ?? [],
      },
    };
  }

  private async write(state: FileFoundryState): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(state, null, 2)}\n`, "utf8");
      // The system's own clock for this can stand still over two quick commits.
      const now = (performance.timeOrigin + performance.now()) / 1_000;
      await handle.utimes(now, now);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(temporary, this.file);
    } catch (cause) {
      try { await unlink(temporary); } catch { /* Preserve the commit failure. */ }
      throw cause;
    }
  }

  private mutate<A>(operation: (state: FileFoundryState) => A | Promise<A>): Promise<A> {
    return new Promise<A>((resolve, reject) => {
      this.waiting.push({ operation, resolve, reject });
      // One commit takes everything that waits by the time it has the lock.
      if (this.waiting.length === 1) void this.serialize(() => this.commit());
    });
  }

  private async commit(): Promise<void> {
    let batch: WaitingMutation[] = [];
    let outcomes: Array<() => void> = [];
    try {
      const release = await this.acquireLock();
      try {
        batch = this.waiting.splice(0);
        try {
          outcomes = await this.apply(batch);
        } catch (cause) {
          // What can't be written, such as a value JSON has no word for, fails alone.
          for (const mutation of batch) {
            outcomes.push(...await (batch.length > 1 ? this.apply([mutation]) : Promise.reject(cause))
              .catch((failure: unknown) => [() => mutation.reject(failure)]));
          }
        }
      } finally {
        await release();
      }
    } catch (cause) {
      for (const { reject } of batch.length > 0 ? batch : this.waiting.splice(0)) reject(cause);
      return;
    }
    for (const tell of outcomes) tell();
  }

  /** Write what the mutations make of the state, and say how each went. One that throws does so before it changes anything, so the others go on. */
  private async apply(batch: ReadonlyArray<WaitingMutation>): Promise<Array<() => void>> {
    // Taken out, so that nobody reads what isn't written yet.
    const { kept } = this;
    this.kept = undefined;
    const identity = await this.identity();
    const { state } = kept && identity !== undefined && kept.identity === identity ? kept : await this.load();
    const outcomes: Array<() => void> = [];
    let done = 0;
    for (const { operation, resolve, reject } of batch) {
      try {
        const value = await operation(state) as never;
        done++;
        outcomes.push(() => resolve(value));
      } catch (cause) {
        outcomes.push(() => reject(cause));
      }
    }
    if (done > 0) await this.write(state);
    return outcomes;
  }

  private async ensureInitialized(): Promise<void> {
    this.initialized ??= this.mutate((state) => {
      for (const seed of this.seeds.agents) {
        if (!state.agents.some((agent) => agent.id === seed.id)) {
          state.agents.push(structuredClone(reconstructAgentInstance(seed)));
        }
      }
      for (const seed of this.seeds.subscriptions) {
        if (!state.subscriptions.some((item) => item.id === seed.id)) {
          state.subscriptions.push(structuredClone(reconstructPlaybookSubscription(seed)));
        }
      }
      for (const seed of this.seeds.activations) {
        if (!state.activations.some((item) => item.id === seed.id)) {
          state.activations.push(structuredClone(seed));
        }
      }
      for (const seed of this.seeds.conversations) {
        if (!state.conversations.some((item) => item.id === seed.id)) {
          state.conversations.push(structuredClone(seed));
        }
      }
      for (const seed of this.seeds.environment) {
        const key = `${seed.scope}:${seed.workspaceId}:${seed.agentId ?? ""}:${seed.conversationId ?? ""}:${seed.key}`;
        if (!state.environment.some((item) =>
          `${item.scope}:${item.workspaceId}:${item.agentId ?? ""}:${item.conversationId ?? ""}:${item.key}` === key
        )) state.environment.push(structuredClone(seed));
      }
    });
    await this.initialized;
  }

  /** What `select` finds, as a copy that is the caller's to keep. */
  private async look<A>(select: (state: FileFoundryState) => A): Promise<A> {
    await this.ensureInitialized();
    await this.queue;
    const identity = await this.identity();
    const kept = this.kept && identity !== undefined && this.kept.identity === identity ? this.kept : await this.load();
    this.kept = kept;
    return structuredClone(select(kept.state));
  }

  getAgent(id: string) { return effect(async () => {
    const value = await this.look((state) => state.agents.find((agent) => agent.id === id));
    return value ? reconstructAgentInstance(value) : null;
  }); }

  putAgent(agent: AgentInstance) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => replaceById(state.agents, reconstructAgentInstance(agent)));
  }); }

  listAgents(definitionId?: string) { return effect(async () =>
    (await this.look((state) => state.agents.filter((agent) => !definitionId || agent.definitionId === definitionId)))
      .map(reconstructAgentInstance)); }

  provisionAgent(input: ProvisionAgentOptions) { return effect(async () => {
    await this.ensureInitialized();
    return this.mutate((state) => {
      const existing = state.agents.find((agent) => agent.provisioningKey === input.provisioningKey);
      if (existing) return reconstructAgentInstance(existing);
      if (input.id && state.agents.some((agent) => agent.id === input.id)) throw new Error(`Agent instance "${input.id}" already exists with another provisioning key.`);
      const created = createAgentInstance(input.definitionId, {
        ...input,
        id: input.id ?? `agent_${randomUUID()}`,
      }, input.provisioningKey);
      state.agents.push(structuredClone(created));
      return created;
    });
  }); }

  purgeAgentData(agentId: string) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate(async (state) => {
      const agent = state.agents.find((item) => item.id === agentId);
      if (!agent?.durableSubagent || agent.durableSubagent.status !== "archived") throw new Error("Only archived durable workers can be purged.");
      for (const { id } of await this.terminals.list({ agent: agentId })) await this.terminals.remove(id);
      const ids = new Set(state.conversations.filter((item) => item.agentId === agentId).map((item) => item.id));
      state.events = state.events.filter((item) => item.target.agentId !== agentId);
      state.pendingInbound = state.pendingInbound.filter((item) => item.request.agentId !== agentId);
      state.approvals = state.approvals.filter((item) => item.agentId !== agentId);
      state.activations = state.activations.filter((item) => item.agentId !== agentId);
      state.occurrences = state.occurrences.filter((item) => item.agentId !== agentId);
      state.receipts = state.receipts.filter((item) => item.agentId !== agentId);
      state.conversations = state.conversations.filter((item) => item.agentId !== agentId);
      state.workingEnvironments = state.workingEnvironments.filter((item) => item.owner.agentId !== agentId);
      state.inbox = state.inbox.filter((item) => item.agentId !== agentId && !ids.has(item.conversationId ?? ""));
      state.tasks = state.tasks.filter((item) => item.agentId !== agentId && !ids.has(item.conversationId ?? ""));
      state.environment = state.environment.filter((item) => item.scope === "workspace" || (item.agentId !== agentId && !ids.has(item.conversationId ?? "")));
      replaceById(state.agents, { ...agent, context: {}, installations: [], playbooks: [], durableSubagent: { ...agent.durableSubagent, status: "purged" }, updatedAt: new Date().toISOString() });
    });
  }); }

  getPlaybookSubscription(id: string) { return effect(async () => {
    const value = await this.look((state) => state.subscriptions.find((item) => item.id === id));
    return value ? reconstructPlaybookSubscription(value) : null;
  }); }

  putPlaybookSubscription(subscription: PlaybookSubscription) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => replaceById(state.subscriptions, reconstructPlaybookSubscription(subscription)));
  }); }

  deletePlaybookSubscription(id: string) { return effect(async () => {
    await this.ensureInitialized();
    return this.mutate((state) => {
      const length = state.subscriptions.length;
      state.subscriptions = state.subscriptions.filter((item) => item.id !== id);
      return state.subscriptions.length !== length;
    });
  }); }

  listPlaybookSubscriptions(workspaceId?: string) { return effect(async () =>
    (await this.look((state) => state.subscriptions.filter((item) => !workspaceId || item.workspaceId === workspaceId)))
      .map(reconstructPlaybookSubscription)); }

  getInboundDelivery(key: string) { return effect(async () =>
    this.look((state) => state.inboundDeliveries.find((item) => item.key === key) ?? null)); }

  claimInboundDelivery(key: string) { return effect(async () => {
    await this.ensureInitialized();
    return this.mutate((state) => {
      if (state.inboundDeliveries.some((item) => item.key === key)) return false;
      state.inboundDeliveries.push({
        key,
        status: "pending",
        runIds: [],
        claimedAt: new Date().toISOString(),
      });
      return true;
    });
  }); }

  completeInboundDelivery(key: string, runIds: ReadonlyArray<string>) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => {
      const prior = state.inboundDeliveries.find((item) => item.key === key);
      if (!prior) throw new Error(`Inbound delivery claim "${key}" does not exist.`);
      const index = state.inboundDeliveries.findIndex((item) => item.key === key);
      state.inboundDeliveries[index] = structuredClone({
        ...prior,
        status: "completed",
        runIds: [...runIds],
        completedAt: new Date().toISOString(),
      });
    });
  }); }

  claimEvent(record: import("./event-delivery.js").FoundryEventRecord) { return effect(async () => {
    await this.ensureInitialized();
    return this.mutate((state) => {
      if (state.agents.some((agent) => agent.id === record.target.agentId && agent.durableSubagent?.status === "purged")) throw new Error("Cannot deliver an event to a purged worker.");
      if (state.events.some((item) => item.id === record.id)) return false;
      state.events.push(structuredClone(record)); return true;
    });
  }); }
  putEvent(record: import("./event-delivery.js").FoundryEventRecord) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => {
      if (state.agents.some((agent) => agent.id === record.target.agentId && agent.durableSubagent?.status === "purged")) return;
      replaceById(state.events, record);
    });
  }); }
  listEvents(filter?: FoundryEventFilter) { return effect(async () => this.look((state) => state.events.filter((record) => matchesEventFilter(record, filter)))); }

  claimEventReceipt(receipt: FoundryEventReceipt) { return effect(async () => {
    assertEventReceipt(receipt);
    await this.ensureInitialized();
    return this.mutate((state) => {
      if (state.receipts.some((item) => item.id === receipt.id)) return false;
      state.receipts.push(structuredClone(receipt));
      return true;
    });
  }); }
  putEventReceipt(receipt: FoundryEventReceipt) { return effect(async () => {
    assertEventReceipt(receipt);
    await this.ensureInitialized();
    await this.mutate((state) => { replaceById(state.receipts, receipt); });
  }); }
  getEventReceipt(id: string) { return effect(async () =>
    this.look((state) => state.receipts.find((item) => item.id === id) ?? null)); }
  listEventReceipts(filter?: FoundryEventReceiptFilter) { return effect(async () =>
    this.look((state) => state.receipts.filter((item) => matchesReceiptFilter(item, filter)))); }
  claimScheduleOccurrence(occurrence: FoundryScheduleOccurrence) { return effect(async () => {
    assertScheduleOccurrence(occurrence);
    await this.ensureInitialized();
    return this.mutate((state) => {
      if (state.occurrences.some((item) => item.id === occurrence.id)) return false;
      state.occurrences.push(structuredClone(occurrence));
      return true;
    });
  }); }
  putScheduleOccurrence(occurrence: FoundryScheduleOccurrence) { return effect(async () => {
    assertScheduleOccurrence(occurrence);
    await this.ensureInitialized();
    await this.mutate((state) => {
      replaceById(state.occurrences, occurrence);
      const drop = new Set(prunableOccurrences(state.occurrences, occurrence.activationId));
      if (drop.size) state.occurrences = state.occurrences.filter((item) => !drop.has(item.id));
    });
  }); }
  getScheduleOccurrence(id: string) { return effect(async () =>
    this.look((state) => state.occurrences.find((item) => item.id === id) ?? null)); }
  listScheduleOccurrences(filter?: FoundryScheduleOccurrenceFilter) { return effect(async () =>
    this.look((state) => state.occurrences
      .filter((item) => matchesOccurrenceFilter(item, filter))
      .sort(compareOccurrences))); }

  putPendingInbound(record: FoundryPendingInbound) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => {
      state.pendingInbound = [
        ...state.pendingInbound.filter((item) => item.id !== record.id),
        structuredClone(record),
      ];
    });
  }); }

  deletePendingInbound(id: string) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => {
      state.pendingInbound = state.pendingInbound.filter((item) => item.id !== id);
    });
  }); }

  listPendingInbound() { return effect(async () =>
    this.look((state) => state.pendingInbound)); }

  putApproval(approval: FoundryApproval) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => { replaceById(state.approvals, structuredClone(approval)); });
  }); }

  getApproval(id: string) { return effect(async () =>
    this.look((state) => state.approvals.find((item) => item.id === id) ?? null)); }

  listApprovals() { return effect(async () =>
    this.look((state) => state.approvals)); }

  claimTerminal(terminal: StoredTerminal) { return effect(() => this.terminals.create(terminal)); }

  getTerminal(id: string) { return effect(() => this.terminals.get(id)); }

  listTerminals(filter?: TerminalFilter) { return effect(() => this.terminals.list(filter)); }

  replaceTerminal(terminal: StoredTerminal, revision: number) { return effect(() => this.terminals.replace(terminal, revision)); }

  releaseInboundDelivery(key: string) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => {
      state.inboundDeliveries = state.inboundDeliveries.filter(
        (item) => item.key !== key || item.status !== "pending",
      );
    });
  }); }

  getActivation(id: string) { return effect(async () =>
    this.look((state) => state.activations.find((item) => item.id === id) ?? null)); }

  putActivation(activation: FoundryActivationRecord) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => replaceById(state.activations, activation));
  }); }

  listActivations(workspaceId?: string) { return effect(async () =>
    this.look((state) => state.activations.filter((item) => !workspaceId || item.workspaceId === workspaceId))); }

  getConversation(id: string) { return effect(async () =>
    this.look((state) => state.conversations.find((item) => item.id === id) ?? null)); }

  putConversation(conversation: Conversation) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => replaceById(state.conversations, conversation));
  }); }

  listConversations(agentId: string) { return effect(async () =>
    this.look((state) => state.conversations.filter((item) => item.agentId === agentId))); }

  getWorkspaceEntry(workspaceId: string, key: string) { return effect(async () =>
    this.look((state) => state.workspaceEntries.find((item) => item.workspaceId === workspaceId && item.key === key) ?? null)); }

  putWorkspaceEntry(entry: WorkspaceEntry) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => {
      const index = state.workspaceEntries.findIndex((item) => item.workspaceId === entry.workspaceId && item.key === entry.key);
      if (index === -1) state.workspaceEntries.push(structuredClone(entry));
      else state.workspaceEntries[index] = structuredClone(entry);
    });
  }); }

  listWorkspaceEntries(workspaceId: string) { return effect(async () =>
    this.look((state) => state.workspaceEntries.filter((item) => item.workspaceId === workspaceId))); }

  compareAndSetWorkspaceEntry(entry: WorkspaceEntry, expectedUpdatedAt: string | null) { return effect(async () => {
    await this.ensureInitialized();
    return this.mutate((state) => {
      const index = state.workspaceEntries.findIndex((item) => item.workspaceId === entry.workspaceId && item.key === entry.key);
      const current = state.workspaceEntries[index];
      if ((current?.updatedAt ?? null) !== expectedUpdatedAt) return false;
      if (!Number.isFinite(Date.parse(entry.updatedAt)) || (current && Date.parse(entry.updatedAt) <= Date.parse(current.updatedAt))) {
        throw new Error("An atomic workspace update must advance updatedAt.");
      }
      if (index === -1) state.workspaceEntries.push(structuredClone(entry));
      else state.workspaceEntries[index] = structuredClone(entry);
      return true;
    });
  }); }

  getWorkingEnvironmentSnapshot(owner: FoundryWorkingEnvironmentSnapshotOwner) { return effect(async () => {
    const key = environmentOwnerKey(owner);
    const value = await this.look((state) => state.workingEnvironments.find((item) => environmentOwnerKey(item.owner) === key));
    return value ? structuredClone(value.snapshot) : null;
  }); }

  putWorkingEnvironmentSnapshot(owner: FoundryWorkingEnvironmentSnapshotOwner, snapshot: EnvSnapshot) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => {
      const key = environmentOwnerKey(owner);
      const index = state.workingEnvironments.findIndex((item) => environmentOwnerKey(item.owner) === key);
      const value = structuredClone({ owner, snapshot });
      if (index === -1) state.workingEnvironments.push(value);
      else state.workingEnvironments[index] = value;
    });
  }); }

  putInboxItem(item: SharedInboxItem) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => replaceById(state.inbox, item));
  }); }

  listInboxItems(workspaceId: string) { return effect(async () =>
    this.look((state) => state.inbox.filter((item) => item.workspaceId === workspaceId))); }

  putTask(task: FoundryTask) { return effect(async () => {
    await this.ensureInitialized();
    await this.mutate((state) => replaceById(state.tasks, task));
  }); }

  listTasks(workspaceId: string) { return effect(async () =>
    this.look((state) => state.tasks.filter((item) => item.workspaceId === workspaceId))); }

  listEnvironment(scope: { readonly workspaceId: string; readonly agentId?: string; readonly conversationId?: string }) {
    return effect(async () => this.look((state) => state.environment.filter((item) =>
      item.workspaceId === scope.workspaceId &&
      (item.scope === "workspace" ||
        (item.scope === "agent" && item.agentId === scope.agentId) ||
        (item.scope === "conversation" && item.conversationId === scope.conversationId)),
    )));
  }
}

interface FileTopologyState {
  readonly version: 1;
  routes: Route[];
  bindings: AgentBinding[];
}

/**
 * Keep routes and bindings in one JSON file, so topology an application writes
 * at runtime (a person connecting an app) survives a restart on a single host.
 * Only the control process holds it; writes are serialized and committed by
 * atomic rename. Use a database-backed TopologyStore when several hosts share
 * one topology.
 */
export function fileTopologyStore(file: string): Layer.Layer<TopologyStore> {
  return Layer.effect(TopologyStore, Effect.gen(function* () {
    const loaded = yield* Effect.promise(async (): Promise<FileTopologyState> => {
      try {
        const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<FileTopologyState>;
        return {
          version: 1,
          routes: (parsed.routes ?? []).map((route) => Schema.decodeUnknownSync(RouteSchema)(route)),
          bindings: (parsed.bindings ?? []).map((binding) => Schema.decodeUnknownSync(AgentBindingSchema)(binding)),
        };
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, routes: [], bindings: [] };
        throw cause;
      }
    });
    const state = yield* Ref.make(loaded);
    const lock = yield* Effect.makeSemaphore(1);
    const commit = (next: FileTopologyState) => Effect.promise(async () => {
      await mkdir(dirname(file), { recursive: true });
      const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(`${JSON.stringify(next, null, 2)}\n`, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await rename(temporary, file);
      } catch (cause) {
        try { await unlink(temporary); } catch { /* Preserve the commit failure. */ }
        throw cause;
      }
    });
    const update = <A>(change: (current: FileTopologyState) => readonly [A, FileTopologyState | undefined]) =>
      lock.withPermits(1)(Effect.gen(function* () {
        const [result, next] = change(yield* Ref.get(state));
        if (next) {
          yield* commit(next);
          yield* Ref.set(state, next);
        }
        return result;
      }));
    const withRoutes = (current: FileTopologyState, routes: Route[]) => ({ ...current, routes });
    const withBindings = (current: FileTopologyState, bindings: AgentBinding[]) => ({ ...current, bindings });

    return {
      getRoute: (id) => Ref.get(state).pipe(Effect.flatMap((current) => {
        const route = current.routes.find((candidate) => candidate.id === id);
        return route ? Effect.succeed(route) : Effect.fail(new RouteNotFound({ routeId: id }));
      })),
      listRoutes: (filter = {}) => Ref.get(state).pipe(Effect.map((current) => current.routes.filter((route) =>
        (filter.transmissionId === undefined || route.transmissionId === filter.transmissionId) &&
        (filter.accountId === undefined || route.accountId === filter.accountId) &&
        (filter.direction === undefined || route.direction === filter.direction) &&
        (filter.enabled === undefined || route.enabled === filter.enabled)))),
      putRoute: (route) => update((current) =>
        [route, withRoutes(current, [...current.routes.filter((candidate) => candidate.id !== route.id), route])] as const),
      removeRoute: (id) => update((current) => current.routes.some((route) => route.id === id)
        ? [true, withRoutes(current, current.routes.filter((route) => route.id !== id))] as const
        : [false, undefined] as const).pipe(
        Effect.flatMap((removed) => removed ? Effect.void : Effect.fail(new RouteNotFound({ routeId: id })))),
      getBinding: (id) => Ref.get(state).pipe(Effect.flatMap((current) => {
        const binding = current.bindings.find((candidate) => candidate.id === id);
        return binding ? Effect.succeed(binding) : Effect.fail(new BindingNotFound({ bindingId: id }));
      })),
      listBindings: (filter = {}) => Ref.get(state).pipe(Effect.map((current) => current.bindings.filter((binding) =>
        (filter.agentId === undefined || binding.agentId === filter.agentId) &&
        (filter.transmissionId === undefined || binding.transmissionId === filter.transmissionId) &&
        (filter.accountId === undefined || binding.accountId === filter.accountId) &&
        (filter.routeId === undefined || binding.routeId === filter.routeId) &&
        (filter.enabled === undefined || binding.enabled === filter.enabled)))),
      putBinding: (binding) => update((current) =>
        [binding, withBindings(current, [...current.bindings.filter((candidate) => candidate.id !== binding.id), binding])] as const),
      removeBinding: (id) => update((current) => current.bindings.some((binding) => binding.id === id)
        ? [true, withBindings(current, current.bindings.filter((binding) => binding.id !== id))] as const
        : [false, undefined] as const).pipe(
        Effect.flatMap((removed) => removed ? Effect.void : Effect.fail(new BindingNotFound({ bindingId: id })))),
    };
  }));
}
