import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { CodeBlock } from "@/components/code-block";

export const metadata = {
  title: "API reference",
  description:
    "Every value export of glove-foundry and its subpaths, the built-in agent tools, HTTP endpoints, CLI commands, config keys and environment variables.",
};

/** Render `backticked` spans as <code>. Keeps the tables below plain data. */
function md(text: string): ReactNode {
  return text.split("`").map((part, index) =>
    index % 2 === 1 ? <code key={index}>{part}</code> : part,
  );
}

type Row = readonly [name: string, kind: string, purpose: string];

interface Group {
  readonly id: string;
  readonly title: string;
  readonly guide: { readonly href: string; readonly label: string };
  readonly values: ReadonlyArray<Row>;
  readonly types: ReadonlyArray<string>;
}

const groups: ReadonlyArray<Group> = [
  {
    id: "agents",
    title: "Agents & assembly",
    guide: { href: "/foundry/docs/composition", label: "defineAgent & assembly" },
    values: [
      ["defineAgent", "function", "Define the agent in `agents/<route>/agent.ts` (the route is its id). Needs `description` and either `model` + `systemPrompt` or `run`/`spawn`. Every other field is a value or a resolver `(definition, ctx) => value`."],
      ["defineAgentFromModule", "function", "Normalize a module's default `defineAgent(...)` export, or its named convention exports (`description`, `model`, `tools`, …), into a definition for a route."],
      ["defineSubagent", "function", "Glove subagent with its own prompt, store and optional least-privilege tool projection from the parent. See Multi-agent."],
      ["defineCall", "function", "Typed in-run function with Zod `input`/`output`; also a model tool unless `exposeToAgent: false`. Called from code with `ctx.invoke`."],
      ["defineRoutes", "function", "Freeze a hand-written route → agent-module map for use as the client's type parameter (the generated `FoundryRoutes` type does this for you)."],
      ["isFoundryAgentDefinition", "function", "Type guard for values created by `defineAgent`."],
      ["isFoundryAgent", "function", "Alias of `isFoundryAgentDefinition`."],
    ],
    types: ["AnyFoundryAgent", "AgentAssemblyContext", "AgentAssemblyOptions", "AgentFactoryContext (deprecated)", "AgentHandlerContext", "AgentRuntimeControls", "DefineAgentOptions", "FoundryAgent", "FoundryAgentDefinition", "DefineFoundrySubagentOptions", "FoundrySubagentToolContext", "FoundryHookDefinition", "FoundryCall", "FoundryCallContext", "FoundryCallOptions", "FoundryExecutionContext", "FoundryResolver", "FoundryListResolver", "PerRequest", "FoundryPerRequestResolver", "FoundryToolFilter", "FoundryToolCallIds", "FoundryContextProvider", "FoundryAgentConventionModule", "FoundryAgentMode", "FoundryRouteMap", "InferAgentInput", "InferAgentOutput", "FoundryMeshConfig", "FoundryDelegate", "FoundryDelegateOptions", "FoundryDelegation", "FoundryDelegationStatus", "FoundryDelegationUpdate", "FoundryDelegationReply", "FoundryTransmissionDelivery"],
  },
  {
    id: "data",
    title: "Instances, conversations & data",
    guide: { href: "/foundry/docs/definitions-and-instances", label: "Definitions & instances" },
    values: [
      ["createAgentInstance", "function", "Instance record from a definition id string: `(definitionId, { id?, workspaceId?, name?, description?, context?, installations?, playbooks? })`. Defaults: id `agent_<uuid>`, workspace `\"default\"`. `name` and `description` are who the agent is to people and to its peers on the mesh."],
      ["defineAgentInstance", "function", "The same from an imported definition value — the code-authoring form for seeded instances."],
      ["reconstructAgentInstance", "function", "Rehydrate a persisted instance into Foundry's frozen runtime shape (for custom data adapters)."],
      ["createConversation", "function", "Conversation record for an instance: `(agent, { id?, title?, context?, workspaceId? })`. See Conversations."],
      ["MemoryFoundryDataAdapter", "class", "In-process `FoundryDataAdapter`; the default when the application sets no `data`. Private to each process and lost on restart. Seeds: `agents`, `conversations`, `subscriptions`, `activations`, `environment`."],
      ["fileConversations", "function", "`fileConversations({ directory })`: a `conversationStore` that keeps each conversation in a file, for one host. `deleteFileConversations({ directory, conversationIds })` deletes some."],
      ["FileFoundryDataAdapter", "class", "Durable single-host adapter: one JSON `file`, advisory lock between processes (`staleLockMs` 30 000, `lockTimeoutMs` 10 000 more), atomic rename. Same seeds; inserted only when absent."],
      ["fileTopologyStore", "function", "`fileTopologyStore(file)`: a `TopologyStore` layer that keeps routes and bindings in one JSON file, written by atomic rename, so runtime `putRoute`/`putBinding` survive restarts on one host. Use in `defineApplication({ services })` with your `AccountDirectory` and `memoryEventStore`."],
      ["toGloveMessage", "function", "Convert a `FoundryMessageInput` (string or content parts) into the native Glove user `Message`."],
      ["toGloveRequestInput", "function", "Clone a `FoundryMessageInput` into the mutable input `Glove.processRequest` accepts."],
    ],
    types: ["AgentInstance", "Conversation", "CreateAgentInstanceOptions", "UpdateAgentInstanceOptions", "CreateConversationOptions", "UpdateConversationOptions", "EnvironmentValue", "FoundryDataAdapter", "FoundryActivationRecord", "FoundryMessageInput", "InboundDeliveryClaim", "FoundryPendingInbound", "ProvisionAgentOptions", "FoundryRequest", "FoundryResult", "FoundrySuspension", "FoundryTask", "FoundryWorkingEnvironmentSnapshotOwner", "SharedInboxItem", "WorkspaceEntry", "FileFoundryDataAdapterOptions"],
  },
  {
    id: "capabilities",
    title: "Composition & capabilities",
    guide: { href: "/foundry/docs/capabilities", label: "Tools, MCP & memory" },
    values: [
      ["composeAgent", "function", "Merge colocated tools, apps, MCP servers, memory profiles, layers and subscribers into the definition's `components` catalogue. A catalogue only: tools, apps and MCP mount when an instance installs them."],
      ["EMPTY_AGENT_COMPOSITION", "const", "`composeAgent()` with nothing in it."],
      ["defineSharedTool", "function", "Installable tool (`*.tool.ts`), optionally with a config schema."],
      ["defineAgentApplication", "function", "Installable application (`*.app.ts`): `inbound`/`outbound` transmissions, `connections`, an `install` Effect that contributes tools, and `mcp: { entry, auth, tools }` for an MCP server opened with the installation's account (`auth(session)` returns headers or stdio environment; `tools(tool, ctx)` returns `\"allow\" | \"ask\" | \"hide\"`, default: reads run, the rest ask). Outbound transmissions become `glove_app_*_send` tools."],
      ["defineApp", "function", "Alias of `defineAgentApplication`."],
      ["restrictApp", "function", "Narrow an app's tools, account operations and transmissions: `restrictApp(app, { tools, operations, transmissions })`. Omitted lists deny access; inherited grants cannot exceed the parent's."],
      ["defineMcp", "function", "Installable MCP server over HTTP or stdio (`*.mcp.ts`)."],
      ["defineMemory", "function", "Memory profile (`*.memory.ts`), mounted through the definition's `memory` field."],
      ["configureMemory", "function", "Select a memory profile with typed config: `configureMemory(profile, config)`."],
      ["install", "function", "Installation data for an instance: `install(definition, config?, { account? })` → `AgentInstallation` (`kind` is `tool`, `application` or `mcp`)."],
      ["installationKey", "function", "`\"<kind>:<id>\"` key used to de-duplicate installations (last write wins)."],
      ["defineLayer", "function", "Native surface (`*.layer.ts`) whose `setup` Effect mounts any Glove package on the assembled runnable."],
      ["configureLayer", "function", "Select a layer with typed config: `configureLayer(layer, config)`."],
      ["defineSubscriber", "function", "Subscriber surface (`*.subscriber.ts`) receiving the run's Glove events."],
      ["isFoundryCapability", "function", "True for shared tools, applications, MCP servers and memory profiles."],
      ["isFoundryLayer, isFoundrySubscriber", "function", "Brand guards."],
      ["isInboxCapableStore", "function", "True when a `StoreAdapter` implements `getInboxItems`, `addInboxItem`, `updateInboxItem`, `getResolvedInboxItems` (needed by `inboxes` and legacy mesh inbox delivery)."],
      ["EMPTY_CAPABILITY_REGISTRY, EMPTY_NATIVE_REGISTRY", "const", "Empty catalogues."],
    ],
    types: ["FoundryAgentComponent", "FoundryAgentComposition", "FoundryCompositionSource", "FoundryToolBody", "AgentApplicationOptions", "AgentApplicationContribution", "AgentApplicationInstallContext", "AgentInstallContext", "AgentDefinitionSurfaceContext", "AgentInstallation", "AgentInstallationKind", "InstallationSelection", "FoundryInstallable", "FoundryCapabilityKind", "FoundryAgentApplication", "FoundryApp", "FoundryAppMcp", "FoundryAppMcpTool", "FoundryAppToolDecision", "FoundryInstalledApp", "AppRestrictions", "FoundryAccountSessionAdapter", "FoundryCapabilityRegistry", "FoundryCapabilityManifest", "FoundryCapabilityManifestEntry", "FoundryMcp", "FoundryMcpOptions", "FoundryResolvedMcp", "FoundryMemoryProfile", "FoundryMemoryReference", "DefinitionConfigInput", "FoundryMemorySelection", "FoundryMemoryProfileOptions", "FoundrySharedTool", "McpAdapterFactory", "SharedToolOptions", "FoundryLayer", "FoundryLayerOptions", "FoundryLayerReference", "FoundryLayerSelection", "FoundryNativeManifest", "FoundryNativeManifestEntry", "FoundryNativeRegistry", "FoundrySubscriber", "FoundrySubscriberOptions", "FoundrySubscriberSelection", "FoundrySurfaceContext"],
  },
  {
    id: "integrations",
    title: "Integrations: transmissions, apps, connections & topology",
    guide: { href: "/foundry/docs/applications", label: "Apps & transmissions" },
    values: [
      ["defineTransmission", "function", "Provider-neutral transport (`*.transmission.ts`) with inbound/outbound Effect schemas and adapters."],
      ["defineTransmissionEvent", "function", "Named inbound or outbound event of a transmission (`*.event.ts`)."],
      ["defineTransmissionPredicate", "function", "Parameterized match predicate for playbooks (`*.predicate.ts`)."],
      ["transmissionPredicate", "function", "Find a predicate on a transmission's inbound contract: `transmissionPredicate(transmission, id)`."],
      ["isFoundryTransmission", "function", "Brand guard."],
      ["serializeInboundTransmissionXml", "function", "Default XML rendering of an inbound event as the agent's user turn (used when the transmission has no `serialize`)."],
      ["defineConnection", "function", "Long-lived inbound connection (socket, poller) for an application (`*.connection.ts`); calls `receive` per event."],
      ["defineAccount", "function", "Typed account reference for a transmission: id and metadata, never credentials."],
      ["defineInboundRoute, defineOutboundRoute", "function", "Route records with typed per-transmission config."],
      ["defineBinding", "function", "Bind an instance, application, transmission, account, route and capabilities into an `AgentBinding`."],
      ["installedApplicationTransmissionToolName", "function", "Name of an installed app's generated outbound tool: `glove_app_<app>__<transmission>_send`."],
      ["createInstalledApplicationTransmissionTools", "function", "Build those generated tools for an assembly context (the runtime does this)."],
      ["compileApplicationManifest", "function", "Compile transmissions into a credential-free manifest (Effect; fails with `ManifestCompilationError`)."],
      ["FoundryApplicationManifest, FoundryManifestCapability, FoundryManifestTransmission", "Effect Schema", "Manifest schemas (also exported as types)."],
      ["GrantResolver", "Context tag", "Effect service that resolves bindings into one run's `RunGrant`."],
      ["grantResolverLive", "Layer", "Default `GrantResolver`."],
      ["AccountDirectory, TopologyStore, EventStore", "Context tag", "Effect services for account metadata, routes/bindings and event payloads; replace them with the application's `services` layer."],
      ["memoryAccountDirectory", "function", "In-memory `AccountDirectory` layer from a list of accounts."],
      ["memoryTopologyStore, memoryEventStore", "Layer", "In-memory defaults."],
    ],
    types: ["AccountContract", "AnyFoundryTransmission", "CapabilityDefinition", "EgressAdapter", "EgressContext", "FoundryTransmission", "FoundryTransmissionEvent", "InboundContract", "FoundryTransmissionPredicate", "InferAccountMetadata", "InferInboundEvent", "InferInboundConfig", "InferOutboundConfig", "InferOutboundInput", "InferOutboundOutput", "IngressAdapter", "IngressContext", "OutboundContract", "TransmissionOptions", "TransmissionEventDirection", "TransmissionEventOptions", "TransmissionPredicateOptions", "TransmissionSerializationContext", "DefineAccountOptions", "DefineBindingOptions", "DefineInboundRouteOptions", "DefineOutboundRouteOptions", "ApplicationConnectionContext", "ApplicationConnectionState", "ApplicationConnectionStatus", "ConnectionReceiveInput", "DefineConnectionOptions", "FoundryApplicationConnection", "ResolveGrantRequest", "AccountFilter", "AccountSessionAdapter", "AccountSessionRequest", "BindingFilter", "RouteFilter"],
  },
  {
    id: "playbooks",
    title: "Playbooks & subscriptions",
    guide: { href: "/foundry/docs/automation", label: "Playbooks, schedules & sleep" },
    values: [
      ["composePlaybook", "function", "Runtime playbook (match, directives, outbound routes) composed from imported transmission primitives; returned from the definition's `playbooks` field."],
      ["definePlaybookAction", "function", "Named action a playbook directive references (`*.action.ts`)."],
      ["reconstructPlaybook", "function", "Rehydrate a stored playbook into the frozen runtime shape."],
      ["definePlaybookSubscription", "function", "Durable subscription evaluated even when no instance exists (`*.subscription.ts`); provisions targets by policy: `singleton`, `per-thread`, `per-event`, `existing`, `custom`."],
      ["reconstructPlaybookSubscription", "function", "Rehydrate a stored subscription."],
    ],
    types: ["AgentPlaybookInput", "ComposedAgentPlaybook", "ComposedAgentPlaybookInput", "PlaybookMatchInput", "PlaybookOutboundInput", "AgentPlaybook", "FoundryPlaybookAction", "PlaybookActionOptions", "PlaybookCacheWrite", "PlaybookDirective", "PlaybookDirectiveInput", "PlaybookMatch", "PlaybookOutboundDirective", "AgentProvisioningPolicy", "CustomProvisionedAgent", "CustomProvisioningContext", "DefinePlaybookSubscriptionOptions", "FoundryInstanceProvisioner", "PlaybookSubscription", "PlaybookSubscriptionTarget", "PlaybookSubscriptionTargetInput"],
  },
  {
    id: "schedules",
    title: "Schedules & built-in tools",
    guide: { href: "/foundry/docs/automation", label: "Playbooks, schedules & sleep" },
    values: [
      ["defineSchedule", "function", "Agent-local schedule `{ name, message, timing, payload?, enabled?, description? }` returned from the `schedules` field. `timing`: `at`, `after`, `every` or `cron` (timezone default `UTC`)."],
      ["isFoundrySchedule", "function", "Brand guard."],
      ["activationScheduleRevision", "function", "`activationScheduleRevision(activation)`: a sha256 of what a schedule delivers, to whom and when. It changes only when that configuration changes, so it keys the occurrence journal."],
      ["scheduleOccurrenceId", "function", "`scheduleOccurrenceId(activationId, revision, scheduledFor)`: the stable id of one occurrence, the same after a crash or restart."],
      ["scheduleRevisionMatches", "function", "`scheduleRevisionMatches(activation, revision)`: whether a stored revision belongs to this configuration (the canonical one, or one 0.10.0 stored), so existing occurrence ids are kept."],
      ["createFoundryCoreTools", "function", "Build the built-in `glove_foundry_*` tools for an assembly context. The runtime mounts them on every run the definition's `builtins` policy allows."],
      ["FOUNDRY_BUILTIN_TOOLS", "const", "Every built-in tool as `{ name, group, workspaceWide }`. `group` is `scheduling`, `spawning`, `transmission`, `conversations`, `workspace`, `environment`, `delegation`, `messaging`, `mesh`, `terminals`, `caches` or `vault`; `workspaceWide` marks tools that reach the whole workspace or every conversation of the instance."],
      ["builtinAllowed", "function", "`builtinAllowed(policy)` → `(name) => boolean`: whether a tool is on under a `builtins` policy. Names that are not built-ins are always on."],
      ["isFoundryBuiltin", "function", "Whether a tool name is one of Foundry's built-ins."],
      ["FOUNDRY_CORE_COMMAND_EVENT", "const", "`\"foundry.core.command\"` — the event type that carries tool-issued commands to the runtime."],
    ],
    types: ["DefineFoundryScheduleOptions", "FoundryScheduleDefinition", "FoundryScheduleTiming", "FoundryScheduleTimingInput", "FoundryScheduleMisfirePolicy", "FoundryScheduleOccurrence", "FoundryScheduleOccurrenceFilter", "FoundryScheduleOccurrenceStatus", "FoundryCoreCommand", "FoundryBuiltinsPolicy", "FoundryBuiltinTool", "FoundryBuiltinGroup"],
  },
  {
    id: "terminals-caches-vault",
    title: "Terminals, caches & vault",
    guide: { href: "/foundry/docs/terminals", label: "Terminals & caches" },
    values: [
      ["FileCacheStore", "class", "`new FileCacheStore({ directory })`: the records of agents' caches in files, for `caches` of `defineApplication`. From `glove-caches/file`."],
      ["FileTemplateStore", "class", "`new FileTemplateStore(file)`: designs that agents keep, for `terminals.savedTemplates`. From `glove-terminals/file`."],
      ["FileTerminalFiles", "class", "`new FileTerminalFiles({ directory })`: files people give on a terminal, for `terminals.files`. From `glove-terminals/file`."],
      ["terminalHasWork", "function", "For a data adapter of your own: whether a stored terminal waits for something, such as telling its agent. `listTerminals({ work: true })` gives those."],
      ["FileVaultStore", "class", "`new FileVaultStore(folder)`: sealed secrets, for `vault.store`. From `glove-vault/file`."],
      ["vaultTool", "function", "A tool of your own that takes a secret by reference: `{ name, description, inputSchema, accepts, handler }`. The vault's executor runs `handler`. See Vault."],
      ["markTool", "function", "Say which arguments of a tool the agent has already may take a secret: `{ name, server, accepts, handler }`."],
      ["cacheTransmission", "const", "Foundry's own transmission `cache`: what changes in an agent's caches. A playbook on it needs no app and no route."],
      ["cacheChangedEvent", "const", "Its only event, `changed`: the cache, its revision, and which records and fields changed."],
      ["cacheChangePredicate", "const", "Its predicate. `parameters`: `cache`, `table`, `op`, `field`, each optional; together they have to fit one record that changed."],
    ],
    types: ["FoundryApplicationTerminals", "FoundryTerminalsOptions", "FoundryTerminals", "FoundryTerminal", "FoundryTerminalFilter", "FoundryTerminalTold", "FoundryTypedSecret", "FoundryVaultedSecret", "FoundryCaches", "CacheChangeFilter", "FoundryApplicationVault", "FoundryVaultOptions", "FoundryVaultContext", "FoundryVaultTold", "FoundryArrival", "FoundryCause", "FoundryChain"],
  },
  {
    id: "mesh",
    title: "Mesh",
    guide: { href: "/foundry/docs/multi-agent#mesh", label: "Multi-agent: the mesh" },
    values: [
      ["meshIdentity", "function", "How an instance appears to its peers on the mesh: `{ id, name, description, metadata: { definitionId } }`, from the instance's `name` and `description` (the id when there is no name)."],
      ["hostedMeshOptions", "function", "`hostedMeshOptions(mesh)`: the hosted-mesh options a definition's `mesh` field asks for (`true` → `{}`), or `undefined` when it names its own transport or no mesh."],
      ["isMeshTransport", "function", "`isMeshTransport(mesh)`: whether a definition's `mesh` is your own glove-mesh transport (a config with an `adapter`, or a resolver for one) rather than the mesh Foundry hosts."],
      ["DEFAULT_MESH_REFUSAL", "const", "`\"Your message could not be sent.\"`: what a sender reads when the application's mesh refuses and gives no wording."],
    ],
    types: ["FoundryMeshOptions", "FoundryMeshThread", "FoundryMeshThreadStatus", "FoundryMeshMessage", "FoundryMeshParty", "FoundryApplicationMesh", "FoundryMeshPeer", "FoundryMeshSend", "FoundryMeshDecision", "FoundryMeshThreadStart", "FoundryMeshRecordedMessage", "FoundryMeshHookContext", "FoundryMeshHeldMessage", "FoundryMeshOutgoing"],
  },
  {
    id: "events",
    title: "Addressed events & durable subagents",
    guide: { href: "/foundry/docs/durable-subagents", label: "Durable subagents" },
    values: [
      ["eventReceiptStore", "function", "`eventReceiptStore(data)`: delivery receipts through the data adapter's optional `claimEventReceipt`/`putEventReceipt`/`getEventReceipt`/`listEventReceipts`, or in this process when the adapter keeps none."],
      ["lateChatEffectId", "function", "`lateChatEffectId(receiptId)`: the stable `effectId` for an event's late-chat effect, the same on every retry. Key your idempotency on it."],
      ["eventTranscriptMessageId", "function", "`eventTranscriptMessageId(receiptId)`: the transcript message id for an event's spoken line (`foundry-event:<receiptId>`), the same on every repair."],
    ],
    types: ["DurableSubagents", "DurableSubagentOptions", "DurableSubagentOwnership", "AgentMessageReceipt", "FoundryEventTarget", "FoundryEventPolicy", "FoundryMessageOptions", "FoundryEventRecord", "FoundryHandledEvent", "FoundryEventPreparation", "FoundryEventPreparationContext", "FoundryEventReceipt", "FoundryEventReceiptFilter", "FoundryEventReceiptStatus", "EventReceiptStore"],
  },
  {
    id: "multiplayer",
    title: "Multiplayer instances",
    guide: { href: "/foundry/docs/multiplayer", label: "Multiplayer instances" },
    values: [
      ["REPORT_TOOL", "const", "`\"glove_foundry_report\"`: the tool a child reports to its parent with, `{ summary, quote? }`."],
      ["REPORT_TOPIC", "const", "`\"report\"`: the shared inbox topic of reports, from the report tool and from refused calls."],
      ["CHILD_CONVERSATION_TOOLS", "const", "Tools a child keeps whatever its grants: the report tool, `glove_foundry_reply`, `glove_mesh_send_message`, `glove_mesh_acknowledge`."],
      ["childAccess", "function", "Normalize and check a child's grants: a scope sets both dials, `{ read, write? }` each (write defaults to `none`); throws when write is wider than read."],
      ["grantFor", "function", "The grant for a tool: its own entry, else its app's or MCP connection's, else none set."],
      ["childToolFilter, accessToolFilter", "function", "Tool filters that hide every tool a child (or several grant sets, such as a child's and a mesh link's) cannot read with."],
      ["effectiveAccess", "function", "The narrowest grant across several grant sets for one tool; `undefined` for the conversation tools a child always keeps."],
      ["authorityOf", "function", "Who asked for a run, from its request, delegation and mesh thread: the `ToolCallAuthority` its calls carry."],
      ["isReport", "function", "Whether a shared inbox item is a child's report."],
      ["FileRecordOwnerStore", "class", "A `RecordOwnerStore` in one JSON file, for `defineApplication({ recordOwners })`: the first claim on a record wins, scoped by workspace."],
    ],
    types: ["AccessInput", "ChildInstanceGrants", "SpawnChildOptions", "FoundryReport", "FoundryResolvedLink", "FoundryMeshLinkPolicy", "FoundryRecordsCommand"],
  },
  {
    id: "workbench",
    title: "Working environment & REPL",
    guide: { href: "/foundry/docs/working-environments", label: "Working environments" },
    values: [
      ["defineWorkingEnvironment", "function", "Sandboxed persistent VFS plus named scripts for the `workingEnvironment` field."],
      ["defineRepl", "function", "One native JavaScript, Python or Lisp REPL for the `repl` field, with optional programmatic tool calling (`programmaticTools`: `select` receives `tools` and `apps`, one group per installed app; `keepDirect: false` keeps selected tools out of context; `maxCalls` default 50, max 1000). Selected tools follow the agent's per-request tool selection, code-only ones too."],
      ["foundryDataEnvironmentPersistence", "function", "VFS persistence through the data adapter's private snapshot methods: `foundryDataEnvironmentPersistence({ scope: \"agent\" | \"conversation\" | \"workspace\" })` (default `agent`; `workspace` is one tree shared by every agent in the workspace)."],
    ],
    types: ["DefineFoundryReplOptions", "DefineFoundryWorkingEnvironmentOptions", "FoundryJavaScriptReplDefinition", "FoundryLispReplDefinition", "FoundryMountedRepl", "FoundryProgrammaticToolContext", "FoundryProgrammaticToolSelection", "FoundryProgrammaticTools", "FoundryPythonReplDefinition", "FoundryReplApp", "FoundryReplDefinition", "FoundryVfs", "FoundryVfsHandle", "FoundryWorkingEnvironmentCreateContext", "FoundryWorkingEnvironmentDefinition", "FoundryWorkingEnvironmentPersistenceAdapter", "FoundryWorkingEnvironmentPersistenceContext"],
  },
  {
    id: "guidance",
    title: "Guidance",
    guide: { href: "/foundry/docs/guidance", label: "Goals, facts & forms" },
    values: [
      ["defineGoals, defineFacts, defineForms", "function", "Freeze options for the definition's `goals`, `facts` and `forms` fields. Pure values; no runtime state."],
      ["foundryGuidanceSubject", "function", "Stable subject key for guidance state: `foundryGuidanceSubject(ctx, \"conversation\" | \"instance\")` (default `conversation`)."],
    ],
    types: ["FoundryFactsOptions", "FoundryGoalsOptions", "FoundryFormsOptions", "FoundryGuidanceHandles", "FoundryGuidanceScope"],
  },
  {
    id: "runtime",
    title: "Runtime, server & client",
    guide: { href: "/foundry/docs/runtime", label: "Client & HTTP API" },
    values: [
      ["defineApplication", "function", "Default export of `foundry.application.ts`: `name` plus optional `data`, `conversationStore`, `runQueue` (where runs are kept: a function that opens a queue adapter of Station's, in memory when left out), `toolCallIds` (where tool call uids come from for agents that name none), `accounts`, `routes`, `bindings`, `requestAuthorization`, `provisioner`, `approvals`, `mesh` (peers, gate, record binding and commit for the hosted mesh), `ledger` (one row per tool call), `recordOwners` (who created each external record), `owner`, `sender` and `shownAs` (whom an agent works for, who wrote to it, and who people are told is asking), `terminals`, `caches`, `vault`, `services`, `daemon`."],
      ["isFoundryApplication", "function", "Brand guard."],
      ["EMPTY_FOUNDRY_APPLICATION", "const", "`defineApplication({ name: \"Glove Foundry\" })`, used when there is no application file."],
      ["FoundryRuntime", "class", "The control process: `FoundryRuntime.discover({ rootDir, agentsDir, application?, applicationFilePath?, config? })`, then `start()` / `stop()`. Owns data, activations, approvals, delegations, durable workers, mesh threads and the execution daemon; every HTTP endpoint calls one of its methods. `listDelegations({ agentId?, conversationId?, status? })` lists delegations, newest first; `listSubagents(parentId)` lists durable workers; `listThreads({ agentId?, conversationId?, to?, status? })` lists mesh threads by who started them, the conversation that started them, the recipient or status; `meshHumanMessage(threadId, { authorId, name?, text, id? })` puts a person's message in a thread; `meshTakeOver(threadId, { by, agentId? })` takes agents out of one; `releaseMeshMessage(threadId, messageId, \"deliver\" | \"discard\")` decides a message the application's gate held. `spawnChild(parentId, { access, … })` sends out a child instance, `setChildAccess(childId, update)` changes its grants, `listReports(agentId, status?)` lists reports sent to it and `listLedger({ instanceId?, uid?, limit? })` reads the tool call ledger."],
      ["FoundryRuntimeError", "tagged error class", "Error of the runtime's Effect APIs (`operation`, `message`)."],
      ["FoundryServer", "class", "HTTP server for the inspector, `/api`, `/v1` and `/health`: `new FoundryServer(runtime, { host?, port?, hosts?, branding?, messageBodyBytes? })`, `listen()` → `{ host, port, url }`, `close()`. `handleRequest(request, response)` serves one request inside an HTTP server of your own instead of `listen()`."],
      ["createFoundryClient", "function", "Typed HTTP client; also exported by `glove-foundry/client`. Options: `baseUrl` (default `http://127.0.0.1:4141`), `fetch`, `authorization`."],
      ["FoundryClient", "class", "The client class (see the method list below)."],
      ["FoundryRunHandle", "class", "Returned by `send` and `agent(route).request`: `id`, `initial`, `get()`, `wait({ pollMs: 150, timeoutMs: 60_000 })`, `cancel()`, `steer(message)`, `events()`."],
      ["discoverAgents", "function", "Import every agent file under `agentsDir` and return `DiscoveredAgent[]` (`{ agentsDir, rootDir?, strictFileRoutes?, cacheBust?, factories?, registries? }`)."],
      ["findAgentFiles", "function", "List agent files under a directory: `agent.*`, `<route>/agent.*`, `<route>.agent.*` (`.ts`, `.tsx`, `.mts`, `.js`, `.mjs`)."],
      ["routeFromAgentFile", "function", "Route for an agent file path, or `null`. A root `agent.ts` is the route `default`."],
      ["createManifest", "function", "Build the `FoundryManifest` (per-agent tools, calls, schedules, lazy fields …)."],
      ["writeGeneratedTypes", "function", "Write `.foundry/routes.d.ts` (the `FoundryRoutes` type) and `.foundry/manifest.json`. The CLI runs it on every start."],
    ],
    types: ["FoundryApplication", "FoundryApplicationOptions", "FoundryRequestAuthorizationAdapter", "FoundryRequestAuthorizationInput", "FoundryRunQueue", "FoundryRuntimeOptions", "FoundryRun", "FoundrySendOptions", "FoundrySteerResult", "FoundryConversationTranscript", "FoundryServerOptions", "FoundryClientOptions", "FoundryClientAuthorizationAdapter", "FoundryHealth", "FoundrySteerHandleResult", "WaitOptions", "DiscoveredAgent", "FoundryManifest", "FoundryManifestAgent"],
  },
  {
    id: "approvals",
    title: "Approvals",
    guide: { href: "/foundry/docs/approvals", label: "Approvals & steering" },
    values: [
      ["FoundryApprovalDisplayManager", "class", "Default display manager inside agent runs; turns a permission prompt into an approval record and waits for the decision, then suspends the turn when approvals are durable."],
      ["DEFAULT_APPROVAL_WAIT_MS", "const", "`60_000`: how long a run waits for a decision before it suspends, when approvals are durable (`defineApplication({ approvals: { waitMs } })` overrides it)."],
      ["DEFAULT_APPROVAL_EXPIRES_AFTER_MS", "const", "Seven days: how long an approval stays open (`approvals.expiresAfterMs` overrides it)."],
      ["withFoundryPermissions", "function", "Wrap a store that lacks `getPermission`/`setPermission` with a per-run, exact-input permission overlay."],
      ["createFoundryApproval, listFoundryApprovals, resolveFoundryApproval", "function", "File-directory approval records shared by job processes and the control process. Hosts use `client.approvals()` and `client.resolveApproval(id, \"approve\" | \"deny\")` instead."],
    ],
    types: ["FoundryApproval", "FoundryApprovalDecision", "FoundryApprovalStatus", "FoundryApprovalPolicy"],
  },
  {
    id: "observability",
    title: "Observability",
    guide: { href: "/foundry/docs/observability", label: "Inspector & WebChat" },
    values: [
      ["MemoryObservabilityAdapter", "class", "Default in-memory event log (`maxEvents`, default 10 000 via config). Supply your own `FoundryObservabilityAdapter` as `FoundryRuntimeOptions.observability`."],
    ],
    types: ["EventFilter", "FoundryEvent", "FoundryEventCategory", "FoundryObservabilityAdapter"],
  },
  {
    id: "config",
    title: "Config",
    guide: { href: "/foundry/docs/project-structure", label: "Project structure" },
    values: [
      ["defineConfig", "function", "Type-checked `foundry.config.ts`; unknown keys are type errors. Also exported by `glove-foundry/config`. Keys below."],
    ],
    types: ["FoundryConfig", "FoundryExecutionConfig", "FoundryBrandingConfig"],
  },
  {
    id: "domain",
    title: "Domain schemas & errors",
    guide: { href: "/foundry/docs/applications", label: "Apps & transmissions" },
    values: [
      ["AccountId, AgentDefinitionId, AgentId, BindingId, CapabilityId, EventId, RouteId, RunId, TransmissionId", "Effect Schema", "Branded id schemas (each name is also its type)."],
      ["AccountReference, AccountSummary, AgentBinding, InboundRoute, OutboundRoute, Route, ReplyPolicy, RunGrant, EventReference", "Effect Schema", "Topology and grant records (each name is also its type)."],
      ["AccountNotFound, AccountSessionUnavailable, BindingNotFound, EventNotFound, GrantResolutionError, RouteNotFound, TopologyConflict", "tagged error class", "Domain errors; `FoundryDomainError` is their union."],
      ["ManifestCompilationError", "tagged error class", "Raised by `compileApplicationManifest`."],
    ],
    types: ["FoundryDomainError"],
  },
  {
    id: "internal",
    title: "Advanced & internal",
    guide: { href: "/foundry/docs/composition", label: "defineAgent & assembly" },
    values: [
      ["FOUNDRY_AGENT_DEFINITION_BRAND, FOUNDRY_AGENT_BRAND (deprecated alias), FOUNDRY_SHARED_TOOL_BRAND, FOUNDRY_AGENT_APPLICATION_BRAND, FOUNDRY_MCP_BRAND, FOUNDRY_MEMORY_BRAND, FOUNDRY_LAYER_BRAND, FOUNDRY_SUBSCRIBER_BRAND, FOUNDRY_SCHEDULE_BRAND, FOUNDRY_TRANSMISSION_BRAND, FOUNDRY_TRANSMISSION_EVENT_BRAND, FOUNDRY_TRANSMISSION_PREDICATE_BRAND, FOUNDRY_CONNECTION_BRAND, FOUNDRY_PLAYBOOK_ACTION_BRAND, FOUNDRY_COMPOSED_PLAYBOOK_BRAND, FOUNDRY_APPLICATION_BRAND, FOUNDRY_WORKING_ENVIRONMENT_BRAND, FOUNDRY_REPL_BRAND", "symbol", "`Symbol.for(...)` brands the `define*` helpers stamp on their results; the `is*` guards read them."],
      ["FOUNDRY_APPLICATION_ENV, FOUNDRY_AGENT_ROUTE_ENV, FOUNDRY_AGENT_FILE_ENV, FOUNDRY_APPROVAL_DIRECTORY_ENV", "const", "Names of the internal environment variables listed below."],
      ["FOUNDRY_EVENT_PREFIX, FOUNDRY_EXECUTION_MARKER", "const", "`\"__GLOVE_FOUNDRY_EVENT__\"` (prefix of event lines a job writes to stdout) and `\"__glove_foundry_execution_v1\"` (marks a run's input envelope)."],
      ["internalAgentName, routeFromInternalAgentName", "function", "Route ↔ execution name: `support/triage` ↔ `foundry_support__triage`."],
      ["installRegistry, mountAgentDefinitionMemory, mountFoundrySurfaces", "function", "The mount steps assembly runs for installations, memory, and layers/subscribers. Use them only when hosting definitions outside the runtime."],
    ],
    types: [],
  },
];

const coreTools: ReadonlyArray<Row> = [
  ["glove_foundry_spawn", "{ message, definitionId?, agentId?, conversationId?, payload? }", "Queue a run now. Omitted `agentId`/`conversationId` create new ones. Returns a command id only."],
  ["glove_foundry_schedule", "{ message, timing, definitionId?, agentId?, conversationId?, payload? }", "Create a future or recurring activation. `timing`: `{ kind: \"at\", at }`, `{ kind: \"after\", duration }`, `{ kind: \"every\", interval, misfire? }`, `{ kind: \"cron\", expression, timezone, misfire? }`; `misfire` is `fire-once` (default), `skip` or `catch-up`."],
  ["glove_foundry_schedules", "{ action: \"list\" | \"update\" | \"pause\" | \"resume\" | \"cancel\", … }", "Manage this instance's schedules; `list` takes `status` (`active` default, `paused`, `completed`, `cancelled`, `all`)."],
  ["glove_foundry_sleep", "{ kind: \"until\", at } | { kind: \"for\", duration }, message?", "Suspend, then wake the same instance and conversation. Default message: \"Continue the suspended work.\""],
  ["glove_foundry_background", "{ message, definitionId?, payload?, reconvene? }", "Queue a run on the same instance and conversation; `reconvene` (default `true`) posts a `background.reconvene` shared inbox item when it ends."],
  ["glove_foundry_transmit", "{ routeId, payload }", "Deliver through an outbound route this instance's playbooks declare and this run is authorized for. Asks for approval when the route's transmission requires it."],
  ["glove_foundry_conversations", "{}", "List this instance's conversations."],
  ["glove_foundry_workspace", "{ action: \"get\" | \"set\" | \"list\", key?, value? }", "Read or write workspace entries."],
  ["glove_foundry_shared_inbox", "{ action: \"list\" | \"post\" | \"update\", … }", "List, post (`topic`, `payload`, `agentId?`, `conversationId?`) or set `status`."],
  ["glove_foundry_tasks", "{ action: \"list\" | \"create\" | \"update\", … }", "List, create (`title`, `detail?`) or set `status`."],
  ["glove_foundry_environment", "{}", "List non-secret environment values for this workspace, instance and conversation."],
  ["glove_foundry_message", "{ to, message, delivery?: { id?, conversationId?, whenIdle?, deferTimeoutMs?, expiresAt? } }", "Message a declared durable child or parent through the persistent event journal. Returns durable acceptance, not completion."],
  ["glove_foundry_delegate", "{ to, task }", "With `delegates` or `durableSubagents`. Hand a task to a sibling or owned durable worker; returns `{ delegationId, to, status }` at once. The result or a question comes back as a `<delegation>` message."],
  ["glove_foundry_reply", "{ delegationId, message }", "With `delegates` or `durableSubagents`. Answer a delegate's question, or send more instructions about a delegation this conversation started."],
  ["glove_foundry_ask", "{ question }", "Only on a run working on a delegated task. Ask the delegating agent; waits up to `answerWaitMs` for the answer, then suspends the run."],
  ["glove_mesh_list_agents", "{ name? }", "Only with hosted `mesh`. The agents this one can message: id, name and description from each instance."],
  ["glove_mesh_send_message", "{ to, content, in_reply_to?, blocking? }", "Only with hosted `mesh`. Message an agent by instance id. A new message starts a thread; the recipient's final reply, or a question it sends, comes back as a `<mesh-message>` message. `in_reply_to` answers a message in a thread. `blocking` waits up to `waitMs` in the run, then the run suspends until the reply arrives."],
  ["glove_mesh_broadcast", "{ content }", "Only with hosted `mesh`. Start a thread with every agent this one can message."],
  ["glove_mesh_acknowledge", "{ message_id, note? }", "Only with hosted `mesh`. Tell an agent its message arrived without answering yet; it reaches only a run that is waiting."],
  ["glove_terminal_open", "the fields of a terminal", "With `terminals`. Open one with a call; it can also be written in a reply. Returns its id and link."],
  ["glove_terminal_update", "{ terminal, change }", "With `terminals`. Change an open one by the parts that differ."],
  ["glove_terminal_check", "{ terminal?, close? }", "With `terminals`. Read one as it stands, list the latest, or close one that needs no answer any more."],
  ["glove_terminal_answer", "{ terminal, tab?, button, inputs? }", "With `terminals`. Answer for somebody who said it in words."],
  ["glove_terminal_save", "{ template, about, terminal? | document?, data? }", "Only with `terminals`, and `savedTemplates` on the application. Keep a design to use again."],
  ["glove_terminal_icons", "{ query }", "Only with `terminals`, and `icons` on the application. Find the names of icons."],
  ["glove_terminal_<template>", "the data of the template", "With `terminals: { templates }`. One tool for each."],
  ["glove_cache_define", "{ cache, version, about?, tables, queries?, steps? }", "With `caches`. Make a cache, or change its design by the next version."],
  ["glove_cache_write", "{ cache, key?, write: [{ op, table, id?, row?, set?, if? }] }", "With `caches`. Insert, update, upsert or delete records. All of it happens, or none."],
  ["glove_cache_query", "{ cache?, query?, sql?, args? }", "With `caches`. Run a saved query or one `SELECT`; without a query, list the caches."],
  ["glove_vault_list", "{}", "With `vault`. What the person saved: titles, sites and fields, never a value."],
  ["glove_vault_save", "{ kind, title, origins?, tools?, username? }", "With `vault`. Ask the person to save a secret. It never takes the secret itself."],
  ["glove_vault_sign", "{ key, data, purpose? }", "Only with `vault: { sign: true }`. Sign with a key that never leaves the keyholder."],
  ["glove_http_request", "{ url, method?, headers?, body?, purpose? }", "With `vault`, unless `http: false`. Send a request, with references to secrets in the headers or the body."],
  ["glove_app_<app>__<transmission>_send", "{ routeId, payload }", "Generated per outbound transmission of each installed application."],
];

const clientMethods: ReadonlyArray<readonly [string, string]> = [
  ["health()", "GET /health"],
  ["agent(route).create(options) · createAgent(definitionId, options) · agentInstances(definitionId?)", "POST · GET /api/agent-instances"],
  ["agent(route).request(request)", "POST /api/agents/:route/runs"],
  ["configureAgent(agentId, { name?, description?, context?, installations?, playbooks? }) · setAgentPlaybooks(agentId, playbooks)", "PATCH /api/agent-instances/:id · PUT …/:id/playbooks"],
  ["installations(agentId) · install(agentId, installation) · uninstall(agentId, installation)", "GET · PUT · DELETE /api/installations"],
  ["createConversation · conversations · updateConversation · conversationTranscript", "/api/conversations[/:id[/messages]]"],
  ["send(agentId, conversationId, message, { payload?, context?, sender? })", "POST /api/conversations/:id/messages"],
  ["getRun · runs(route?) · cancelRun · steerRun · getEvents(filter?)", "/api/runs/:id · /api/runs · …/cancel · …/steer · /api/events"],
  ["approvals(filter?) · approval(id) · resolveApproval(id, decision)", "GET /api/approvals · GET /api/approvals/:id · POST /api/approvals/:id"],
  ["emitEvent(target, event, policy?)", "POST /api/events"],
  ["subagents(parentAgentId) · subagent(parentAgentId, name).ensure() · .send(message, delivery?) · .data() · .archive() · .resume() · .purge()", "GET /api/agent-instances/:id/subagents · POST …/subagents/:name[/messages|/archive|/resume|/purge] · GET …/subagents/:name/data"],
  ["spawnChild(parentId, options) · setChildAccess(childId, update) · reports(agentId, status?)", "POST /api/agent-instances/:id/children · PUT …/:id/child-access · GET …/:id/reports"],
  ["ledger({ instanceId?, uid?, limit? })", "GET /api/ledger"],
  ["threads(filter?) · thread(threadId)", "GET /api/threads · GET /api/threads/:id"],
  ["meshHumanMessage(threadId, input) · meshTakeOver(threadId, options) · releaseMeshMessage(threadId, messageId, decision)", "POST /api/threads/:id/messages · POST …/take-over · POST …/held/:messageId"],
  ["terminals.list(filter?) · .get(id) · .find(token) · .read(id, reader) · .act(id, request, reader) · .watch(terminal, listener) · .close(id) · .withdraw(id) · .keepFile · .readFile", "/api/terminals, /api/terminals/find, /api/terminals/:id[/read|/acts|/stream|/files|/close|/withdraw]"],
  ["caches.list(agentId) · .definition(agentId, cache) · .define(agentId, definition) · .query(agentId, query) · .write(agentId, write) · .remove(agentId, cache)", "/api/caches/:agentId[/:cache[/query|/write]]"],
  ["vault(owner)", "/api/vaults/:owner/{method,events}"],
  ["workspaceEntries · putWorkspaceEntry · sharedInbox · postSharedInbox · updateSharedInbox · tasks · createTask · updateTask · dataEnvironment", "/api/workspaces/:ws/{entries,inbox,tasks,environment}"],
  ["dispatchInbound(input) · dispatchOutbound(input)", "POST /api/transmissions/:routeId/{fire,deliver}"],
  ["playbookSubscriptions · putPlaybookSubscription · deletePlaybookSubscription · activations · scheduleOccurrences(filter?)", "/api/playbook-subscriptions · /api/activations · /api/schedule-occurrences"],
  ["applicationConnections() · reconnectApplicationConnection(id)", "/api/application-connections[/:id/reconnect]"],
  ["manifest() · capabilities(definitionId) · surfaces(definitionId)", "GET /api/manifest · /api/capabilities · /api/surfaces"],
  ["factories() · addFactory({ name, files, env? }) · checkFactory(…) · removeFactory(name)", "GET /api/factories · PUT · PUT …?check=true · DELETE /api/factories/:name. What is wrong with a factory comes back with 422 and `problems`."],
  ["accounts · routes · putRoute · removeRoute · bindings · putBinding · removeBinding · resolveGrant", "/api/accounts · /api/routes · /api/bindings · /api/grants/resolve"],
];

const configKeys: ReadonlyArray<readonly [string, string, string]> = [
  ["agentsDir", "\"agents\"", "Where agent folders live (`\"foundry/agents\"` in the Next.js target)."],
  ["applicationFile", "\"foundry.application.ts\"", "Infrastructure file; optional. Without it, the CLI keeps agents and conversations in files under `.foundry/data`."],
  ["server.host", "\"127.0.0.1\"", "Non-loopback hosts require `requestAuthorization`."],
  ["server.port", "4141", "`--port` overrides it."],
  ["server.messageBodyBytes", "1048576 (1 MB)", "JSON limit for message-bearing endpoints; 1 MB to 128 MB."],
  ["execution.maxConcurrent", "5", "Runs executing at once."],
  ["execution.maxAttempts", "1", "Attempts per run."],
  ["execution.retryBackoffMs", "1000", "Delay between attempts."],
  ["execution.pollIntervalMs", "100", "Queue poll interval."],
  ["execution.idlePollIntervalMs", "1000", "Deprecated; not forwarded to the Station 3 daemon."],
  ["observability.maxEvents", "10000", "Events kept by the in-memory log."],
  ["observability.modelRequests", "true", "Record what each model request was sent (system prompt, messages, runtime context, tools) for the inspector's Network and Context views. `false` keeps prompts out of `/api/events`."],
  ["branding.name / label / descriptor / accent", "\"Glove Foundry\" / — / \"Inspector\" / —", "Inspector shell; `accent` is a six-digit hex colour."],
  ["factories", "—", "What each factory of the project is given, by its folder, or `\".\"` for the one at the root: `{ support: { env: { MODEL: \"…\" } } }`. It gets nothing else that Foundry has."],
  ["registries", "{ host: \"./host\" }", "Tools, apps, MCP servers and transmissions that every factory can use, by the names that factories use: `{ host: \"./registry\", acme: { from: \"@acme/registry\", env: { … } } }` for `host:github` and `acme:github`. A package gets the variables in its `env` and no others."],
  ["strictFileRoutes", "true", "Reject an agent module whose deprecated `id` export differs from its file route."],
];

const envVars: ReadonlyArray<readonly [string, string]> = [
  [".env, .env.local", "Loaded from the project root by `glove foundry dev` / `start` (`.env` first). A variable that is already set is never overwritten."],
  ["GLOVE_FOUNDRY_APPLICATION_FILE", "Set by the runtime for the execution daemon and job processes: absolute path of `foundry.application.ts`, which each process imports. Unset when there is no application file."],
  ["GLOVE_FOUNDRY_APPROVAL_DIRECTORY", "Set by the runtime: private directory for approval records."],
  ["GLOVE_FOUNDRY_CORE_COMMAND_DIRECTORY", "Set by the runtime: private directory for tool → runtime command requests (transmit calls, and what a run asks of a vault)."],
  ["GLOVE_FOUNDRY_FACTORIES", "Set by Foundry for the processes of runs: what each factory was given. A run takes what is for its own factory and drops the rest before any code of yours is loaded."],
  ["GLOVE_FOUNDRY_AGENT_ROUTE, GLOVE_FOUNDRY_AGENT_FILE", "Read only by the legacy `execution-agent` entrypoint; the daemon passes agent identity explicitly."],
  ["STATION_SIGNAL_RUN_ID", "Set by Station in each job process; becomes `ctx.runId` (\"unknown\" if absent)."],
  ["npm_config_user_agent", "Read by `init` to detect the package manager when there is no lockfile."],
  ["NODE_OPTIONS, LD_PRELOAD, LD_LIBRARY_PATH, DYLD_INSERT_LIBRARIES", "Removed from the environment of the execution daemon."],
  ["FOUNDRY_URL, FOUNDRY_TOKEN", "Read by `glove foundry add`, `list` and `remove`. The generated Next.js `lib/foundry.ts` uses `FOUNDRY_URL` as the client `baseUrl`."],
];

/** In a narrow column a name goes on in the next line between two of its words, and not in the middle of one. */
function Name({ children }: { children: string }) {
  const words = children.split(/(?<=[a-z0-9])(?=[A-Z])|(?<=_)/);
  return <code>{words.map((word, index) => <Fragment key={index}>{index > 0 && <wbr />}{word}</Fragment>)}</code>;
}

export default function ReferencePage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Reference / API reference</span>
      <h1>API reference</h1>
      <p className="blog-lede">
        Every value exported by <code>glove-foundry</code> and its subpaths, grouped
        by purpose, with the built-in agent tools, client methods, CLI, config keys and
        environment variables. Each group links to the handbook page that explains it.
      </p>

      <h2 id="entrypoints">Entry points</h2>
      <table>
        <thead><tr><th>Import</th><th>Exports</th><th>Notes</th></tr></thead>
        <tbody>
          <tr><td><code>glove-foundry</code></td><td>Everything on this page except the rows marked otherwise</td><td>ESM only. Node 22 or newer.</td></tr>
          <tr><td><code>glove-foundry/client</code></td><td><code>createFoundryClient</code>, <code>FoundryClient</code>, <code>FoundryRunHandle</code>; types <code>FoundryClientOptions</code>, <code>FoundryClientAuthorizationAdapter</code>, <code>FoundryHealth</code>, <code>FoundrySteerHandleResult</code>, <code>WaitOptions</code></td><td>No runtime imports: safe in browsers, route handlers and voice hosts.</td></tr>
          <tr><td><code>glove-foundry/config</code></td><td><code>defineConfig</code>, <code>DEFAULT_FOUNDRY_CONFIG</code>; types <code>FoundryConfig</code>, <code>FoundryExecutionConfig</code>, <code>FoundryBrandingConfig</code></td><td><code>DEFAULT_FOUNDRY_CONFIG</code> is only exported here.</td></tr>
          <tr><td><code>glove-foundry/station</code></td><td><code>stationDaemon</code>; types <code>FoundryStationDaemonOptions</code>, <code>FoundryStationDaemonAdapter</code>, <code>FoundryStationConnection</code>, <code>FoundryStationResources</code></td><td>Only exported here.</td></tr>
          <tr><td><code>glove-foundry/terminals</code></td><td><code>createTerminalHandler</code>; types <code>FoundryTerminalHandlerOptions</code>, <code>TerminalAccessDecision</code>, <code>FoundryTerminal</code>, <code>FoundryTerminalFilter</code>, <code>FoundryTerminals</code></td><td>Only exported here. For the routes that serve terminals&apos; links. See <Link href="/foundry/docs/terminals#links">Terminals &amp; caches</Link>.</td></tr>
          <tr><td><code>glove-foundry/voice</code></td><td><code>voiceCall</code>, <code>webSocketRoom</code>, <code>announceDelegationUpdate</code>, <code>announceMeshMessage</code>, <code>announceTerminal</code>, <code>announceVault</code>, <code>defaultEventTranscript</code>, <code>VOICE_EXCLUDED_FOUNDRY_TOOLS</code>; types <code>VoiceCallOptions</code>, <code>VoiceCallEvents</code>, <code>VoiceEventContext</code>, <code>VoiceCallResult</code>, <code>FoundryVoiceRoom</code>, <code>FoundryVoiceCall</code>, <code>WebSocketRoomOptions</code>, <code>VoiceRoomClientMessage</code>, <code>VoiceRoomServerMessage</code></td><td>Only exported here. See <Link href="/foundry/docs/voice">Voice agents</Link>.</td></tr>
          <tr><td><code>glove-foundry/eslint</code></td><td><code>foundryEslintConfig</code> (also the default export), <code>foundryEslintPlugin</code></td><td>Requires <code>eslint</code> 9+ (optional peer dependency).</td></tr>
          <tr><td>bin <code>glove</code>, <code>glove-foundry</code></td><td>The CLI</td><td>See <a href="#cli">CLI</a>.</td></tr>
        </tbody>
      </table>

      {groups.map((group) => (
        <section key={group.id}>
          <h2 id={group.id}>{group.title}</h2>
          <p>
            Guide: <Link href={group.guide.href}>{group.guide.label}</Link>
          </p>
          <table>
            <thead><tr><th>Export</th><th>Kind</th><th>Purpose</th></tr></thead>
            <tbody>
              {group.values.map(([name, kind, purpose]) => (
                <tr key={name}>
                  <td><Name>{name}</Name></td>
                  <td>{kind}</td>
                  <td>{md(purpose)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {group.types.length > 0 ? (
            <p>
              <strong>Types:</strong>{" "}
              {group.types.map((name, index) => (
                <span key={name}>
                  {index > 0 ? ", " : null}
                  <code>{name}</code>
                </span>
              ))}
            </p>
          ) : null}
        </section>
      ))}

      <h2 id="station">Station (<code>glove-foundry/station</code>)</h2>
      <p>
        Guide: <Link href="/foundry/docs/browser-and-sandbox">Browser &amp; sandbox agent</Link>
      </p>
      <table>
        <thead><tr><th>Export</th><th>Kind</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr>
            <td><code>stationDaemon</code></td>
            <td>function</td>
            <td>
              Configure the managed execution daemon for <code>defineApplication({"{ daemon }"})</code>:{" "}
              <code>stationId</code> (required, <code>[a-zA-Z0-9_-]</code>, 1–128 chars),{" "}
              <code>name?</code>, <code>port?</code> (omitted: a free loopback port),{" "}
              <code>resources?()</code> → <code>{"{ browser?, sandbox? }"}</code>,{" "}
              <code>onReady?(connection)</code> with <code>{"{ url, stationId, token }"}</code>.
            </td>
          </tr>
        </tbody>
      </table>

      <h2 id="voice">Voice (<code>glove-foundry/voice</code>)</h2>
      <table>
        <thead><tr><th>Export</th><th>Kind</th><th>Purpose</th></tr></thead>
        <tbody>
          <tr><td><code>voiceCall</code></td><td>function</td><td>Returns a <code>run</code> that hosts a live call over the assembled agent: <code>{"{ room, greeting?, idleMs?, maxDurationMs?, openDelayMs?, transcript?, realtime?, announce?, announceMesh?, announceTerminal?, announceVault?, offCall?, events? }"}</code>. <code>events</code> (<code>{"{ accept, prepare?, transcript?, afterCall?, resolveUncertain?, respond? }"}</code>) tells addressed events at a pause in speech, with durable delivery receipts. The agent&apos;s model must be <code>s2sDrivenModel(...)</code>, or pass <code>realtime.adapter</code>.</td></tr>
          <tr><td><code>webSocketRoom</code></td><td>function</td><td>A room served by the run on its own port: <code>{"{ port, token, host?, path?, sampleRate?, agentName?, model? }"}</code>. PCM16 both ways plus JSON captions and state.</td></tr>
          <tr><td><code>announceDelegationUpdate</code></td><td>function</td><td>The default wording for a delegation update put to the model mid-call.</td></tr>
          <tr><td><code>announceMeshMessage</code></td><td>function</td><td>The default wording for a mesh message (a reply, a failure or a question from another agent) put to the model mid-call.</td></tr>
          <tr><td><code>announceTerminal</code>, <code>announceVault</code></td><td>functions</td><td>The default wording for what people did on a terminal, and for news from the vault.</td></tr>
          <tr><td><code>defaultEventTranscript</code></td><td>function</td><td>The default transcript line for an event told on a call: <code>[event from &lt;source&gt;] &lt;what was said&gt;</code>. Replace it with <code>events.transcript</code>.</td></tr>
          <tr><td><code>VOICE_EXCLUDED_FOUNDRY_TOOLS</code></td><td>const</td><td>Foundry tools kept off every call. Tools with <code>requiresPermission</code> are kept off too.</td></tr>
        </tbody>
      </table>

      <h2 id="eslint">ESLint (<code>glove-foundry/eslint</code>)</h2>
      <p>
        Guide: <Link href="/foundry/docs/project-structure">Project structure</Link>.{" "}
        <code>foundryEslintConfig</code> is a flat-config object named{" "}
        <code>glove-foundry/recommended</code> for <code>**/*.{"{ts,tsx,mts,js,mjs}"}</code>{" "}
        that enables three rules as errors.
      </p>
      <CodeBlock filename="eslint.config.js" language="typescript" code={`import tseslint from "typescript-eslint";
import foundry from "glove-foundry/eslint";

export default [
  { ignores: [".foundry/**"] },
  ...tseslint.configs.recommended,
  foundry,
];`} />
      <table>
        <thead><tr><th>Rule</th><th>Reports</th></tr></thead>
        <tbody>
          <tr><td><code>glove-foundry/no-agent-contracts</code></td><td><code>input</code>/<code>output</code> passed to <code>defineAgent</code> or exported from an agent module.</td></tr>
          <tr><td><code>glove-foundry/no-file-definition-id</code></td><td>An <code>id</code> passed to a file-routed helper (<code>defineAgent</code>, <code>defineSharedTool</code>, <code>defineApp</code>, <code>defineMcp</code>, <code>defineMemory</code>, <code>defineLayer</code>, <code>defineSubscriber</code>, <code>defineTransmission*</code>, <code>defineConnection</code>, <code>definePlaybookAction</code>, <code>definePlaybookSubscription</code>, …).</td></tr>
          <tr><td><code>glove-foundry/no-raw-definition-references</code></td><td>String ids where an imported definition is expected: <code>transmissionId</code>, <code>applicationId</code>, <code>routeId</code>, <code>routeIds</code>, literal <code>event</code>/<code>action</code> and <code>applicationAccountId</code> in <code>composePlaybook</code>; <code>accountId</code> in <code>install</code> config.</td></tr>
        </tbody>
      </table>

      <h2 id="core-tools">Built-in agent tools</h2>
      <p>
        Mounted on every assembled run unless the definition&apos;s{" "}
        <Link href="/foundry/docs/capabilities#builtins"><code>builtins</code></Link> policy
        withholds them; no installation needed. Guides:{" "}
        <Link href="/foundry/docs/automation">Automation</Link>,{" "}
        <Link href="/foundry/docs/conversations#agent-tools">Conversations</Link>,{" "}
        <Link href="/foundry/docs/multi-agent#spawn">Multi-agent</Link>,{" "}
        <Link href="/foundry/docs/terminals">Terminals &amp; caches</Link>,{" "}
        <Link href="/foundry/docs/vault">Vault</Link>. Those that say <em>with</em> or{" "}
        <em>only with</em> need that field on the definition. Definitions with{" "}
        <code>subagents</code> also get Glove&apos;s <code>glove_invoke_subagent</code>, a{" "}
        <code>mount</code> on <code>mesh</code> can leave its tools out of a run, and calls
        with <code>exposeToAgent</code> appear under their own names.
      </p>
      <table>
        <thead><tr><th>Tool</th><th>Input</th><th>Effect</th></tr></thead>
        <tbody>
          {coreTools.map(([name, input, effect]) => (
            <tr key={name}>
              <td style={{ whiteSpace: "nowrap" }}><code>{name}</code></td>
              <td><code>{input}</code></td>
              <td>{md(effect)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 id="client">Client methods</h2>
      <p>
        <code>FoundryClient</code> methods and the native endpoints they call. Every
        method throws the server&apos;s <code>error</code> message on a non-2xx response.
        Full detail: <Link href="/foundry/docs/runtime">Client &amp; HTTP API</Link>.
      </p>
      <table>
        <thead><tr><th>Methods</th><th>Endpoint</th></tr></thead>
        <tbody>
          {clientMethods.map(([methods, endpoint]) => (
            <tr key={methods}>
              <td><code>{methods}</code></td>
              <td><code>{endpoint}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Endpoints without a client method: <code>GET /health/detailed</code>,{" "}
        <code>GET /api/agents</code>, <code>GET /api/transmissions</code>,{" "}
        <code>GET /api/runs/:id/events</code>, and the OpenAI-compatible and automation
        routes <code>GET /v1/models</code>, <code>POST /v1/chat/completions</code>,{" "}
        <code>POST /v1/responses</code>, <code>GET /v1/capabilities</code>,{" "}
        <code>POST /v1/runs</code>, <code>GET /v1/runs/:id</code>,{" "}
        <code>GET /v1/runs/:id/events</code>, <code>POST /v1/runs/:id/stop</code>,{" "}
        <code>POST /v1/runs/:id/steer</code>, <code>GET /v1/approvals</code>,{" "}
        <code>POST /v1/approvals/:id</code> (see{" "}
        <Link href="/foundry/docs/openai-compatible">OpenAI-compatible API</Link>). Any other{" "}
        <code>GET</code> outside <code>/api</code>, <code>/v1</code> and{" "}
        <code>/health</code> serves the inspector.
      </p>

      <h2 id="cli">CLI</h2>
      <p>
        Both bins run the same program; <code>glove foundry &lt;command&gt;</code> and{" "}
        <code>glove-foundry &lt;command&gt;</code> are equivalent. Guide:{" "}
        <Link href="/foundry/docs/getting-started">Install &amp; CLI</Link>.
      </p>
      <table>
        <thead><tr><th>Command</th><th>What it does</th></tr></thead>
        <tbody>
          <tr><td><code>glove foundry init [directory]</code></td><td>Create a project (interactive in a terminal). <code>glove foundry my-app</code> is the same. Non-interactive default directory: <code>glove-foundry-app</code>.</td></tr>
          <tr><td><code>glove foundry check [directory]</code></td><td>Read every <Link href="/foundry/docs/factories">factory</Link> and list what its agents have, or what is wrong, with the lines, and what each registry has. Exits with 1 when something is wrong.</td></tr>
          <tr><td><code>glove foundry add &lt;folder&gt;</code></td><td><Link href="/foundry/docs/factories#add">Add a factory</Link> to a Foundry that is running, or replace it. With <code>--check</code>, only say what is wrong with it.</td></tr>
          <tr><td><code>glove foundry list</code></td><td>List the factories of a Foundry that is running, with their agents, and what its registries offer.</td></tr>
          <tr><td><code>glove foundry remove &lt;name&gt;</code></td><td>Remove a factory that was added.</td></tr>
          <tr><td><code>glove foundry dev</code></td><td>Run the runtime and inspector, restarting on changes to the agents directory, <code>host/</code>, <code>.env</code>, <code>.env.local</code>, <code>package.json</code>, the lockfile, <code>foundry.application.*</code>, <code>foundry.config.*</code> and root <code>tools/</code>, <code>applications/</code>, <code>mcp/</code>, <code>memory/</code>, <code>inboxes/</code>.</td></tr>
          <tr><td><code>glove foundry start</code></td><td>Run without file watching.</td></tr>
          <tr><td><code>glove foundry help</code></td><td>Print usage (also <code>--help</code>, <code>-h</code>).</td></tr>
        </tbody>
      </table>
      <table>
        <thead><tr><th>Flag</th><th>Applies to</th><th>Meaning</th></tr></thead>
        <tbody>
          <tr><td><code>--template travel-concierge|minimal</code></td><td>init</td><td>Default <code>travel-concierge</code>.</td></tr>
          <tr><td><code>--target standalone|nextjs</code></td><td>init</td><td>Detected: a directory holding a Next.js app gets <code>nextjs</code>.</td></tr>
          <tr><td><code>--package-manager pnpm|npm|yarn|bun</code></td><td>init</td><td>Detected from lockfiles.</td></tr>
          <tr><td><code>--yes</code>, <code>--no-interactive</code></td><td>init</td><td>Accept defaults without prompts; installs only with <code>--install</code>.</td></tr>
          <tr><td><code>--interactive</code></td><td>init</td><td>Require a terminal; cannot combine with <code>--yes</code>.</td></tr>
          <tr><td><code>--install</code> / <code>--no-install</code></td><td>init</td><td>Install dependencies now, or print the command.</td></tr>
          <tr><td><code>--root &lt;dir&gt;</code></td><td>dev, start</td><td>Project root (default: current directory).</td></tr>
          <tr><td><code>--port &lt;n&gt;</code>, <code>--host &lt;addr&gt;</code></td><td>dev, start</td><td>Override <code>server.port</code> / <code>server.host</code>.</td></tr>
          <tr><td><code>--url &lt;address&gt;</code>, <code>--token &lt;token&gt;</code></td><td>add, remove</td><td>Where Foundry runs, and the bearer token to send. Default: <code>FOUNDRY_URL</code>, <code>FOUNDRY_TOKEN</code>.</td></tr>
          <tr><td><code>--name &lt;name&gt;</code>, <code>--env NAME[=value]</code></td><td>add</td><td>What the factory is called, by default the folder&apos;s name, and what it is given. <code>--env NAME</code> takes the value from your shell. Repeat it for each variable.</td></tr>
          <tr><td><code>--no-watch</code></td><td>dev</td><td>Disable hot restart.</td></tr>
        </tbody>
      </table>
      <p>
        On every start the CLI loads <code>foundry.config.{"{ts,mts,js,mjs}"}</code> (default
        export), loads the application file if present, discovers agents and writes{" "}
        <code>.foundry/routes.d.ts</code> and <code>.foundry/manifest.json</code>.
      </p>

      <h2 id="config-keys"><code>defineConfig</code> keys</h2>
      <CodeBlock filename="foundry.config.ts" language="typescript" code={`import { defineConfig } from "glove-foundry/config";

export default defineConfig({
  server: { port: 4141 },
  execution: { maxConcurrent: 10, maxAttempts: 2 },
  branding: { name: "Acme Support", accent: "#0f766e" },
});`} />
      <table>
        <thead><tr><th>Key</th><th>Default</th><th>Notes</th></tr></thead>
        <tbody>
          {configKeys.map(([key, value, notes]) => (
            <tr key={key}>
              <td><code>{key}</code></td>
              <td><code>{value}</code></td>
              <td>{md(notes)}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 id="environment">Environment variables</h2>
      <p>
        Foundry itself reads very little from the environment. Model and provider keys
        are read by your own code and adapters, never by Foundry.
      </p>
      <table>
        <thead><tr><th>Variable</th><th>Meaning</th></tr></thead>
        <tbody>
          {envVars.map(([name, meaning]) => (
            <tr key={name}>
              <td><code>{name}</code></td>
              <td>{md(meaning)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </article>
  );
}
