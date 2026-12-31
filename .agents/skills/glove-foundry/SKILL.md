---
name: glove-foundry
description: Build agent systems with Glove Foundry instead of hand-rolling the infrastructure around agents — persisted agent instances per user or tenant, conversations, installable tools/apps/MCP, schedules, sleep and spawn, inbound channels (Slack, email, tickets, webhooks) with transmissions and playbooks, approvals and steering, a typed client, REST and OpenAI-compatible APIs, working environments, multi-agent composition, factories (agents written in YAML), terminals, caches and the inspector. Use when a project has foundry.config.ts, foundry.application.ts, agents/**/agent.ts or agents/**/factory.yaml, imports glove-foundry, or needs many agents, background work, inbound events or an agent API. Pair with the glove skill for harness primitives and the kuiper skill to deploy.
---

# Glove Foundry

Glove gives you the primitives of one **harness** (loop, tools, context, state, workspace, surface, team). Foundry turns harnesses into a running **system**: many agents from one definition, acting on their own time, woken by the outside world, overseen by people and callable by other software. Kuiper then runs that system in **production** (see the `kuiper` skill).

Every agent Foundry runs is still a normal glove-core agent: tools, memory, MCP, REPLs, voice and every other Glove package mount the same way inside Foundry as outside it (see the `glove` skill).

Docs: https://glove.dterminal.net/foundry/docs · Tutorial: https://glove.dterminal.net/foundry/docs/tutorial · Condensed reference: https://glove.dterminal.net/foundry/llms-full.txt · Canonical example: https://github.com/porkytheblack/glove/tree/main/examples/foundry-agent

## The mental model

| | Lives in | What it is |
| --- | --- | --- |
| **Definition** | code: `agents/<route>/agent.ts` | What an agent of this kind *can* assemble: model, prompt, tools, catalogue, memory, schedules. The file path is the id. |
| **Instance** | data: `FoundryDataAdapter` | One persisted agent: `{ id, definitionId, workspaceId, name?, description?, context, installations, playbooks }`. Created by your app, the API, a seed, or a subscription when an event arrives. |
| **Conversation** | data | A durable thread owned by one instance. An instance can own many. One run at a time: later runs wait their turn, and inbound events or delegation updates join the running turn. |
| **Run** | a fresh child process (or, with `execution.mode: "single-process"`, a shared thread) | One message processed by a Glove assembled **from scratch** out of the definition, the instance and the message. Instance edits apply on the next message without a deploy. |

Consequences you must design for:

- **Anything held only in memory dies with the run.** `new MemoryStore(...)` as a `store`, in-memory memory adapters, module-level variables and `MemoryFoundryDataAdapter` writes made by tools do not survive to the next message. (In single-process mode a later run on the same thread may still find them. Never count on it: which thread a run gets, and how long it lives, is Foundry's choice.) Persist the four boundaries below.
- **Where runs execute is a setting, not a design.** By default each run gets a new process. `execution: { mode: "single-process" }` in `foundry.config.ts` runs everything in one process on a few shared threads: runs start in milliseconds and hundreds fit in the memory of a few. Choose it for many runs that mostly wait. There, code that computes for long without awaiting holds up its neighbours (name such agents in `execution.ownProcess`), and module variables outlive the run, so write definitions that keep no state in modules and they work in both. Details: `packages/glove-foundry/docs/execution.md`.
- **Code identity comes from filenames; runtime identity is data.** Never add an `id` to a file-routed definition and never repeat string ids for code relationships; pass imported values (`install(helpdesk)`). String ids belong to instances, conversations, runs, accounts, routes, bindings and HTTP/database boundaries.
- **Composition makes things available; installation mounts them.** `composeAgent(...)` lists shared tools, apps and MCP servers an instance *may* install. Tools every instance needs go in `defineAgent`'s `tools`.

## Agents are data

A definition is not an agent. It is everything a kind of agent *can* be, like a server-rendered page that renders whatever props it gets. The agents are instances, and who each one is lives in data: `name`, `description`, `context`, `installations` and `workspaceId`. Adding an agent, renaming it or giving it an app is a write, never a deploy.

- **Never one definition per agent.** `agents/sales-outbound/` next to `agents/inbox-manager/` means nobody can make a new one without a deploy. Write one `bot` definition; each bot is an instance.
- **Never put names, jobs or per-user settings in code** (a prompt that says "You are Sales Outbound", a constant, an env var per customer). Put them on the instance and read them in resolvers.
- **Branch on instance data, not ids**: `ctx.agentInstance.context.routines`, never `ctx.agentId === "maya-inbox"`.
- **Seed known agents with `defineAgentInstance`; create the rest at runtime.** Describe a person's agents as plain data in `lib/`. Seed a demo or fixed account with `defineAgentInstance(importedDefinition, data)` in the data adapter (`agents: [...]`, `conversations: [createConversation(instance, …)]`; written only when the id is missing). Create everyone else with `createAgent(route, data)` when they sign up: the route string belongs at the HTTP boundary, an import everywhere else.
- **Agents can change their own data with a tool.** A `take_job` tool writes `name` and `description` with `ctx.data.putAgent(...)`; your app does the same with `configureAgent(id, { name })`.
- **A workspace is a tenant** (a person, a team, a company). Agents in one share workspace entries, and with `mesh` they are peers. A conversation carries data too (`conversation.context`, such as the members of a group chat).
- **Split definitions only by what an agent can do or must load**: a voice front with its own `run`, a worker that loads a sandbox SDK, a read-only agent whose tools must never mix with acting ones. Even then, every agent of that kind is an instance.

Docs: https://glove.dterminal.net/foundry/docs/agents-are-data

## The five parts Foundry adds

| Part | Question | Foundry's answer |
| --- | --- | --- |
| **Identity** | Whose agent is this? | One definition in code, many instances in data, each with its own conversations, context, installed capabilities and workspace. |
| **Time** | When does it act? | Schedules, sleep, spawn and background work are built-in agent tools. Schedules and sleeps are durable activations; spawned and background work is a run, which outlasts a restart only with a `runQueue` that lasts. |
| **Arrival** | What wakes it up? | Transmissions turn Slack, email, tickets or webhooks into typed events; playbooks route them; subscriptions create the instance if none exists. |
| **Oversight** | Who keeps it in check? | Permission-gated tools become stored approvals a person decides from a link (a late decision resumes the run), running work can be steered, the inspector shows every run, model call and tool call. |
| **Access** | How does other software call it? | A typed client, REST, an async run API and OpenAI-compatible endpoints, all writing into durable conversations. |

## Before you build it, use this

| If you're about to write… | Use | API |
| --- | --- | --- |
| a factory that rebuilds the agent per request from a switch over tenants | Definitions with resolvers | `export default defineAgent({ model: () => …, systemPrompt: (_agent, ctx) => …, tools: (_agent, ctx) => … })` |
| a config format and a loader that turns it into agents | Factories | `agents/<folder>/factory.yaml` with the fields of `defineAgent`, then `npx glove-foundry check` |
| onboarding flags that switch prompts and tools | Stages of a factory | `stages: { welcome: { systemPrompt, goals, until }, everyday: {} }` → the agent moves on with `next_stage` |
| a definition per agent, or an agent's name in its prompt | Instances as data | `createAgent(route, { workspaceId, name, description, context, installations })` · `configureAgent(id, { name })` |
| an agents-per-customer table and lookup | Instances | `client.agent(route).create({ workspaceId, context })` · `defineAgentInstance(definition, { … })` |
| thread tables and message routing | Conversations | `client.createConversation(agentId)` · `client.send(agentId, conversationId, text)` · `client.conversationTranscript(…)` |
| per-customer feature flags around tool lists | Installable capabilities | `defineSharedTool` · `defineApp` · `defineMcp` + `install(definition, config)` / `client.install` / `PUT /api/installations` |
| coordination tables between agents | Shared work | `glove_foundry_workspace` · `glove_foundry_tasks` · `glove_foundry_shared_inbox` · `glove_foundry_environment`; `compareAndSetWorkspaceEntry` for optimistic writes |
| serialising runtime state yourself | Data adapters | bring your own `FoundryDataAdapter` over the project's database (PostgreSQL reference: `examples/foundry-postgres`) · `new FileFoundryDataAdapter({ file })` is only the simple default: fine for development and examples, not the production choice |
| cron jobs and a job queue that call your agent | Schedules | `defineSchedule({ name, timing: { kind: "cron", expression, timezone? }, message })` returned from `schedules`; agents use `glove_foundry_schedule` |
| "check back later" state and a timer | Sleep | `glove_foundry_sleep({ kind: "for", duration: "20m", message })` — never `setTimeout` |
| fire-and-forget promises that die with the request | Spawn and background | `glove_foundry_spawn` · `glove_foundry_background` |
| a reminders CRUD API for the agent | Schedule management | `glove_foundry_schedules({ action: "list" \| "update" \| "pause" \| "resume" \| "cancel" })` |
| a webhook handler and an API client per channel | Transmissions | `defineTransmission({ account, inbound, outbound })` (Effect Schema types) |
| polling loops and socket clients you keep alive | Applications and connections | `defineApp({ inbound, outbound, connections })` · `defineConnection(…)` |
| an MCP client per user with their token, all its tools in context | Apps backed by MCP | `defineApp({ mcp: { entry, auth: (session) => headers, tools: (tool) => "allow" \| "ask" \| "hide" } })` installed with `accountId`; reads as functions with `defineRepl({ programmaticTools: { select: ({ apps }) => …, keepDirect: false } })` |
| an accounts table Foundry should read, and routes that vanish on restart | Your account store | `defineApplication({ services: Layer.mergeAll(Layer.succeed(AccountDirectory, …), fileTopologyStore(file), memoryEventStore) })` |
| a dispatcher deciding which agent handles which event | Playbooks | `composePlaybook({ transmission, match, directives })` returned from `playbooks` |
| onboarding code that creates an agent before its first message | Subscriptions | `client.putPlaybookSubscription(…)` / `PUT /api/playbook-subscriptions` (singleton, per-thread, per-event, existing, custom provisioning) |
| waking an LLM agent to read every event | Inbound triage | `classifyInbound(…)` · `classifierPredicate(…)` from `glove-classifier/foundry` |
| a page with a form or buttons for an agent's question, and code that finds the right conversation again | Terminals | `defineApplication({ terminals: { url } })` + `terminals: true` · serve links with `createTerminalHandler({ foundry, access })` from `glove-foundry/terminals` |
| tables for the records an agent keeps, and screens over them | Caches | `defineApplication({ caches: new FileCacheStore({ directory }) })` + `caches: true` · playbooks with `caches: [{ cache, write }]` · `cacheTransmission` to follow changes |
| passwords or keys in a prompt, a tool that takes a pasted key, an env var per person | The vault | `defineApplication({ vault: { store, executor: { folder } } })` + `vault: true` · `vaultTool` / `markTool` for tools of yours |
| a check of who an inbound message is from before the agent may act on it | `owner` and `sender` | `defineApplication({ owner: (agent) => id, sender: (arrival) => id })` |
| an approvals table and a pause/resume flow | Approvals | `requiresPermission` on a tool or outbound transmission → `client.approvals({ status: "pending" })` + `client.resolveApproval(id, "approve" \| "deny")` |
| cancel-and-resend logic that races the old run | Steering | `handle.steer(message)` · `POST /v1/runs/:id/steer` |
| an admin dashboard and a debug chat | Inspector and WebChat | `glove foundry dev` → http://127.0.0.1:4141 |
| log scraping to reconstruct what an agent did | Event stream | `GET /api/events` (SSE) · `defineSubscriber(…)` · `ctx.emit({ type, data })` |
| a hand-written HTTP client for your agent service | Typed client | `createFoundryClient<FoundryRoutes>({ baseUrl })` from `glove-foundry/client` |
| an adapter so chat UIs can reach your agent | OpenAI-compatible API | `POST /v1/chat/completions` · `POST /v1/responses` (`model` = instance id) |
| a job-status API around your agent | Run API and REST | `POST /v1/runs` · `GET /v1/runs/:id/events` · `/api/*` |
| auth middleware in front of every route | Request authorization | `defineApplication({ requestAuthorization: { identifier, challenge, authorize } })` |
| a chat agent that queues jobs for worker agents and polls for results | Delegates (layered agents) | `delegates: [{ agent: "coder", description }]` → `glove_foundry_delegate` / `glove_foundry_reply`; workers get `glove_foundry_ask`; results come back to the conversation |
| workers an agent owns that keep their identity, memory and files across tasks | Durable subagents | `durableSubagents: { research: { agent: researcher, inherit } }` → the same delegate tools plus `glove_foundry_message`; Foundry creates the worker on first use |
| agents that already exist as instances messaging each other | Glove Mesh, hosted by Foundry | `mesh: true` (or `{ peers, waitMs, mount }`) → `glove_mesh_list_agents` / `glove_mesh_send_message({ to: instanceId, content })`; the recipient's final reply comes back as a `<mesh-message status="replied">` |
| a second, limited copy of an agent that talks to someone else for its owner, with an approvals flow back to the owner | Child instances and reports | `runtime.spawnChild(parentId, { access: { create_event: "mine", list_events: { read: "all" } } })` → the child reports with `glove_foundry_report`, refused calls are reported too; `runtime.listReports(parentId)` |
| per-user permission checks and an audit table inside every tool | Actor, access dials, redact, ledger | `call.actor` · `access: "read" \| "write"` · `redact(result, { call })` · `await recordOwnershipOf(call, refs)` (records a call returns with `action: "created"` are claimed for the acting instance in `defineApplication({ recordOwners })`) · `throw new ToolCallRefused(msg)` · `defineApplication({ ledger })` → `runtime.listLedger` / `GET /v1/ledger` |
| a WebSocket call server around `RealtimeAgent` | Voice calls | `run: voiceCall({ room: (ctx) => webSocketRoom({ port, token }), greeting })` from `glove-foundry/voice`, `model: s2sDrivenModel(…)` |
| typed agent-to-agent calls, a subagent router | Calls and subagents | `defineCall({ name, input, output, handler })` · `defineSubagent(…)` |
| a sandbox runner, file store or REPL wiring | Working environment, REPL | `workingEnvironment: defineWorkingEnvironment({ options, persistence })` · `repl: defineRepl({ language, session, programmaticTools })` |
| goal/form/fact plumbing per conversation | Guidance fields | lazy `goals`, `facts`, `forms`, `contextProviders` fields (`defineGoals`, `defineFacts`, `defineForms`) |

## Project layout

```text
agents/<route>/agent.ts                 defineAgent (route id = folder path; nested folders nest ids)
agents/<folder>/factory.yaml            one or more agents in YAML, in place of agent.ts (id = folder/name)
factory.yaml                            the same at the project's root: agents called by their names alone
host/{apps,tools,mcp,transmissions,…}   the project's own registry: host:<name> in any factory
agents/<route>/composition.ts           composeAgent(...) catalogue
agents/<route>/tools/*.tool.ts          defineSharedTool
agents/<route>/apps/*.app.ts            defineApp
agents/<route>/transmissions/*.transmission.ts   defineTransmission
agents/<route>/events/*.event.ts        defineTransmissionEvent
agents/<route>/predicates/*.predicate.ts         defineTransmissionPredicate
agents/<route>/actions/*.action.ts      definePlaybookAction
agents/<route>/connections/*.connection.ts       defineConnection
agents/<route>/mcp/*.mcp.ts             defineMcp
agents/<route>/memory/*.memory.ts       defineMemory
agents/<route>/layers/*.layer.ts        defineLayer
agents/<route>/subscribers/*.subscriber.ts       defineSubscriber
foundry.application.ts                  defineApplication: data adapter, conversation store, accounts, routes, bindings, auth, daemon
foundry.config.ts                       defineConfig (from glove-foundry/config): server, execution, observability
.foundry/routes.d.ts                    generated FoundryRoutes type — never edit
```

**Keep `agent.ts` for assembly.** It holds imports and one `defineAgent` call whose fields are values, imported definitions or one-line resolvers. Write the parts beside it: `prompt.ts` (a function that returns the prompt), `tools.ts` (always-on tools), `call.ts` (payload schema + `voiceCall`), `workspace.ts`, `*.memory.ts`; shared choices (the model per layer, the store, workspace persistence) in `lib/`. Sibling delegates are routes (`delegates`) and mesh peers are instance ids, so neither imports another `agent.ts`. A durable subagent's definition is imported, because the parent owns it.

**Agents in YAML.** `agents/support/factory.yaml` defines agents with the fields of `defineAgent`: `agents: { desk: { description, model, systemPrompt, tools: [find-ticket], installations: [{ app: helpdesk, config }], playbooks, schedules, durableSubagents, stages } }` gives `support/desk`. Definitions are named by file name, `{ from: ./file.ts, export: name }` takes any other value from code, `{{context.company}}` in a text is filled per run, `env: { MODEL: … }` lists the variables that it is given in `foundry.config.ts` (it gets no others), and `host:github` points to `host/apps/github.app.ts` in the project's own registry, which every factory can use. Other registries are installed packages, named in `foundry.config.ts`: `registries: { acme: { from: "@acme/registry", env: { … } } }` makes `acme:github` work. A `factory.yaml` at the project's root makes agents without a folder in their names. `defineApplication({ factories: { folder } })` lets them be added while Foundry runs, with `glove-foundry add <folder>` or `client.addFactory`. `stages` divides an agent's life (onboarding with goals, then everyday work). Use one when the person wants agents as configuration, or several agents in one file; use `agent.ts` for an agent that is mostly logic. Always run `npx glove-foundry check` after writing one. Every field: https://glove.dterminal.net/foundry/docs/factories/spec

Each convention file default-exports one definition. Schedules are **not** auto-discovered: keep `defineSchedule` values in ordinary modules and return them from the agent's `schedules` field. Memory profiles, layers and subscribers are definition surfaces: list them in `components` **and** select them in `memory` / `layers` / `subscribers`.

## defineAgent

Every assembly field is a literal or a resolver `(agent, ctx) => value | Promise<value>`, re-resolved on every run against the instance, conversation and current message. Fields: `description`, `tags`, `components`, `installations` (what a new instance starts with), `store`, `model`, `systemPrompt`, `displayManager`, `serverMode`, `maxRetries`, `maxConsecutiveErrors`, `compactionLimit`, `compactionInstructions`, `maxTurns`, `enableToolResultSummary`, `filterTools`, `tools`, `hooks`, `skills`, `subagents`, `memory`, `goals`, `facts`, `forms`, `contextProviders`, `inboxes` (always a function), `subscribers`, `layers`, `calls`, `schedules`, `playbooks`, `mesh`, `terminals`, `caches`, `vault`, `workingEnvironment`, `repl`, `configure(agent, ctx)`, `build(agent, ctx)`, `spawn(agent, ctx, message)`, `run(agent, ctx)`, `delegates`, `durableSubagents`, `answerWaitMs`, `eventDelivery`, `eventFormatter` (how turns read events; default Glove's `defaultEventFormatter`), `builtins`, `runTimeoutMs`, `maxConcurrentRuns`, `mcpAdapter`, `accountSessions`.

**Per run vs per request.** A resolver runs once per run. To decide before every model request instead, resolve `model`, `maxTurns`, `compactionLimit` or `compactionInstructions` to a sync function: `model: () => () => (urgent() ? fast : thorough)`. Subagents without a `model` follow the parent's, function included. `filterTools(tools, ctx, run)` (one or a list) narrows every request's tools, built-ins included; `run` is the run's context (instance, conversation, message). Tools, MCP (`defineMcp`, app `mcp`), memory surfaces, `defineFacts`, goals, forms and `mesh` take `include` / `filter`. REPL-reached tools (`programmaticTools`) obey the same selection: code can call a tool only in a request that would offer it.

```ts
import { createAdapter } from "glove-core/models/providers";
import { defineAgent } from "glove-foundry";
import { z } from "zod";
import { FileStore } from "../../lib/file-store.js"; // durable transcripts; the starter templates ship one

export default defineAgent({
  description: "Answers questions about orders",
  model: () => createAdapter({ provider: "openrouter", model: "openai/gpt-4.1-mini" }),
  store: ({ conversationId }) => FileStore.open(conversationId),
  systemPrompt: (_agent, ctx) => `You are support for ${ctx.agentInstance.context.company}.`,
  tools: [{
    name: "lookup_order",
    description: "Find an order by id",
    inputSchema: z.object({ orderId: z.string() }),
    async do({ orderId }) { return { status: "success", data: { orderId, state: "shipped" } }; },
  }],
});
```

A definition never declares request input/output (Foundry owns them) and is never an instance. `configure(agent, ctx)` is where you call capability mounts (`mountBrowser`, `mountMcp`, …) and register `ctx.onCleanup` immediately after acquiring a resource. A custom `run` should end in `ctx.defaultRun()` unless it truly replaces the loop.

## Persistence: four separate boundaries

1. **Runtime data** (instances, conversations, activations, workspace, VFS snapshots): a database adapter in production. Start from the tested PostgreSQL reference in `examples/foundry-postgres` (documents in `json` columns, constraints for the atomic claims); Redis, MongoDB or DynamoDB must meet the requirements in the Durability docs (durable acknowledged writes, insert-if-absent, compare-and-set, primary reads). `FileFoundryDataAdapter({ file })` is a simple default for development and one small host: do not present it as the persistence answer, and say so when you leave it in place. Build the client in `foundry.application.ts` from configuration: every run's process builds its own. Key external side effects on Foundry's stable ids (`source.occurrenceId`, `handled.id`, `source.eventId`, delegation id, `effectId`): delivery is at least once.
2. **Transcripts**: the agent `store` / application `conversationStore`. `fileConversations({ directory })` keeps them in files on one host. A plain `MemoryStore` starts empty on every run.
3. **Structured memory**: glove-memory adapters, e.g. `createSqliteMemoryAdapters({ file, namespace, schema })` from `glove-memory/sqlite` (Node 22.13+), scoped by trusted instance identity.
4. **Working-environment files**: `foundryDataEnvironmentPersistence({ scope })` or a persistent `Vfs`.

Terminals are part of the runtime data, so an adapter of your own needs `claimTerminal`, `getTerminal`, `listTerminals` and `replaceTerminal` (the PostgreSQL reference has them). Caches and vaults have stores of their own: `FileCacheStore`, `FileVaultStore`.

Persisting one does not persist the others. Run **one runtime per data store** (every runtime arms the schedules it finds). The event history lives in the Foundry process and is lost on restart. So are the run queue and run status, unless `defineApplication({ runQueue: () => new SqliteAdapter({ dbPath }) })` keeps them in a queue adapter of Station's (`station-adapter-sqlite`): then waiting runs go on after a restart, and a run that was at work has failed, or waits under the same id to be tried again when `execution.maxAttempts` allows it (look at a run's status before you send its work again). It is a function because only the execution daemon, or the runtime in single-process mode, opens it; one runtime per queue. In either case, with a data adapter that has the optional durability methods, inbound events, the event journal, delegated tasks, approvals, schedule occurrences and voice delivery receipts survive and are delivered again under the same ids, and activations resume from their stored cursors.

## Calling and operating

```ts
import { createFoundryClient } from "glove-foundry/client";
import type { FoundryRoutes } from "./.foundry/routes.js";

const foundry = createFoundryClient<FoundryRoutes>({ baseUrl: process.env.FOUNDRY_URL! });
const agent = await foundry.agent("support").create({ workspaceId: "acme", context: { company: "Acme" } });
const conversation = await foundry.createConversation(agent.id);
const run = await foundry.send(agent.id, conversation.id, "Where is order 1042?");
const done = await run.wait({ timeoutMs: 120_000 }); // also run.cancel(), run.steer(text), run.events()
```

- **OpenAI SDKs**: `model` is an instance id (or a route with exactly one instance); instances are never created implicitly. Reuse `user`, `conversation_id` or the returned `x-foundry-conversation-id` header to continue a conversation.
- **Approvals** are stored and fail closed. A run waits 60 s, then suspends; the approval stays open 7 days and a later decision resumes the run at that call. They do not engage if `defineAgent` supplies its own `displayManager`.
- **Steering** is interrupt-and-restart in the same conversation; it never injects text mid side effect.
- **Health**: `GET /health` and `/health/detailed` answer 200 when `ok` is true, 503 with the same body otherwise.
- **Security**: Foundry binds loopback by default and refuses a public interface without `requestAuthorization`. Foundry never acquires, stores or refreshes credentials; accounts carry an opaque `accessRef` your adapter resolves.

## Layered agents and voice

Split an assistant by how fast each part must reply, what context it keeps and how long it runs. The **interactor** (fast model, personal memory, the person's chat or call) lists sibling **workers** in `delegates`; workers get their own tools (sandbox, browser, APIs) and no memory of the person. `glove_foundry_delegate({ to, task })` returns at once; the worker's final reply comes back to the delegating conversation as a `<delegation status="completed">` message: into the delegating turn at its next tool step if it is still working, otherwise as a new run once the conversation is free. A worker asks with `glove_foundry_ask` (waits `answerWaitMs`, default 90 s, in-run, then suspends); the interactor answers with `glove_foundry_reply`, from memory or after asking the person. For calls, `run: voiceCall(...)` speaks delegation updates at the next pause and keeps approval-gated tools off the line. To let the agent end a call, give it a tool with `deferred: true` that calls the `FoundryVoiceCall.end(reason)` your room received in `open(call)`: it runs after the goodbye has been spoken, and a caller who interrupts cancels it (see the `glove` skill, "Deferred tools"). `deferred` only means "after this turn's reply", in memory; anything at a later time ("call back tomorrow") is `glove_foundry_schedule` or `glove_foundry_sleep`, which are durable. Details: [references/building.md](references/building.md#layered-agents-and-voice); runnable: `examples/foundry-layered-assistant`.

**Durable subagents.** `durableSubagents: { research: { agent: researcher, inherit } }` gives an agent workers it owns, created on first use and kept with their own memory and files. The delegate tools address them by slot name, and `glove_foundry_message` sends a message without a task. Details: `packages/glove-foundry/docs/durable-subagents.md`.

## Screens people answer, tables and secrets

Three fields are off until you ask for them, and each needs a word from the application.

- **Terminals** (`terminals: true`). The agent describes a screen as plain data, in its reply (`<terminal> … </terminal>`) or with `glove_terminal_open`. Somebody answers from a link, once, whenever they like, and the conversation that opened it is woken. A button can call one of the agent's tools with the tap as its permission. In the handler's `access`, only `by: { outside: false }` makes somebody the person the agent works for. Use `scope: "conversation"` when one instance talks with several people.
- **Caches** (`caches: true`). Tables the agent designs and keeps, checked on every write. Records stay until somebody deletes them. A playbook with `caches` writes to them from the event without starting the agent.
- **The vault** (`vault: true`). The agent passes a reference such as `{ "$vault": "vlt_…" }`, the owner allows the use, and a separate process puts the value in. Never ask for a password in chat, and never put one in a prompt. To sign in to websites, put a tool that types the password in `vault.tools` and set `hideWhile: "[data-vault]"` on the browser (https://glove.dterminal.net/docs/vault#browser).

`owner(agent)` says whom an agent works for (the workspace by default) and `sender(arrival)` who wrote what came in by a route. Unless `sender` returns the owner's id, an arrival is information from outside: standing approvals and grants are asked again in all the work it starts. Details: [references/building.md](references/building.md#screens-tables-and-secrets).

## Messaging existing agents: the hosted mesh

For agents that already exist as peers, each its own instance in one workspace (a person's bots), `mesh: true` (or `{ peers, waitMs, mount }`) puts an agent on Glove Mesh, hosted by Foundry. Workers an agent owns belong in `delegates` or `durableSubagents` instead. It gets `glove_mesh_list_agents`, `glove_mesh_send_message`, `glove_mesh_broadcast` and `glove_mesh_acknowledge` (the same names and inputs as glove-mesh) and addresses other agents by **instance id**. Its peers are the other instances in its workspace that pass `peers(self, peer)`; their names and descriptions come from the instances. An agent can always answer whoever messaged it.

A new message starts a **thread**, a conversation on the recipient. The recipient's final non-empty reply goes back on its own as a `<mesh-message status="replied">` message: into a run that is listening (a call), or as one new run (`request.source.kind === "mesh"`) once the conversation is free. A failed or cancelled run sends `status="failed"`. The recipient can ask back with `glove_mesh_send_message` to the sender, who answers with `in_reply_to`. `blocking: true` waits up to `waitMs` (default 90 s) in the same run; after that the run suspends (`suspension.kind === "mesh"`) and the reply arrives as the next run. `mount(ctx)` decides per run whether the tools are mounted at all, such as none on scheduled research. `runtime.listThreads({ agentId?, conversationId?, to?, status? })` lists threads. Mesh messages ride the same event journal as delegation updates. A `mesh` value with an `adapter` is the raw glove-mesh transport (`FoundryMeshConfig`).

**Across workspaces, under your application's rules.** A product whose own system records conversations (rooms both owners can read and take over) sets `defineApplication({ mesh: { peers, authorize, bindThread, commit, refusal } })`. The hooks run in the controller. `peers(sender)` returns `[{ agentId, name?, description? }]` from any workspace and replaces the workspace's agents (a definition's `mesh.peers` still narrows it). `authorize(send)` is asked for every message (new threads, replies both ways, final answers, acks) with the verified `sender` instance, `recipient`, `thread?`, `content` and a stable `messageId`, and returns `{ decision: "deliver" | "hold" | "draft" }` or `{ decision: "refuse", message }`; deliver, hold and draft look the same to the sender, and a refusal shows your wording only. A hold waits for `runtime.releaseMeshMessage(threadId, messageId, "deliver" | "discard")`; a draft is a Foundry approval with `approval.mesh`, delivered on approve and dropped on deny. `bindThread(start)` returns `{ threadId, record? }` (the thread id is the recipient's conversation id, new per direction). `commit({ thread, message, side })` writes to your record before Foundry delivers; it must be idempotent on `message.id`, because the thread's outbox commits again after a failure or restart. `runtime.meshHumanMessage(threadId, { authorId, name?, text, id? })` puts a person's message in a thread (not committed again); `runtime.meshTakeOver(threadId, { by, agentId? })` takes agents out of it (status `taken-over`). The typed client and HTTP API carry the same calls for an application with no host code (`client.meshHumanMessage`, `client.meshTakeOver`, `client.releaseMeshMessage`, `client.threads`; `/api/threads/...`, behind `requestAuthorization`). Trace: `mesh.held`, `mesh.drafted`, `mesh.released`, `mesh.discarded`, `mesh.committed`, `mesh.taken_over`.

## Acting among other people: child instances

When an agent acts for its owner among other people, send out a **child**: `runtime.spawnChild(parentId, { access, memory?, instructions?, name? })` makes an instance of the same definition with the parent's installations and grants fixed as data. `access` is keyed by tool name or app/MCP id; a value is `"none" | "mine" | "all"` (both dials) or `{ read, write? }` (write defaults to none and is never wider than read). Tools with no grant are hidden. A child asks no one: a permission-gated call with no saved decision is denied. Everything under a child (its own child, or a durable worker it owns) runs with its own grants and those of every ancestor that is a child, the narrowest winning; ancestor grants are read at each run, so lowering a child's grants lowers everything under it from the next run; memory is the intersection of every such memory list; `actor.parents` lists the whole chain, nearest first. The child keeps `glove_foundry_report({ summary, quote? })` and its reply/mesh tools; every refused call is reported too. Reports land in the parent's shared inbox (topic `report`, `from`, `outside: true`; `runtime.listReports(parentId)`); a parent run with pending reports runs with authority `{ kind: "report" }` and its standing grants do not apply. Raise grants with `runtime.setChildAccess(childId, { access })`. Tools see `call.actor` `{ instanceId, parents, authority, thread, access }`: declare `access: "read" | "write"`, list what a call creates in `result.records` with `action: "created"` (Foundry claims it for the acting instance, first claim wins, scoped by workspace, in `defineApplication({ recordOwners })`, default memory; use `FileRecordOwnerStore({ file })` or your own `{ claim, owners }` store to keep claims), decide with `await recordOwnershipOf(call, [{ app, id }])` → `"mine" | "others" | "undetermined"` and `canRead` / `canWrite`, filter results with `redact`, refuse with `ToolCallRefused`. MCP connections take `redact: { <tool>: fn }`. `mesh: { link: (self, peer) => undefined | { access } }` limits what a peer's message can make an instance do. `defineApplication({ ledger })` keeps one row per tool call (`runtime.listLedger`, `GET /v1/ledger`, inspector "Tool calls"). From an app: `client.spawnChild(parentId, options)`, `client.setChildAccess(childId, { access?, memory?, instructions? })`, `client.reports(agentId, status = "pending")`, `client.ledger({ instanceId?, uid?, limit? })` → `POST /api/agent-instances/:id/children`, `PUT /api/agent-instances/:id/child-access`, `GET /api/agent-instances/:id/reports?status=`, `GET /api/ledger` (all also under `/v1`). Docs: `/foundry/docs/multiplayer`, `packages/glove-foundry/docs/multiplayer.md`.

## Which built-in tools a run gets

`builtins` on `defineAgent` (a value or a per-run resolver) decides which of Foundry's built-in tools (`glove_foundry_*`, the delegation tools, `glove_mesh_*`, `glove_terminal_*`, `glove_cache_*`, `glove_vault_*`, `glove_http_request`) a run mounts: `{ block: [...] }` (everything but these; later built-ins on), `{ allow: [...] }` or a bare array (only these; later built-ins off), or `{ filter: (tool) => boolean }` over `{ name, group, workspaceWide }` (`FOUNDRY_BUILTIN_TOOLS` lists them). Names may end in `*`. Withheld tools are never shown to the model, and the controller refuses any command only a withheld tool could have sent (`foundry.builtin.refused`). Use `{ filter: (tool) => !tool.workspaceWide }` when one instance talks with different people, so a turn in one person's conversation cannot reach the workspace or another conversation. `voiceCall` keeps `VOICE_EXCLUDED_FOUNDRY_TOOLS` off a call (trace: `foundry.voice.tools.excluded`); put them in `{ block }` to have the controller enforce it.

## Whole products to copy from

Four always-on products rebuilt from these primitives, each runnable offline with `pnpm verify` and deployable on Kuiper:

- `examples/foundry-bot-crew` (like Grok Bot): one `bot` definition. Every bot is an instance in its owner's workspace, and its name, job and apps are data; a new bot names itself and sets its working style with a `take_job` tool. The bots are siblings with no coordinator kind: one is starred as the Primary Bot (`context.starred`, data you can move) and takes asks that name no bot, handing siblings their part; each runs when its person writes to it, when it is @-mentioned in a group chat, when a sibling hands it work over the mesh, or when its routine fires. A routine on a schedule is the bot's own `glove_foundry_schedule`; after an event, `add_routine` writes `context.routines` and the playbook is built from it. A group chat has no host: a conversation per member, and `postToGroup` sends to the bots a message mentions. Gmail and Linear are Foundry apps installed with the person's accounts (`connect_app` asks, `connectApp` gives the account to every bot): MCP reads in code, Gmail's send as an approved outbound transmission, new mail through a `gmail-watch` connection to every bot whose routine asks. Also: one computer per workspace (`foundryDataEnvironmentPersistence({ scope: "workspace" })`), skills in workspace entries invoked as `/name` through the `skills` resolver, approvals where `alwaysAsk` wins over `alwaysAllow`, limits of 50 bots per person and 50 routines per bot, and `duplicateBot`/templates that copy routines and skills but never memory, chats or accounts. Maya's first bot is seeded with `defineAgentInstance`.
- `examples/foundry-proactive-partner` (like Claude Duet): one partner instance and one conversation per person, connected Gmail and Calendar apps read in one program, new mail into the thread, Gmail's send wrapped by a guard in `configure`, cron schedules built from the person's preferences in their time zone, a notify tool used only when needed, approval-gated actions with the function form of `requiresPermission`, a guard on outbound text, its own computer as a durable subagent, `voiceCall`.
- `examples/foundry-standing-agents` (like OpenAI's dots): one `dot` definition, working from a connected Gmail app whose send goes through the dot's auto-review; each person's dot is an instance they name, with their ongoing responsibilities and Custom Rules (act without asking, act when asked, ask first, hand off to you) in context, and a specialist dot is the same definition in an organisation's workspace with its own account. Runs it starts itself get read-only tools, no computer and no builder (resolvers plus `configure`), while runs started from a run that may act (follow-ups) carry `followUp: true` and act under the rules, and no run can change a schedule's payload; an auto-review wrapper gates every acting tool, with password changes and money transfers always the person's and deletions, installs and saved-card purchases always asking; a monitor pauses the dot after repeated hand-offs; it has its own computer; one conversation per channel (app, Slack, a call) shares memory; coding jobs go to the dot's builder, a durable subagent.
- `examples/foundry-personal-agent` (like Meta's Muse): one Muse per person, named and styled from the person's data, in the app and on WhatsApp (a Foundry app with a transmission each way, one shared inbound route, a route per person that fixes the recipient), sharing memory. Connected apps at the access the person picks (installation `config.access`: read hides writes and turns off the send binding). Its own browser on Kuiper (`kuiperBrowser` from `glove-execution/kuiper`, session and profile IDs on the instance, reconnected each run) behind a Sentinel as the browser's `guard` (rules in code, then its own `llmClassifier` model; it never sees Muse's conversation; read and write granted per site), tabs that add an agent token to the browser's real user agent and a rule to stop when a site turns agents away, sign-ins the person does in Kuiper's live view (`browser.handOff`, delivered by host code), `buy` with a one-time card typed into the checkout by host code, plans as Foundry goals at instance scope, a daily suggestion schedule, a subscriber-written log of past and planned actions, `glove_context_unset` to forget (the log records only that memory changed).

All four connect apps the same way; copy `lib/accounts.ts`, `lib/connect.ts`, `lib/oauth.ts` and `agents/*/apps/` from any of them.

## Built-in agent tools (on every Foundry agent)

`glove_foundry_spawn`, `glove_foundry_schedule`, `glove_foundry_schedules`, `glove_foundry_sleep`, `glove_foundry_background`, `glove_foundry_transmit`, `glove_foundry_conversations`, `glove_foundry_workspace`, `glove_foundry_shared_inbox`, `glove_foundry_tasks`, `glove_foundry_environment`. Inputs are in [references/condensed-reference.md](references/condensed-reference.md#8-built-in-agent-tools-mounted-on-every-foundry-agent).

## Create, run and check a project

```bash
npx glove-foundry init my-agents          # wizard; --template travel-concierge|minimal, --target standalone|nextjs
cd my-agents && pnpm dev                    # runtime + inspector on http://127.0.0.1:4141
npx glove-foundry check                     # factories: what is wrong, with the lines
pnpm typecheck && pnpm lint                 # generated scripts: tsc --noEmit, eslint with the glove-foundry preset
```

Node 22+ (22.13+ for SQLite memory). In an existing Next.js app `init .` adds `foundry/`, `lib/foundry.ts` and `foundry:dev` / `foundry:start` scripts; the runtime stays a separate process reached over HTTP.

## Deploy

Kuiper deploys a Foundry folder with no Dockerfile (`glove foundry start --host 0.0.0.0 --port 4141`, a `/data` disk, one replica), wires secrets and the model gateway through variables, and reads runs into its dashboard. Before deploying: add `requestAuthorization`, persist all four boundaries under `/data`, and read the `kuiper` skill. Guide: https://glove.dterminal.net/foundry/docs/kuiper · elsewhere: https://glove.dterminal.net/foundry/docs/deploy

## Reference files

| File | Read when |
| --- | --- |
| [references/condensed-reference.md](references/condensed-reference.md) | Exact fields, endpoints, CLI flags, built-in tool inputs, the durable `FileStore`, application/config keys |
| [references/building.md](references/building.md) | Authoring rules for definitions, factories, applications, transmissions, credentials, playbooks, schedules, managed execution, working environments, guidance, layered agents and voice calls, multi-agent systems |
| [references/contributing.md](references/contributing.md) | Only when changing the glove-foundry package, its inspector or its examples |
