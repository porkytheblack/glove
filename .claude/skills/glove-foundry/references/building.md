# Building with Foundry: definitions, capabilities and runtime surfaces

> Read when authoring agent definitions and their colocated pieces (apps, transmissions, playbooks, schedules, working environments, guidance, voice hosts, multi-agent composition) or when calling and operating agents. Rules here are the ones that keep definitions portable and runtime data honest.
>
> Part of the `glove-foundry` skill. Start from [SKILL.md](../SKILL.md); exact signatures are in [condensed-reference.md](condensed-reference.md).

## Preserve the mental model

Foundry separates immutable code definitions from mutable runtime data.

- `agents/<route>/agent.ts`, or a `factory.yaml` with the same fields, defines reusable behavior and lazy assembly. It is not a running agent and never declares request input or result output.
- Agent instances are persisted data with their own ids, workspace, name, description, context, installations, and playbooks. They can be provisioned, updated, removed, and reconstructed without changing the definition.
- Conversations are first-class instance-owned records. One instance may own many conversations.
- Applications, transmissions, predicates, actions, shared tools, MCP definitions, memory profiles, layers, subscribers, and schedules are composable code values colocated with the owning agent.
- Installations, selected accounts/routes, playbooks, subscriptions, scheduled activations, workspace state, and conversations are runtime data.

Filenames own static identity. Convention files default-export one definition, and static code references imported values. Do not repeat string ids for code-owned relationships or add an `id` to a file-routed definition. String ids are appropriate only after serialization or at database, HTTP, frontend, and other data boundaries.

## Agents are data

A definition is the realm of what a kind of agent can be, like a server-rendered page that renders any props. Each agent is an instance, and who it is lives on the instance: `name`, `description`, `context`, `installations` and `workspaceId`. The definition reads them in resolvers and assembles the right agent for every run.

- One definition per kind of agent, never one per agent. A person making a bot, renaming it or giving it Gmail is a write (`createAgent`, `configureAgent`, `install`), not a deploy.
- No names, jobs or per-user settings in code: the prompt reads `ctx.agentInstance.name`, `.description` and `.context`.
- Branch on data the instance carries (`context.routines`, `context.kind`), never on its id.
- Agents can change their own data with a tool. A bot told its job names itself:

  ```ts
  {
    name: "take_job",
    inputSchema: z.object({ name: z.string(), description: z.string() }),
    async do(job) {
      const current = await Effect.runPromise(ctx.data.getAgent(ctx.agentId));
      await Effect.runPromise(ctx.data.putAgent({ ...current!, ...job, updatedAt: new Date().toISOString() }));
      return { status: "success", data: { renamed: job.name } };
    },
  }
  ```

- A workspace is a tenant (a person, a team): its agents share workspace entries, and with `mesh` they are peers. Conversations carry data too, such as the members of a group chat in `conversation.context`.
- Add a definition only when a kind of agent runs differently, loads different things, or must never have another kind's tools (a voice front, a sandboxed worker, a read-only researcher). Its agents are still instances.

## Author colocated, composable definitions

Use the conventional project shape and keep pieces atomic:

```text
agents/<agent>/
  agent.ts
  composition.ts
  apps/*.app.ts
  transmissions/*.transmission.ts
  events/*.event.ts
  predicates/*.predicate.ts
  actions/*.action.ts
  connections/*.connection.ts
  tools/*.tool.ts
  mcp/*.mcp.ts
  memory/*.memory.ts
  inboxes/*.inbox.ts
  layers/*.layer.ts
  subscribers/*.subscriber.ts
  schedules/*.ts
```

Keep `agent.ts` to assembly: imports and one `defineAgent` whose fields are values,
imported definitions or one-line resolvers. Put prompts (`prompt.ts`, a function),
always-on tools (`tools.ts`), payload parsing and calls (`call.ts`), workspaces
(`workspace.ts`) and per-layer model choices (`lib/models.ts`) in their own modules.

Use `composeAgent(...)` to assemble the agent-local catalogue. Composition makes definitions available; it does not install applications, MCPs, or shared tools. An instance chooses those surfaces dynamically with typed `install(...)` records.

Prefer the definition helper that owns the contract (`defineAgent`, `defineApp`, `defineTransmission`, `defineSharedTool`, `defineMcp`, `defineMemory`, `defineLayer`, `defineSchedule`, and related helpers). Let the definition's Zod or Effect schema carry config types through installation and runtime decoding. Do not add parallel handwritten config types or cast away inference.

## Agents in YAML: factories

`agents/<folder>/factory.yaml` is `defineAgent` written in YAML, for one agent or several. Take it when a person wants to read and change their agents as configuration, or when several agents belong together. Take `agent.ts` when most of an agent is logic. Both can be in one folder.

Write one in this order:

1. **The parts in code first.** Tools, apps, transmissions, memory profiles and subscribers are the same convention files as for `agent.ts`, beside the factory. A factory names them by file name (`tools: [find-ticket]` is `tools/find-ticket.tool.ts`). It never describes how an app works, what it receives or how it signs in.
2. **The agents.** `agents: { desk: { description, model, systemPrompt, tools } }` gives the route `support/desk`. An agent with the folder's name gets the folder's route. What all of them share goes in `defaults`, and names for models in `models`.
3. **What differs per agent instance** is a place in a text, `{{context.company}}`, with `{{context.tone ?? friendly}}` where it may be missing. Without a fallback, a missing one fails the run. Never write a customer's name or key into the file.
4. **What differs per deployment** is a variable: list it in `env`, with a default or with nothing when it has to be set, and use `"{{env.MODEL}}"` anywhere in the file or `process.env.MODEL` in a tool. A factory gets what `foundry.config.ts` gives it, `factories: { support: { env: { HELPDESK_KEY: process.env.HELPDESK_KEY } } }`, and its code finds no other variable of Foundry's. `model: { provider, model }` uses Foundry's own key, so don't list that one. Keys are for code only: never in a prompt or in an installation's `config`.
5. **What several factories share** is in a registry, and a factory names it with a prefix. `host:<name>` is the project's own, the `host/` folder (`host/apps/github.app.ts` is `host:github`). Others are packages, named in `foundry.config.ts`: `registries: { acme: { from: "@acme/registry", env: { GITHUB_KEY: process.env.GITHUB_KEY } } }` gives `acme:github`. A package finds only the variables in its `env`. Give the factory no key for what is in a registry. Accounts stay on the agent's installation, so one factory works for many people. In a project that is mostly a registry, put one `factory.yaml` at the root: its agents are called by their names alone, and there needs to be no `agents/` folder.
6. **What needs a function** comes from code: `{ from: ./hours.ts, export: turns }`. Don't look for conditions or loops in the YAML, there are none.
7. **Stages** when an agent has to get to know somebody before its everyday work: the first stage has `goals` and `until`, the last one is `{}`. A stage adds its tools, schedules and playbooks to the agent's, and replaces its model, `maxTurns`, goals and `builtins`.
8. **Run `npx glove-foundry check`** after every change. It lists mistakes with their lines and ends with exit code 1, so it fits in CI. It also warns of a variable that the factory's code reads and that isn't in its `env`. A running Foundry doesn't stop for a factory that can't be used: the agents of that one rest.

When people add factories themselves, set `factories: { folder }` in `defineApplication` and use `client.addFactory({ name, files, env })`, which checks everything first and throws a `FactoryError` with `problems`. `client.checkFactory` only checks. Give the application `data` and a `conversationStore` as well: without them, agents are in memory and gone when Foundry stops. Show those to whoever wrote it. Leave `code` out unless everybody who can add one may run any code on the host.

Every field, with what it becomes: https://glove.dterminal.net/foundry/docs/factories/spec. A project from an empty folder: https://glove.dterminal.net/foundry/docs/factories/tutorial.

## Resolve behavior lazily

Agent assembly is contextual. Use a direct value for fixed behavior and a resolver when the result can depend on the instance, conversation, workspace, installation state, current Glove message, prior messages, or request.

Common lazy fields include model, system prompt, tools, memory, inboxes, layers, subscribers, calls, subagents, delegates, durable subagents, mesh, playbooks, schedules, working environment, REPL, build, and run.

- Inboxes must be lazy; do not model an inbox as a static singleton.
- Applications, MCPs, and shared tools are available through composition but mounted only when installed on the current instance.
- Memory belongs to the agent definition and may be selected lazily for the current context.
- A custom `build` augments assembly; a custom `run` controls execution. Prefer the default path unless a real lifecycle requirement needs an override.
- Use the native Glove `Message` shape. Do not invent a Foundry-specific input/output contract inside `defineAgent`.

## Applications, transmissions, and credentials

An application may own multiple inbound and outbound transmissions. Outbound transmissions become validated tools only when the application is installed. Transmission definitions own authentication, normalization, classification, predicates, serialization, and delivery behavior; playbooks remain data-oriented policy.

To triage inbound events with a classifier model (TypeSafe Jev, or any `ClassifierAdapter`) before an agent starts, use `glove-classifier/foundry`. `classifyInbound({ classifier, question: choice(...), events, fallback, minConfidence, state })` is the transmission's `inbound.classify`. `defineTransmissionPredicate(classifierPredicate({ classifier, questions, where, state }))` lets a playbook match only when the answers satisfy `where`; playbook predicate parameters `{ min, max, choice, where }` override the thresholds. Both return Effects that fail with `ClassifierError`.

Connections are colocated with their application and receive the narrow Foundry connection context. Keep backend concepts such as Station networks, beacons, signals, or worker topology out of public agent definitions, client types, manifests, and inspector language. Expose only purpose-built agent-system concepts such as inbound connections, activations, scheduled work, and runs.

### Apps people connect

When people connect their own accounts (Gmail, Linear, Calendar), make each provider one Foundry app, not a bare `defineMcp`:

- `mcp: { entry, auth, tools }` on `defineApp`. `entry` may be a function of the installation (`{ accountId, config }`), so one app can reach a live server or a local one. `auth(session)` returns headers (HTTP) or environment (stdio) from inside `accountSessions.withSession({ operation: "mcp:connect" })`; an installation without `accountId` is refused. `tools(tool, ctx)` returns `"allow" | "ask" | "hide"`; the default allows `readOnlyHint` tools and asks for the rest. Bare `defineMcp` tools run without approval in Foundry.
- Sends are the app's outbound transmission (`glove_app_<app>__<transmission>_send`). Set `outbound.requiresPermission` (boolean or a function of the payload). Foundry delivers in its own process inside the account session, on a route the agent's binding grants.
- Incoming events are a connection on the app (a Gmail watch, a socket) plus a playbook that picks the conversation.
- Reads go in code: `defineRepl({ programmaticTools: { select: ({ apps }) => apps.flatMap((app) => app.tools.filter((tool) => tool.readOnly)), keepDirect: false } })`. Each app is a group named after it (`gmail.search_threads(...)`); `keepDirect: false` takes code-only tools out of the direct list. Never select the send tool: permission-gated tools are refused in code.
- Accounts are yours. Supply `AccountDirectory` through `defineApplication({ services })` (it replaces `accounts`), with `fileTopologyStore(file)` so routes and bindings written at runtime (`putRoute`, `putBinding`) survive restarts. Connections look accounts up in the directory, so an account added after startup works.
- To add policy to a send (a guard, an auto-review), wrap the generated tool in `configure`: its `requiresPermission` replaces the inner one and its `do` calls `inner.run(input, signal)`, so the person approves once.
- `glove_foundry_transmit` only sends on routes the agent's playbooks declare and asks when the route's transmission asks.

### A browser of its own, behind a guard

For an agent that does errands on the web (a personal agent like Muse), mount a real browser in `configure`: `kuiperBrowser` from `glove-execution/kuiper` (Kuiper's browsers through `@kuiper-sh/sdk`, `kuiper.browsers`) and `mountBrowser` for `execute_browser`.

- A Kuiper session belongs to the project, not the process. Keep the person's session and profile IDs on the instance's context and grant them to the next run with `sessionIds`. Never let the model choose an ID: sessions are project-wide.
- `session` is host configuration: `{ profileId, persistProfile: true }` keeps the person's logins, and `inactivityTimeout` with `kuiper: { onInactive: "hibernate", record: true }` makes an idle browser hibernate and records it. Use `cleanup: "keep"` for a browser that waits on the person between runs.
- `guard` sees every HTTP request the browser makes while the run is connected (redirects, popups and workers included) and its pages' WebSockets, before they leave. It can't see a worker's WebSocket, speculative prefetches, WebRTC or WebTransport, so limit the browser's network too when a host must stay out of reach. A browser it can't be put in place for fails with `unguarded`. Put a guard there whose inputs are the request, the person's own words for the run and their allowed sites, never the agent's conversation or the pages it read, so a page cannot talk it round. Decide page loads and anything that writes; give a page's own files quick checks only. A small model can decide through `glove-classifier`'s `llmClassifier` with one `choice` question.
- A blocked load fails with `blocked`, and a blocked form post shows in the click's `blocked` list, never with the reason. So give the agent a tool that reads the guard's decision for the run and, only when it said "ask", waits for the person's approval (`requiresPermission` as a function). Their yes is a write to the instance.
- Signing in is the person's: `onHandOff` gets Kuiper's interactive live view and sends it to them from host code, so the link never enters the agent's context. With `persistProfile`, their profile keeps the login.
- Card numbers and other secrets go into the page from host code, through its own CDP connection, in a tab it closes. The agent never sees them.
- For HTTP from scripts rather than a browser, `fetchFiles({ authorize, secretStore, credentials })` from `glove-env-fetch` is the same guard on every request and redirect, with logins by reference through `glove-env-secret`.
- A log the model cannot edit: a `defineSubscriber` in the agent's `components` sees every `tool_use_result`.

Foundry never acquires, refreshes, or stores credential material. Account records contain safe metadata and opaque access references. The consumer's account-session/provider adapter owns credential lookup and refresh. Never copy secrets into instance data, manifests, prompts, telemetry, or inspector payloads.

## Playbooks, inbound activation, and provisioning

Playbooks are serializable instance policy composed at runtime from imported transmission primitives. They match inbound events, supply directives and serialization, and describe any outbound response route. They are not a global file-routed registry.

Agent definitions may lazily return desired playbooks, and persisted instances may carry frontend-authored playbooks. Durable playbook subscriptions are evaluated even when no instance exists and may provision zero, one, or many subscribed agents before delivering the event into a conversation.

When changing inbound behavior, preserve idempotency: claim delivery by route and event before provisioning or enqueueing runs. Provision through the data adapter so `provisioningKey` remains atomic.

## Schedules, sleep, and future work

Schedules are agent-local definition values that reconcile into persisted activations. They are not a system-wide static registry.

- A lazy `schedules` resolver may load predefined desired schedules for an agent instance.
- Agents create future or recurring work with Foundry's schedule tool.
- Agents must be able to list, update, and cancel their own scheduled triggers.
- Sleep suspends the logical run and wakes the same instance and conversation later with a resolution message.
- Pending and recurring activations must reconstruct from a durable `FoundryDataAdapter` on restart, from their stored `nextOccurrenceAt`. A database adapter should implement the optional schedule occurrence methods (`claimScheduleOccurrence` as an atomic insert-if-absent, plus put/get/list) so a due occurrence survives a crash before its run finishes.
- Scheduled runs are delivered at least once. Key side effects (reminders, payments) on `request.source.occurrenceId`, which stays the same across retries; read history with `client.scheduleOccurrences()`.

Do not expose the private execution backend as the authoring model for schedules or sleep.

## Managed execution and optional browser/sandbox resources

Foundry owns a local Station 3 daemon for agent jobs. Applications can opt into `daemon: stationDaemon({ stationId, resources, onReady })`, importing `stationDaemon` from `glove-foundry/station`, to host browser and/or sandbox provider adapters on that same instance. The resource factory runs once in the managed process. Keep provider acquisition and private connection storage in application infrastructure; programmatic runtime setup supplies `applicationFilePath`. Foundry owns successful startup/shutdown and failed-startup cleanup. A factory that fails before returning releases its partial acquisitions.

Mount capabilities with `mountBrowser(agent, { adapter })` and `mountSandbox(agent, { adapter })` from optional `glove-execution`, inside `configure`. Register `context.onCleanup` immediately after acquisition. On Kuiper, `kuiperBrowser` and `kuiperSandbox` from `glove-execution/kuiper` are the adapters. They take `kuiper.browsers` and `kuiper.sandboxes` from `@kuiper-sh/sdk` and need no Station daemon, because a Kuiper session or sandbox outlives the run and the next run reconnects to it by ID. Mounts never accept or replace the agent model. Default scripts use `glove-js`; Station transport is isolated in `glove-execution/station`. Core remains portable and has no native browser/sandbox backend. Screenshots use transient native content after tool results; media bytes are omitted from runtime-context telemetry. Do not automatically replay scripts after a mutation with an unknown outcome.

Memory defaults to an agent conversation. Broader recall, task checkpoints, prompts and eager/lazy capability acquisition are application decisions. Separate browser session/profile, sandbox file/service, script binding and memory lifetimes. See [execution ownership and setup](https://github.com/porkytheblack/glove/blob/main/packages/glove-foundry/docs/execution.md) and [Operator](https://github.com/porkytheblack/glove/blob/main/examples/foundry-operator/README.md). Node 22+ is required for Foundry; SQLite memory requires 22.13+.

## Working environment, VFS, REPL, and media

Foundry mounts native Glove surfaces instead of reimplementing them.

- Use `defineWorkingEnvironment(...)` for a guarded VFS, scripts, history, checkpoints, and artifact export.
- Add a persistence adapter when work must survive across runs. Treat the VFS as the durable boundary; REPL bindings are run-scoped.
- Use `defineRepl(...)` with `glove-js`, `glove-python`, or `glove-lisp` for computation over explicitly registered functions. `programmaticTools.select({ tools, apps })` picks them; installed apps arrive grouped with each tool's `readOnly`.
- Use `glove-image` and the working-environment format adapters for image, document, slide, spreadsheet, archive, audio, or video work.
- Pass artifacts between agents by durable workspace/VFS references rather than copying large document bodies into prompts.
- For HTTP calls/downloads/uploads and host keystores, read [HTTP files and host secrets](https://github.com/porkytheblack/glove/blob/main/packages/glove-working-environment/HTTP-AND-SECRETS.md). Mount `fetchFiles()` and `secret()` in the environment options; scope the host store to the owning instance and re-supply it after restore. Snapshots do not persist secrets or network grants.
- Native fetch blocks non-public DNS/IP destinations; private services require exact host opt-ins. Keep credentials in host aliases, not scripts or manifests. Custom transports own equivalent network/TLS safety. In adapter bindings, read `ctx.signal` at call time so run termination aborts host I/O.

## Goals, facts, and prepared workflows

Goals, forms, and pinned context require glove-core >=4.0.0 for live runtime snapshots. By default they append transient user-role messages at the model-input tail before each model iteration without rewriting system instructions or saved history. `goals: { …, delivery: "history" }` (and `forms`) save the snapshot to history once per change instead; `contextProviders` entries can be bare providers or `{ provider, delivery: "request" | "history", key }`. Runnable proxies forward `addContextProvider` and `getRuntimeContext`; subscribers receive `runtime_context` snapshots. Realtime voice refreshes silently at start and after tools; call `await realtime.refreshContext()` after external changes.

Use `glove-memory/goals` for dynamic goals and `glove-facts` for reusable scoped evidence; there is no standalone `glove-goals` package. Mount `useGoalRunner` or `useFormRunner` from `glove-memory/tools` on the conversational runnable, and `useFacts` from `glove-facts` for capture.

Enable shared preparation with `new FactPreparation(facts, { agent: preparationAgent })`. Supply a dedicated, built Glove runnable and separate store per fact scope, with the application's tracing subscribers attached. The library mounts `submit_preparation` and calls `processRequest`; do not bypass Glove with a direct model invocation or substitute the conversational agent. No agent means automatic preparation is off while capture/manual progression remain available. Host rules allowlist fields/items; workflow commits retain authority over values, progress and effects.

Use the first-class lazy `goals`, `facts`, `forms`, and `contextProviders` fields. Read [Foundry guidance](https://github.com/porkytheblack/glove/blob/main/packages/glove-foundry/docs/guidance.md) for mounting, typed execution handles, conversation-default scope, instance sharing, native preparation, and durable SQLite adapters. A definition-provided program seeds absent goals; later revisions require native CAS and a reason. Context providers are read-only transient snapshots, never a second inference loop. Keep the [shared workflow guide](https://github.com/porkytheblack/glove/blob/main/.claude/skills/glove/references/memory-and-workflows.md#goals-facts-and-form-preparation) and [facts adapter contracts](https://github.com/porkytheblack/glove/blob/main/packages/glove-facts/README.md) authoritative for evidence, correction, tracing and recovery.

## Layered agents and voice

Decide layers by three questions: how fast must it reply, what context must it
keep, how long does it run. Then give each agent only the access its job needs.

- Interactor (layer 1): fast model or `s2sDrivenModel`, personal memory
  (`*.memory.ts` with glove-memory, one namespace per instance), talks to the
  person, lists workers in `delegates: [{ agent: "<route>", description }]`.
  Write descriptions for the model that has to choose.
- Workers (layer 2): ordinary definitions with their own model, tools,
  `workingEnvironment`, browser or sandbox mounts, and a durable `store`. No
  personal memory; no tool that reaches the person. Set `answerWaitMs` when a
  worker holds live state worth keeping while it waits for an answer.
- Name delegates by route; never import another agent's `agent.ts` (its
  dependencies would load in every run of the importer).
- Foundry creates one worker instance per interactor instance and route
  (`<agentId>.<route>`, context copied from the interactor instance plus
  `delegatedBy`) and one conversation per delegation (id = delegation id).
  Keep secrets out of instance context.
- Results, questions and failures arrive in the delegating conversation as
  `<delegation id agent status>` messages: to a `ctx.onDelegationUpdate(handler)`,
  else into the delegating turn at its next tool step while it is still calling
  tools (a Glove event), else as one new run (`source.kind` `"delegation"`) once
  the run has ended and no run holds the conversation. Replies reach a working
  worker the same way. Open delegations appear in
  runtime context. `runtime.listDelegations(filter)` lists them; trace events are
  `delegation.started|question|replied|completed|failed|cancelled|delivered`.
- Durable subagents: `durableSubagents: { research: { agent, inherit?, eventDelivery?, cleanup? } }`
  gives an agent workers it owns, one per parent instance and slot, created on
  first use (route `<parent>/workers/<slot>`). The delegate tools address them by
  slot name; `glove_foundry_message({ to, message })` sends without a task, and
  the worker answers with `to: "parent"`. Nothing is inherited unless `inherit`
  selects it. Read `packages/glove-foundry/docs/durable-subagents.md`.
- Product events on a call: `voiceCall({ events: { accept, prepare?, afterCall?,
  resolveUncertain? } })` tells addressed events at a pause, from facts read at
  that pause, as `system` context, with durable delivery receipts (never told
  twice; an uncertain dispatch is held, never replayed or sent to chat). Database
  adapters add `claimEventReceipt`/`putEventReceipt`/`getEventReceipt`/
  `listEventReceipts`. Elsewhere use `context.onEvent` (only `ack()` consumes) and
  `defineAgent({ prepareEvent })` for fresh facts in text turns. Never use
  `call.say` for notices: it is caller input.
- Voice: `run: voiceCall({ room, greeting?, idleMs?, maxDurationMs?, openDelayMs?,
  realtime?, announce?, offCall?, events? })` from `glove-foundry/voice`. It hosts
  `RealtimeAgent` over the assembled agent, saves both sides to the store, speaks
  delegation updates and mesh messages at the next pause (8 s max hold), and keeps Foundry's
  bookkeeping tools and every `requiresPermission` tool off the call (the
  realtime path has no approval step). A delegation run with no live call is
  saved to the conversation unless `offCall` handles it; or route
  `source.kind === "delegation"` runs to `ctx.defaultRun()` with a text model.
- Rooms are `{ open(call), close() }` calling `call.joined()` / `call.left()`.
  `webSocketRoom({ port, token })` serves PCM16 + JSON on its own port (put it
  behind a proxy on single-port hosts such as Kuiper); a LiveKit room wraps
  `LiveKitTransport` + `attachRealtime` from glove-voice-livekit and connects
  outward.
- GPT-Live (`provider: "openai-live"`) works in `voiceCall` as the others do:
  the call reports when the agent is heard, lets it speak again after a barge-in,
  saves whole utterances and sends silence while the mic is muted. Tune with
  `realtime: { host: { pauseMs, utteranceGapMs, silenceAfterMs, ... } }`; pass
  `host: false` if a wrapped adapter or your room already does these.
  Realtime VAD settings do not apply.
  To have the agent's own model think while GPT-Live talks, add
  `delegation: "client"` and `textModel: createAdapter(...)` to `s2sDrivenModel`:
  each request handed over is a turn of the agent's loop in the call's
  conversation, without the tools `voiceCall` keeps off the call. Keep
  `transcript` on (the model reads the request there). A turn running at hang-up
  is finished before the run ends, unless the run is cancelled.
  Read the [GPT-Live contract](https://github.com/porkytheblack/glove/blob/main/packages/glove-voice-s2s/README.md#gpt-live).

## Messaging existing agents: the hosted mesh

For agents that already exist as peers, each its own instance in one workspace
(a person's bots), Foundry hosts Glove Mesh. Owned workers belong in
`delegates` or `durableSubagents` instead.

- `mesh: true | { peers?, waitMs?, mount? }` mounts `glove_mesh_list_agents`,
  `glove_mesh_send_message({ to, content, in_reply_to?, blocking? })`,
  `glove_mesh_broadcast` and `glove_mesh_acknowledge`. Agents are addressed by
  instance id. Peers are the other instances in the workspace that pass
  `peers(self, peer)` (default: all); an agent can always answer whoever
  messaged it. `mount(ctx)` decides per run whether the tools are there. A
  `mesh` value with an `adapter` is the raw glove-mesh transport instead.
- A new message starts a thread: a conversation on the recipient, id = thread
  id, record on `context.meshThread`. The recipient's final non-empty reply goes
  back on its own; a failed or cancelled run sends a failure. Messages arrive as
  `<mesh-message id thread from name status?>`: into a run that listens via
  `ctx.onMeshMessage(handler)`, else as one new run (`source.kind` `"mesh"`) once
  no run holds the conversation. They ride the same event journal as delegation
  updates. A blocking send waits `waitMs` (default 90 s) in-run, then the run
  suspends (`suspension.kind` `"mesh"`). Open threads appear in runtime context.
  `runtime.listThreads(filter)` lists them; trace events are
  `mesh.thread.started|replied|failed|cancelled`, `mesh.message.sent`,
  `mesh.delivered`, `mesh.refused`.

## Screens, tables and secrets

Build none of these yourself: a form page, a table of open questions, a key store. Terminals and caches are the successors to the display manager, whose screens end with the run's process: in Foundry take a terminal for a question. Permission for a tool call stays `requiresPermission`.

**Terminals.** `defineApplication({ terminals: { url: ({ token }) => … } })` and `terminals: true`.

- Serve the links from the web server that knows who is signed in: `createTerminalHandler({ foundry, access })` from `glove-foundry/terminals`, where `foundry` is the runtime or a client. `access` returns `full`, `reduced`, `sign_in` or `none`, and `by: { id, name, outside }`. Leave `outside: false` to people you know to be the owner (compare with `terminal.ownerId`): their answer is their word, everybody else's is information.
- Opening a link must change nothing. Chat apps open links to preview them.
- For a screen you know in advance, give the agent a template (`terminals: { templates: [...] }`). It then fills in data, and can't get the layout wrong.
- `scope: "conversation"` when one instance talks with several people, so that its tools reach only the terminals of the conversation it is in.
- A button's `action` names one of the agent's tools. The runtime makes the call at most once and tells the agent how it ended. A press counts from the moment it is stored: cancelling or steering the run doesn't take it back, and the conversation's next run makes the calls that hadn't begun. Make such tools safe to be called with what the button says, let them stop when their `AbortSignal` aborts, and give `requiresPermission` to those an outsider mustn't press.
- A run's output has the link where a terminal stands. `request.source.kind` is `"terminal"` in a run that an answer started. Handle it in a custom `run` as you do `"delegation"`.
- Test without a browser: open one with a scripted model, answer with `runtime.terminals.act(id, { key, revision, acts }, reader)`.

**Caches.** `defineApplication({ caches: new FileCacheStore({ directory }) })` and `caches: true`.

- They are for records the agent keeps and shows: invoices, bookings, tasks. What it should remember about a person is memory, and what your product already stores stays in your database behind a tool.
- The agent designs its cache in a turn, or your code does with `runtime.caches.define(agentId, design)`. A new design is the next `version` with `steps`, and is refused when an open terminal would lose what it shows.
- Put a write that needs no judgement on the playbook: `caches: [{ cache, write: [...] }]`, filled from `{{$event.…}}`. With no `directives` the agent isn't started unless the write was refused.
- `cacheTransmission` with `cacheChangePredicate` makes a playbook follow changes. A playbook runs once in a chain, so two can't set each other off for ever.

**The vault.** `defineApplication({ vault: { store: new FileVaultStore(folder), executor: { folder } }, owner })` and `vault: true`.

- Give the executor a folder that no agent's shell, sandbox or file tool can read. `keyService: true` lets it work with nobody around, for uses the owner allowed for good.
- Tools of yours that take a secret are declared with `vaultTool`, or marked with `markTool` when they come from an app. The handler is the path of a JavaScript module and runs in the executor. List tools that a resolver picks in `vault.tools` too.
- The owner's side is `runtime.vault(owner)`, `client.vault(owner)`, or `createVaultHandler` from `glove-vault/http` behind your sign-in. Over HTTP Foundry serves it only with `requestAuthorization`.
- A use waits `waitMs` (20 s), then the agent goes on. When the owner decides later, the conversation is told, in a run whose `request.source.kind` is `"vault"`.
- For an agent that signs in to websites, take the `sign_in` tool from the README of `glove-vault` (it types the password over CDP and marks the field with `data-vault`), put it in `vault.tools`, and set `hideWhile: "[data-vault]"` on `cdpBrowser` or `kuiperBrowser`. Cover the field in your own recordings and live views.

**Who wrote.** `owner(agent)` and `sender(arrival)` return ids of your own. An arrival is from outside unless `sender` returns the owner's id. For a direct message of somebody else, pass `{ sender }` to `send`. The mark goes along through runs, delegations, messages between agents and schedules, and wherever it is set, what the owner allowed for good is asked again.

More: `packages/glove-foundry/docs/terminals.md`, `packages/glove-foundry/docs/vault.md`, and https://glove.dterminal.net/foundry/docs/terminals · https://glove.dterminal.net/foundry/docs/vault.

## Acting among other people

An agent that acts for its owner among other people is a parent that sends out a child: `runtime.spawnChild(parentId, { access })`. The child is data (same definition, grants fixed before it talks), so never write a second definition for the "public" version of an agent. Give each tool a grant by name or by app id; write tools declare `access: "write"`; tools that list records filter with `redact`; tools that create records list them in `result.records` with `action: "created"` (Foundry claims each for the acting instance in `defineApplication({ recordOwners })`; use `FileRecordOwnerStore` or your own store so claims survive a restart); tools that change records check `await recordOwnershipOf(call, [{ app, id }])` with `canWrite` and throw `ToolCallRefused`. Anything under a child (its own child, a durable worker it owns) is held to the narrowest grants along the chain, read at each run. The child reports what it cannot do; it never asks the other party, or its parent's standing grants, for more. The parent's owner acts on reports, and approvals are asked again while reports are pending. Limit mesh peers with `mesh.link`. Keep a `ledger` on the application to audit every call. Host apps drive it with `client.spawnChild`, `client.setChildAccess`, `client.reports` and `client.ledger` (or the REST routes under `/api/agent-instances/:id/…` and `/api/ledger`). See `packages/glove-foundry/docs/multiplayer.md`.

## Multi-agent systems

Choose the smallest correct composition surface:

- `delegates` for a fast agent that hands slow or tool-heavy work to siblings and hears back (see above).
- `defineSubagent` for an isolated nested task under a parent run. Its `tools` can project a least-privilege subset of `parent.tools`; its `layers` (including `configureLayer(layer, config)`) and `subscribers` mount on each invocation, before `configure`, and are disposed when the subagent's request ends.
- Foundry calls for typed agent-to-agent or agent-to-service invocation.
- `durableSubagents` for workers an agent owns that keep their identity, memory and files across tasks.
- The hosted mesh (`mesh: true`) for agents that already exist as instances messaging each other by id: bots passing work around a team.
- Playbook subscriptions for inbound events that can provision a workforce.
- Workspaces, conversations, inbox items, tasks, and artifacts for durable coordination.

Keep agent definition identity separate from agent instance identity in traces and APIs. Make concurrent campaigns distinct instances/conversations/runs so orchestration and progress remain legible.

## Calling and operating agents

Foundry already provides these surfaces; do not rebuild them in application code.

- Typed client: `createFoundryClient<FoundryRoutes>({ baseUrl })` from `glove-foundry/client` — `agent(route).create`, `createConversation`, `send` → `FoundryRunHandle` (`wait`, `cancel`, `steer`, `events`), `conversationTranscript`, `install`/`uninstall`, workspace/inbox/tasks, approvals.
- Native REST under `/api/*` (instances, conversations, messages, runs, events with SSE, installations, approvals, workspaces, playbook subscriptions, activations, transmissions, topology) and an automation API under `/v1/runs`.
- OpenAI-compatible `GET /v1/models`, `POST /v1/chat/completions` and `POST /v1/responses`. `model` is an instance id, or a definition route with exactly one instance; instances are never created implicitly. Reuse `user`, `conversation_id`, or the returned `x-foundry-conversation-id` header to continue a durable conversation.
- Approvals: a tool with `requiresPermission` (or an outbound transmission with `requiresPermission`) waits on a stored approval record (fail-closed). The run waits `approvals.waitMs` (60 s), then suspends; the approval stays open `approvals.expiresAfterMs` (7 days) through restarts, and deciding it resumes the conversation at the waiting call. Give each approval a link with `defineApplication({ approvals: { url } })`; read one with `client.approval(id)`; decide with `client.resolveApproval(id, "approve" | "deny")` or the inspector (`/approvals/:id`). The approval carries `toolCallUid`, the uid of the waiting call (issued by `toolCallIds` on `defineAgent`, else on `defineApplication`, else a conversation store with `newToolCallUid`, else random); the tool gets the same value as `call.uid` (sixth argument of `do`), so anything your app stores with a decision can be checked against the call it was made for.
- Steering is interrupt-and-restart: `handle.steer(message)` cancels the active run, waits (at most 10 s) for its process to finish `unAbortable` tools and cleanup, then starts a replacement run in the same conversation, so the replacement never reads history the old process is still writing.
- Built-in agent tools on every Foundry agent: `glove_foundry_spawn`, `glove_foundry_schedule`, `glove_foundry_schedules`, `glove_foundry_sleep`, `glove_foundry_background`, `glove_foundry_transmit`, `glove_foundry_conversations`, `glove_foundry_workspace`, `glove_foundry_shared_inbox`, `glove_foundry_tasks`, `glove_foundry_environment`. With `terminals`, `caches` and `vault` come `glove_terminal_*`, `glove_cache_*`, `glove_vault_*` and `glove_http_request`.
- Every run executes in a fresh child process, unless `execution.mode` is `"single-process"`. In a process of its own, `new MemoryStore(...)`, in-memory memory adapters, module variables and `MemoryFoundryDataAdapter` writes made inside a run do not survive to the next message; on a shared thread, what a module or the application keeps may still be there for a later run, but is neither durable nor private to it. In both, an agent whose `store` returns a plain `MemoryStore` forgets earlier turns. The starter templates keep everything under `.data/` (`FileFoundryDataAdapter`, `lib/file-store.ts`; the concierge also `lib/file-context.ts` and VFS persistence). Persistence has four independent boundaries: `FoundryDataAdapter` (`FileFoundryDataAdapter` for one host), a durable conversation `store`/`conversationStore`, native memory adapters, and working-environment VFS persistence.
- Install capabilities with `install(...)` on the instance, `client.install`, or `PUT /api/installations` (`{ agentId, kind, id, accountId?, config? }`; `accountId` selects a persisted account and must not go inside `config`); the inspector displays installations but cannot change them. Outbound delivery needs an enabled `defineBinding` for the instance.
- Health: `GET /health` (and `/health/detailed`) answer 200 when `ok` is true and 503 with the same body when a subsystem is down; `client.health()` returns the body either way.
- One runtime per data store: every runtime arms the schedules it finds, so replicas sharing a store would each fire them.

Handbook: https://glove.dterminal.net/foundry/docs · condensed reference: https://glove.dterminal.net/foundry/llms-full.txt
