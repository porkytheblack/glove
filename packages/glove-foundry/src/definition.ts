import { eventPolicySchema } from "./event-delivery.js";
import { validateDurableSubagents, type DurableSubagents } from "./durable-subagents.js";
import type {
  CompactionConfigSource,
  DefineSkillArgs,
  DefineSubAgentArgs,
  DisplayManagerAdapter,
  GloveFoldArgs,
  HookHandler,
  IGloveRunnable,
  InboxItem,
  Message,
  ModelAdapter,
  ModelSource,
  RequestOptions,
  StoreAdapter,
  SubscriberAdapter,
  SubAgentFactoryContext,
  ToolCallIdAdapter,
  ToolFilter,
  ToolGroup,
} from "glove-core";
import { DisplayManager, Glove } from "glove-core";
import { Effect } from "effect";
import { z } from "zod";
import type { AgentIdentity, MeshAdapter } from "glove-mesh";
import type {
  AgentInstallation,
  FoundryAccountSessionAdapter,
  FoundryMemorySelection,
  McpAdapterFactory,
} from "./capabilities.js";
import type { FoundryAgentComposition } from "./composition.js";
import {
  isFoundrySubscriber,
  mountFoundrySurfaces,
  type FoundryLayerSelection,
  type FoundrySubscriber,
  type FoundrySubscriberSelection,
  type FoundrySurfaceContext,
} from "./surfaces.js";
import type { FoundryCoreCommand } from "./core-tools.js";
import type {
  FoundryDelegate,
  FoundryDelegation,
  FoundryDelegationUpdate,
} from "./delegation.js";
import type {
  FoundryMeshMessage,
  FoundryMeshOptions,
  FoundryMeshThread,
} from "./mesh.js";
import type { FoundryScheduleDefinition } from "./schedule.js";
import type { FoundryTerminalTold } from "./terminal-run.js";
import type { FoundryTerminalsOptions } from "./terminals.js";
import type { FoundryVaultTold } from "./vault-run.js";
import type { FoundryVaultOptions } from "./vaults.js";
import type { ComposedAgentPlaybook } from "./playbook.js";
import type {
  FoundryMountedRepl,
  FoundryReplDefinition,
  FoundryVfsHandle,
  FoundryWorkingEnvironmentDefinition,
} from "./workbench.js";
import type { WorkingEnvironment } from "glove-working-environment";
import type { FoundryContextProvider, FoundryFactsOptions, FoundryGoalsOptions, FoundryFormsOptions, FoundryGuidanceHandles } from "./guidance.js";
import type {
  AgentInstance,
  Conversation,
  FoundryActivationRecord,
  FoundryDataAdapter,
  FoundryRequest,
  FoundryMessageInput,
} from "./primitives.js";
import {
  bindFileIdentity,
  fileIdentified,
} from "./identity.js";

export const FOUNDRY_AGENT_DEFINITION_BRAND = Symbol.for(
  "glove-foundry-agent-definition",
);
/** @deprecated Agent modules are definitions; execution contracts are internal. */
export const FOUNDRY_AGENT_BRAND = FOUNDRY_AGENT_DEFINITION_BRAND;
export const FOUNDRY_EVENT_PREFIX = "__GLOVE_FOUNDRY_EVENT__";
/** @internal A run's child process reports when it takes and lets go of its conversation. */
export const FOUNDRY_RUN_PROCESS_EVENT = "foundry.run.process";
export const FOUNDRY_APPLICATION_ENV = "GLOVE_FOUNDRY_APPLICATION_FILE";
export const FOUNDRY_AGENT_ROUTE_ENV = "GLOVE_FOUNDRY_AGENT_ROUTE";
export const FOUNDRY_AGENT_FILE_ENV = "GLOVE_FOUNDRY_AGENT_FILE";
export const FOUNDRY_EXECUTION_MARKER = "__glove_foundry_execution_v1";
/** On a definition's `run` whose agent speaks, such as `voiceCall(...)`: nobody reads what it writes. */
export const FOUNDRY_SPOKEN_RUN = Symbol.for("glove-foundry.spoken-run");
export type FoundryAgentMode = "agent";

export type Resolvable<T> = T | Promise<T> | Effect.Effect<T, unknown, never>;

export interface AgentRuntimeControls {
  readonly signal: AbortSignal;
  readonly emit: (event: { type: string; data?: unknown }) => void;
  /** Commands are emitted to the parent runtime and retained for result semantics. */
  readonly commands: FoundryCoreCommand[];
}

export interface AgentAssemblyContext<TInput = unknown> {
  readonly definitionId: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly runId: string;
  readonly mode: "agent";
  readonly request: FoundryRequest;
  readonly agentInstance: AgentInstance;
  readonly conversation: Conversation;
  /** Parent-runtime snapshot used by agent schedule management tools. */
  readonly activations: ReadonlyArray<FoundryActivationRecord>;
  /** Delegations this conversation started that were still open when the run began. */
  readonly delegations: ReadonlyArray<FoundryDelegation>;
  /** The task this run works on, when another agent delegated it. */
  readonly delegation?: FoundryDelegation;
  /** Mesh threads this conversation started that were still open when the run began. */
  readonly threads: ReadonlyArray<FoundryMeshThread>;
  /** The thread this conversation answers, when a peer on the mesh messaged this one. */
  readonly thread?: FoundryMeshThread;
  readonly data: FoundryDataAdapter;
  readonly input: TInput;
  /** Native Glove representation of the current inbound user turn. */
  readonly message: Message;
  /** Exact input that will be passed to `Glove.processRequest`. */
  readonly messageInput: FoundryMessageInput;
  /** Spontaneous events that started this run. Custom handlers acknowledge them on successful return. */
  readonly events?: ReadonlyArray<import("glove-core").AgentEvent>;
  /** Convenience text projection matching Glove's multimodal normalization. */
  readonly messageText: string;
  /** Persisted native Glove messages before the current inbound turn. */
  readonly history: ReadonlyArray<Message>;
  /** Prior history followed by the current inbound turn. */
  readonly messages: ReadonlyArray<Message>;
  readonly installations: ReadonlyArray<AgentInstallation>;
  readonly store: StoreAdapter | null;
  /**
   * Closes what a resolver opened, such as a connection that its tools use.
   * This happens when the run ends, however it ends, and also when it never
   * comes to run because another resolver fails. The last one opened is closed
   * first. Say it right after opening.
   */
  readonly onCleanup: (cleanup: () => void | Promise<void>) => void;
  readonly subscriber: SubscriberAdapter;
  readonly controls: AgentRuntimeControls;
}

/** @deprecated Use AgentAssemblyContext. */
export type AgentFactoryContext<TInput = unknown> = AgentAssemblyContext<TInput>;

export interface FoundryHookDefinition {
  readonly name: string;
  readonly handler: HookHandler;
}

export interface FoundryCallContext<TInput = unknown>
  extends FoundrySurfaceContext<TInput> {
  readonly installations: ReadonlyArray<AgentInstallation>;
}

export interface FoundryCallOptions<
  TInputSchema extends z.ZodType,
  TOutputSchema extends z.ZodType,
> {
  readonly name: string;
  readonly description: string;
  readonly input: TInputSchema;
  readonly output: TOutputSchema;
  readonly exposeToAgent?: boolean;
  readonly handler: (
    input: z.output<TInputSchema>,
    context: FoundryCallContext,
  ) => Resolvable<z.input<TOutputSchema>>;
}

export type FoundryCall<
  TInputSchema extends z.ZodType = z.ZodType,
  TOutputSchema extends z.ZodType = z.ZodType,
> = Readonly<FoundryCallOptions<TInputSchema, TOutputSchema>>;

export function defineCall<
  TInputSchema extends z.ZodType,
  TOutputSchema extends z.ZodType,
>(
  options: FoundryCallOptions<TInputSchema, TOutputSchema>,
): FoundryCall<TInputSchema, TOutputSchema> {
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(options.name)) {
    throw new Error(`Invalid Foundry call name "${options.name}".`);
  }
  return Object.freeze({ ...options });
}

export interface FoundryExecutionContext<TInput = unknown>
  extends FoundrySurfaceContext<TInput>, FoundryGuidanceHandles {
  /** The instance being run, as resolvers see it. */
  readonly agentInstance: AgentInstance;
  readonly conversation: Conversation;
  readonly data: FoundryDataAdapter;
  readonly installations: ReadonlyArray<AgentInstallation>;
  readonly events?: ReadonlyArray<import("glove-core").AgentEvent>;
  readonly delegations?: ReadonlyArray<FoundryDelegation>;
  /** Register run-scoped teardown for an explicitly mounted capability. Runs in reverse order, even if assembly fails. */
  readonly onCleanup: (cleanup: () => void | Promise<void>) => void;
  /** Native persistent environment mounted for this run, when configured. */
  readonly workingEnvironment?: WorkingEnvironment;
  /** Guarded VFS handle for host-side handlers and layers. */
  readonly vfs?: FoundryVfsHandle;
  /** Native Glove REPL session mounted for this run, when configured. */
  readonly repl?: FoundryMountedRepl;
  readonly invoke: (name: string, input: unknown) => Promise<unknown>;
  /**
   * Receive delegation results and questions inside this run while it stays
   * live, such as a voice call, instead of Foundry starting a new run for each.
   * Without a handler, an update joins the run's turn at its next tool step
   * while the turn is still working. Returns a function that stops listening;
   * anything that arrives after it goes to that turn, or to a new run.
   */
  readonly onDelegationUpdate: (
    handler: (updates: ReadonlyArray<FoundryDelegationUpdate>) => void | Promise<void>,
  ) => () => Promise<void>;
  /**
   * Receive messages from peers on the mesh Foundry hosts inside this run
   * while it stays live, such as a voice call. Without a handler, a message
   * joins the run's turn at its next tool step. Returns a function that stops
   * listening; anything that arrives after it goes to that turn, or to a new run.
   */
  readonly onMeshMessage: (
    handler: (messages: ReadonlyArray<FoundryMeshMessage>) => void | Promise<void>,
  ) => () => Promise<void>;
  /**
   * Hear what people do on this agent's terminals inside this run while it
   * stays live, such as a voice call. A button's call has been made by then.
   * Without a handler, it joins the run's turn at its next tool step. Returns
   * a function that stops listening; anything that arrives after it goes to
   * that turn, or to a new run.
   */
  readonly onTerminal: (
    handler: (told: ReadonlyArray<FoundryTerminalTold>) => void | Promise<void>,
  ) => () => Promise<void>;
  /**
   * Hear inside this run what became of something the agent was told to wait
   * for by its vault, while the run stays live, such as a voice call: a call
   * that the person allowed a little later, or a secret they saved. Without a
   * handler, it joins the run's turn at its next tool step. Returns a function
   * that stops listening; anything that arrives after it goes to that turn, or
   * to a new run.
   */
  readonly onVault: (
    handler: (told: ReadonlyArray<FoundryVaultTold>) => void | Promise<void>,
  ) => () => Promise<void>;
  /**
   * Take addressed events (agent messages and transmissions, not delegation,
   * mesh or approval deliveries) inside this run, one at a time, with explicit
   * acknowledgement. The handler gets the events that started the run and any
   * that arrive while it is registered, optionally only those `match` accepts.
   * Only `event.ack()` consumes one: registering, returning, or the run ending
   * does not. An event the handler did not acknowledge stays pending: one that
   * arrived mid-run goes back to the runtime when the run ends, and one that
   * started the run is in the next run's events. The returned function stops
   * taking events and waits for handler calls still running.
   */
  readonly onEvent: (
    handler: (event: import("./event-delivery.js").FoundryHandledEvent) => void | Promise<void>,
    match?: (event: import("glove-core").AgentEvent) => boolean,
  ) => () => Promise<void>;
  /** True when this run was started for addressed events rather than a message of its own. */
  readonly eventTurn?: boolean;
}
export interface AgentHandlerContext<TInput = unknown>
  extends FoundryExecutionContext<TInput> {
  /**
   * Run the standard Glove loop, optionally with a handler-enriched message.
   * With `{ from: "host" }` the message is the handler's own (a note that
   * sends the agent back to work), not the person's: see Glove's
   * `processRequest`.
   */
  readonly defaultRun: (message?: FoundryMessageInput, options?: RequestOptions) => Promise<unknown>;
  /** @deprecated Use defaultRun. */
  readonly defaultHandler: (message?: FoundryMessageInput) => Promise<unknown>;
  readonly spawn: (message?: FoundryMessageInput) => Promise<unknown>;
}

export type FoundryResolver<T, TInput> =
  | T
  | ((
      agent: FoundryAgentDefinition,
      context: AgentAssemblyContext<TInput>,
    ) => Resolvable<T>);

export type FoundryListResolver<T, TInput> = FoundryResolver<ReadonlyArray<T>, TInput>;

/**
 * A value, or a resolver run once per run whose answer may be per request: it
 * returns the value, or a sync function Glove calls each time it needs one.
 * A function given here is always the resolver, never the per-request
 * function, so its parameters are typed.
 */
export type FoundryPerRequestResolver<T, TInput> =
  | T
  | ((
      agent: FoundryAgentDefinition,
      context: AgentAssemblyContext<TInput>,
    ) => Resolvable<PerRequest<T>>);

/**
 * A definition's tool filter: Glove's `ToolFilter`, plus the run it belongs
 * to, so the decision can read the instance, the conversation or the message.
 * A plain `ToolFilter` works as one.
 */
export type FoundryToolFilter<TInput = FoundryRequest> = (
  tools: Parameters<ToolFilter>[0],
  context: Parameters<ToolFilter>[1],
  run: AgentAssemblyContext<TInput>,
) => ReturnType<ToolFilter>;

/** A value, or a sync function Glove calls each time it needs the value. */
export type PerRequest<T> = T | (() => T);

const readNow = <T>(value: PerRequest<T>): T =>
  typeof value === "function" ? (value as () => T)() : value;

/**
 * Glove's compaction config from Foundry's three settings: a fixed config, or
 * — when any setting is a function — a function that reads them each time
 * Glove does (the turn limit before every model call, the token limit after
 * each response, the instructions when compaction runs).
 */
export function compactionConfigOf(settings: {
  readonly instructions: PerRequest<string>;
  readonly maxTurns?: PerRequest<number>;
  readonly limit?: PerRequest<number>;
}): CompactionConfigSource {
  const { instructions, maxTurns, limit } = settings;
  const config = () => ({
    compaction_instructions: readNow(instructions),
    ...(maxTurns !== undefined ? { max_turns: readNow(maxTurns) } : {}),
    ...(limit !== undefined ? { compaction_context_limit: readNow(limit) } : {}),
  });
  return [instructions, maxTurns, limit].some((value) => typeof value === "function") ? config : config();
}

export interface AgentAssemblyOptions<TInput = unknown> {
  /**
   * The model. A function here is a resolver, run once per run; to choose
   * before every model request instead, resolve to a function:
   * `model: () => () => (urgent() ? fast : thorough)`.
   */
  readonly model?: FoundryPerRequestResolver<ModelAdapter, TInput>;
  readonly systemPrompt?: FoundryResolver<string, TInput>;
  readonly displayManager?: FoundryResolver<DisplayManagerAdapter, TInput>;
  readonly serverMode?: boolean;
  /** Maximum wall time for one run; independent workers can allow hours. */
  readonly runTimeoutMs?: number;
  /** Limit concurrent runs of this definition to leave capacity for other agents. */
  readonly maxConcurrentRuns?: number;
  readonly maxRetries?: number;
  readonly maxConsecutiveErrors?: number;
  /**
   * Compaction settings, each resolved once per run like `model`. Resolve to
   * a function to have it read each time Glove needs it within the run.
   */
  readonly compactionLimit?: FoundryPerRequestResolver<number, TInput>;
  readonly compactionInstructions?: FoundryPerRequestResolver<string, TInput>;
  readonly maxTurns?: FoundryPerRequestResolver<number, TInput>;
  readonly enableToolResultSummary?: boolean;
  /**
   * Narrow the tools each model request is offered, decided before every
   * model call: given the tools still in play after each tool's `include` and
   * its group's filter, built-ins included, return the ones to keep. Filters
   * run in order. Unlike `builtins`, which is fixed for a run, this can change
   * from one request to the next. Tools reached from the REPL follow it too.
   * Its third argument is the run's context (instance, conversation, message).
   */
  readonly filterTools?: FoundryToolFilter<TInput> | ReadonlyArray<FoundryToolFilter<TInput>>;
  readonly tools?: FoundryListResolver<GloveFoldArgs<any>, TInput>;
  readonly hooks?: FoundryListResolver<FoundryHookDefinition, TInput>;
  readonly skills?: FoundryListResolver<DefineSkillArgs, TInput>;
  readonly subagents?: FoundryListResolver<DefineSubAgentArgs, TInput>;
  /**
   * Sibling agents this one may hand work to, by route. Adds
   * glove_foundry_delegate and glove_foundry_reply. Each delegation runs as
   * its own conversation on a worker instance; its result, or a question it
   * needs answered, comes back to this conversation.
   */
  readonly delegates?: FoundryListResolver<FoundryDelegate, TInput>;
  readonly durableSubagents?: DurableSubagents;
  /**
   * Which of Foundry's built-in tools this run gets, resolved per run like
   * `tools`: an allow list (`["glove_foundry_schedule", "glove_mesh_*"]` or
   * `{ allow }`), a block list (`{ block }`) or `{ filter: (tool) => boolean }`.
   * Omitted, every built-in is on. A withheld built-in is never shown to the
   * model, and the controller refuses commands only it could have sent.
   */
  readonly builtins?: FoundryResolver<import("./builtins.js").FoundryBuiltinsPolicy | undefined, TInput>;
  readonly eventDelivery?: import("./event-delivery.js").FoundryEventPolicy;
  /**
   * How this agent's turns read events: the message the model sees for the
   * events that join a turn at a tool step, or that start one. Default:
   * Glove's `defaultEventFormatter`, which wraps them in `<events>` and labels
   * them as information from others, not instructions. Replace it to show
   * some events differently, such as a person's message sent while a turn
   * runs, given as their own words. Decide that by something only your own
   * client can set: any caller of the events API chooses an event's `source`.
   * Hand every other event to `defaultEventFormatter`.
   */
  readonly eventFormatter?: import("glove-core").EventFormatter;
  /**
   * Read current facts for an addressed event (an agent message or a
   * transmission) just before a text turn sees it, whether it starts the run
   * or joins a turn already going. Return `{ say }` to give the turn fresh
   * text in place of the event's content, or `{ suppress }` when nothing is
   * due any more: the event is then finished with and the turn never sees it.
   * Throwing withholds it: the turn does not see it, it is not acknowledged,
   * and the next attempt prepares it again.
   */
  readonly prepareEvent?: (
    event: import("glove-core").AgentEvent,
    context: import("./event-delivery.js").FoundryEventPreparationContext,
  ) => import("./event-delivery.js").FoundryEventPreparation | Promise<import("./event-delivery.js").FoundryEventPreparation>;
  /**
   * When this agent works on a delegated task, how long glove_foundry_ask
   * waits in the same run for an answer before the run suspends. Default 90s.
   */
  readonly answerWaitMs?: number;
  /** Definition-owned Glove memory surfaces; may resolve lazily from run context. */
  readonly memory?: FoundryListResolver<FoundryMemorySelection, TInput>;
  readonly goals?: FoundryResolver<FoundryGoalsOptions | undefined, TInput>;
  readonly facts?: FoundryResolver<FoundryFactsOptions | undefined, TInput>;
  readonly forms?: FoundryResolver<FoundryFormsOptions | undefined, TInput>;
  /**
   * Native context providers. A bare provider is re-read before each model
   * iteration; `{ provider, delivery: "request" | "history", key }` freezes it
   * per request or saves it to history on change.
   */
  readonly contextProviders?: FoundryListResolver<FoundryContextProvider, TInput>;
  /** Lazily load native Glove inbox items into this run's conversation store. */
  readonly inboxes?: (
    agent: FoundryAgentDefinition,
    context: AgentAssemblyContext<TInput>,
  ) => Resolvable<ReadonlyArray<InboxItem>>;
  readonly subscribers?: FoundryListResolver<
    FoundrySubscriberSelection | SubscriberAdapter,
    TInput
  >;
  readonly layers?: FoundryListResolver<FoundryLayerSelection, TInput>;
  readonly calls?: FoundryListResolver<FoundryCall<any, any>, TInput>;
  /** Agent-local desired schedules, resolved lazily for the current instance and message. */
  readonly schedules?: FoundryListResolver<FoundryScheduleDefinition, TInput>;
  /** Runtime policy composed from transmission primitives and persisted on the instance. */
  readonly playbooks?: FoundryListResolver<ComposedAgentPlaybook, TInput>;
  /**
   * Put this agent on Glove Mesh, in one of two ways.
   *
   * - Hosted by Foundry: `true` or `{ peers, waitMs, mount }`. The agent gets
   *   glove_mesh_list_agents, glove_mesh_send_message, glove_mesh_broadcast and
   *   glove_mesh_acknowledge, and messages peers that are existing instances
   *   in its workspace, by instance id. Their names come from data. Messages
   *   travel through Foundry's durable event delivery.
   * - Your own transport: a `FoundryMeshConfig` with an `adapter` (or a
   *   resolver returning one). Foundry mounts glove-mesh on it as is.
   *
   * For workers an agent owns, use `durableSubagents` or `delegates`.
   */
  readonly mesh?: true | FoundryMeshOptions | FoundryResolver<FoundryMeshConfig | undefined, TInput>;
  /**
   * Terminals: screens this agent describes, in its replies or with a tool,
   * and people answer from a link. `true`, or `{ templates }` with ones you
   * designed. An answer reaches the conversation that opened the terminal. The
   * application says where the links lead, with `terminals` of its own.
   */
  readonly terminals?: FoundryResolver<boolean | FoundryTerminalsOptions | undefined, TInput>;
  /**
   * Caches: tables this agent designs for itself, for records that last. Its
   * terminals show them and its playbooks write to them. The application says
   * where they are kept, with `caches` of its own.
   */
  readonly caches?: FoundryResolver<boolean | undefined, TInput>;
  /**
   * The vault of the person this agent works for. The agent finds what they
   * saved, asks them to save what is missing, and uses a secret without seeing
   * it once they allow that. `true`, or `{ tools }` with tools of yours that
   * take one. The application says where secrets are kept, with `vault` of its
   * own.
   */
  readonly vault?: FoundryResolver<boolean | FoundryVaultOptions | undefined, TInput>;
  /** Sandboxed persistent files + named script execution, assembled per context. */
  readonly workingEnvironment?: FoundryResolver<
    FoundryWorkingEnvironmentDefinition | undefined,
    TInput
  >;
  /** One native Glove JavaScript, Python, or Lisp REPL mounted for this run. */
  readonly repl?: FoundryResolver<FoundryReplDefinition | undefined, TInput>;
  /** Mount any adapter-backed native surface after lazy assembly. */
  readonly configure?: (
    agent: IGloveRunnable,
    context: FoundryExecutionContext<TInput>,
  ) => Resolvable<void>;
  /** Final transformation of the assembled runnable. Returning undefined keeps it. */
  readonly build?: (
    agent: IGloveRunnable,
    context: AgentAssemblyContext<TInput>,
  ) => Resolvable<IGloveRunnable | undefined>;
  /** Construct a layered S2S/S2V/custom execution for one message. */
  readonly spawn?: (
    agent: IGloveRunnable,
    context: FoundryExecutionContext<TInput>,
    message: FoundryMessageInput,
  ) => Resolvable<unknown>;
  /** Own request execution. Omit it to use spawn, then Glove's normal loop. */
  readonly run?: (
    agent: IGloveRunnable,
    context: AgentHandlerContext<TInput>,
  ) => Resolvable<unknown>;
  /** @deprecated Use run. */
  readonly handler?: (
    context: AgentHandlerContext<TInput>,
  ) => Resolvable<unknown>;
}

/** `include` / `filter` decide, before each model request, which mesh tools are offered. */
export interface FoundryMeshConfig extends ToolGroup {
  readonly delivery?: "events" | "inbox";
  readonly whenIdle?: "wake" | "defer" | "auto";
  readonly adapter: MeshAdapter;
  readonly identity?: Omit<AgentIdentity, "id"> & { readonly id?: string };
}

/**
 * Whether a definition's `mesh` names your own transport (a config with an
 * adapter, or a resolver for one) rather than the mesh Foundry hosts.
 */
export function isMeshTransport<TInput>(
  mesh: true | FoundryMeshOptions | FoundryResolver<FoundryMeshConfig | undefined, TInput> | undefined,
): mesh is FoundryResolver<FoundryMeshConfig | undefined, TInput> {
  if (mesh === undefined || mesh === true) return false;
  return typeof mesh === "function" || (typeof mesh === "object" && mesh !== null && "adapter" in mesh);
}

/** The hosted-mesh options a definition asks for, if it asks for the hosted mesh. */
export function hostedMeshOptions<TInput>(
  mesh: true | FoundryMeshOptions | FoundryResolver<FoundryMeshConfig | undefined, TInput> | undefined,
): FoundryMeshOptions | undefined {
  if (mesh === undefined || isMeshTransport(mesh)) return undefined;
  return mesh === true ? {} : mesh;
}

export interface DefineAgentOptions extends AgentAssemblyOptions<FoundryRequest> {
  /** @deprecated File-routed agents derive identity from agents/<route>/agent.ts. */
  readonly id?: string;
  readonly description: string;
  readonly tags?: readonly string[];
  /** Colocated catalogue of parts this definition allows its instances to use. */
  readonly components?: FoundryAgentComposition;
  /**
   * What a new instance has installed when it is created without
   * `installations` of its own: `[install(helpdesk, { queue: "billing" })]`.
   * Each one is in `components`. From then on they are the instance's data.
   */
  readonly installations?: ReadonlyArray<AgentInstallation>;
  /** Agent-local MCP state/auth seam. Foundry never acquires or refreshes credentials. */
  readonly mcpAdapter?: McpAdapterFactory;
  /** Agent-local account-session seam for application contribution factories. */
  readonly accountSessions?: FoundryAccountSessionAdapter;
  readonly store?: (context: {
    readonly definitionId: string;
    readonly agentId: string;
    readonly conversationId: string;
    readonly workspaceId: string;
  }) => Promise<StoreAdapter> | StoreAdapter;
  /**
   * Where this agent's tool call uids come from. Takes precedence over the
   * application's `toolCallIds`. Without either, the store is asked if it
   * implements `newToolCallUid`; otherwise uids are random.
   */
  readonly toolCallIds?: FoundryToolCallIds;
}

/** Builds the tool call id source for one conversation of one agent instance. */
export type FoundryToolCallIds = (scope: {
  readonly definitionId: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly workspaceId: string;
}) => Promise<ToolCallIdAdapter> | ToolCallIdAdapter;

export type FoundryAgentDefinition = Readonly<DefineAgentOptions> & {
  readonly id: string;
  readonly [FOUNDRY_AGENT_DEFINITION_BRAND]: true;
};

export type FoundryAgent = FoundryAgentDefinition;
export type AnyFoundryAgent = FoundryAgentDefinition;

export interface FoundryAgentConventionModule {
  readonly default?: unknown;
  /** @deprecated Named convention modules also derive identity from their file route. */
  readonly id?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly components?: FoundryAgentComposition;
  readonly installations?: DefineAgentOptions["installations"];
  readonly mcpAdapter?: McpAdapterFactory;
  readonly accountSessions?: FoundryAccountSessionAdapter;
  readonly store?: DefineAgentOptions["store"];
  readonly toolCallIds?: DefineAgentOptions["toolCallIds"];
  readonly model?: AgentAssemblyOptions["model"];
  readonly systemPrompt?: AgentAssemblyOptions["systemPrompt"];
  readonly displayManager?: AgentAssemblyOptions["displayManager"];
  readonly serverMode?: boolean;
  /** Maximum wall time for one run; independent workers can allow hours. */
  readonly runTimeoutMs?: number;
  /** Limit concurrent runs of this definition to leave capacity for other agents. */
  readonly maxConcurrentRuns?: number;
  readonly maxRetries?: number;
  readonly maxConsecutiveErrors?: number;
  readonly compactionLimit?: AgentAssemblyOptions["compactionLimit"];
  readonly compactionInstructions?: AgentAssemblyOptions["compactionInstructions"];
  readonly maxTurns?: AgentAssemblyOptions["maxTurns"];
  readonly enableToolResultSummary?: boolean;
  readonly filterTools?: AgentAssemblyOptions["filterTools"];
  readonly tools?: AgentAssemblyOptions["tools"];
  readonly hooks?: AgentAssemblyOptions["hooks"];
  readonly skills?: AgentAssemblyOptions["skills"];
  readonly subagents?: AgentAssemblyOptions["subagents"];
  readonly delegates?: AgentAssemblyOptions["delegates"];
  readonly durableSubagents?: DurableSubagents;
  readonly eventDelivery?: import("./event-delivery.js").FoundryEventPolicy;
  readonly eventFormatter?: AgentAssemblyOptions["eventFormatter"];
  readonly prepareEvent?: AgentAssemblyOptions["prepareEvent"];
  readonly builtins?: AgentAssemblyOptions["builtins"];
  readonly answerWaitMs?: number;
  readonly memory?: AgentAssemblyOptions["memory"];
  readonly goals?: AgentAssemblyOptions["goals"];
  readonly facts?: AgentAssemblyOptions["facts"];
  readonly forms?: AgentAssemblyOptions["forms"];
  readonly contextProviders?: AgentAssemblyOptions["contextProviders"];
  readonly inboxes?: AgentAssemblyOptions["inboxes"];
  readonly subscribers?: AgentAssemblyOptions["subscribers"];
  readonly layers?: AgentAssemblyOptions["layers"];
  readonly calls?: AgentAssemblyOptions["calls"];
  readonly schedules?: AgentAssemblyOptions["schedules"];
  readonly playbooks?: AgentAssemblyOptions["playbooks"];
  readonly mesh?: AgentAssemblyOptions["mesh"];
  readonly terminals?: AgentAssemblyOptions["terminals"];
  readonly caches?: AgentAssemblyOptions["caches"];
  readonly vault?: AgentAssemblyOptions["vault"];
  readonly workingEnvironment?: AgentAssemblyOptions["workingEnvironment"];
  readonly repl?: AgentAssemblyOptions["repl"];
  readonly configure?: AgentAssemblyOptions["configure"];
  readonly build?: AgentAssemblyOptions["build"];
  readonly spawn?: AgentAssemblyOptions["spawn"];
  readonly run?: AgentAssemblyOptions["run"];
  readonly handler?: AgentAssemblyOptions["handler"];
}

/** Agent definitions do not own transport schemas. Calls can still be typed with defineCall. */
export type InferAgentInput<_TAgent> = unknown;
export type InferAgentOutput<_TAgent> = unknown;

const ROUTE_PATTERN = /^[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/;

export const isAgentRoute = (route: string): boolean => ROUTE_PATTERN.test(route) && !route.includes("__");

export function assertAgentRoute(route: string): void {
  if (!ROUTE_PATTERN.test(route)) {
    throw new Error(
      `Invalid Foundry agent id "${route}". Use lowercase path segments containing letters, digits, and hyphens.`,
    );
  }
  if (route.includes("__")) {
    throw new Error(`Invalid Foundry agent id "${route}": "__" is reserved.`);
  }
}

export function internalAgentName(route: string): string {
  assertAgentRoute(route);
  return `foundry_${route.replaceAll("/", "__").replaceAll("-", "_")}`;
}

export function routeFromInternalAgentName(name: string): string {
  if (!name.startsWith("foundry_")) return name;
  return name.slice("foundry_".length).replaceAll("__", "/").replaceAll("_", "-");
}

export function isFoundryAgentDefinition(value: unknown): value is FoundryAgentDefinition {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as Record<PropertyKey, unknown>)[FOUNDRY_AGENT_DEFINITION_BRAND] === true,
  );
}

export const isFoundryAgent = isFoundryAgentDefinition;

function validateDefinition(options: DefineAgentOptions, route?: string): void {
  validateDurableSubagents(options.durableSubagents);
  if (options.eventDelivery) eventPolicySchema.parse(options.eventDelivery);
  for (const key of ["runTimeoutMs", "maxConcurrentRuns"] as const) {
    if (options[key] !== undefined && (!Number.isSafeInteger(options[key]) || options[key]! <= 0)) throw new Error(`${key} must be a positive safe integer.`);
  }
  const id = route ?? options.id;
  if (id) assertAgentRoute(id);
  if (!options.model && !options.run && !options.handler && !options.spawn) {
    throw new Error(`Foundry agent "${id ?? "<file route>"}" must define model, run, handler, or spawn.`);
  }
  if (options.model && options.systemPrompt === undefined) {
    throw new Error(`Foundry agent "${id ?? "<file route>"}" must define systemPrompt when it defines a model.`);
  }
  if (
    options.answerWaitMs !== undefined &&
    (!Number.isFinite(options.answerWaitMs) || options.answerWaitMs < 0)
  ) {
    throw new Error(`Foundry agent "${id ?? "<file route>"}" answerWaitMs must be a non-negative number.`);
  }
  if (options.mesh !== undefined && options.mesh !== true && !isMeshTransport(options.mesh)) {
    if (typeof options.mesh !== "object" || options.mesh === null) {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" mesh must be true, hosted-mesh options, or a mesh config with an adapter.`);
    }
    if (options.mesh.mount !== undefined && typeof options.mesh.mount !== "function") {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" mesh.mount must be a function of the run's context.`);
    }
    if (options.mesh.peers !== undefined && typeof options.mesh.peers !== "function") {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" mesh.peers must be a function of (self, peer).`);
    }
    for (const key of ["include", "filter"] as const) {
      if (options.mesh[key] !== undefined && typeof options.mesh[key] !== "function") {
        throw new Error(`Foundry agent "${id ?? "<file route>"}" mesh.${key} must be a function of the request's tools.`);
      }
    }
    if (
      options.mesh.waitMs !== undefined &&
      (!Number.isFinite(options.mesh.waitMs) || options.mesh.waitMs < 0)
    ) {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" mesh.waitMs must be a non-negative number.`);
    }
  }
  if (typeof options.terminals === "object" && options.terminals !== null) {
    const { templates, speaker, scope } = options.terminals as FoundryTerminalsOptions;
    if (templates !== undefined && !Array.isArray(templates)) {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" terminals.templates must be a list of templates.`);
    }
    if (speaker !== undefined && typeof speaker !== "function") {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" terminals.speaker must be a function of the tool call.`);
    }
    if (scope !== undefined && scope !== "agent" && scope !== "conversation") {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" terminals.scope must be "agent" or "conversation".`);
    }
  } else if (options.terminals !== undefined && typeof options.terminals !== "boolean" && typeof options.terminals !== "function") {
    throw new Error(`Foundry agent "${id ?? "<file route>"}" terminals must be true, terminal options, or a resolver.`);
  }
  if (options.caches !== undefined && typeof options.caches !== "boolean" && typeof options.caches !== "function") {
    throw new Error(`Foundry agent "${id ?? "<file route>"}" caches must be true or a resolver. The application's "caches" says where they are kept.`);
  }
  if (typeof options.vault === "object" && options.vault !== null) {
    const { tools, waitMs } = options.vault as FoundryVaultOptions;
    if (tools !== undefined && !(Array.isArray(tools) && tools.every((tool) => tool?.marks && tool.handler))) {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" vault.tools must be a list of tools from vaultTool and markTool.`);
    }
    if (waitMs !== undefined && (!Number.isFinite(waitMs) || waitMs < 0)) {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" vault.waitMs must be a non-negative number.`);
    }
  } else if (options.vault !== undefined && typeof options.vault !== "boolean" && typeof options.vault !== "function") {
    throw new Error(`Foundry agent "${id ?? "<file route>"}" vault must be true, vault options, or a resolver. The application's "vault" says where secrets are kept.`);
  }
  const filters = options.filterTools === undefined
    ? []
    : typeof options.filterTools === "function" ? [options.filterTools] : options.filterTools;
  if (!Array.isArray(filters) || filters.some((filter) => typeof filter !== "function")) {
    throw new Error(`Foundry agent "${id ?? "<file route>"}" filterTools must be a function or a list of functions.`);
  }
  if (options.inboxes !== undefined && typeof options.inboxes !== "function") {
    throw new Error(
      `Foundry agent "${id ?? "<file route>"}" inboxes must be a lazy resolver function.`,
    );
  }
  const forbidden = ["input", "output"] as const;
  for (const key of forbidden) {
    if (key in options) {
      throw new Error(`Foundry agent "${id ?? "<file route>"}" cannot define ${key}; invocation contracts are framework-owned.`);
    }
  }
}

/** Pure data helper. It never creates or registers an execution job. */
export function defineAgent(options: DefineAgentOptions): FoundryAgentDefinition {
  validateDefinition(options);
  const { id, ...definition } = options;
  return Object.freeze(fileIdentified({
    ...definition,
    tags: Object.freeze([...(options.tags ?? [])]),
    [FOUNDRY_AGENT_DEFINITION_BRAND]: true as const,
  }, "agent", id));
}

const CONVENTION_EXPORTS = [
  "id", "description", "tags", "components", "installations", "mcpAdapter",
  "accountSessions", "store", "toolCallIds", "model", "systemPrompt",
  "displayManager", "serverMode", "runTimeoutMs", "maxConcurrentRuns", "maxRetries", "maxConsecutiveErrors",
  "compactionLimit", "compactionInstructions", "maxTurns",
  "enableToolResultSummary", "filterTools", "tools", "hooks", "skills", "subagents",
  "delegates", "durableSubagents", "eventDelivery", "eventFormatter", "prepareEvent", "builtins", "answerWaitMs", "memory", "goals", "facts", "forms", "contextProviders", "inboxes", "subscribers", "layers", "calls", "schedules", "playbooks", "mesh", "terminals", "caches", "vault",
  "workingEnvironment", "repl", "configure", "build",
  "spawn", "run", "handler",
] as const;

/** Normalize either `export default defineAgent(...)` or named convention exports. */
export function defineAgentFromModule(
  route: string,
  module: FoundryAgentConventionModule,
): FoundryAgentDefinition {
  assertAgentRoute(route);
  if (isFoundryAgentDefinition(module.default)) {
    const definition = module.default;
    bindFileIdentity(definition, route, "agent");
    validateDefinition(definition, route);
    return definition;
  }
  if (!module.description) {
    throw new Error(`Foundry route "${route}" must default-export defineAgent(...) or export description.`);
  }
  const options: Record<string, unknown> = {};
  for (const key of CONVENTION_EXPORTS) {
    if (module[key] !== undefined) options[key] = module[key];
  }
  const definition = defineAgent(options as unknown as DefineAgentOptions);
  bindFileIdentity(definition, route, "agent");
  return definition;
}

export interface DefineFoundrySubagentOptions {
  readonly name: string;
  readonly description: string;
  readonly systemPrompt: string;
  /** Omitted, the subagent follows the parent's model, including a per-request model function. */
  readonly model?: ModelSource;
  readonly durable?: boolean;
  readonly serverMode?: boolean;
  readonly maxRetries?: number;
  readonly maxConsecutiveErrors?: number;
  readonly compactionLimit?: PerRequest<number>;
  readonly compactionInstructions?: PerRequest<string>;
  readonly maxTurns?: PerRequest<number>;
  readonly enableToolResultSummary?: boolean;
  /**
   * A fixed tool set, or an invocation-time projection of the fully assembled
   * parent. The resolver makes least-privilege delegation possible without
   * copying application/MCP tools into static agent code.
   */
  readonly tools?: ReadonlyArray<GloveFoldArgs<any>> | ((context: FoundrySubagentToolContext) => Resolvable<ReadonlyArray<GloveFoldArgs<any>>>);
  readonly hooks?: ReadonlyArray<FoundryHookDefinition>;
  readonly skills?: ReadonlyArray<DefineSkillArgs>;
  readonly subagents?: ReadonlyArray<DefineSubAgentArgs>;
  /** Mounted on each invocation and disposed when the subagent's request ends. */
  readonly layers?: ReadonlyArray<FoundryLayerSelection>;
  readonly subscribers?: ReadonlyArray<FoundrySubscriber | SubscriberAdapter>;
  readonly configure?: (context: FoundrySurfaceContext<string>) => Resolvable<void>;
}

export interface FoundrySubagentToolContext {
  readonly name: string;
  readonly prompt: string;
  readonly parent: IGloveRunnable;
}

export function defineSubagent(options: DefineFoundrySubagentOptions): DefineSubAgentArgs {
  if (!/^[A-Za-z][\w-]*$/.test(options.name)) throw new Error(`Invalid Foundry subagent name "${options.name}".`);
  return Object.freeze({
    name: options.name,
    description: options.description,
    factory: async ({ parentStore, parentControls, prompt }: SubAgentFactoryContext) => {
      const store = (await parentStore.createSubAgentStore?.(options.name, options.durable ?? false)) ?? undefined;
      const tools = typeof options.tools === "function"
        ? await resolveResolvable(options.tools({
            name: options.name,
            prompt,
            parent: parentControls.glove,
          }))
        : options.tools ?? [];
      const glove = new Glove({
        ...(store ? { store } : {}),
        // One source of ids for the agent and its subagents, unless this subagent's own store issues them.
        ...(!store?.newToolCallUid && parentControls.glove.toolCallIds ? { toolCallIds: parentControls.glove.toolCallIds } : {}),
        // The parent's model as given, so a per-request function keeps choosing.
        model: options.model ?? parentControls.promptMachine?.modelSource ?? parentControls.glove.model,
        displayManager: parentControls.displayManager ?? new DisplayManager(),
        systemPrompt: options.systemPrompt,
        serverMode: options.serverMode ?? parentControls.glove.serverMode,
        ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
        ...(options.maxConsecutiveErrors !== undefined ? { maxConsecutiveErrors: options.maxConsecutiveErrors } : {}),
        compaction_config: compactionConfigOf({
          instructions: options.compactionInstructions ?? `Preserve the ${options.name} subagent's findings and unresolved work.`,
          maxTurns: options.maxTurns,
          limit: options.compactionLimit,
        }),
        ...(options.enableToolResultSummary !== undefined ? { enableToolResultSummary: options.enableToolResultSummary } : {}),
      }).build();
      for (const tool of tools) glove.fold(tool);
      for (const hook of options.hooks ?? []) glove.defineHook(hook.name, hook.handler);
      for (const skill of options.skills ?? []) glove.defineSkill(skill);
      for (const subagent of options.subagents ?? []) glove.defineSubAgent(subagent);
      const message: Message = { sender: "user", text: prompt };
      const request: FoundryRequest = {
        agentId: options.name,
        conversationId: `subagent:${options.name}`,
        workspaceId: "subagent",
        message: prompt,
        source: { kind: "spawn" },
      };
      const context: FoundrySurfaceContext<string> = {
        definitionId: options.name,
        agentId: options.name,
        conversationId: request.conversationId,
        workspaceId: request.workspaceId,
        runId: `subagent:${options.name}`,
        input: prompt,
        request,
        message,
        messageInput: prompt,
        messageText: prompt,
        history: [],
        messages: [message],
        glove,
        signal: new AbortController().signal,
        emit: () => undefined,
      };
      // The subagent's own surfaces, resolved from its selections the same way
      // the parent's are resolved from the discovered registry.
      const disposeSurfaces = await mountFoundrySurfaces({
        registry: {
          layers: uniqueById((options.layers ?? []).map((selected) => "layer" in selected ? selected.layer : selected)),
          subscribers: uniqueById((options.subscribers ?? []).filter(isFoundrySubscriber)),
        },
        layers: options.layers ?? [],
        subscribers: options.subscribers ?? [],
        context,
      });
      try {
        if (options.configure) await resolveResolvable(options.configure(context));
      } catch (cause) {
        await disposeSurfaces();
        throw cause;
      }
      // glove_invoke_subagent builds a child per invocation and runs one
      // request on it, so the surfaces live exactly as long as that request.
      const processRequest = glove.processRequest.bind(glove);
      let disposed = false;
      glove.processRequest = async (...args: Parameters<IGloveRunnable["processRequest"]>) => {
        try {
          return await processRequest(...args);
        } finally {
          if (!disposed) {
            disposed = true;
            await disposeSurfaces();
          }
        }
      };
      return glove;
    },
  });
}

function uniqueById<T extends { readonly id: string }>(values: ReadonlyArray<T>): ReadonlyArray<T> {
  return [...new Map(values.map((value) => [value.id, value])).values()];
}

export async function resolveResolvable<T>(value: Resolvable<T>): Promise<T> {
  if (Effect.isEffect(value)) return Effect.runPromise(value as Effect.Effect<T, unknown, never>);
  return Promise.resolve(value as T | Promise<T>);
}

export type FoundryRouteMap = Record<string, object>;
export function defineRoutes<const TRoutes extends FoundryRouteMap>(routes: TRoutes): TRoutes {
  return Object.freeze({ ...routes });
}
