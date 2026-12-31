# Glove Foundry — condensed reference

> Read for exact field names, endpoints, CLI flags and built-in tool inputs. A shorter version of the text served at https://glove.dterminal.net/foundry/llms-full.txt, which also has a worked example.
>
> Part of the `glove-foundry` skill. Start from [SKILL.md](../SKILL.md).

Glove Foundry (npm: glove-foundry) is the application framework that runs Glove
agents as a service. You write each agent as a TypeScript file; Foundry provides
persisted agent instances, conversations, a run queue on a managed execution
daemon, a typed client, a REST API, OpenAI-compatible endpoints, schedules,
inbound/outbound integrations, approvals, steering, working environments and a
built-in inspector + WebChat. Every agent is still a normal glove-core agent.

Docs: https://glove.dterminal.net/foundry/docs · Tutorial: https://glove.dterminal.net/foundry/docs/tutorial ·
API reference: https://glove.dterminal.net/foundry/docs/reference · FAQ: https://glove.dterminal.net/foundry/docs/faq
Source: https://github.com/porkytheblack/glove/tree/main/packages/glove-foundry
Canonical example: https://github.com/porkytheblack/glove/tree/main/examples/foundry-agent

## 1. Install and run

```bash
npx glove-foundry init my-agents            # interactive wizard (Clack)
npx glove-foundry init my-agents --template minimal --package-manager pnpm --yes --install
cd my-agents && pnpm dev                     # runtime + inspector on http://127.0.0.1:4141
```

- Node 22+ required; 22.13+ for SQLite memory adapters.
- Templates: travel-concierge (default; keyless demo model, one example of every
  convention) and minimal (one agent, one tool; needs OPENROUTER_API_KEY in .env.local).
- --target standalone|nextjs (Next.js apps are detected), --package-manager
  pnpm|npm|yarn|bun, --yes/--no-interactive, --interactive, --install/--no-install, --help.
- Inside a project: glove foundry dev | start | check | help; run options --root, --port,
  --host, --no-watch. dev watches agents/config and regenerates .foundry/routes.d.ts.
- With a Foundry that runs: glove foundry add <folder> | list | remove <name>, for factories;
  options --url, --token, and for add --name, --env, --check.
- The wizard never asks for API keys. Starter storage is in-memory and resets.

## 2. Project layout and file conventions

```text
agents/<route>/agent.ts              defineAgent — the route id is the folder path
agents/<folder>/factory.yaml         one or more agents in YAML, in place of agent.ts
factory.yaml                             the same at the project's root: agents called by their names alone
host/{apps,tools,mcp,transmissions,…}    the project's own registry: host:<name> in any factory
agents/<route>/composition.ts        composeAgent(...) catalogue (ordinary module)
agents/<route>/tools/*.tool.ts       defineSharedTool
agents/<route>/apps/*.app.ts         defineApp
agents/<route>/transmissions/*.transmission.ts  defineTransmission
agents/<route>/events/*.event.ts     defineTransmissionEvent
agents/<route>/predicates/*.predicate.ts        defineTransmissionPredicate
agents/<route>/actions/*.action.ts   definePlaybookAction
agents/<route>/connections/*.connection.ts      defineConnection
agents/<route>/mcp/*.mcp.ts          defineMcp
agents/<route>/memory/*.memory.ts    defineMemory
agents/<route>/layers/*.layer.ts     defineLayer
agents/<route>/subscribers/*.subscriber.ts      defineSubscriber
foundry.application.ts               defineApplication — data adapter, accounts, routes, auth
foundry.config.ts                    defineConfig (from glove-foundry/config) — server, execution
.foundry/routes.d.ts                 generated FoundryRoutes type — do not edit
```

- Each convention file default-exports one definition; its filename is its id.
  Nested paths nest ids: tools/calendar/today.tool.ts -> "calendar/today" (a bare
  tool body there is exposed to the model as calendar__today).
- Never add an id to a file-routed definition (the glove-foundry/eslint preset rejects it).
  In code, pass imported values (install(helpdesk)), not strings.
- Schedules are NOT auto-discovered: keep defineSchedule values in ordinary modules
  and return them from the agent's schedules field.
- Keep agent.ts to imports plus one defineAgent call. Write the parts in modules
  beside it: prompt.ts (a function returning the prompt), tools.ts (always-on
  tools), call.ts (payload schema + voiceCall), workspace.ts, *.memory.ts; shared
  choices (model per layer, store, workspace persistence) in lib/. Fields are
  values, imported definitions or one-line resolvers calling those modules.
- String ids are correct only for runtime data: instances, conversations, runs,
  accounts, routes, bindings, and at HTTP/database boundaries.

## 3. The model: definition, instance, conversation, run

- Definition (code): what an agent of this kind can assemble.
- Instance (data, FoundryDataAdapter): { id, definitionId, workspaceId,
  provisioningKey?, name?, description?, context, installations, playbooks,
  createdAt, updatedAt }. Created by createAgent / POST /api/agent-instances /
  defineAgentInstance seeds / subscriptions; edited with configureAgent /
  PATCH /api/agent-instances/:id (name, description, context, installations).
- Agents are data. A definition is everything a kind of agent can be, like a
  server-rendered page; each agent is an instance, and its name, job, apps,
  owner and teammates are instance data. One definition per kind of agent,
  never one per agent; no names or per-user settings in code; branch on
  context, not ids. An agent can change its own data with a tool
  (ctx.data.putAgent({ ...current, name, description })). Split definitions only
  by what an agent can do or must load. A workspace is a tenant: its agents
  share workspace entries, and with mesh they are peers.
- Conversation (data): owned by one instance; an instance may own many.
- Run: one message processed by a freshly assembled agent. Every run reloads the
  instance + conversation and resolves every definition field again, so instance
  edits apply on the next message without a deploy.
- Every run executes in a fresh child process of the managed execution daemon,
  or on a shared thread of Foundry's own process with
  execution.mode: "single-process" (section 17). Write for the first: don't
  count on module-level variables, and don't let them leak between runs either.
  Anything held only in memory — new MemoryStore(...), in-memory memory adapters,
  MemoryFoundryDataAdapter writes made by agent tools, module-level variables —
  does not survive to the next message in a process per run, and on a shared
  thread only by chance. Durable state must live outside the process.
- There is no API to delete an instance.

## 4. defineAgent

```ts
import { createAdapter } from "glove-core/models/providers";
import { defineAgent } from "glove-foundry";
import { z } from "zod";
import { FileStore } from "../../lib/file-store.js";   // durable transcript, see section 16

export default defineAgent({
  description: "Answers questions about orders",
  model: () => createAdapter({ provider: "openrouter", model: "openai/gpt-4.1-mini", stream: true }),
  store: ({ conversationId }) => FileStore.open(conversationId),
  systemPrompt: (_agent, ctx) => `You are support for ${ctx.agentInstance.context.company}.`,
  tools: [{                                   // always-on tools: plain Glove tools
    name: "lookup_order",
    description: "Find an order by id",
    inputSchema: z.object({ orderId: z.string() }),
    async do({ orderId }) { return { status: "success", data: { orderId, state: "shipped" } }; },
  }],
});
```

Every assembly field is a literal or a resolver (agent, ctx) => value | Promise.
Fields: description, tags, components, store, model, systemPrompt, displayManager,
serverMode, maxRetries, maxConsecutiveErrors, compactionLimit,
compactionInstructions, maxTurns, enableToolResultSummary, filterTools, tools, hooks, skills,
subagents, memory, goals, facts, forms, contextProviders, inboxes (always a
function), subscribers, layers, calls, schedules, playbooks, mesh, terminals,
caches, vault, workingEnvironment, repl, configure(agent, ctx), build(agent, ctx),
spawn(agent, ctx, message), run(agent, ctx), delegates, durableSubagents,
answerWaitMs, eventDelivery, eventFormatter, runTimeoutMs, maxConcurrentRuns, mcpAdapter,
accountSessions.
Resolvers run once per run; resolve model / maxTurns / compactionLimit /
compactionInstructions to a sync function to decide per model request
(model: () => () => pick()). Subagents without a model follow the parent's.
filterTools: (tools, ctx, run) => kept, one or a list, over every request's tools. include /
filter also on defineMcp, app mcp, memory surfaces, defineFacts, goals, forms, mesh.
An agent definition never declares request input/output — Foundry owns
FoundryRequest/FoundryResult.

AgentAssemblyContext: definitionId, agentId (instance id), conversationId,
workspaceId, runId, request, agentInstance, conversation, activations, data,
message (native Glove Message), messageInput, messageText, history, messages,
installations, store, onCleanup(fn) (closes what a resolver opened when the run ends),
subscriber, controls { signal, emit, commands }.
configure, run, spawn and call handlers get a different execution context:
identity ids, request, message, history, glove, emit, signal, installations,
agentInstance, conversation, data, events, delegations, onEvent(handler, match?),
eventTurn, onCleanup, invoke(callName, input), workingEnvironment, vfs, repl and
goals/facts/forms handles — but not activations, store or controls (use ctx.emit
instead of controls.emit there). A run handler executes
after assembly and receives the assembled runnable; call ctx.defaultRun() for the
normal loop. ctx.defaultRun(note, { from: "host" }) sends the agent back with a note
of your own, such as failing checks: it is not taken for the person's words.

## 5. Catalogue vs installation (most common mistake)

composeAgent(...) + components only makes shared tools, apps and MCP servers
AVAILABLE. They mount only on instances that install them:
- install(def, config?, { account? }) in defineAgentInstance / createAgent({ installations })
- client.install(agentId, { kind, id, config }) / client.uninstall(...)
- PUT /api/installations  {"agentId","kind":"tool"|"application"|"mcp","id","accountId?","config?"}
  (DELETE with the same body uninstalls). The inspector displays installations but
  cannot change them. install(def) only works inside the Foundry process (file ids
  are bound by discovery); remote clients send plain { kind, id, config } records.
Tools every instance should have go in defineAgent's tools field. Memory profiles,
layers and subscribers are definition surfaces, not installations: list them in
components AND select them in the memory/layers/subscribers field, or the run fails
with "unknown ...". Installation config is validated when a run assembles, so an
invalid config fails the next run, not the install call. Installing an MCP server
requires the agent definition to set mcpAdapter. Config is typed by the definition's zod schema:
install(helpdesk, { queue: 42 }) is a TypeScript error and is re-validated at runtime.

```ts
// agents/support/tools/refunds.tool.ts
import { Effect } from "effect";
import { defineSharedTool } from "glove-foundry";
import { z } from "zod";

export default defineSharedTool({
  description: "Issue refunds up to a per-instance limit",
  config: z.object({ limitUsd: z.number() }),
  create: ({ config }) => Effect.succeed({
    name: "issue_refund",
    description: `Refund an order (max $${config.limitUsd})`,
    inputSchema: z.object({ orderId: z.string(), amountUsd: z.number() }),
    requiresPermission: true,               // pauses on an approval record in Foundry
    async do({ orderId, amountUsd }: { orderId: string; amountUsd: number }) {
      return { status: "success" as const, data: { orderId, amountUsd } };
    },
  }),
});
// A static tool can use { description, tool: {...} } instead of create.
```

defineMcp({ description, config?, entry }) — entry is an HTTP { url } or
{ transport: { kind: "stdio", command, args } } plus includeTools/excludeTools
globs, resources, prompts, connectTimeoutMs, requestTimeoutMs, idleTimeoutMs,
maxLifetimeMs. Auth headers, tokens and stdio env come from the agent's
mcpAdapter at connect time, never from config.
defineMemory / configureMemory, defineLayer / configureLayer (setup receives the
native glove), defineSubscriber, defineCall({ name, input, output, handler,
exposeToAgent? }) (exposed as a tool by default; callable via ctx.invoke).

## 6. Apps, transmissions and the outside world

- defineTransmissionEvent({ direction: "inbound" | "outbound", description })
- defineTransmissionPredicate({ match: (event, parameters) => Effect<boolean> })
- defineTransmission({ name, description, account: { required, metadata },
  capabilities, events, inbound: { config, event, classify, predicates },
  outbound: { config, input, output, adapter: { deliver(input, context) }, observe? } })
  — Effect Schema types flow into account metadata, route config, events, input, output.
- defineApp({ description, config?, inbound, outbound, connections?, install?, mcp? }) —
  install returns Effect<{ tools }>. Installing an app mounts its outbound
  transmissions as validated tools; delivery runs in the parent runtime.
  mcp: { entry (or (ctx) => entry), auth?: (session, ctx) => headers | env,
  tools?: (tool { name, readOnly, destructive }, ctx) => "allow" | "ask" | "hide" }
  opens the server per run with the installation's account (auth runs inside
  accountSessions.withSession({ operation: "mcp:connect" })); default policy:
  read-only allows, others ask. Tools are named <app>__<tool>.
- defineConnection — a supervised long-lived inbound worker: connect(ctx) uses
  ctx.ready() and ctx.receive({ route, eventId, threadKey, conversationKey?,
  conversationScope?, awaitCompletion?, raw }). Started only when an installed app
  has an active inbound playbook or subscription.
- Topology is data: defineAccount({ id, transmission, externalAccountId, label,
  accessRef, metadata }), defineInboundRoute / defineOutboundRoute({ id,
  transmission, account, visibility, enabled, config }), defineBinding; register
  them in defineApplication({ accounts, routes, bindings }). Your own account store:
  defineApplication({ services: Layer.mergeAll(Layer.succeed(AccountDirectory, dir),
  fileTopologyStore(file), memoryEventStore) }); putRoute / putBinding at runtime.
- Outbound delivery requires an enabled defineBinding for the instance (registered in
  defineApplication bindings); without one delivery fails with "agent has no enabled
  bindings". Transmission ids are global across agents.
- Fire inbound events: POST /api/transmissions/:routeId/fire or client.dispatchInbound.
  Delivery is claimed idempotently by routeId:eventId.
- One run at a time per conversation, for every way a run starts. A later run waits
  (pending, no concurrency slot, wait not counted against its timeout) in arrival
  order; steer's replacement goes first; schedule firings wait in their process.
  An inbound event for a busy thread joins the running turn at its next tool step,
  else starts the thread's next run once free. Pending inbound events are kept in
  the data adapter until a run finishes with them and redelivered after a restart
  (FileFoundryDataAdapter; custom adapters: optional putPendingInbound,
  deletePendingInbound, listPendingInbound).
- Credentials: Foundry never does OAuth, stores secrets, refreshes tokens or picks
  accounts. accessRef is opaque; your accountSessions adapter resolves it;
  outbound adapters call context.withAccountSession(operation, use).
- Classifier triage: classifyInbound and classifierPredicate from
  glove-classifier/foundry (see https://glove.dterminal.net/docs/classifier#foundry).

## 7. Playbooks and provisioning

composePlaybook({ name, transmission, match: { event, routes, predicate: {
definition, parameters } }, directives: [{ action, instruction, parameters? }],
applications, outbound?: [{ route, application, account, event, instruction }],
serialization?, caches?: [{ cache, write }] }) is called at runtime (usually
returned from the agent's playbooks resolver) and persisted on the instance as
id-based data. A playbook can bind only transmissions owned by installed apps, or
Foundry's own cacheTransmission. caches makes writes from the event ({{$event.id}})
before any run; without directives, the agent starts only when a write was refused.
Playbook subscriptions (runtime.putPlaybookSubscription / client.putPlaybookSubscription /
PUT /api/playbook-subscriptions) are evaluated even when no instance exists and can
provision agents: singleton, per-thread, per-event, existing, or custom (the
application's provisioner). provisioningKey makes provisioning atomic.
Playbooks and schedules that are plain values, and those of a factory, begin when
createAgent makes the instance; its schedules fire into the conversation "Agent events"
until it has another one. Those returned by a resolver are written onto the instance
during its first run, so until then it ignores inbound events; subscriptions and
client.setAgentPlaybooks apply immediately.

## 8. Built-in agent tools (mounted on every Foundry agent)

| Tool | Purpose |
| glove_foundry_spawn | Invoke an agent now ({ definitionId?, agentId?, conversationId?, message, payload? }) |
| glove_foundry_schedule | Create a future/recurring activation; timing { kind: "at", at } / { kind: "after", duration } / { kind: "every", interval } / { kind: "cron", expression, timezone? } |
| glove_foundry_schedules | list / update / pause / resume / cancel this instance's activations |
| glove_foundry_sleep | Record a wake-up for the same instance + conversation ({ kind: "for", duration } or { kind: "until", at } in UTC ISO with Z); the current run ends and a new run starts at wake time |
| glove_foundry_background | Queue a run on the same instance + conversation; with reconvene (default true) a resolved background.reconvene item is posted to the shared inbox when the run ends, however long it takes (it does not wake the conversation) |
| glove_foundry_transmit | Deliver an outbound event through a route declared by this instance's playbook; asks when the route's transmission asks |
| glove_foundry_conversations | List this instance's conversations |
| glove_foundry_workspace | Read or write a shared workspace value |
| glove_foundry_shared_inbox | List or post shared inbox items |
| glove_foundry_tasks | List or create shared tasks |
| glove_foundry_environment | List non-secret environment metadata |

With terminals: glove_terminal_open, glove_terminal_update ({ terminal, change }),
glove_terminal_check ({ terminal?, close? }), glove_terminal_answer ({ terminal,
tab?, button, inputs? }), one glove_terminal_<template> per template, and
glove_terminal_save / glove_terminal_icons when the application has savedTemplates /
icons. With caches: glove_cache_define, glove_cache_write, glove_cache_query. With
vault: glove_vault_list, glove_vault_save, glove_http_request (unless http: false)
and glove_vault_sign (with sign: true). See sections 18 and 19.

Durations: "30s", "20m", "2h", or Effect forms like "20 minutes".
defineSchedule({ name, description?, timing, message, payload?, enabled? }) values
returned from the schedules resolver are reconciled into persisted activations
(see the Automations page of the inspector, GET /api/activations). Activations are
persisted before arming and reconstructed on startup with a durable adapter.
Never use setTimeout for agent work.

## 9. Conversations and shared work

One instance owns many conversations (createConversation, conversations,
updateConversation, conversationTranscript — transcript.persisted is false when
no store is configured). Workspaces carry entries (putWorkspaceEntry;
compareAndSetWorkspaceEntry for optimistic coordination), a shared inbox, tasks
and non-secret environment values. Pass artifact paths, not copied documents.

## 10. Working environment and REPL

defineWorkingEnvironment({ options, persistence? }) mounts glove-working-environment
(guarded VFS, scripts, checkpoints, export). It closes after every run; add
foundryDataEnvironmentPersistence({ scope: "agent" | "conversation" | "workspace" })
(workspace = one tree shared by every agent in the workspace) or a native
persistent Vfs to keep files.
defineRepl({ language: "javascript" | "python" | "lisp", session, mount?,
programmaticTools? }) — one REPL per run. programmaticTools.select({ tools, apps })
projects exact live tools into the sandbox (maxCalls default 50); permission-gated
tools are refused there. apps: [{ id, description, accountId?, tools: [{ name,
readOnly }] }], each a group in code (gmail.search_threads(...)). keepDirect: false
removes selected code-only tools from the direct tool list. Selected tools follow the
agent's tool selection per request (tool include, group filter, filterTools), code-only
ones too: out of selection, a call fails "… is not available in this request". If any
could be narrowed, discovery "full" is refused. Add document/spreadsheet/slide/image/media/fetch/secret adapters from
glove-env-* packages. Browsers and sandboxes: mountBrowser / mountSandbox from
glove-execution inside configure, with ctx.onCleanup.

## 11. Multi-agent

Layered agents (delegates). Split by how fast a part must reply, what context it
keeps and how long it runs. The interactor (fast model, personal memory, talks to
the person) names sibling workers by route:

```ts
delegates: [
  { agent: "coder", description: "Writes and runs code. Takes minutes." },
  { agent: "researcher", description: "Reads the web and cites sources." },
],
```

- glove_foundry_delegate({ to, task }) returns { delegationId } at once. Foundry
  creates one worker instance per interactor instance and route (id
  "<agentId>.<route>", context copied from the interactor instance plus
  delegatedBy) and one conversation per delegation (id = delegationId), then
  queues the worker run with the task in <delegated-task> tags.
- The worker's final reply is the result. glove_foundry_ask({ question }) on the
  worker sends a question back; it waits answerWaitMs (default 90 000) in the same
  run, then the run ends suspended (suspension.kind "question") and the answer
  starts a new run in the same conversation. Workers need a durable store.
- glove_foundry_reply({ delegationId, message }) answers a question or sends a
  follow-up (reopens a finished delegation).
- Results, questions and failures return to the delegating conversation as
  <delegation id agent status="completed|question|failed"> messages: to a
  ctx.onDelegationUpdate handler (voiceCall has one); else into the delegating
  turn at its next tool step if it is still calling tools (a Glove event, saved
  after the tool results; replies reach a working worker the same way); else,
  after the run ends, as one new run once the conversation is free
  (source.kind "delegation"). Open delegations are
  in the interactor's runtime context. Updates and replies not yet handed over
  are kept on the record (undelivered, pendingReplies) and handed over again
  when the runtime starts. runtime.listDelegations({ agentId?,
  conversationId?, status? }). Events: delegation.started, .question, .replied,
  .completed, .failed, .cancelled, .delivered.
- Do not import another agent's agent.ts; delegates are routes so the interactor
  never loads a worker's dependencies.

Durable subagents: durableSubagents: { <slot>: { agent, description?, inherit?,
eventDelivery?, cleanup? } }. One worker per parent instance and slot, created on
first use (route "<parent>/workers/<slot>", instance id worker_<hash>), kept with
its own conversations, memory and files. The delegate tools address it by slot
name; glove_foundry_message({ to, message, delivery? }) sends without a task; the
worker answers with to: "parent". Nothing is inherited unless inherit selects it
(context, tools, memory, apps via restrictApp). runtime.listSubagents(parentId).
See packages/glove-foundry/docs/durable-subagents.md.

Hosted mesh, for agents that already exist as instances in one workspace (a
person's bots). Owned workers belong in delegates or durableSubagents.

```ts
// agents/bot/agent.ts: one definition, every bot an instance
mesh: { waitMs: 60_000 },
// your app: the bots are instances in the person's workspace
await foundry.createAgent("bot", { id: "ada-sales", workspaceId: "ada", name: "Sales" });
```

- mesh: true | { peers?(self, peer) => boolean, waitMs? (default 90 000),
  mount?(ctx) => boolean }. Tools (same names and inputs as glove-mesh):
  glove_mesh_list_agents({ name? }) → { agents: [{ id, name, description }] },
  glove_mesh_send_message({ to, content, in_reply_to?, blocking? }) →
  { message_id, thread_id, to, reply? }, glove_mesh_broadcast({ content }),
  glove_mesh_acknowledge({ message_id, note? }).
- Peers: the other instances in the sender's workspace that pass the sender
  definition's peers rule. Names and descriptions come from the instances
  (meshIdentity). An agent can always answer whoever messaged it.
- A new message starts a thread: a conversation on the recipient (id = thread
  id, record on context.meshThread); the starter's conversation lists it in
  context.meshThreads. The recipient's final non-empty reply goes back on its
  own (status "replied"); a failed or cancelled run sends a failure. The
  recipient asks back with glove_mesh_send_message to the sender; the sender
  answers with in_reply_to (also how to send more work on a finished thread).
- Messages arrive as <mesh-message id thread from name status?> blocks: into a
  run that listens (ctx.onMeshMessage; voiceCall does), otherwise as one new
  run once the conversation is free (source.kind "mesh"). Acks only reach a
  live listener. blocking: true waits waitMs in-run; then the run ends
  suspended (suspension.kind "mesh") and the reply starts the next run. Open
  threads are in the starter's runtime context. Messages not yet handed over
  ride the same event journal as delegation updates and are handed over again
  when the runtime starts. runtime.listThreads({ agentId?, conversationId?, to?,
  status? }); status working | waiting | replied | failed | cancelled. Events:
  mesh.thread.started, mesh.message.sent, mesh.thread.replied,
  mesh.thread.failed, mesh.thread.cancelled, mesh.delivered, mesh.refused.
- A mesh value with an adapter is the raw glove-mesh transport (FoundryMeshConfig).
  Recipients need a durable store.
Voice calls: import { voiceCall, webSocketRoom } from "glove-foundry/voice";
run: voiceCall({ room: (ctx) => webSocketRoom({ port, token }), greeting? }) with
model: s2sDrivenModel(...). Saves both sides to the store, speaks delegation
updates and mesh messages at the next pause (max 8 s hold), keeps glove_foundry_spawn/sleep/
background/schedules/conversations/workspace/shared_inbox/tasks/environment and
every requiresPermission tool off the call, ends on room end, idleMs (120 000),
maxDurationMs (1 800 000) or cancel. A delegation run with no call live is saved
to the conversation by default (offCall to override). A room is
{ open(call), close() } calling call.joined()/left(); LiveKit via
glove-voice-livekit's LiveKitTransport + attachRealtime.

Other mechanisms: defineSubagent (isolated child inside the parent's tool call;
tools can be a least-privilege projection of the parent built from parent.tools
— there is no projectTools export; a subagent's layers and subscribers mount per
invocation and are disposed when its request ends), defineCall (typed function),
glove_foundry_spawn (separate run, no result back), glove_foundry_background
(reconvene via inbox), playbook subscriptions (provision
a workforce), workspace/inbox/tasks for coordination.

### Multiplayer: child instances, reports, actor, ledger

```ts
const child = await runtime.spawnChild("maya", {
  access: { create_event: "mine", list_events: { read: "all" }, "google-drive": { read: "mine" } },
  memory: ["public-profile"],            // the child's whole memory; none by default
  instructions: "Book at most 30 minutes.",
});                                      // id "maya.<8 hex>", same definition, parent's installations
await runtime.setChildAccess(child.id, { access: { ...access, share_deck: "all" } }); // from its next run
await runtime.listReports("maya");      // shared inbox items, topic "report", payload { kind: "report" | "refused", summary, quote?, call? }
await runtime.listLedger({ instanceId: child.id, limit: 50 }); // needs defineApplication({ ledger })
```

- Ungranted tools hidden; write never wider than read; a child asks no one (a permission-gated call with no saved decision is denied).
- Under a child: its own child or a durable worker it owns runs with its own grants and every child ancestor's (`envelope.limits`), narrowest wins, re-read at each run (so `setChildAccess` on a child lowers everything under it); memory = intersection of the memory lists; `actor.parents` is the whole chain, nearest first.
- The child keeps `glove_foundry_report`, `glove_foundry_reply`, `glove_mesh_send_message`, `glove_mesh_acknowledge`.
- Refused calls are reported with reason `permission | access | unavailable | tool`.
- A parent run with pending reports: authority `{ kind: "report" }`, standing grants do not apply.
- An approval reviewer (`glove-classifier/approvals`) acts only in a turn on the person's own words. Reports, outside words, other agents' messages and events, and every schedule, wake, spawn or background run still ask the person. A definition's own `run` passes a message on with `ctx.defaultRun(text)`, which keeps who sent it; text given to `agent.processRequest()` counts as the person's.
- Tools: `call.actor = { instanceId, parents, authority: { kind, id?, outside? }, thread?, access? }`; `access: "read" | "write"`; `redact(result, { input, call })`; `throw new ToolCallRefused(msg)`; `recordOwnershipOf`, `canRead`, `canWrite` from glove-core; results may list `records: [{ app?, id, action? }]`.
- Record owners: records a successful call lists with `action: "created"` are claimed for the acting instance before `redact` (first claim wins; scoped by workspace). `defineApplication({ recordOwners })` defaults to `MemoryRecordOwnerStore`; `new FileRecordOwnerStore({ file })` from `glove-foundry` keeps claims on disk. `await recordOwnershipOf(call, [{ app, id }], stamps?)` → `"mine" | "others" | "undetermined"` (stamps from `recordStamp(call)` are the fallback for unclaimed records; a failed claim leaves the record undetermined).
- MCP: `mcp: { entry, redact: { search_mail: (result, { call }) => … } }`; bridged tools are `read` with `readOnlyHint`, else `write`.
- Mesh: `defineAgent({ mesh: { link: (self, peer) => undefined | { access } } })`; `{ access: {} }` is talk only.
- Client: `client.spawnChild(parentId, options)`, `client.setChildAccess(childId, { access?, memory?, instructions? })`, `client.reports(agentId, status = "pending")`, `client.ledger({ instanceId?, uid?, limit? })`.
- HTTP (also under `/v1`): `POST /api/agent-instances/:id/children`, `PUT /api/agent-instances/:id/child-access`, `GET /api/agent-instances/:id/reports?status=pending|resolved|dismissed|all`, `GET /api/ledger?instance=&uid=&limit=` (404 without a ledger). Errors map to the `RequestError` status, else 400.

## 12. Client and HTTP API

```ts
import { createFoundryClient } from "glove-foundry/client";
import type { FoundryRoutes } from "./.foundry/routes.js";

const foundry = createFoundryClient<FoundryRoutes>({ baseUrl: "http://127.0.0.1:4141" });
const agent = await foundry.agent("support").create({ workspaceId: "acme", context: { company: "Acme" } });
const conversation = await foundry.createConversation(agent.id);
const run = await foundry.send(agent.id, conversation.id, "Where is order 1042?");
const done = await run.wait({ timeoutMs: 120_000 }); // wait() gives up after 60 s by default
// also run.cancel(), run.steer(text), run.events()
```

agent(route).request(...) posts to /api/agents/:route/runs and needs agentId,
conversationId and workspaceId as well as a string message; prefer send().

Native endpoints (selection): GET /health, /health/detailed, /api/manifest,
GET|POST /api/agent-instances, PATCH /api/agent-instances/:id,
GET|POST /api/conversations, GET|POST /api/conversations/:id/messages,
PATCH /api/conversations/:id, GET /api/runs, GET /api/runs/:id,
POST /api/runs/:id/cancel, POST /api/runs/:id/steer, GET /api/events (SSE with
Accept: text/event-stream), GET|PUT|DELETE /api/installations, GET /api/approvals,
POST /api/approvals/:id, /api/workspaces/:id/entries|inbox|tasks|environment,
/api/playbook-subscriptions, /api/activations, /api/transmissions,
POST /api/transmissions/:routeId/fire, /api/accounts, /api/routes, /api/bindings,
/api/application-connections, /api/capabilities, /api/surfaces.
Terminals, caches and vaults: GET /api/terminals (?agentId, ?conversationId, ?status),
POST /api/terminals/find ({ token }), GET /api/terminals/:id, POST …/:id/{read,acts,
files,close,withdraw}, GET …/:id/{stream,files/:file}; GET|POST /api/caches/:agentId,
GET|DELETE …/:cache, POST …/:cache/{query,write}; POST /api/vaults/:owner/:method and
GET …/events (403 without requestAuthorization). Client: foundry.terminals,
foundry.caches, foundry.vault(owner). send(…, { sender }) says who wrote a direct message.
Automation API: POST /v1/runs, GET /v1/runs/:id, GET /v1/runs/:id/events,
POST /v1/runs/:id/stop, POST /v1/runs/:id/steer, GET /v1/capabilities,
GET /v1/approvals, POST /v1/approvals/:id.
JSON bodies are limited to 1 MB by default (413 when exceeded); raise
server.messageBodyBytes for media. Runs (without a runQueue that lasts), events and
approvals the data adapter doesn't keep are held in the Foundry process's memory and
are lost on restart; /health and /health/detailed
return 200 when ok is true and 503 with the same body when it is false
(client.health() returns the body either way). Activations are read-only over HTTP.
Installing an unknown id returns 400.

## 13. OpenAI-compatible endpoints

GET /v1/models lists instances (id = instance id). POST /v1/chat/completions and
POST /v1/responses support streaming and image input. model = an instance id, or a
definition route that has exactly one instance (otherwise 404); instances are never
created implicitly. Continue a conversation by sending the same user,
conversation_id, or x-foundry-conversation-id header (returned on every response);
without one, each request starts a new conversation. On a new conversation the
prior messages in the request are folded into the first turn; on an existing one
only the latest user message is sent because Foundry holds the history (so the
agent needs a durable store). Responses carry no usage block. Tools run server-side inside Foundry; client-sent
tools, sampling parameters and previous_response_id are ignored, and the developer
role is rejected.

## 14. Approvals and steering

A Glove tool with requiresPermission: true (or a function of its input), or an
outbound transmission with requiresPermission, pauses the run on an approval
record: status pending | approved | denied | expired | cancelled; identity = instance
+ conversation + run + tool + serialized input; fails closed (deny) on expiry,
cancellation or channel loss. A decision is saved for that tool and input; with
rememberPermission: false on the tool it counts for one call, and the same call
made again asks again. With a data adapter that stores approvals and
events (FileFoundryDataAdapter and MemoryFoundryDataAdapter do), approvals are
durable: the run waits defineApplication({ approvals: { waitMs } }) (default 60 s)
and then suspends, the approval stays open expiresAfterMs (default 7 days), and a
later decision resumes the run at the tool call that asked. Without one they are
held 5 minutes in a temp directory of the Foundry process and do not survive a
restart. The mechanism does not engage if defineAgent supplies its own displayManager. Resolve with
client.approvals({ runId, status: "pending" }) and client.resolveApproval(id,
"approve" | "deny"), the /api/approvals or /v1/approvals routes, or the inspector.
Steering (handle.steer(message), /api/runs/:id/steer, /v1/runs/:id/steer, WebChat
Redirect) is interrupt-and-restart: cooperative cancel, a wait (at most 10 s) for
the cancelled run's process to finish unAbortable tools and cleanup, then a
replacement run in the same conversation with lineage. It never injects text mid
side effect. A press on a terminal still counts: calls that a cancelled or
steered run hadn't begun are made by the conversation's next run.

## 15. Inspector and observability

glove foundry dev serves the inspector at the server URL: Overview, Agents,
definition and instance pages, Chat (WebChat over exact stored transcripts, with
attachments, Stop and Redirect), Runs (filters in the URL: ?status=&source=&q=),
a run opened like browser DevTools (Network: each model request with the system
prompt, messages, runtime context/memory and tools it was sent, and each tool
call with input, result and approval; Console: levelled log; Context: what the
agent had; Summary; URL state ?tab=&item=&pane=), Automations, Integrations,
Workspaces. ⌘K search, j/k navigation, 1-4 run views, c to start a run. Events stream from /api/events;
custom sinks use defineSubscriber or a FoundryObservabilityAdapter. Use
controls.emit({ type, data }) for safe work notes; never emit secrets or hidden
reasoning. The event envelope carries the definition id and run id (not instance,
conversation or workspace ids). Only outbound transmission payloads are redacted by
default — tool results and model text are stored as-is. A custom
FoundryObservabilityAdapter can be supplied only when hosting FoundryRuntime in code;
the CLI uses the in-memory adapter.

## 16. Persistence — four separate boundaries

1. Foundry runtime data: bring your own FoundryDataAdapter over your database
   (PostgreSQL reference: examples/foundry-postgres). The bundled ones are simple
   defaults, not the production choice: MemoryFoundryDataAdapter in dev and tests;
   FileFoundryDataAdapter({ file, agents?, conversations?, subscriptions? }) for
   development and one small host — one JSON file, advisory lock + atomic rename.
2. Conversation transcripts: the agent store / application conversationStore.
   A plain MemoryStore starts empty on every run (each run creates it again), and
   GET /api/conversations/:id/messages then reports persisted: true with no
   messages — persisted only means a store factory exists. Minimal durable store
   for one host:

```ts
// lib/file-store.ts
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { MemoryStore, type Message } from "glove-core";

export class FileStore extends MemoryStore {
  private constructor(id: string, private readonly file: string) { super(id); }
  static async open(id: string, directory = ".data/transcripts"): Promise<FileStore> {
    await mkdir(directory, { recursive: true });
    const store = new FileStore(id, join(directory, `${encodeURIComponent(id)}.json`));
    const saved = await readFile(store.file, "utf8").then(JSON.parse, () => [] as Message[]);
    await MemoryStore.prototype.appendMessages.call(store, saved); // restore without re-saving
    return store;
  }
  override async appendMessages(messages: Message[]): Promise<void> {
    await super.appendMessages(messages);
    await writeFile(`${this.file}.tmp`, JSON.stringify(await this.getMessages()));
    await rename(`${this.file}.tmp`, this.file);
  }
}
```
   Use a database-backed StoreAdapter for several hosts. (glove-sqlite is deprecated.)
3. Structured memory: glove-memory adapters, e.g. createSqliteMemoryAdapters({ file,
   namespace, schema }) from glove-memory/sqlite (Node 22.13+).
4. Working-environment files: foundryDataEnvironmentPersistence or a persistent Vfs.
Persisting one does not persist the others. The run queue is in memory unless
defineApplication has runQueue: () => new SqliteAdapter({ dbPath }) (any
SignalQueueAdapter of Station's; station-adapter-sqlite). Then waiting runs go on after
a restart, in order and under their own ids. A run that was at work has failed, or is
tried again under its id when execution.maxAttempts allows it: look at its status
before sending the work again. Only the execution daemon opens it (the runtime
itself in single-process mode); one runtime per queue. Activations are
reconstructed on startup; interrupted live runs are never resumed.

## 17. Application, config and security

defineApplication({ name, data, conversationStore, runQueue, accounts, routes, bindings,
requestAuthorization, provisioner, approvals, mesh, owner, sender, shownAs,
terminals, caches, vault, factories, accountSessions, mcpAdapter, services, daemon }).
defineConfig({ agentsDir, applicationFile, server: { host, port, messageBodyBytes, onUncaughtError },
execution: { mode, threads, ownProcess, pollIntervalMs, maxConcurrent, maxAttempts, retryBackoffMs },
observability: { maxEvents }, branding, factories, registries, strictFileRoutes }) — unknown keys are
rejected. execution.mode is "process-per-run" (default: a process for each run,
maxConcurrent 5) or "single-process" (runs share up to `threads` threads of
Foundry's process, default cores - 1, maxConcurrent 100; threads: 0 = Foundry's
own thread; ownProcess: ["route"] = agents that still get a process per run).
/health says which in runs { mode, threads?, ownProcess? }.
An error that nobody catches (a timer, an unawaited promise, a socket without an
"error" listener) fails only its run ("Uncaught error: ..."), reopens only its
connection, and otherwise (module-level timers and shared clients) is logged while the
server goes on: event runtime.uncaught-error, data { where, id?, error, detail, times },
uncaughtErrors { count, lastAt } in /health.
server.onUncaughtError: "exit" ends the server with code 1 instead of "continue" (the
default of glove foundry dev/start) after any of these but a run's. An embedded
FoundryRuntime leaves its process alone until config.server.onUncaughtError is set. A
native crash, running out of memory or, with threads: 0, an endless loop still ends or
blocks everything: use ownProcess for such agents.
With "single-process", process.exit() still ends only its run, but
long computing without await holds up runs on the same thread, module state
stays between runs (glove foundry dev therefore restarts for any changed source file),
and process.chdir()/signal handlers don't work in a run.
Environment files: .env is loaded before .env.local and an already-set
variable is never overwritten. Run one runtime per data store: two runtimes on the
same store arm every schedule twice. Foundry binds to loopback by default and refuses a non-loopback
host unless requestAuthorization ({ identifier, challenge, authorize(request) =>
Effect<boolean> }) is supplied; the typed client sends matching headers via
authorization: { identifier, headers }. Put TLS and rate limits in front.
glove foundry start runs without watching.

## 18. Terminals and caches

```ts
// foundry.application.ts
export default defineApplication({
  data: new FileFoundryDataAdapter({ file: ".data/foundry.json" }), // keeps the terminals too
  terminals: { url: ({ token }) => `https://app.example.com/t/${token}` },
  caches: new FileCacheStore({ directory: ".data/caches" }),        // glove-caches/file
  owner: (agent) => agent.workspaceId,                               // this is the default
});
// agents/<route>/agent.ts
export default defineAgent({ /* … */ terminals: true, caches: true });
// the route the links lead to, e.g. app/t/[token]/[[...path]]/route.ts
const handler = createTerminalHandler({                              // glove-foundry/terminals
  foundry, // the runtime or a client
  access: async ({ request, terminal }) => {
    const user = await currentUser(request);                         // yours
    if (!user) return { access: "sign_in", signInUrl: "/sign-in" };
    // Only outside: false makes somebody the person the agent works for.
    return { access: "full", by: { id: user.id, name: user.name, outside: user.id !== terminal.ownerId } };
  },
});
```

An agent writes <terminal> … </terminal> (YAML) in a reply, or calls
glove_terminal_open. One screen has inputs and buttons, in one tab or several, and
rows from the agent's caches. It is answered once, whenever somebody gets to it; the
answer wakes the conversation that opened it. An answer by the owner is their word.
An answer by anybody else is information, never permission: standing approvals and
grants are asked again in all the work it starts. Expiry wakes nobody.
A run's text has the link where a terminal stands. terminals also takes
{ templates, inReplies, describe, speaker, scope: "agent" | "conversation" }; use
"conversation" when one instance talks with several people. Files, secret inputs,
saved templates, icons and backgrounds need files, keepSecret, savedTemplates,
icons and backgrounds in the application.
A cache is defined by the agent (or runtime.caches.define) with tables, a key and
saved queries; writes are conditional and all-or-nothing; open terminals show a
change at once. Changing the design means the next version with steps.
A playbook on cacheTransmission follows changes: match: { event: cacheChangedEvent,
predicate: { definition: cacheChangePredicate, parameters: { cache, table, op, field
} } }, every parameter optional. A playbook runs at most once in a chain of events, so
two can't set each other off for ever.
Details: https://glove.dterminal.net/foundry/docs/terminals and https://glove.dterminal.net/docs/terminals.

## 19. Vault

```ts
export default defineApplication({
  data,                                                             // one that every process shares
  requestAuthorization,                                             // without it no vault is served over HTTP
  vault: {
    store: new FileVaultStore(".data/vault"),                       // glove-vault/file
    executor: { folder: ".data/executor", keyService: true },       // a process of its own
    tools: [payInvoice],                                            // vaultTool / markTool
  },
});
export default defineAgent({ /* … */ vault: true });                // or { http, sign, waitMs, tools }
```

The agent sees titles, never values. It passes { "$vault": "vlt_…", "field": "…" }
in a tool call; the executor puts the value in, checks the destination and takes it
out of the result. Each use is asked of the owner: once, for this task, or always.
A standing yes covers only work the owner started, scheduled work included unless
something from outside had a part in setting the schedule up; work begun by an event,
an outsider's answer or another person's message asks again. A prompt answered after
the run has ended is told to the conversation as an event.
The owner's side is foundry.vault(owner), or createVaultHandler + createVaultClient
from glove-vault/http in a browser. A typed "yes" to the agent releases nothing.
Websites: a tool in vault.tools types the password into the page (/docs/vault#browser), and hideWhile: "[data-vault]" on the browser hides the page from the agent meanwhile.
Details: https://glove.dterminal.net/foundry/docs/vault and https://glove.dterminal.net/docs/vault.

## 20. Who wrote

owner(agent) is whom an agent works for (default: the workspace id). An event that
arrives counts as from outside, unless sender({ route, account, agent, eventId,
eventName, threadKey, event }) returns the owner's id: then its text is the owner's
own words. Answers on a terminal say who answered through access. send(…, { sender })
does the same for a direct message; left out, it is the owner. What came from outside
stays marked in every run, delegation, message and schedule that follows from it.
Details: https://glove.dterminal.net/foundry/docs/approvals#who-wrote.

## 21. Factories: agents in YAML

```yaml
# agents/support/factory.yaml -> definitions support/desk and support/bug-writer
models:                                  # names for createAdapter options, or { from }
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }
defaults: { model: balanced }            # for agents that don't have the field themselves
agents:
  desk:
    description: A support agent for one company
    systemPrompt: You are support for {{context.company}}.
    tools: [find-ticket]                 # always-on, tools/find-ticket.tool.ts
    components: [gmail]                  # can be installed, apps/gmail.app.ts
    installations:                       # what a new agent starts with
      - { app: helpdesk, config: { queue: billing } }
    playbooks:
      - name: new-tickets
        transmission: tickets            # belongs to the app helpdesk
        match: { event: ticket-created }
        directives: [{ action: answer, instruction: Draft an answer. }]
    schedules:
      - { name: morning, cron: 30 8 * * 1-5, message: Say which tickets matter today. }
    durableSubagents: { bug-writer: { agent: bug-writer } }
    stages:                              # in order; context.stage is the current one
      welcome:
        systemPrompt: Find out how this company does support.
        until: You know who their customers are.   # gives the agent the tool next_stage
        goals: { program: { goals: [{ key: company, title: Know the company, objective: Learn enough to answer its customers, items: [{ key: customers, label: Who the customers are }] }] } }
      everyday: {}
  bug-writer:
    description: Files one clear issue for each bug
    systemPrompt: Check that nobody has reported it yet, then file it.
    tools: [find-ticket, file-issue]
```

- Names are ids in the factory's folder; a path (./ or ../) names a file elsewhere.
- { from: ./prompt.md } is a text; { from: ./hours.ts, export: turns } is an export.
  A function is the field's resolver, (agent, context) => value.
- Places in texts: {{context.x}}, {{agent.name}}, {{conversation.context.x}},
  {{installations.<id>.config.x}}, {{workspaceId}}, with {{context.x ?? fallback}}.
  A missing one without a fallback fails the run.
- env lists the variables a factory takes, like ENV in a Dockerfile:
  env: { HELPDESK_KEY: , MODEL: claude-sonnet-5-6, REGION: { optional: true } }. It gets
  what foundry.config.ts gives it, factories: { <folder>: { env: { HELPDESK_KEY:
  process.env.HELPDESK_KEY } } }, or its defaults, and nothing else that Foundry has: its
  code doesn't find Foundry's other variables in process.env. {{env.MODEL}} works in any
  value of the file (in quotes when the value begins with it). Never put a key in a prompt
  or in an installation's config. model: { provider, model } uses Foundry's own key.
  In single-process mode too, but a file that two factories load is loaded once there: read
  process.env in functions, not at the top of the file. check warns of a variable that a
  factory's code reads and that isn't in its env.
- Registries have apps, tools, MCP servers, transmissions, events, predicates and actions
  that belong to no agent: host:github is host/apps/github.app.ts of the project. Others go
  into foundry.config.ts by name, registries: { host: "./registry", acme: { from:
  "@acme/registry", env: { GITHUB_KEY: process.env.GITHUB_KEY } } }, and give acme:github.
  A folder has Foundry's environment; a package gets its env and nothing else. The package
  has *.tool.js, *.app.js … in tools/, apps/ …, at its top or where "foundry": {
  "registry": "./dist" } in its package.json says, and glove-foundry in peerDependencies.
  Accounts stay on the agent. Where a registry lacks what it names, a factory can't be used.
- factory.yaml at the project's root needs no agents directory. Its agents are desk, not
  support/desk, its variables are factories: { ".": { env } }, and tools/, apps/ … at the
  root are its own. A file in host/tools is the project's: every factory can name it.
- A factory that can't be used stops nothing else: its agents rest and say why. With no
  agent left, Foundry doesn't start. Agents whose definition was renamed or deleted rest
  too, and go on when there is one with that name again.
- While Foundry runs: defineApplication({ factories: { folder, code? } }), then
  glove-foundry add <folder> [--check] [--env NAME[=value]] / list / remove <name>,
  client.addFactory({ name, files, env? }) / checkFactory(…) / removeFactory(name) /
  factories(), or PUT [?check=true] / DELETE / GET /api/factories[/:name]. Checked in full
  first; the same name replaces, and keeps the variables that are left out. Without code: true it brings YAML and texts only.
- A stage's tools, skills, subagents, delegates, memory, schedules and playbooks add
  to the agent's; its model, maxTurns, goals and builtins replace them. next_stage is
  refused until the stage's goals are settled. configureAgent can set context.stage.
- defineAgent has installations: [install(app, config)] too. createAgent without
  installations gives a new agent those; installations: [] gives it none.
- Without foundry.application.ts, glove foundry dev keeps agents and conversations in
  .foundry/data. With one, give it data: new FileFoundryDataAdapter({ file }) and
  conversationStore: fileConversations({ directory }), or a database: without data they are
  in memory. package.json needs "type": "module".
- loadFactory(path) and FactoryError are exported from glove-foundry/factories.

Details: https://glove.dterminal.net/foundry/docs/factories and https://glove.dterminal.net/foundry/docs/factories/spec

## Goals, facts, and form preparation

Foundry exposes typed lazy goals, facts, forms and contextProviders fields, either
in defineAgent or as agent.ts named exports. defineGoals/defineFacts/defineForms
are pure configuration helpers; native runners own behavior. Execution hooks get
ctx.goals/ctx.facts/ctx.forms handles. Conversation scope is default; scope:
"instance" shares explicitly. foundryGuidanceSubject derives the same ownership
key outside assembly. A goal program seeds only absent state; later revision is
native CAS with a reason. Registries expose forms without starting all of them.
facts.preparationAgent is a separate built runnable with its own scoped store;
goals/forms preparation supplies rule and eligible callbacks. Foundry constructs
the native shared preparer and rejects subject mismatches or missing agents.
contextProviders resolves a list of native read-only providers, re-read each model
iteration and removed on cleanup. glove-memory/sqlite now includes durable goals,
facts and forms. Facts serialize per database through a separate OS-owned SQLite
lock while saves commit independently. Use local volumes, not network filesystems.
The inspector guidance card shows metadata from the latest observed run, not a
live database view. See /foundry/docs/guidance and the guided-intake example.

Dynamic goals are exported by glove-memory/goals (glove-memory 1.2.0+), not a
standalone glove-goals package. Shared evidence is glove-facts 0.1.0+.
Use useGoalRunner/useFormRunner from glove-memory/tools to mount workflow tools
on a conversational Glove runnable. useFacts from glove-facts mounts record_fact;
imports alone do not mount tools. Scope fact storage by subject and context.
With glove-core >=4.0.0, goals/forms/pinned context append live transient user-role
snapshots at the model-input tail before each iteration, leaving system prompt
and saved history unchanged. Runnable proxies forward addContextProvider and
getRuntimeContext; runtime_context subscriber events expose resolved snapshots.
Realtime voice refreshes silently at start/after tools; external changes require
await realtime.refreshContext(). Voice sessions retain superseded snapshots.

new FactPreparation(facts, { agent: preparationAgent }) enables preparation.
Supply a dedicated built IGloveRunnable with its own scoped conversation store
and the application's tracing subscribers. The library appends submit_preparation
once at first use and runs processRequest, preserving tool execution, model
usage and persisted history. Do not use a direct ModelAdapter call or the
conversational agent itself. Without a preparation agent, capture and ordinary
workflow operations remain available and automatic preparation is disabled.

Pass preparation: { preparer, rule, eligible? } to the goals/forms runner.
Host rules allowlist requirements, schemas/evidence policies validate proposals,
and ordinary goal/form commits remain authoritative. One fact can support both
consumers. Corrections flag existing work for review. Capturing a fact alone
does not trigger all workflows; preparation runs on starts/relevant commits,
before mounted turns, or explicit runner.prepare(). Production adapters must
preserve evidence receipts and prepared-form recovery state.

Use Foundry’s lazy goals, facts, forms and contextProviders fields for native
guidance assembly. Browser/sandbox capabilities use explicit configure mounts;
they do not add browser or sandbox fields to agent definitions. Detailed workflow skill:
https://github.com/porkytheblack/glove/blob/main/.claude/skills/glove/references/memory-and-workflows.md#goals-facts-and-form-preparation



## Browser and sandbox mounts

The optional glove-execution package provides mountBrowser(agent, { adapter })
and mountSandbox(agent, { adapter }). glove-core has no browser/sandbox dependency.
Station adapters live in glove-execution/station. Mount explicitly in configure;
register generic context.onCleanup teardown immediately after acquiring resources.
Browser scripts use execute_browser and sandbox scripts use execute_sandbox.
Page evaluation is separate from workflow scripting. Screenshots reach the model
as native images after tool results. Retained scopes grant resource IDs across runs;
script variables are run-scoped.

Runnable example: https://github.com/porkytheblack/glove/tree/main/examples/foundry-operator
Guide: https://glove.dterminal.net/foundry/docs/browser-and-sandbox

Operator runs locally on port 4243 with OpenRouter, Station, Steel profiles and a Docker
workspace. Human sign-in belongs to the user; Telegram sign-in has not been verified
end to end. Messaging actions require user direction in the application prompt. Port 3000 sandbox services preview through a separate-origin GET bridge.
No host keys, folders or Docker socket are mounted into the sandbox.
Foundry owns one managed local Station daemon for agent jobs and optional resources.
Configure application.daemon with stationDaemon({ stationId, resources, onReady })
from glove-foundry/station. The resource factory runs once inside that daemon and
returns optional browser and sandbox adapters. Agent capabilities still use mounts.
The private onReady connection is { url, stationId, token }; Station 3 requires
operator/admin scope for this resource API. Never expose it in prompts, manifests,
telemetry or frontend code. Programmatic setup with a daemon adapter supplies
applicationFilePath so the managed process can load the resource factory.
Factories release partially acquired resources if they throw before returning;
Foundry owns successfully returned providers through shutdown and startup failure.
runtime.stop() lets runs finish for about 5 s, then waits up to 5 s for the data adapter
to store what they left (else a runtime.stop.write-timeout event): await it before exiting.
Omit daemon for jobs only, or return only browser or sandbox. Each runtime owns
one local Station. Memory defaults to the agent conversation; cross-scope recall,
checkpoint policy and eager/lazy resource acquisition belong to the application.
Operator selects a native defineMemory profile with SQLite context, episodic, entity
and resource adapters, scoped per workspace/instance/conversation. Pinned unfinished
tasks and preferences refresh before each model iteration. Exact current requests
are re-injected independently of compaction; summaries preserve outcomes, constraints,
uncertainty and next actions. The store persists native tasks and inbox items and
measures current context pressure separately from cumulative usage. verify:memory
tests real-model memory writes and recall after forced compaction in an isolated
conversation, without modifying the user's pinned memory.
