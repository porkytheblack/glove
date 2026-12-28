import { createAgentMessagingTool, refreshDurableAuthority } from "./durable-subagents.js";
import { pathToFileURL } from "node:url";
import type {
  AgentEvent,
  DefineSkillArgs,
  DefineSubAgentArgs,
  GloveFoldArgs,
  IGloveRunnable,
  InboxItem,
  Message,
  ModelAdapter,
  ModelSource,
  RequestOptions,
  SubscriberAdapter,
  SubscriberEvent,
  SubscriberEventDataMap,
} from "glove-core";
import { Glove, MemoryStore, isTurnSuspended, replyText, toolResultAnswers, type ToolCallAuthority } from "glove-core";
import { cacheTools, describeCaches, type CacheOperation } from "glove-caches";
import { assertHasCaches, openRunCaches } from "./caches.js";
import { FOUNDRY_RUN_CAUSE_EVENT, beganOutside, causeOfRun, chainLink, joinCauses, sameCause, type FoundryCause } from "./chain.js";
import { DeliveryInbox } from "./delivery-inbox.js";
import { mountRunTerminals, terminalTold, type RunTerminals, type TerminalToldHandler } from "./terminal-run.js";
import { assertHasTerminals, terminalsOptions, type FoundryTerminalsOptions } from "./terminals.js";
import { mountRunVault, vaultTold, type RunVault, type VaultToldHandler } from "./vault-run.js";
import { assertHasVault, assertKnownVaultTools, vaultOptions, type FoundryVaultCommand, type FoundryVaultOptions, type VaultAnswer, type VaultWork } from "./vaults.js";
import {
  actorFor,
  appsByTool,
  authorityOf,
  childGuidance,
  childPermissions,
  accessToolFilter,
  createReportTool,
  effectiveAccess,
  hasAccess,
  parentChain,
  ancestorLimits,
  allowedMemory,
  pendingReports,
  postReport,
  type FoundryReport,
  type FoundryReportCommand,
  type FoundryResolvedLink,
  refusalReporter,
  renderReports,
  reportPermissions,
} from "./multiplayer.js";
import { isGenericDelivery, type FoundryHandledEvent } from "./event-delivery.js";
import { builtinAllowed, FOUNDRY_BUILTINS_MOUNTED_EVENT, isFoundryBuiltin, type FoundryBuiltinsPolicy } from "./builtins.js";
import { mountFoundryGuidance } from "./guidance.js";
import { mountMesh } from "glove-mesh";
import { Effect } from "effect";
import { signal, type AnySignal } from "station-signal";
import { z } from "zod";
import {
  EMPTY_FOUNDRY_APPLICATION,
  isFoundryApplication,
  type FoundryApplication,
} from "./application.js";
import {
  EMPTY_CAPABILITY_REGISTRY,
  installRegistry,
  isInboxCapableStore,
  type FoundryInstalledApp,
  mountAgentDefinitionMemory,
  type FoundryMemorySelection,
} from "./capabilities.js";
import {
  FOUNDRY_APPLICATION_ENV,
  FOUNDRY_EVENT_PREFIX,
  FOUNDRY_EXECUTION_MARKER,
  FOUNDRY_RUN_PROCESS_EVENT,
  FOUNDRY_SPOKEN_RUN,
  defineAgentFromModule,
  internalAgentName,
  resolveResolvable,
  type AgentAssemblyContext,
  type AgentRuntimeControls,
  type FoundryHookDefinition,
  type FoundryAgentConventionModule,
  type FoundryAgentDefinition,
  type FoundryCall,
  type FoundryMeshConfig,
  type FoundryExecutionContext,
  type Resolvable,
  type PerRequest,
  compactionConfigOf,
  hostedMeshOptions,
  isMeshTransport,
} from "./definition.js";
import { noteRequests } from "./request-note.js";
import { FOUNDRY_MODEL_REQUESTS_ENV, requestTracer } from "./request-trace.js";
import {
  FOUNDRY_CORE_COMMAND_DIRECTORY_ENV,
  createFoundryCoreCommandRequest,
  waitForFoundryCoreCommandResult,
} from "./core-command-result.js";
import {
  createMeshTools,
  isOpenThread,
  isTakenOverBy,
  renderOpenThreads,
  renderOwnThread,
  threadFromContext,
  type FoundryMeshCommand,
  type FoundryMeshMessage,
  type FoundryMeshThread,
  type PendingMeshReply,
} from "./mesh.js";
import {
  mountFoundrySurfaces,
  type FoundryLayerSelection,
  type FoundrySubscriberSelection,
  type FoundrySurfaceContext,
} from "./surfaces.js";
import { assemblyRecorder, FOUNDRY_ASSEMBLY_COMPOSED_EVENT } from "./assembly-trace.js";
import { commandRecordOwners, MemoryRecordOwnerStore, type FoundryRecordsCommand } from "./record-owners.js";
import {
  FOUNDRY_CORE_COMMAND_EVENT,
  createFoundryCoreTools,
  createInstalledApplicationTransmissionTools,
  type FoundryCoreCommand,
} from "./core-tools.js";
import {
  MemoryFoundryDataAdapter,
  freezeGloveMessage,
  id as foundryId,
  toGloveMessage,
  toGloveRequestInput,
  type AgentInstance,
  type Conversation,
  type FoundryMessageInput,
  type FoundryRequest,
  type FoundryResult,
  type FoundryActivationRecord,
  type SharedInboxItem,
} from "./primitives.js";
import {
  agentScheduleActivationId,
  agentScheduleRevision,
  isFoundrySchedule,
  normalizeScheduleTiming,
  type FoundryScheduleDefinition,
} from "./schedule.js";
import {
  FOUNDRY_COMPOSED_PLAYBOOK_BRAND,
  agentPlaybookId,
  composedPlaybookRevision,
  materializeComposedPlaybook,
  type ComposedAgentPlaybook,
} from "./playbook.js";
import {
  mountFoundryWorkbench,
  type FoundryReplDefinition,
  type FoundryWorkingEnvironmentDefinition,
} from "./workbench.js";
import {
  FOUNDRY_APPROVAL_DIRECTORY_ENV,
  FOUNDRY_APPROVAL_POLICY_ENV,
  FoundryApprovalDisplayManager,
  readApprovalPolicy,
  withFoundryPermissions,
  type FoundryApproval,
} from "./approval.js";
import { runWaitDeadline, waitWithin } from "./run-deadline.js";
import {
  FOUNDRY_CONVERSATION_LEASE_EVENT,
  FOUNDRY_CONVERSATION_LISTEN_EVENT,
  FOUNDRY_MAILBOX_DIRECTORY_ENV,
  causeOfDelivery,
  createDelegatorTools,
  createWorkerTools,
  delegationFromContext,
  RunEventQueue,
  deliveryEvent,
  deliveryOf,
  renderDeliveries,
  formatRunEvents,
  isDelegationUpdate,
  isOpenDelegation,
  isNewsDelivery,
  normalizeDelegates,
  openRunMailbox,
  renderOpenDelegations,
  waitForConversationLease,
  type FoundryConversationDelivery,
  type FoundryDelegate,
  type FoundryDelegation,
  type FoundryDelegationCommand,
  type FoundryDelegationReply,
  type FoundryDelegationUpdate,
  type PendingQuestion,
  type RunMailbox,
} from "./delegation.js";

const DEFAULT_ANSWER_WAIT_MS = 90_000;

const INBOX_ITEMS_SCHEMA = z.array(z.object({
  id: z.string().min(1),
  tag: z.string(),
  request: z.string(),
  response: z.string().nullable(),
  status: z.enum(["pending", "resolved", "consumed"]),
  blocking: z.boolean(),
  created_at: z.string(),
  resolved_at: z.string().nullable(),
}));

async function hydrateInbox(
  store: import("glove-core").StoreAdapter,
  items: ReadonlyArray<InboxItem>,
  emit: (event: { type: string; data?: unknown }) => void,
): Promise<void> {
  if (!isInboxCapableStore(store)) {
    throw new Error("Agent inbox loading requires an inbox-capable Glove StoreAdapter.");
  }
  const loaded = INBOX_ITEMS_SCHEMA.parse(items) as ReadonlyArray<InboxItem>;
  const existing = new Map((await store.getInboxItems()).map((item) => [item.id, item]));
  let added = 0;
  let updated = 0;
  for (const item of loaded) {
    const current = existing.get(item.id);
    if (!current) {
      await store.addInboxItem({ ...item });
      added++;
      continue;
    }
    if (
      current.status !== item.status ||
      current.response !== item.response ||
      current.resolved_at !== item.resolved_at
    ) {
      await store.updateInboxItem(item.id, {
        status: item.status,
        response: item.response,
        resolved_at: item.resolved_at,
      });
      updated++;
    }
  }
  emit({
    type: "foundry.definition.inboxes.loaded",
    data: { count: loaded.length, added, updated },
  });
}

/** A decision on a durable approval, delivered to the conversation that asked (see runtime.resolveApproval). */
export function approvalDecisionOf(delivery: FoundryConversationDelivery): Pick<FoundryApproval, "id" | "toolName" | "toolInput" | "toolCallId" | "toolCallUid" | "status"> | undefined {
  const event = delivery.durable?.event;
  if (event?.source !== "foundry:approval" || event.kind !== "approval.decided") return undefined;
  const approval = (event.metadata as { approval?: Partial<FoundryApproval> } | undefined)?.approval;
  if (typeof approval?.id !== "string" || typeof approval.toolName !== "string") return undefined;
  if (approval.status !== "approved" && approval.status !== "denied") return undefined;
  return {
    id: approval.id,
    toolName: approval.toolName,
    toolInput: approval.toolInput,
    status: approval.status,
    ...(typeof approval.toolCallId === "string" ? { toolCallId: approval.toolCallId } : {}),
    ...(typeof approval.toolCallUid === "string" ? { toolCallUid: approval.toolCallUid } : {}),
  };
}

function extractOutput(result: unknown): unknown {
  if (result == null || typeof result !== "object") return result;
  const object = result as Record<string, unknown>;
  if (Array.isArray(object.messages)) {
    const last = object.messages.at(-1) as Message | undefined;
    // Whoever reads a run's output gets text, so where a terminal stands they get its link.
    return last?.text === undefined ? "" : replyText(last, (part) => part.url);
  }
  return "text" in object ? object.text : result;
}

function serializable(value: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(value)) as unknown;
  } catch {
    return String(value);
  }
}

function writeAgentEvent(type: string, data: unknown): Promise<void> {
  const line = `${FOUNDRY_EVENT_PREFIX}${JSON.stringify({
    type,
    data: serializable(data),
    timestamp: new Date().toISOString(),
  })}\n`;
  return new Promise<void>((resolveWrite, rejectWrite) => {
    process.stdout.write(line, (error) => {
      if (error) rejectWrite(error);
      else resolveWrite();
    });
  });
}

function executionSubscriber(): SubscriberAdapter {
  // Each model request is recorded compactly; see request-trace.ts.
  const trace = requestTracer();
  return {
    modelRequests: process.env[FOUNDRY_MODEL_REQUESTS_ENV] !== "off",
    async record<T extends SubscriberEvent["type"]>(
      eventType: T,
      data: SubscriberEventDataMap[T],
    ): Promise<void> {
      if (eventType === "model_request" || eventType === "model_request_end") {
        // Recording a request must never fail the model call it describes.
        let recorded: unknown;
        try {
          recorded = eventType === "model_request"
            ? trace.request(data as SubscriberEventDataMap["model_request"])
            : trace.end(data as SubscriberEventDataMap["model_request_end"]);
        } catch (cause) {
          recorded = {
            request_id: (data as { request_id?: unknown }).request_id,
            unrecorded: cause instanceof Error ? cause.message : String(cause),
          };
        }
        await writeAgentEvent(eventType, recorded);
      } else {
        await writeAgentEvent(eventType, data);
      }
    },
  };
}

async function resolveAgentValue<T, TInput>(
  definition: FoundryAgentDefinition,
  value:
    | T
    | ((
        agent: FoundryAgentDefinition,
        context: AgentAssemblyContext<TInput>,
      ) => Resolvable<T>),
  context: AgentAssemblyContext<TInput>,
  field: string,
): Promise<T> {
  context.controls.emit({
    type: "foundry.assembly.resolve.start",
    data: { field },
  });
  const resolved = await resolveResolvable(
    typeof value === "function"
      ? (value as (
          agent: FoundryAgentDefinition,
          context: AgentAssemblyContext<TInput>,
        ) => Resolvable<T>)(definition, context)
      : value,
  );
  context.controls.emit({
    type: "foundry.assembly.resolve.complete",
    data: {
      field,
      count: Array.isArray(resolved) ? resolved.length : undefined,
    },
  });
  return resolved;
}

const HANDLER_ONLY_MODEL: ModelAdapter = {
  name: "foundry-handler",
  setSystemPrompt: () => undefined,
  prompt: async () => {
    throw new Error(
      "This is a model-free Foundry agent. Define run/spawn or configure a model.",
    );
  },
};

async function loadRuntimeApplication(): Promise<FoundryApplication> {
  const path = process.env[FOUNDRY_APPLICATION_ENV];
  if (!path) return EMPTY_FOUNDRY_APPLICATION;
  const imported = (await import(pathToFileURL(path).href)) as {
    default?: unknown;
  };
  if (!isFoundryApplication(imported.default)) {
    throw new Error(
      `${path} must default-export defineApplication(...) for installation resolution.`,
    );
  }
  return imported.default;
}

async function executeSpawned(
  spawned: unknown,
  message: FoundryMessageInput,
  signal: AbortSignal,
): Promise<unknown> {
  if (
    spawned &&
    typeof spawned === "object" &&
    "processRequest" in spawned &&
    typeof spawned.processRequest === "function"
  ) {
    return extractOutput(
      await (spawned.processRequest as (
        message: string | import("glove-core").ContentPart[],
        signal?: AbortSignal,
      ) => Promise<unknown>)(toGloveRequestInput(message), signal),
    );
  }
  if (
    spawned &&
    typeof spawned === "object" &&
    "run" in spawned &&
    typeof spawned.run === "function"
  ) {
    return (spawned.run as (message: FoundryMessageInput, signal: AbortSignal) => unknown)(
      message,
      signal,
    );
  }
  return spawned;
}

/**
 * Bracket the run so the runtime knows when this process has let go of the
 * conversation. A cancel only sends SIGTERM, which this process handles by
 * aborting cooperatively, so it can keep running (an unAbortable tool, async
 * cleanup) after Station already reports the run cancelled. Steering waits
 * for "released" before it starts the replacement turn.
 */
async function runDefinition(
  definition: FoundryAgentDefinition,
  id: string,
  runtimeValue: unknown,
): Promise<FoundryResult> {
  await writeAgentEvent(FOUNDRY_RUN_PROCESS_EVENT, { state: "acquired" }).catch(() => undefined);
  try {
    return await executeDefinition(definition, id, runtimeValue);
  } finally {
    await writeAgentEvent(FOUNDRY_RUN_PROCESS_EVENT, { state: "released" }).catch(() => undefined);
  }
}

async function executeDefinition(
  definition: FoundryAgentDefinition,
  id: string,
  runtimeValue: unknown,
): Promise<FoundryResult> {
  let envelope = runtimeValue as {
    readonly request: FoundryRequest;
    readonly agent: AgentInstance;
    readonly conversation: Conversation;
    readonly events?: ReadonlyArray<FoundryConversationDelivery>;
    readonly eventTurn?: boolean;
    readonly activations?: ReadonlyArray<FoundryActivationRecord>;
    readonly delegations?: ReadonlyArray<FoundryDelegation>;
    readonly threads?: ReadonlyArray<unknown>;
    /** The instances this one was spawned from, nearest first. */
    readonly parents?: ReadonlyArray<string>;
    readonly limits?: ReadonlyArray<import("./multiplayer.js").AncestorLimit>;
    /** Reports from its children still pending, oldest first. */
    readonly reports?: ReadonlyArray<SharedInboxItem & { readonly payload: FoundryReport }>;
    /** The policy on the mesh link this conversation answers. */
    readonly link?: FoundryResolvedLink;
    /** The runtime admitted this run, so it already holds its conversation. */
    readonly conversationLease?: true;
  };
  const expiredDeliveries = (envelope.events ?? []).filter((delivery) => delivery.durable?.event.expiresAt && Date.parse(delivery.durable.event.expiresAt) <= Date.now());
  const expiredIds = new Set(expiredDeliveries.map((delivery) => delivery.durable!.id));
  envelope = { ...envelope, events: (envelope.events ?? []).filter((delivery) => !delivery.durable || !expiredIds.has(delivery.durable.id)) };
  let request = envelope.request;
  if (envelope.eventTurn && expiredIds.size) {
    if (!envelope.events!.length) return { status: "completed", value: null, agentId: request.agentId, conversationId: request.conversationId, workspaceId: request.workspaceId, consumedEventIds: [...expiredIds] };
    request = { ...request, message: renderDeliveries(envelope.events!) };
    envelope = { ...envelope, request };
  }
  let input = request;
  const runId = process.env.STATION_SIGNAL_RUN_ID ?? "unknown";
  // Waits for a person or another agent end before the run's time limit, so
  // the run suspends and resumes on the answer instead of being killed.
  const waitDeadline = runWaitDeadline();
  const subscriber = executionSubscriber();
  const abortController = new AbortController();
  const onTerminate = (): void => abortController.abort();
  process.once("SIGTERM", onTerminate);
  // One run at a time per conversation: a run the runtime did not admit (a
  // schedule firing) waits here, before it reads any history, for its turn.
  const leaseDirectory = process.env[FOUNDRY_MAILBOX_DIRECTORY_ENV];
  if (!envelope.conversationLease && leaseDirectory) {
    try {
      await writeAgentEvent(FOUNDRY_CONVERSATION_LEASE_EVENT, { conversationId: request.conversationId });
      await waitForConversationLease(leaseDirectory, runId, abortController.signal);
    } catch (cause) {
      process.removeListener("SIGTERM", onTerminate);
      throw cause;
    }
  }
  let disposeSurfaces: (() => Promise<void>) | undefined;
  const cleanups: Array<() => void | Promise<void>> = [];
  const application = await loadRuntimeApplication();
  if (envelope.agent.durableSubagent && application.data) {
    const refreshed = await refreshDurableAuthority(definition, envelope.agent, application.data);
    request = { ...request, context: { ...request.context, durableMemoryOwners: refreshed.owners } };
    envelope = { ...envelope, request, agent: refreshed.agent };
    input = request;
  }
  const storeFactory = definition.store ?? application.conversationStore;
  const store = storeFactory
    ? await storeFactory({
        definitionId: id,
        agentId: request.agentId,
        conversationId: request.conversationId,
        workspaceId: request.workspaceId,
      })
    : null;
  // A child asks no one for approval: what its standing grants do not cover
  // is refused. A run shown reports from its children acts on outside words,
  // so standing grants stop covering it and the owner is asked.
  const childGrant = envelope.agent.child;
  // An instance under a child (its own child, or a worker it owns) is held
  // to every such ancestor's grants as well, and asks no one either.
  const limits = envelope.limits ?? (application.data ? await ancestorLimits(envelope.agent, application.data) : []);
  const restricted = Boolean(childGrant) || limits.length > 0;
  const memoryAllowed = allowedMemory(childGrant, limits);
  let actingOnReports = false;
  // What led to the run, and to everything it does. The same goes for one
  // that an answer from somebody else is part of.
  let runCause = causeOfRun(request, runId);
  const outsider = (): boolean => runCause.outside === true;
  /** Something else has become part of the run, with what led to it. */
  const joinCause = (cause: FoundryCause): void => {
    const before = runCause;
    runCause = joinCauses([before, cause]);
    if (!sameCause(before, runCause)) controls.emit({ type: FOUNDRY_RUN_CAUSE_EVENT, data: runCause });
  };
  const permissionStore = store ? withFoundryPermissions(store) : null;
  const guardedStore = permissionStore
    ? restricted ? childPermissions(permissionStore) : reportPermissions(permissionStore, () => actingOnReports || outsider())
    : null;
  // A request that nobody sent here directly is kept with what started the run.
  const startedBy = request.source?.kind;
  const requests = guardedStore && startedBy && startedBy !== "direct"
    ? noteRequests(guardedStore, startedBy)
    : undefined;
  const runtimeStore = requests?.store ?? guardedStore;
  // Without a conversation store a child still must not ask for approvals.
  const gloveStore = runtimeStore ?? (restricted ? childPermissions(new MemoryStore(request.conversationId)) : null);
  const toolCallIdsFactory = definition.toolCallIds ?? application.toolCallIds;
  const toolCallIds = toolCallIdsFactory
    ? await toolCallIdsFactory({
        definitionId: id,
        agentId: request.agentId,
        conversationId: request.conversationId,
        workspaceId: request.workspaceId,
      })
    : undefined;
  const history = Object.freeze(
    (runtimeStore ? await runtimeStore.getMessages() : []).map(freezeGloveMessage),
  );
  const message = toGloveMessage(request.message);
  const messages = Object.freeze([...history, message]);
  const controls: AgentRuntimeControls = {
    signal: abortController.signal,
    commands: [],
    emit: (event) => {
      void writeAgentEvent(event.type, event.data).catch((cause) => {
        process.stderr.write(
          `Foundry failed to forward agent event: ${cause instanceof Error ? cause.message : String(cause)}\n`,
        );
      });
    },
  };

  try {
    const registry = definition.components ?? {
      capabilities: EMPTY_CAPABILITY_REGISTRY,
      native: { layers: Object.freeze([]), subscribers: Object.freeze([]) },
    };
    const installations = envelope.agent.installations;
    const data = application.data ?? new MemoryFoundryDataAdapter();
    const initialAssemblyContext: AgentAssemblyContext<FoundryRequest> = {
      definitionId: id,
      agentId: request.agentId,
      conversationId: request.conversationId,
      workspaceId: request.workspaceId,
      name: internalAgentName(id),
      runId,
      mode: "agent",
      request,
      agentInstance: envelope.agent,
      conversation: envelope.conversation,
      activations: Object.freeze([...(envelope.activations ?? [])]),
      delegations: Object.freeze([...(envelope.delegations ?? [])]),
      ...(delegationFromContext(envelope.conversation.context)
        ? { delegation: delegationFromContext(envelope.conversation.context)! }
        : {}),
      threads: Object.freeze([...((envelope.threads ?? []) as ReadonlyArray<FoundryMeshThread>)]),
      ...(threadFromContext(envelope.conversation.context)?.to.agentId === envelope.agent.id
        ? { thread: threadFromContext(envelope.conversation.context)! }
        : {}),
      data,
      input,
      message,
      messageInput: request.message,
      events: (envelope.events ?? []).map(deliveryEvent),
      messageText: message.text,
      history,
      messages,
      installations,
      store: runtimeStore,
      subscriber,
      controls,
    };
    const assemblyContext = initialAssemblyContext;
    // Who each tool call runs for. The app a tool came from is known once
    // assembly finishes; the filter and the actor read it per call.
    let appByTool = new Map<string, string>();
    const appOf = (toolName: string): string | undefined => appByTool.get(toolName);
    // The runtime reads these for the run; read them here only without one.
    const parents = envelope.parents ?? await parentChain(envelope.agent, data);
    const reports = childGrant ? [] : envelope.reports ?? await pendingReports(data, request.workspaceId, request.agentId);
    actingOnReports = reports.length > 0;
    // What children report is what they heard among other people.
    if (actingOnReports) joinCause({ chain: reports.map(({ id }) => chainLink.event("report", id)) });
    const startedFor: ToolCallAuthority = actingOnReports
      ? { kind: "report", id: reports.map((item) => item.id).join(","), from: [...new Set(reports.map((item) => item.payload.from))].join(","), outside: true }
      : authorityOf(assemblyContext, restricted);
    const authority = (): ToolCallAuthority => outsider() ? { ...startedFor, outside: true } : startedFor;
    /** Nobody but whoever the agent works for has had a part in this run. What they allowed for good covers nothing else. */
    const ownersWork = (): boolean => !restricted && authority().outside !== true && !beganOutside(runCause.chain);
    // A child's grants and the mesh link's policy each limit the run; the narrower wins.
    const accessSets = [
      ...(childGrant ? [childGrant.access] : []),
      ...limits.map((limit) => limit.access),
      ...(envelope.link ? [envelope.link.access] : []),
    ];
    const actor = (call: { readonly tool_name: string }) => actorFor({
      agent: envelope.agent,
      parents,
      authority: authority(),
      ...(assemblyContext.thread ? { thread: assemblyContext.thread.id } : {}),
      ...(accessSets.length ? { access: effectiveAccess(accessSets, call.tool_name, appOf) } : {}),
    });
    const resolveOptional = async <T>(
      field: string,
      value: unknown,
      fallback: T,
    ): Promise<T> =>
      value === undefined
        ? fallback
        : resolveAgentValue(
            definition,
            value as T | ((agent: FoundryAgentDefinition, context: AgentAssemblyContext<FoundryRequest>) => Resolvable<T>),
            assemblyContext,
            field,
          );

    const [model, systemPrompt, displayManager, compactionLimit, compactionInstructions, maxTurns] =
      await Promise.all([
        resolveOptional<ModelSource>("model", definition.model, HANDLER_ONLY_MODEL),
        resolveOptional("systemPrompt", definition.systemPrompt, ""),
        resolveOptional(
          "displayManager",
          definition.displayManager,
          new FoundryApprovalDisplayManager({
            directory: process.env[FOUNDRY_APPROVAL_DIRECTORY_ENV],
            runId,
            definitionId: id,
            agentId: request.agentId,
            conversationId: request.conversationId,
            workspaceId: request.workspaceId,
            signal: abortController.signal,
            emit: controls.emit,
            policy: readApprovalPolicy(process.env[FOUNDRY_APPROVAL_POLICY_ENV]),
            ...(waitDeadline !== undefined ? { deadline: waitDeadline } : {}),
          }),
        ),
        resolveOptional<PerRequest<number> | undefined>("compactionLimit", definition.compactionLimit, undefined),
        resolveOptional<PerRequest<string>>("compactionInstructions", definition.compactionInstructions, "Preserve goals, decisions, unresolved work, tool results, and pending inbox items."),
        resolveOptional<PerRequest<number> | undefined>("maxTurns", definition.maxTurns, undefined),
      ]);
    // The controller owns durable idle wake/defer timers across process lifetimes.
    // A run never wakes itself: an event that arrives while no turn runs waits
    // for the run's next request, and delegation deliveries still waiting
    // when the run ends go back to the runtime.
    // Journal ids of events withheld because preparing them failed, by event id.
    const withheld = new Map<string, string>();
    const prepareEvent = definition.prepareEvent;
    const eventQueue = new RunEventQueue(prepareEvent ? {
      applies: (delivery) => isGenericDelivery(delivery) && !approvalDecisionOf(delivery),
      prepare: async (event, delivery) => {
        const prepared = await prepareEvent(delivery.durable?.event ?? event, {
          runId, definitionId: id, agentId: request.agentId, conversationId: request.conversationId,
          workspaceId: request.workspaceId, eventRecordId: delivery.durable?.id ?? event.id, signal: abortController.signal,
        });
        withheld.delete(event.id);
        return prepared;
      },
      suppressed: (delivery, reason) => {
        const event = deliveryEvent(delivery);
        forwarded.delete(event.id);
        consumed([delivery]);
        controls.emit({ type: "foundry.event.suppressed", data: { id: delivery.durable?.id ?? event.id, reason } });
      },
      failed: (event, cause) => {
        const delivery = deliveryOf(event);
        if (delivery?.durable) withheld.set(event.id, delivery.durable.id);
        controls.emit({ type: "foundry.event.prepare.failed", data: { id: event.id, message: cause instanceof Error ? cause.message : String(cause) } });
      },
    } : undefined);
    // Who created each record lives in the controller, for every run.
    const commandDirectory = process.env[FOUNDRY_CORE_COMMAND_DIRECTORY_ENV];
    const recordOwners = commandDirectory
      ? commandRecordOwners(async (operation) => {
          const command = { type: "records", id: foundryId("command"), agentId: request.agentId, workspaceId: request.workspaceId, ...operation } as FoundryRecordsCommand;
          const pending = await createFoundryCoreCommandRequest(commandDirectory, { id: command.id, runId, type: "records", timeoutMs: 30_000 });
          controls.commands.push(command);
          controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: command });
          return waitForFoundryCoreCommandResult(commandDirectory, pending, controls.signal, { cleanup: true });
        })
      : new MemoryRecordOwnerStore();
    /** What the run needs of a vault. The event everybody can see says only that it asks. */
    const askVault = async (work: VaultWork, { timeoutMs, signal }: { readonly timeoutMs: number; readonly signal?: AbortSignal }): Promise<VaultAnswer> => {
      if (!commandDirectory) throw new Error("Foundry can't reach a vault from this run without its parent runtime.");
      const { agentId, conversationId, workspaceId } = request;
      const command: FoundryVaultCommand = { type: "vault", id: foundryId("command"), definitionId: id, agentId, conversationId, workspaceId, work };
      const pending = await createFoundryCoreCommandRequest(commandDirectory, { id: command.id, runId, type: "vault", timeoutMs, command });
      const announced = { ...command, work: { operation: work.operation } };
      controls.commands.push(announced);
      controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: announced });
      const stop = signal ? AbortSignal.any([controls.signal, signal]) : controls.signal;
      return await waitForFoundryCoreCommandResult(commandDirectory, pending, stop, { cleanup: true }) as VaultAnswer;
    };
    const builder = new Glove({
      ...(gloveStore ? { store: gloveStore } : {}),
      ...(toolCallIds ? { toolCallIds } : {}),
      actor,
      recordOwners,
      events: { queue: eventQueue, policy: () => "defer", deferTimeoutMs: Infinity, formatter: definition.eventFormatter ?? formatRunEvents },
      model,
      displayManager,
      systemPrompt: childGrant
        ? [systemPrompt, childGuidance(childGrant, envelope.agent)].filter(Boolean).join("\n\n")
        : systemPrompt,
      serverMode: definition.serverMode ?? true,
      ...(definition.maxRetries !== undefined ? { maxRetries: definition.maxRetries } : {}),
      ...(definition.maxConsecutiveErrors !== undefined ? { maxConsecutiveErrors: definition.maxConsecutiveErrors } : {}),
      compaction_config: compactionConfigOf({ instructions: compactionInstructions, maxTurns, limit: compactionLimit }),
      ...(definition.enableToolResultSummary !== undefined
        ? { enableToolResultSummary: definition.enableToolResultSummary }
        : {}),
    });
    const toolFilters = definition.filterTools === undefined
      ? []
      : typeof definition.filterTools === "function" ? [definition.filterTools] : definition.filterTools;
    for (const filter of toolFilters) builder.filterTools((tools, context) => filter(tools, context, assemblyContext));
    if (accessSets.length) builder.filterTools(accessToolFilter(accessSets, appOf));
    const base = builder.build();
    base.addSubscriber(subscriber);
    // Which step folded which tool, for the inspector's Composition view.
    const assembly = assemblyRecorder(base);
    assembly.mark("glove", "Glove built-ins");

    const [tools, hooks, skills, subagents, delegates, memory, inboxItems, layers, subscribers, calls, playbooks, schedules, mesh, workingEnvironment, repl, terminals, hasCaches, vault] =
      await Promise.all([
        resolveOptional<ReadonlyArray<GloveFoldArgs<any>>>("tools", definition.tools, []),
        resolveOptional<ReadonlyArray<FoundryHookDefinition>>("hooks", definition.hooks, []),
        resolveOptional<ReadonlyArray<DefineSkillArgs>>("skills", definition.skills, []),
        resolveOptional<ReadonlyArray<DefineSubAgentArgs>>("subagents", definition.subagents, []),
        resolveOptional<ReadonlyArray<FoundryDelegate>>("delegates", definition.delegates, []),
        resolveOptional<ReadonlyArray<FoundryMemorySelection>>("memory", definition.memory, []),
        definition.inboxes
          ? resolveAgentValue<ReadonlyArray<InboxItem>, FoundryRequest>(
              definition,
              definition.inboxes,
              assemblyContext,
              "inboxes",
            )
          : Promise.resolve([]),
        resolveOptional<ReadonlyArray<FoundryLayerSelection>>("layers", definition.layers, []),
        resolveOptional<ReadonlyArray<FoundrySubscriberSelection | SubscriberAdapter>>("subscribers", definition.subscribers, []),
        resolveOptional<ReadonlyArray<FoundryCall>>("calls", definition.calls, []),
        resolveOptional<ReadonlyArray<ComposedAgentPlaybook>>("playbooks", definition.playbooks, []),
        resolveOptional<ReadonlyArray<FoundryScheduleDefinition>>("schedules", definition.schedules, []),
        // Your own mesh transport; the mesh Foundry hosts is mounted below.
        resolveOptional<FoundryMeshConfig | undefined>("mesh", isMeshTransport(definition.mesh) ? definition.mesh : undefined, undefined),
        resolveOptional<FoundryWorkingEnvironmentDefinition | undefined>("workingEnvironment", definition.workingEnvironment, undefined),
        resolveOptional<FoundryReplDefinition | undefined>("repl", definition.repl, undefined),
        resolveOptional<boolean | FoundryTerminalsOptions | undefined>("terminals", definition.terminals, undefined),
        resolveOptional<boolean | undefined>("caches", definition.caches, undefined),
        resolveOptional<boolean | FoundryVaultOptions | undefined>("vault", definition.vault, undefined),
      ]);
    const playbookNames = new Set<string>();
    const desiredPlaybooks = definition.playbooks === undefined
      ? envelope.agent.playbooks
      : playbooks.map((playbook) => {
      if (playbook[FOUNDRY_COMPOSED_PLAYBOOK_BRAND] !== true) {
        throw new Error("Agent playbooks must be created at runtime with composePlaybook(...).");
      }
      if (playbookNames.has(playbook.name)) {
        throw new Error(`Duplicate composed playbook name "${playbook.name}".`);
      }
      playbookNames.add(playbook.name);
      const revision = composedPlaybookRevision(playbook);
      return materializeComposedPlaybook(
        playbook,
        agentPlaybookId(id, request.agentId, playbook.name),
        revision,
      );
      });
    if (definition.playbooks !== undefined) {
      const playbookSync: FoundryCoreCommand = {
        id: `playbook_sync_${runId}`,
        type: "playbook.sync",
        definitionId: id,
        agentId: request.agentId,
        conversationId: request.conversationId,
        workspaceId: request.workspaceId,
        playbooks: desiredPlaybooks,
      };
      controls.commands.push(playbookSync);
      controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: playbookSync });
      controls.emit({
        type: "foundry.definition.playbooks.composed",
        data: { count: desiredPlaybooks.length, names: desiredPlaybooks.map((item) => item.playbookName) },
      });
    }
    const scheduleNames = new Set<string>();
    const desiredSchedules = schedules.map((schedule) => {
      if (!isFoundrySchedule(schedule)) {
        throw new Error("Agent schedules must be created with defineSchedule(...).");
      }
      if (scheduleNames.has(schedule.name)) {
        throw new Error(`Duplicate agent schedule name "${schedule.name}".`);
      }
      scheduleNames.add(schedule.name);
      return {
        id: agentScheduleActivationId(id, request.agentId, schedule.name),
        name: schedule.name,
        revision: agentScheduleRevision(schedule),
        message: schedule.message,
        ...(schedule.payload !== undefined ? { payload: schedule.payload } : {}),
        timing: normalizeScheduleTiming(schedule.timing),
        enabled: schedule.enabled !== false,
      };
    });
    const scheduleSync: FoundryCoreCommand = {
      id: `schedule_sync_${runId}`,
      type: "schedule.sync",
      definitionId: id,
      agentId: request.agentId,
      conversationId: request.conversationId,
      workspaceId: request.workspaceId,
      schedules: desiredSchedules,
    };
    controls.commands.push(scheduleSync);
    controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: scheduleSync });
    controls.emit({
      type: "foundry.definition.schedules.loaded",
      data: { count: desiredSchedules.length, names: desiredSchedules.map((item) => item.name) },
    });
    const effectiveInstallations = [...installations];
    // Which built-ins this run gets. A withheld built-in is never folded, so
    // the model never sees it; the controller is told what was mounted and
    // refuses commands only a withheld tool could send.
    const builtinsPolicy = await resolveOptional<FoundryBuiltinsPolicy | undefined>("builtins", definition.builtins, undefined);
    const builtinOn = builtinAllowed(builtinsPolicy);
    const mountedBuiltins: string[] = [];
    const foldBuiltin = (tool: GloveFoldArgs<any>): void => {
      if (!builtinOn(tool.name)) return;
      if (isFoundryBuiltin(tool.name)) mountedBuiltins.push(tool.name);
      base.fold(tool);
    };
    for (const tool of createFoundryCoreTools(assemblyContext, desiredSchedules, {
      playbooks: desiredPlaybooks,
      applications: registry.capabilities.applications,
    })) foldBuiltin(tool);
    const sendReport = async (report: Omit<FoundryReport, "from">): Promise<string | undefined> => {
      const directory = process.env[FOUNDRY_CORE_COMMAND_DIRECTORY_ENV];
      // Without a control process, post it through this process's data.
      if (!directory) return (await postReport(data, envelope.agent, report, () => foundryId("inbox"))).id;
      const command: FoundryReportCommand = { type: "report", id: foundryId("command"), agentId: request.agentId, workspaceId: request.workspaceId, report };
      const pending = await createFoundryCoreCommandRequest(directory, { id: command.id, runId, type: "report", timeoutMs: 30_000 });
      controls.commands.push(command);
      controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: command });
      const posted = await waitForFoundryCoreCommandResult(directory, pending, controls.signal, { cleanup: true }) as { id?: string } | undefined;
      return posted?.id;
    };
    const reportContext = childGrant
      ? {
          send: sendReport,
          conversationId: request.conversationId,
          ...(assemblyContext.thread ? { thread: assemblyContext.thread.id } : {}),
        }
      : undefined;
    if (reportContext) base.fold(createReportTool(reportContext));
    assembly.mark("foundry-core", "Foundry core tools");
    const applicationTransmissionTools = createInstalledApplicationTransmissionTools(
      assemblyContext,
      registry.capabilities.applications,
      effectiveInstallations,
      desiredPlaybooks,
    );
    for (const tool of applicationTransmissionTools) base.fold(tool);
    assembly.mark("transmissions", "App transmissions");
    if (applicationTransmissionTools.length > 0) {
      controls.emit({
        type: "foundry.application.transmission-tools.mounted",
        data: {
          tools: applicationTransmissionTools.map((tool) => tool.name),
        },
      });
    }
    for (const tool of tools) base.fold(tool);
    for (const hook of hooks) base.defineHook(hook.name, hook.handler);
    for (const skill of skills) base.defineSkill(skill);
    for (const subagent of subagents) base.defineSubAgent(subagent);
    assembly.mark("definition", "Definition tools, skills and subagents");

    // Delegation: hand work to sibling agents, and hear back.
    const mailboxDirectory = process.env[FOUNDRY_MAILBOX_DIRECTORY_ENV];
    const emitDelegationCommand = (command: FoundryDelegationCommand): void => {
      controls.commands.push(command);
      controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: command });
    };
    // Deliveries the turn has not read yet, by event id.
    const forwarded = new Map<string, FoundryConversationDelivery>();
    const initialDeliveries = envelope.eventTurn ? envelope.events ?? [] : [];
    const consumedEventIds = new Set<string>(expiredIds);
    /** What a delivery brings with it when it becomes part of the run. */
    const joined = (delivery: FoundryConversationDelivery): void => joinCause(causeOfDelivery(delivery));
    const consumed = (deliveries: ReadonlyArray<FoundryConversationDelivery>): void => {
      for (const delivery of deliveries) {
        joined(delivery);
        if (delivery.durable) consumedEventIds.add(delivery.durable.id);
      }
    };
    /** Whether the call a decision is about already has its result: the decision was carried out before. */
    const decisionCarriedOut = async (decision: NonNullable<ReturnType<typeof approvalDecisionOf>>): Promise<boolean> => {
      if (!runtimeStore || (!decision.toolCallId && !decision.toolCallUid)) return false;
      const results = (await runtimeStore.getMessages()).flatMap((message) => message.tool_results ?? []);
      // Glove's own id for the call decides; the provider's can repeat.
      return results.some((result) => toolResultAnswers(result, { id: decision.toolCallId, uid: decision.toolCallUid }));
    };
    // Addressed events handed to `onEvent` handlers and not acknowledged yet, by
    // journal id. Only a handler's `ack()` consumes one.
    const heldEvents = new Map<string, { readonly delivery: FoundryConversationDelivery; readonly initial: boolean }>();
    // Events that started the run and went to a handler instead of the turn.
    const routedInitial = new Set<FoundryConversationDelivery>();
    const eventCalls = new Set<Promise<void>>();
    // Set once the default turn has the run's initial events.
    let initialForwarded = false;
    const settleEventCalls = async (): Promise<void> => {
      while (eventCalls.size) await Promise.allSettled([...eventCalls]);
    };
    // Build may replace the assembled runnable. Hold arrivals until the final
    // recipient and its receipt subscriber are ready, including during build.
    let eventRecipient: IGloveRunnable | undefined;
    const bufferedDeliveries = initialDeliveries.length ? [] : [...envelope.events ?? []];
    const forwardDeliveries = async (deliveries: ReadonlyArray<FoundryConversationDelivery>): Promise<void> => {
      if (!eventRecipient) { bufferedDeliveries.push(...deliveries); return; }
      for (const delivery of deliveries) {
        if (newsInbox.takes(delivery)) { newsInbox.take(delivery); continue; }
        // A decision reaching a turn that moved on: the tool may be called again,
        // with that exact input, and the person's answer stands.
        const decision = approvalDecisionOf(delivery);
        // Delivery is at least once: a run that resumed the call and then
        // failed leaves the decision pending, though the call has its result.
        // Told again, it would have the agent run the call a second time.
        if (decision && await decisionCarriedOut(decision)) { consumed([delivery]); continue; }
        if (decision) await runtimeStore?.setPermission?.(decision.toolName, decision.status === "approved" ? "granted" : "denied", decision.toolInput);
        // The controller owns idle policy; seeding must not start a second,
        // unawaited wake on an independently built runnable's default policy.
        const event = { ...deliveryEvent(delivery), whenIdle: "defer" as const };
        forwarded.set(event.id, delivery);
        await eventRecipient.emitEvent(event);
      }
    };
    /** Take back what was forwarded and not read yet. */
    const reclaimDeliveries = async (match: (delivery: FoundryConversationDelivery) => boolean): Promise<FoundryConversationDelivery[]> => {
      const buffered = bufferedDeliveries.filter(match);
      for (let i = bufferedDeliveries.length - 1; i >= 0; i--) if (match(bufferedDeliveries[i]!)) bufferedDeliveries.splice(i, 1);
      const taken = await eventQueue.reclaim(match);
      for (const { id } of taken) forwarded.delete(id);
      return [...buffered, ...taken.map(({ delivery }) => delivery)];
    };

    // What this run has heard about, or said to, delegations it lists as open.
    const heard = new Map<string, FoundryDelegationUpdate | "replied">();
    const pendingQuestion: PendingQuestion = {};
    const ownDelegation = assemblyContext.delegation?.workerAgentId === request.agentId
      ? assemblyContext.delegation
      : undefined;
    let runMailbox: RunMailbox | undefined;
    const mailbox = (): RunMailbox => {
      if (!mailboxDirectory) {
        throw new Error("Foundry cannot deliver to this run without its parent runtime.");
      }
      if (!runMailbox) {
        runMailbox = openRunMailbox({
          directory: mailboxDirectory,
          conversationId: request.conversationId,
          report: (state) =>
            writeAgentEvent(FOUNDRY_CONVERSATION_LISTEN_EVENT, { state }).catch(() => undefined),
          joined: (deliveries) => { for (const delivery of deliveries) joined(delivery); },
          consumed,
          sink: {
            async forward(deliveries) {
              await forwardDeliveries(deliveries);
            },
            async release() {
              // Handler calls still running may yet acknowledge what they hold,
              // and a button's call that has begun is seen through.
              await settleEventCalls();
              await newsInbox.settle();
              // An event that arrived mid-run goes back to the runtime; one that
              // started the run is already in the next run's events.
              const back = [...heldEvents].filter(([, held]) => !held.initial);
              for (const [id] of back) heldEvents.delete(id);
              // An event whose preparation failed is retried by the runtime
              // after a delay, not handed straight back to wake another run.
              const retrying = new Set(withheld.keys());
              const unread = await reclaimDeliveries(() => true);
              return [...back.map(([, held]) => held.delivery), ...unread.filter((delivery) => !retrying.has(deliveryEvent(delivery).id))];
            },
            reclaim: reclaimDeliveries,
          },
        });
        const opened = runMailbox;
        cleanups.push(() => opened.close());
      }
      return runMailbox;
    };
    const deliverySubscriber: SubscriberAdapter = {
      async record(type, data) {
        if (type === "event_dropped") {
          const id = (data as { id: string }).id;
          const delivery = forwarded.get(id);
          if (delivery) { consumed([delivery]); forwarded.delete(id); }
          return;
        }
        if (type !== "event_injected") return;
        for (const id of (data as { ids: string[] }).ids) {
          const delivery = forwarded.get(id);
          if (!delivery) continue;
          forwarded.delete(id);
          consumed([delivery]);
          if (isDelegationUpdate(delivery)) heard.set(delivery.delegationId, delivery);
          else if (delivery.kind === "reply" && pendingQuestion.current?.delegationId === delivery.delegationId) {
            // The answer reached this run after all; it no longer waits on it.
            pendingQuestion.current = undefined;
          }
        }
      },
    };
    base.addSubscriber(deliverySubscriber);
    const delegationTarget = {
      definitionId: id,
      agentId: request.agentId,
      conversationId: request.conversationId,
      workspaceId: request.workspaceId,
      emit: emitDelegationCommand,
    };
    const startedHere: FoundryDelegation[] = [];
    const durableNames = Object.keys(definition.durableSubagents ?? {});
    const normalizedDelegates = normalizeDelegates([
      ...delegates,
      ...durableNames.filter((name) => !delegates.some((item) => (typeof item === "string" ? item : item.agent) === name)).map((name) => ({ agent: name, description: definition.durableSubagents![name]!.description ?? `Persistent ${name} worker.` })),
    ]);
    if (durableNames.length || envelope.agent.durableSubagent) foldBuiltin(createAgentMessagingTool(assemblyContext, durableNames, Boolean(envelope.agent.durableSubagent)));
    const onReplied = (delegationId: string): void => {
      heard.set(delegationId, "replied");
    };
    for (const tool of createDelegatorTools(delegationTarget, normalizedDelegates, (started) => {
      const now = new Date().toISOString();
      startedHere.push({
        id: started.id,
        to: started.to,
        workerAgentId: "",
        workspaceId: request.workspaceId,
        from: { definitionId: id, agentId: request.agentId, conversationId: request.conversationId, runId },
        task: started.task,
        status: "working",
        createdAt: now,
        updatedAt: now,
      });
    }, onReplied)) foldBuiltin(tool);
    if (normalizedDelegates.length > 0 || assemblyContext.delegations.length > 0) {
      base.addContextProvider(() =>
        renderOpenDelegations(
          [...assemblyContext.delegations.filter(isOpenDelegation), ...startedHere].flatMap((item) => {
            const update = heard.get(item.id);
            if (!update) return [item];
            if (update === "replied") return [{ ...item, status: "working" as const }];
            if (update.kind === "question") return [{ ...item, status: "waiting" as const, question: update.question }];
            return [];
          }),
        ),
      );
      controls.emit({
        type: "foundry.definition.delegates.loaded",
        data: { delegates: normalizedDelegates.map((delegate) => delegate.agent), open: assemblyContext.delegations.length },
      });
    }
    if (ownDelegation) {
      const answerWaitMs = definition.answerWaitMs ?? DEFAULT_ANSWER_WAIT_MS;
      const waitForReply = async (timeoutMs: number): Promise<FoundryDelegationReply | null> =>
        mailboxDirectory
          ? mailbox().waitForReply(ownDelegation.id, waitWithin(timeoutMs, waitDeadline), abortController.signal)
          : null;
      for (const tool of createWorkerTools(delegationTarget, ownDelegation, {
        answerWaitMs,
        pending: pendingQuestion,
        waitForReply,
      })) foldBuiltin(tool);
    }
    // The mesh Foundry hosts: message peers (existing instances in the
    // workspace) by id, and hear back through this run's mailbox.
    const coreCommandDirectory = process.env[FOUNDRY_CORE_COMMAND_DIRECTORY_ENV];
    const emitMeshCommand = (command: FoundryMeshCommand): void => {
      controls.commands.push(command);
      controls.emit({ type: FOUNDRY_CORE_COMMAND_EVENT, data: command });
    };
    /** Send a mesh command and wait for the runtime's answer. */
    const callMesh = async (command: FoundryMeshCommand): Promise<unknown> => {
      if (!coreCommandDirectory) throw new Error("Foundry cannot answer mesh calls without its parent runtime.");
      const pending = await createFoundryCoreCommandRequest(coreCommandDirectory, {
        id: command.id,
        runId,
        type: "mesh",
        timeoutMs: 60_000,
      });
      emitMeshCommand(command);
      return waitForFoundryCoreCommandResult(coreCommandDirectory, pending, abortController.signal, { cleanup: true });
    };
    /** Wait in this run for the next message from an agent. Start it before sending. */
    const waitFrom = (agentId: string, timeoutMs: number) => {
      const stop = new AbortController();
      const onAbort = (): void => stop.abort();
      abortController.signal.addEventListener("abort", onAbort, { once: true });
      const message = (mailboxDirectory
        ? mailbox().waitForMesh(agentId, waitWithin(timeoutMs, waitDeadline), stop.signal)
        : Promise.resolve(null)
      ).finally(() => abortController.signal.removeEventListener("abort", onAbort));
      return { message, cancel: () => stop.abort() };
    };
    const pendingReply: PendingMeshReply = {};
    const ownThread = assemblyContext.thread;
    const hostedMesh = hostedMeshOptions(definition.mesh);
    if (ownDelegation || normalizedDelegates.length || durableNames.length) assembly.mark("delegation", "Delegation");
    // A person took this agent's side of its thread over: it has no mesh here.
    const meshHosted = Boolean(hostedMesh && (hostedMesh.mount?.(assemblyContext) ?? true))
      && !(ownThread && isTakenOverBy(ownThread, request.agentId));
    if (hostedMesh && meshHosted) {
      // One group, so the filter decides over the mesh tools together.
      const meshGroup = hostedMesh.include || hostedMesh.filter
        ? { include: hostedMesh.include, filter: hostedMesh.filter }
        : undefined;
      for (const tool of createMeshTools({
        definitionId: id,
        agentId: request.agentId,
        conversationId: request.conversationId,
        workspaceId: request.workspaceId,
        options: hostedMesh,
        call: callMesh,
        waitFrom,
        pending: pendingReply,
      })) foldBuiltin(meshGroup ? { ...tool, group: meshGroup } : tool);
      controls.emit({
        type: "foundry.mesh.mounted",
        data: { open: assemblyContext.threads.length, thread: ownThread?.id ?? null },
      });
      assembly.mark("mesh", "Hosted mesh");
    }
    /** Whether a policy, or what the instance may reach, keeps a tool from this run. */
    const isWithheld = (tool: string): boolean => !builtinOn(tool) || !hasAccess(accessSets, tool, appOf);
    let runTerminals: RunTerminals | undefined;
    if (hasCaches) assertHasCaches(application, id);
    const caches = hasCaches ? openRunCaches({
      store: application.caches!,
      agentId: request.agentId,
      runId,
      cause: () => runCause,
      // A new design may not break a terminal that is open.
      checkDesign: async (design) => await runTerminals?.terminals.checkDesign(design) ?? [],
      emit: controls.emit,
    }) : undefined;
    if (caches) {
      const tools = cacheTools(caches);
      for (const tool of tools) foldBuiltin(tool);
      if (tools.some(({ name }) => !isWithheld(name))) base.addContextProvider(describeCaches(caches), { delivery: "request", key: "glove.caches" });
      assembly.mark("caches", "Caches");
    }
    const ownTerminals = terminalsOptions(terminals);
    if (ownTerminals) assertHasTerminals(application, id);
    if (application.terminals) {
      const mounted = runTerminals = await mountRunTerminals(base, {
        application: { ...application, terminals: application.terminals },
        data,
        agent: envelope.agent,
        place: { definitionId: id, conversationId: request.conversationId, workspaceId: request.workspaceId, runId },
        ...(ownTerminals ? { options: ownTerminals } : {}),
        ...(caches ? { caches } : {}),
        withhold: isWithheld,
        spoken: definition.run !== undefined && FOUNDRY_SPOKEN_RUN in definition.run,
        authority,
        outsider: () => actingOnReports || outsider(),
        emit: controls.emit,
        signal: abortController.signal,
      });
      cleanups.push(() => mounted.stop());
      mountedBuiltins.push(...base.tools.flatMap(({ name }) => name.startsWith("glove_terminal_") ? [name] : []));
      assembly.mark("terminals", "Terminals");
    }
    let runVault: RunVault | undefined;
    const newsInbox = new DeliveryInbox({
      tell: async (news, signal) => {
        if (news.kind === "vault") return runVault ? runVault.told(news, signal) : news.note;
        // The application may have no terminals any more.
        return runTerminals ? runTerminals.told(news) : news.about === "call" ? undefined : news.note;
      },
      signal: abortController.signal,
      forward: (delivery) => forwardDeliveries([delivery]),
      reclaim: reclaimDeliveries,
      joined,
      consumed,
      failed: (delivery, cause) => {
        const event = deliveryEvent(delivery);
        if (delivery.durable) withheld.set(event.id, delivery.durable.id);
        controls.emit({ type: "foundry.event.prepare.failed", data: { id: event.id, message: cause instanceof Error ? cause.message : String(cause) } });
      },
    });
    if (hostedMesh || assemblyContext.threads.length > 0 || ownThread) {
      base.addContextProvider(() => [
        ownThread ? renderOwnThread(ownThread) : null,
        renderOpenThreads(assemblyContext.threads.filter(isOpenThread)),
      ].filter(Boolean).join("\n\n") || null);
    }

    // The run listens on its conversation for as long as it lasts: what
    // arrives for it (delegation updates, inbound events on its thread) joins
    // its turn at the next tool step, and the rest goes back to the runtime
    // as the conversation's next run when this one ends.
    if (mailboxDirectory) mailbox();

    const installedApps: FoundryInstalledApp[] = [];
    const workbench = await mountFoundryWorkbench({
      glove: base,
      context: assemblyContext,
      ...(workingEnvironment ? { workingEnvironment } : {}),
      ...(repl ? { repl } : {}),
      deferRepl: Boolean(repl?.programmaticTools),
      apps: () => installedApps,
      toolFilters: toolFilters.length > 0,
    });
    cleanups.push(workbench.dispose);
    assembly.mark("workbench", "Working environment");

    const callByName = new Map<string, FoundryCall>();
    const invoke = async (name: string, callInput: unknown): Promise<unknown> => {
      const call = callByName.get(name);
      if (!call) throw new Error(`Foundry call "${name}" is not available.`);
      const parsed = call.input.parse(callInput);
      const value = await resolveResolvable(call.handler(parsed, callContext));
      return call.output.parse(value);
    };
    const surfaceContext: FoundrySurfaceContext<FoundryRequest> = {
      definitionId: id,
      agentId: request.agentId,
      conversationId: request.conversationId,
      workspaceId: request.workspaceId,
      runId,
      input,
      request,
      message,
      messageInput: request.message,
      messageText: message.text,
      history,
      messages,
      glove: base,
      ...(workbench.workingEnvironment
        ? { workingEnvironment: workbench.workingEnvironment, vfs: workbench.vfs }
        : {}),
      ...(workbench.repl ? { repl: workbench.repl } : {}),
      signal: abortController.signal,
      emit: controls.emit,
    };
    const guidance = await mountFoundryGuidance(base, assemblyContext, {
      facts: await resolveOptional("facts", definition.facts, undefined),
      goals: await resolveOptional("goals", definition.goals, undefined),
      forms: await resolveOptional("forms", definition.forms, undefined),
      contextProviders: await resolveOptional("contextProviders", definition.contextProviders, []),
    });
    cleanups.push(async () => { try { await guidance.snapshot(); } finally { guidance.dispose(); } });
    assembly.mark("guidance", "Goals, facts and forms");
    const callContext: FoundryExecutionContext<FoundryRequest> = {
      ...surfaceContext,
      ...guidance.handles,
      events: assemblyContext.events,
      delegations: assemblyContext.delegations,
      agentInstance: assemblyContext.agentInstance,
      conversation: assemblyContext.conversation,
      data: assemblyContext.data,
      installations: effectiveInstallations,
      onCleanup: (cleanup) => { cleanups.push(cleanup); },
      invoke,
      onDelegationUpdate: (handler: (updates: ReadonlyArray<FoundryDelegationUpdate>) => void | Promise<void>) => {
        const stop = mailbox().onUpdates(handler);
        cleanups.push(stop);
        return stop;
      },
      onMeshMessage: (handler: (messages: ReadonlyArray<FoundryMeshMessage>) => void | Promise<void>) => {
        const stop = mailbox().onMesh(handler);
        cleanups.push(stop);
        return stop;
      },
      onTerminal: (handler: TerminalToldHandler) => {
        const stop = newsInbox.on("terminal", (news) => handler([terminalTold(news)]));
        cleanups.push(stop);
        return stop;
      },
      onVault: (handler: VaultToldHandler) => {
        const stop = newsInbox.on("vault", (news) => handler([vaultTold(news)]));
        cleanups.push(stop);
        return stop;
      },
      eventTurn: envelope.eventTurn ?? false,
      onEvent: (handler: (event: FoundryHandledEvent) => void | Promise<void>, match?: (event: AgentEvent) => boolean) => {
        const senderEvent = (delivery: FoundryConversationDelivery): AgentEvent => delivery.durable?.event ?? deliveryEvent(delivery);
        const accepts = (delivery: FoundryConversationDelivery): boolean =>
          isGenericDelivery(delivery) && !approvalDecisionOf(delivery) && (!match || match(senderEvent(delivery)));
        const calls = new Set<Promise<void>>();
        let stopped = false;
        const take = (delivery: FoundryConversationDelivery, initial: boolean): void => {
          const event = senderEvent(delivery);
          const id = delivery.durable?.id ?? event.id;
          if (stopped || heldEvents.has(id)) return;
          heldEvents.set(id, { delivery, initial });
          joined(delivery);
          const handled: FoundryHandledEvent = {
            id, event, initial,
            ack: () => { if (heldEvents.delete(id)) consumed([delivery]); },
          };
          const call = Promise.resolve()
            .then(() => handler(handled))
            .catch((cause: unknown) => {
              controls.emit({ type: "foundry.event.handler.error", data: { id, message: cause instanceof Error ? cause.message : String(cause) } });
            });
          calls.add(call);
          eventCalls.add(call);
          void call.finally(() => { calls.delete(call); eventCalls.delete(call); });
        };
        // The events that started the run, unless the turn already has them.
        if (!initialForwarded) {
          for (const delivery of initialDeliveries) {
            if (routedInitial.has(delivery) || !accepts(delivery)) continue;
            routedInitial.add(delivery);
            take(delivery, true);
          }
        }
        const stopMailbox = mailbox().onEvents(accepts, async (delivery) => { take(delivery, false); });
        const stop = async (): Promise<void> => {
          if (stopped) { while (calls.size) await Promise.allSettled([...calls]); return; }
          stopped = true;
          await stopMailbox();
          while (calls.size) await Promise.allSettled([...calls]);
        };
        cleanups.push(stop);
        return stop;
      },
    };
    for (const call of calls) {
      if (callByName.has(call.name)) throw new Error(`Duplicate Foundry call "${call.name}".`);
      callByName.set(call.name, call);
      if (call.exposeToAgent ?? true) {
        base.fold({
          name: call.name,
          description: call.description,
          inputSchema: call.input,
          async do(callInput) {
            try {
              return { status: "success" as const, data: await invoke(call.name, callInput) };
            } catch (cause) {
              return {
                status: "error" as const,
                data: null,
                message: cause instanceof Error ? cause.message : String(cause),
              };
            }
          },
        });
      }
    }

    assembly.mark("calls", "Calls");
    disposeSurfaces = await mountFoundrySurfaces({
      registry: registry.native,
      layers,
      subscribers,
      context: surfaceContext,
    });
    assembly.mark("surfaces", "Layers and subscribers");
    await Effect.runPromise(
      installRegistry({
        registry: registry.capabilities,
        installations: effectiveInstallations,
        ...(envelope.agent.durableSubagent && application.data ? {
          authorizeInstallation: (installation: import("./capabilities.js").AgentInstallation) => Effect.tryPromise({
            try: async () => {
              const refreshed = await refreshDurableAuthority(definition, envelope.agent, application.data!);
              const current = refreshed.agent.installations.find((item) => item.kind === installation.kind && item.id === installation.id);
              if (!current || current.accountId !== installation.accountId || JSON.stringify(current.config) !== JSON.stringify(installation.config)) throw new Error(`Installation "${installation.id}" changed or was revoked; start a new run.`);
            },
            catch: (cause) => cause,
          }),
        } : {}),
        context: {
          definitionId: id,
          agentId: request.agentId,
          conversationId: request.conversationId,
          workspaceId: request.workspaceId,
          runId,
          input,
          request,
          message,
          messageInput: request.message,
          messageText: message.text,
          history,
          messages,
          glove: base,
          store: base.store,
          // Each installation's tools are folded just before it reports completing.
          emit: (event) => {
            if (event.type === "foundry.installation.completed") {
              const installed = event.data as { kind?: string; id?: string };
              assembly.mark("installation", installed.id ?? "installation", { keep: true, ...(installed.kind ? { kind: installed.kind } : {}), ...(installed.id ? { id: installed.id } : {}) });
            }
            controls.emit(event);
          },
        },
        ...(definition.mcpAdapter ? { mcpAdapter: definition.mcpAdapter } : {}),
        ...(definition.accountSessions ? { accountSessions: definition.accountSessions } : {}),
        onApp: (app) => { installedApps.push(app); },
        onCleanup: (cleanup) => { cleanups.push(cleanup); },
      }),
    );
    assembly.mark("mcp", "MCP servers");
    await Effect.runPromise(
      mountAgentDefinitionMemory({
        registry: registry.capabilities,
        // A child, and anything under one, gets only the memory profiles granted all the way up.
        memory: memoryAllowed
          ? memory.filter((item) => memoryAllowed.has("profile" in item ? item.profile.id : item.id))
          : memory,
        context: {
          definitionId: id,
          agentId: request.agentId,
          conversationId: request.conversationId,
          workspaceId: request.workspaceId,
          runId,
          input,
          request,
          message,
          messageInput: request.message,
          messageText: message.text,
          history,
          messages,
          glove: base,
          store: base.store,
          emit: controls.emit,
        },
      }),
    );
    assembly.mark("memory", "Memory");
    // After every tool that may take a secret, those of apps and MCP servers included.
    const ownVault = vaultOptions(vault);
    if (ownVault) {
      assertHasVault(application, id);
      // Only what a resolver picks can be a tool the executor doesn't know.
      if (typeof definition.vault === "function") assertKnownVaultTools(application, ownVault.tools, id);
      const mounted = runVault = mountRunVault(base, {
        agentId: request.agentId,
        options: ownVault,
        ask: askVault,
        withhold: isWithheld,
        ownerStarted: ownersWork,
        within: (waitMs) => waitWithin(waitMs, waitDeadline),
        emit: controls.emit,
      });
      cleanups.push(() => mounted.remove());
      mountedBuiltins.push(...mounted.tools.filter(isFoundryBuiltin));
      assembly.mark("vault", "Vault");
    }
    if (builtinsPolicy !== undefined) {
      controls.emit({
        type: FOUNDRY_BUILTINS_MOUNTED_EVENT,
        data: { tools: mountedBuiltins, transmissionTools: applicationTransmissionTools.map((tool) => tool.name) },
      });
    }
    if (definition.inboxes) {
      await hydrateInbox(base.store, inboxItems, controls.emit);
    }
    if (mesh) {
      await mountMesh(base, {
        // Optional live mesh transport. Durable addressed delivery belongs to the controller journal.
        delivery: mesh.delivery ?? "inbox",
        ...(mesh.whenIdle ? { whenIdle: mesh.whenIdle } : {}),
        ...(mesh.include ? { include: mesh.include } : {}),
        ...(mesh.filter ? { filter: mesh.filter } : {}),
        adapter: mesh.adapter,
        identity: {
          id: mesh.identity?.id ?? request.agentId,
          name: mesh.identity?.name ?? request.agentId,
          description: mesh.identity?.description ?? definition.description,
          ...(mesh.identity?.capabilities ? { capabilities: mesh.identity.capabilities } : {}),
          metadata: {
            definitionId: id,
            conversationId: request.conversationId,
            workspaceId: request.workspaceId,
            ...(mesh.identity?.metadata ?? {}),
          },
        },
      });
      cleanups.push(() => mesh.adapter.unregister());
      assembly.mark("mesh", "Mesh transport");
    }
    if (definition.configure) {
      await resolveResolvable(definition.configure(base, callContext));
      assembly.mark("configure", "configure()");
    }
    // Programmatic tool selection must see the complete live assembly: calls,
    // dynamic installations, memory, mesh, and configure-mounted surfaces.
    // Priming only after that selection also makes its capability catalog exact.
    await workbench.mountRepl();
    assembly.mark("repl", "REPL");
    const glove = definition.build
      ? (await resolveResolvable(definition.build(base, assemblyContext))) ?? base
      : base;
    if (glove !== base) assembly.mark("build", "build()", { glove });
    if (glove !== base) {
      // Wrappers can forward subscriber methods to base; remove before adding
      // to avoid duplicate notifications in that case.
      base.removeSubscriber(subscriber);
      base.removeSubscriber(deliverySubscriber);
      glove.addSubscriber(subscriber);
      glove.addSubscriber(deliverySubscriber);
    }
    cleanups.push(() => { glove.removeSubscriber(subscriber); glove.removeSubscriber(deliverySubscriber); });
    appByTool = appsByTool(assembly.steps);
    if (reportContext) {
      // Every refused call goes up to the parent as a report, with the exact call.
      const reporter = refusalReporter(reportContext);
      glove.addSubscriber(reporter);
      cleanups.push(() => glove.removeSubscriber(reporter));
    }
    if (reports.length) {
      glove.addContextProvider(() => renderReports(reports), { delivery: "request" });
      controls.emit({ type: "foundry.reports.delivered", data: { ids: reports.map((item) => item.id) } });
    }
    eventRecipient = glove;
    controls.emit({
      type: FOUNDRY_ASSEMBLY_COMPOSED_EVENT,
      data: {
        durationMs: assembly.elapsedMs(),
        steps: assembly.steps,
        tools: glove.tools.map((tool) => tool.name),
        installations: effectiveInstallations.map((installation) => ({ kind: installation.kind, id: installation.id, ...(installation.accountId ? { accountId: installation.accountId } : {}) })),
        apps: installedApps.map((app) => ({ id: app.id, description: app.description, ...(app.accountId ? { accountId: app.accountId } : {}), tools: app.tools })),
        playbooks: desiredPlaybooks.map((playbook) => ({ id: playbook.id, ...(playbook.playbookName ? { name: playbook.playbookName } : {}) })),
        schedules: desiredSchedules.map((schedule) => ({ name: schedule.name, timing: schedule.timing, enabled: schedule.enabled })),
        delegates: normalizedDelegates.map((delegate) => ({ agent: delegate.agent, ...(delegate.description ? { description: delegate.description } : {}) })),
        durableSubagents: durableNames,
        openDelegations: assemblyContext.delegations.length,
        ...(ownDelegation ? { delegation: { id: ownDelegation.id, from: ownDelegation.from.definitionId, task: ownDelegation.task } } : {}),
        mesh: { hosted: meshHosted, transport: Boolean(mesh), threads: assemblyContext.threads.length, ...(ownThread ? { thread: ownThread.id } : {}) },
        hooks: hooks.map((hook) => hook.name),
        skills: skills.map((skill) => skill.name),
        subagents: subagents.map((subagent) => subagent.name),
        calls: calls.map((call) => ({ name: call.name, exposed: call.exposeToAgent ?? true })),
        workingEnvironment: Boolean(workbench.workingEnvironment),
        repl: Boolean(workbench.repl),
        terminals: Boolean(ownTerminals),
        caches: Boolean(caches),
        vault: Boolean(ownVault),
        events: { initial: initialDeliveries.length, buffered: bufferedDeliveries.length },
      },
    });
    // The calls of buttons that people pressed are made before the turn that
    // hears of the answers, and nothing is left to tell of some of them.
    const opening = await newsInbox.first(initialDeliveries);
    await forwardDeliveries(await newsInbox.first(bufferedDeliveries.splice(0)));
    const openingInput = opening.some(isNewsDelivery) ? renderDeliveries(opening) : assemblyContext.messageInput;
    const openingMessage = openingInput === assemblyContext.messageInput ? message : toGloveMessage(openingInput);
    const runtimeContext = {
      ...callContext, glove,
      ...(openingMessage === message ? {} : { message: openingMessage, messageInput: openingInput, messageText: openingMessage.text, messages: Object.freeze([...history, openingMessage]) }),
    };
    let initialEventsPending = initialDeliveries.length > 0;
    const defaultRun = async (
      messageInput: FoundryMessageInput = openingInput,
      options: RequestOptions = {},
    ) => {
      if (initialEventsPending && messageInput === openingInput && options.from !== "host") {
        initialEventsPending = false;
        initialForwarded = true;
        // A decided approval carries on the turn that stopped at its tool call.
        const decisions = opening.filter((delivery) => approvalDecisionOf(delivery));
        if (decisions.length && glove.resumeToolCalls) {
          // Delivery is at least once: a decision whose call already has its
          // result was carried out before. It grants nothing more, and starts
          // no turn of its own.
          const carriedOut = new Set<FoundryConversationDelivery>();
          for (const delivery of decisions) {
            const decision = approvalDecisionOf(delivery)!;
            if (await decisionCarriedOut(decision)) { carriedOut.add(delivery); continue; }
            await runtimeStore?.setPermission?.(decision.toolName, decision.status === "approved" ? "granted" : "denied", decision.toolInput);
          }
          // Another call of the same turn can still be waiting, so this resumes either way.
          const resumed = await glove.resumeToolCalls(abortController.signal);
          const done = resumed !== undefined ? decisions : decisions.filter((delivery) => carriedOut.has(delivery));
          if (done.length) {
            consumed(done);
            const rest = opening.filter((delivery) => !done.includes(delivery) && !routedInitial.has(delivery));
            if (!rest.length) return resumed === undefined ? null : extractOutput(resumed);
            await forwardDeliveries(rest);
            return extractOutput(await glove.processEvents(abortController.signal));
          }
        }
        // Nothing to resume in place (the conversation moved on): the decision arrives as an event.
        // Events an `onEvent` handler took are its own to acknowledge.
        await forwardDeliveries(opening.filter((delivery) => !routedInitial.has(delivery)));
        return extractOutput(await glove.processEvents(abortController.signal));
      }
      const turn = () => glove.processRequest(toGloveRequestInput(messageInput), abortController.signal, options);
      return extractOutput(await (requests && options.from !== "host" ? requests.request(turn) : turn()));
    };
    const spawn = async (
      messageInput: FoundryMessageInput = openingInput,
    ): Promise<unknown> => {
      if (!definition.spawn) return defaultRun(messageInput);
      const spawned = await resolveResolvable(definition.spawn(glove, runtimeContext, messageInput));
      const turn = () => executeSpawned(spawned, messageInput, abortController.signal);
      return requests ? requests.request(turn) : turn();
    };
    const handlerContext = {
      ...runtimeContext,
      defaultRun,
      defaultHandler: defaultRun,
      spawn,
    };
    let awaitingApproval: { readonly approvalId: string; readonly toolName: string } | undefined;
    let result: unknown;
    try {
      // A run that only had calls to make has nothing to say.
      if (initialDeliveries.length && !opening.length) result = null;
      else result = definition.run
        ? await resolveResolvable(definition.run(glove, handlerContext))
        : definition.handler
          ? await resolveResolvable(definition.handler(handlerContext))
          : definition.spawn
            ? await spawn()
            : await defaultRun();
    } catch (cause) {
      // The turn stopped at a tool call whose approval is still open: the run
      // suspends, and the decision resumes the conversation from that call.
      const deferral = isTurnSuspended(cause) ? cause.deferral.data as { approvalId?: unknown; toolName?: unknown } | undefined : undefined;
      if (typeof deferral?.approvalId !== "string") throw cause;
      awaitingApproval = { approvalId: deferral.approvalId, toolName: String(deferral.toolName ?? "") };
      // API callers read the value as the reply, so say what the run is waiting on.
      result = `Waiting for approval to run ${awaitingApproval.toolName || "a tool"} (${awaitingApproval.approvalId}).`;
    }
    // Handler calls still running may yet acknowledge the events they hold.
    await settleEventCalls();
    // A handler that never ran the default turn finished with the run's events,
    // except those it took with `onEvent`: only its `ack()` consumes those.
    if (initialEventsPending) consumed(opening.filter((delivery) => !routedInitial.has(delivery)));
    await guidance.snapshot();
    const sleep = [...controls.commands].reverse().find(
      (command: FoundryCoreCommand) => command.type === "sleep",
    );
    const question = pendingQuestion.current;
    const waiting = pendingReply.current;
    return {
      status: sleep || question || waiting || awaitingApproval ? "suspended" : "completed",
      value: serializable(result),
      ...(consumedEventIds.size ? { consumedEventIds: [...consumedEventIds] } : {}),
      ...(withheld.size ? { retryEventIds: [...new Set(withheld.values())].filter((recordId) => !consumedEventIds.has(recordId)) } : {}),
      agentId: request.agentId,
      conversationId: request.conversationId,
      workspaceId: request.workspaceId,
      ...(awaitingApproval
        ? { suspension: { kind: "approval" as const, ...awaitingApproval } }
        : question
        ? { suspension: { kind: "question" as const, ...question } }
        : waiting
          ? { suspension: { kind: "mesh" as const, ...waiting } }
        : sleep && sleep.type === "sleep"
          ? { suspension: { commandId: sleep.id, wakeAt: sleep.wakeAt } }
          : {}),
    };
  } finally {
    const failures: unknown[] = [];
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup(); } catch (cause) { failures.push(cause); }
    }
    try { if (disposeSurfaces) await disposeSurfaces(); } catch (cause) { failures.push(cause); }
    process.removeListener("SIGTERM", onTerminate);
    if (failures.length > 0) throw new AggregateError(failures, "Foundry agent cleanup failed.");
  }
}

/** Internal compiler used only by the Foundry-owned execution entrypoint. */
export function compileAgentDefinition(
  definition: FoundryAgentDefinition,
  route: string,
): AnySignal {
  const contentPartSchema = z.object({
    type: z.enum(["text", "image", "video", "document"]),
    text: z.string().optional(),
    name: z.string().optional(),
    source: z.object({
      type: z.enum(["base64", "url"]),
      media_type: z.string(),
      data: z.string().optional(),
      url: z.string().optional(),
    }).optional(),
  });
  const requestSchema = z.object({
    agentId: z.string().min(1),
    conversationId: z.string().min(1),
    workspaceId: z.string().min(1),
    message: z.union([z.string(), z.array(contentPartSchema)]),
    payload: z.unknown().optional(),
    context: z.record(z.string(), z.unknown()).optional(),
    chain: z.array(z.string()).optional(),
    source: z.object({
      kind: z.enum(["direct", "transmission", "activation", "spawn", "background", "delegation", "agent-message", "mesh", "terminal", "vault"]),
      id: z.string().optional(),
      provider: z.string().optional(),
      eventId: z.string().optional(),
      threadKey: z.string().optional(),
      occurrenceId: z.string().optional(),
      scheduledFor: z.string().optional(),
      sender: z.string().optional(),
      outside: z.boolean().optional(),
    }).optional(),
  });
  const executionEnvelope = z.object({
    [FOUNDRY_EXECUTION_MARKER]: z.literal(true),
    request: requestSchema,
    events: z.array(z.custom<FoundryConversationDelivery>()).optional(),
    parents: z.array(z.string()).optional(),
    limits: z.array(z.object({
      agentId: z.string(),
      access: z.record(z.string(), z.object({ read: z.enum(["none", "mine", "all"]), write: z.enum(["none", "mine", "all"]) })),
      memory: z.array(z.string()).optional(),
    })).optional(),
    link: z.object({
      peer: z.string(),
      access: z.record(z.string(), z.object({ read: z.enum(["none", "mine", "all"]), write: z.enum(["none", "mine", "all"]) })),
    }).optional(),
    reports: z.array(z.custom<SharedInboxItem & { readonly payload: FoundryReport }>()).optional(),
    eventTurn: z.boolean().optional(),
    agent: z.object({
      id: z.string(), definitionId: z.string(), workspaceId: z.string(),
      provisioningKey: z.string().optional(),
      name: z.string().optional(), description: z.string().optional(),
      durableSubagent: z.object({ parentAgentId: z.string(), name: z.string(), status: z.enum(["active", "archived", "purged"]) }).optional(),
      child: z.object({
        parentAgentId: z.string(),
        access: z.record(z.string(), z.object({ read: z.enum(["none", "mine", "all"]), write: z.enum(["none", "mine", "all"]) })),
        memory: z.array(z.string()).optional(),
        instructions: z.string().optional(),
      }).optional(),
      context: z.record(z.string(), z.unknown()),
      installations: z.array(z.object({
        kind: z.enum(["tool", "application", "mcp"]),
        id: z.string(),
        accountId: z.string().optional(),
        config: z.unknown().optional(),
      })),
      playbooks: z.array(z.object({
        id: z.string(), transmissionId: z.string(), enabled: z.boolean().optional(),
        match: z.object({
          event: z.string().optional(), routeIds: z.array(z.string()).optional(),
          predicate: z.object({
            name: z.string(), parameters: z.record(z.string(), z.unknown()).optional(),
          }).optional(),
        }).optional(),
        directives: z.array(z.object({
          action: z.string(), instruction: z.string(),
          parameters: z.record(z.string(), z.unknown()).optional(),
        })),
        caches: z.array(z.object({ cache: z.string(), write: z.array(z.custom<CacheOperation>()) })).optional(),
        applications: z.array(z.string()).optional(),
        outbound: z.array(z.object({
          routeId: z.string(), applicationId: z.string().optional(), event: z.string().optional(),
          accountId: z.string().optional(), applicationAccountId: z.string().optional(),
          instruction: z.string().optional(),
        })).optional(),
        serialization: z.record(z.string(), z.unknown()).optional(),
        origin: z.enum(["agent-definition", "instance"]).optional(),
        playbookName: z.string().optional(),
        definitionRevision: z.string().optional(),
      })),
      createdAt: z.string(), updatedAt: z.string(),
    }),
    conversation: z.object({
      id: z.string(), agentId: z.string(), workspaceId: z.string(), title: z.string().optional(),
      context: z.record(z.string(), z.unknown()), createdAt: z.string(), updatedAt: z.string(),
    }),
    activations: z.array(z.object({
      id: z.string(), kind: z.enum(["scheduled", "sleep"]),
      definitionId: z.string(), agentId: z.string(), conversationId: z.string(),
      workspaceId: z.string(), message: z.string(), payload: z.unknown().optional(),
      timing: z.union([
        z.object({ kind: z.literal("at"), at: z.string() }),
        z.object({ kind: z.literal("every"), intervalMs: z.number() }),
        z.object({ kind: z.literal("cron"), expression: z.string(), timezone: z.string() }),
      ]),
      origin: z.enum(["agent-definition", "agent-tool"]), scheduleName: z.string().optional(),
      definitionRevision: z.string().optional(),
      status: z.enum(["pending", "active", "paused", "completed", "cancelled"]),
      createdByRunId: z.string(), lastRunId: z.string().optional(),
      outside: z.literal(true).optional(),
      createdAt: z.string(), updatedAt: z.string(),
    })).default([]),
    delegations: z.array(z.object({
      id: z.string(), to: z.string(), workerAgentId: z.string(), workspaceId: z.string(),
      from: z.object({
        definitionId: z.string(), agentId: z.string(), conversationId: z.string(), runId: z.string(),
      }),
      task: z.string(),
      status: z.enum(["working", "waiting", "completed", "failed", "cancelled"]),
      question: z.string().optional(), result: z.string().optional(), error: z.string().optional(),
      createdAt: z.string(), updatedAt: z.string(),
    })).default([]),
    threads: z.array(z.record(z.string(), z.unknown())).default([]),
    conversationLease: z.literal(true).optional(),
  });
  let builder = signal(internalAgentName(route))
    .input(executionEnvelope)
    .output(z.object({
      consumedEventIds: z.array(z.string()).readonly().optional(),
      retryEventIds: z.array(z.string()).readonly().optional(),
      status: z.enum(["completed", "suspended"]),
      value: z.unknown(),
      agentId: z.string(),
      conversationId: z.string(),
      workspaceId: z.string(),
      suspension: z.union([
        z.object({ kind: z.literal("sleep").optional(), commandId: z.string(), wakeAt: z.string() }),
        z.object({
          kind: z.literal("question"),
          commandId: z.string(),
          delegationId: z.string(),
          question: z.string(),
        }),
        z.object({
          kind: z.literal("mesh"),
          commandId: z.string(),
          threadId: z.string(),
          messageId: z.string(),
        }),
        z.object({ kind: z.literal("approval"), approvalId: z.string(), toolName: z.string() }),
      ]).optional(),
    }));
  if (definition.runTimeoutMs !== undefined) builder = builder.timeout(definition.runTimeoutMs);
  if (definition.maxConcurrentRuns !== undefined) builder = builder.concurrency(definition.maxConcurrentRuns);
  const built = builder.run((value) =>
    runDefinition(definition, route, value),
  );
  return built;
}

export function compileAgentModule(
  route: string,
  module: FoundryAgentConventionModule,
): AnySignal {
  return compileAgentDefinition(defineAgentFromModule(route, module), route);
}
