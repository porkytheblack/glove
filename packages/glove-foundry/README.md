# Glove Foundry

Glove Foundry is an Effect-native application framework for typed, observable Glove agents. It gives agent projects the conventions that Next.js gives web projects: file routes, colocated composition, a development server, generated types, durable runtime data, and a stable client/API.

**[Read the Foundry handbook](https://glove.dterminal.net/foundry/docs)** for the guided architecture, installation, composition, applications, automation, workspaces, multi-agent, observability, and deployment documentation.

The development server includes a hierarchical inspector for definitions, instances, runs, automations, integrations, and shared workspaces. See the [inspector guide](./docs/inspector.md).

Build guided conversations with first-class, lazy `goals`, `facts`, `forms`, and
`contextProviders`. Native runners own behavior; adapters own saved progress,
evidence and answers. See [the guidance handbook](./docs/guidance.md) for scope,
durable SQLite setup, preparation, and a runnable example.

## Agents are data

A definition (`agents/<route>/agent.ts`) is everything a kind of agent can be,
like a server-rendered page that renders any props. The agents themselves are
instances, and who each one is lives in data: its `name`, `description`,
`context`, `installations` and `workspaceId`. Write one `bot` definition, not a
definition per bot; adding a bot, renaming it or giving it an app is a write
(`createAgent`, `configureAgent`, `install`), never a deploy. Read names, jobs
and per-user settings from the instance in resolvers, branch on its data rather
than its id, and let agents change their own data with tools. Split definitions
only by what a kind of agent can do or must load. See
[Agents are data](https://glove.dterminal.net/foundry/docs/agents-are-data).

## Your first agent application

Dependency installation is selected by default in the setup wizard. Foundry runs
your chosen package manager's `install` command in the generated project and waits
for it to finish before showing next steps. In non-interactive commands, add
`--install` to install automatically; use `--no-install` to defer it explicitly.

Use Node.js 22.13+ (recommended, including SQLite memory support); the CLI requires
at least Node 22. Run this in a terminal:

```bash
npx glove-foundry init
```

The Clack-powered setup guides you through a project directory, standalone or
Next.js integration, a starter, and your package manager. Review the plan before
any files are created. Arrow keys move, Enter selects, and Ctrl+C cancels. It never
asks for API keys. Installing dependencies is an explicit choice.

Choose **Guided example** for a first look: its travel concierge works without a
provider key. Choose **Minimal agent** when you want one agent and one tool and are
ready to configure OpenRouter. These are development starters, not durable storage
or preconfigured Telegram/Discord deployments.

For a repeatable, non-interactive setup:

```bash
npx glove-foundry init my-agent-app --template travel-concierge --package-manager pnpm --yes
cd my-agent-app
pnpm install
pnpm dev
```

Open `http://127.0.0.1:4141`, choose **Start a run**, select the concierge, and ask
“Find a flight to Nairobi.” Open that run to follow its model and tool events. Edit
`agents/concierge/agent.ts` to change behavior; the development server reloads it.
Run `pnpm typecheck` and `pnpm lint` after changes.

For live model responses, copy `.env.example` to `.env.local`, set
`OPENROUTER_API_KEY`, and restart `pnpm dev`. Keep that file out of version control.
The guided example stays in deterministic demo mode until a key is configured.

### Initializer options

| Option | Meaning |
| --- | --- |
| `--template travel-concierge\|minimal` | Choose a worked example or small starting point |
| `--target standalone\|nextjs` | Create a project or add agents to an existing app; Next.js is detected |
| `--package-manager pnpm\|npm\|yarn\|bun` | Choose install commands; existing lockfiles are detected |
| `--yes` or `--no-interactive` | Accept defaults without prompts; does not install unless `--install` is supplied |
| `--interactive` | Require a terminal; useful when accidental piping should fail |
| `--install` or `--no-install` | Install dependencies now, or print the command for later |
| `--help` | Show create and runtime command help |

Piped commands never wait for a prompt. Existing standalone directories must be
empty; Next.js integration preserves existing app files and refuses collisions.
If installation fails, your generated project remains available with retry steps.

### Before deploying

By default every run executes in its own process, and in
[single-process mode](#where-runs-execute) the next run may be on another thread. So
nothing the next message needs can live only in memory. Persist **four separate things**: Foundry runtime data
(instances, conversations, activations, workspace), Glove conversation
transcripts, structured memory, and working-environment files. Persisting one does
not persist the others. The starters keep all of them on disk under `.data/` with
single-host adapters (`FileFoundryDataAdapter`, a file-backed transcript store in
`lib/file-store.ts`, and — in the concierge — file-backed memory and VFS
persistence). Multi-host deployments need shared, transactional adapters. Runs that
wait are in memory too, unless `runQueue` gives them one of Station's queue adapters,
such as `SqliteAdapter` from `station-adapter-sqlite`. See
[Persistence](https://glove.dterminal.net/foundry/docs/persistence).

**Troubleshooting:** check `node --version` for engine errors, add a provider key
for the minimal starter, choose another `--port` if 4141 is occupied, and inspect a
failed run's events for provider failures. With npm, use `npm run dev` instead of
`pnpm dev`; generated README commands follow your selected package manager.

Inside an installed project, the framework binary also supports `glove foundry dev`
and `glove foundry start`, and for [factories](docs/factories.md) `check`, `add`, `list`
and `remove`.

Foundry binds to loopback by default. A non-loopback host fails closed unless the
application supplies `requestAuthorization`, an Effect-native adapter that returns
only an authorization decision. It may validate bearer/basic credentials, cookies,
or an identity from a trusted proxy; Foundry never stores or observes the credential.
The typed client accepts a matching per-request `authorization` adapter. Terminate
TLS and apply rate/network policy at the deployment boundary.

Without `requestAuthorization`, every program on the machine can call the API over
loopback, an agent's own shell included. It could then answer approvals and
terminals. Add one wherever agents run code.

## The mental model

Foundry keeps code and data deliberately separate.

| Kind | Lives in | Purpose |
| --- | --- | --- |
| Agent definition | `agents/<route>/agent.ts` | Reusable behavior and lazy assembly |
| Application, transmission, tool, MCP, memory, layer | Beside the owning agent | Reusable capability catalogue |
| Agent instance | `FoundryDataAdapter` | Workspace identity, context, installations, playbooks |
| Conversation | `FoundryDataAdapter` | One conversation owned by one instance |
| Playbook subscription | `FoundryDataAdapter` | Background policy that may provision zero, one, or many instances |
| Route/account/binding | Application data or topology adapter | External integration topology without credential material |
| Application connection | Application definition | Long-lived inbound provider worker |
| Terminal | `FoundryDataAdapter` | A screen an agent opened, and what people answered |
| Cache | The application's `CacheStore` | Tables an agent designed for itself |
| Vault | The application's `VaultStore`, sealed | Secrets a person saved for their agents |
| Schedule definition | Lazy agent resolver | Agent-local desired timing policy |
| Scheduled activation | `FoundryDataAdapter` | Reconstructed trigger created from a definition or agent tool |

An agent definition never declares request input or output. Foundry owns the `FoundryRequest` and `FoundryResult` contracts. An instance can be changed and reconstructed without editing its definition.

## Colocated agent composition

```text
agents/
  support-lead/
    agent.ts
    composition.ts
    apps/helpdesk.app.ts
    actions/respond.action.ts
    events/message-received.event.ts
    transmissions/messages.transmission.ts
    predicates/is-urgent.predicate.ts
    connections/provider-events.connection.ts
    tools/customer-context.tool.ts
    mcp/knowledge.mcp.ts
    memory/customer.memory.ts
    inboxes/work.inbox.ts
    layers/audit.layer.ts
    subscribers/metrics.subscriber.ts
foundry.application.ts
foundry.config.ts
```

```ts
// agents/support-lead/agent.ts
import { defineAgent } from "glove-foundry"
import { components } from "./composition.js"

export default defineAgent({
  description: "Owns difficult support conversations",
  components,
  model: (_agent, ctx) => chooseModel(ctx.message),
  systemPrompt: (_agent, ctx) => promptFor(ctx.agentInstance, ctx.message),
  tools: async (_agent, ctx) => toolsAllowedFor(ctx.agentInstance, ctx.message),
  memory: (_agent, ctx) => memoryFor(ctx.agentInstance, ctx.conversation),
  inboxes: (_agent, ctx) => loadInbox(ctx.agentId, ctx.conversationId),
})
```

Every lazy resolver receives the current native Glove `Message`, prior messages, request, definition id, instance id, conversation id, workspace id, instance context, and current installations.

### Agents in YAML

An `agents/<folder>/factory.yaml` defines agents as well. It has the fields of
`defineAgent`, for one agent or for several, and names tools, apps and the rest by their
file names:

```yaml
# agents/support/factory.yaml: support/desk and support/bug-writer
models:
  balanced: { provider: anthropic, model: claude-sonnet-5-6 }
defaults:
  model: balanced
agents:
  desk:
    description: A support agent for one company
    systemPrompt: You are support for {{context.company}}.
    tools: [find-ticket]                 # tools/find-ticket.tool.ts
    installations:
      - { app: helpdesk, config: { queue: billing } }
    durableSubagents:
      bug-writer: { agent: bug-writer }
  bug-writer:
    description: Files one clear issue for each bug
    systemPrompt: Check that nobody has reported it yet, then file it.
    tools: [find-ticket, file-issue]
```

What differs from one deployment to the next is a variable. A factory lists those that it
takes, and gets what `factories` in `foundry.config.ts` gives it, and nothing else that
Foundry has:

```yaml
env:
  HELPDESK_KEY:                 # has to be given; the tools read process.env.HELPDESK_KEY
  MODEL: claude-sonnet-5-6      # a default, for "{{env.MODEL}}" anywhere in the file
```

Tools, apps and transmissions can also be in a registry, which belongs to no agent. The
project's own is the `host` folder, and others are packages that you name in
`foundry.config.ts`. A factory points to what is in them by name, as in
`tools: [host:search-web, acme:translate]`. It never has their code or their keys, and can only
be used where they are there. A `factory.yaml` at the root of the project works as well.

With `factories: { folder: ".foundry/factories" }` in `defineApplication`, factories can be
added, replaced and removed while Foundry runs:

```bash
npx glove-foundry add ./reviewer --env TEAM=web
npx glove-foundry list
npx glove-foundry remove reviewer
```

`npx glove-foundry check` lists what is wrong with a factory, with the lines. See
[Factories](./docs/factories.md) for every field, and
[Build a factory](https://glove.dterminal.net/foundry/docs/factories/tutorial) to make one
from an empty folder.

## Filenames own code identity; data owns runtime identity

Every static primitive default-exports one definition. Foundry derives its id
from the convention path: `agents/support-lead/tools/calendar/today.tool.ts`
becomes `calendar/today`. Static definitions do not repeat an `id` string.

Code-authored relationships use imported values. Runtime policies are composed lazily by the agent definition and normalized only when they become instance data.

```ts
const inbound = defineInboundRoute({
  id: "helpdesk-inbound",
  transmission: helpdeskTransmission,
  account: supportAccount,
  visibility: "workspace",
  enabled: true,
  config: {},
})

export default defineAgent({
  description: "Support lead",
  playbooks: (_agent, ctx) => [composePlaybook({
    name: "urgent-support",
    transmission: helpdeskTransmission,
    match: {
      event: messageReceived,
      routes: [inbound],
      predicate: { definition: isUrgent, parameters: { minimum: ctx.agentInstance.context.minimum ?? 3 } },
    },
    directives: [{ action: respond, instruction: "Resolve the request." }],
    applications: [helpdeskApp],
  })],
  // model, tools, and other lazy surfaces...
})
```

The stored instance contains `definitionId`, installation ids, transmission ids, event ids, action ids, account ids, and route ids because JSON and databases cannot preserve object identity. Reconstructors validate and freeze that data on load. Raw string references remain appropriate at HTTP, database, and frontend boundaries. Accounts, routes, bindings, instances, and conversations also keep explicit IDs because they are dynamic records that a UI or adapter may create. Code points to those dynamic records through the record value, such as `{ account: supportAccount }`; it does not copy their ids.

Definition config is followed through the imported value. Zod config schemas infer `install(...)` and decoded install-hook config; Effect transmission schemas infer account metadata, route config, inbound events, and outbound input/output. `defineConfig` preserves its exact type and rejects unknown framework keys.

## Applications, transmissions, and connections

Applications are headless, installable capability definitions. They may own multiple inbound and outbound transmissions. Outbound transmissions become tools only when the application is installed on an instance. Calling one of those tools awaits and returns the outbound adapter's schema-validated result; grants, credentials, and adapter execution remain in the parent runtime. Set `outbound.requiresPermission` to a boolean or payload predicate for exact-input approval. `outbound.project` can remove presentation-only material from model-visible data, while `outbound.render` retains a UI-only projection in tool history—for example, a browser screenshot can render without copying its base64 bytes into model context. Framework-authored fire-and-forget transmissions keep their asynchronous command semantics.

```ts
// connections/provider-events.connection.ts
export default defineConnection({
  description: "Receives provider events",
  transmissions: [messageTransmission, reactionTransmission],
  connect: (ctx) => Effect.gen(function* () {
    const session = yield* openUserOwnedProviderAdapter(ctx.account)
    yield* ctx.ready()
    yield* session.consume((event) => ctx.receive({
      route: chooseRoute(ctx.routes, event),
      eventId: event.id,
      threadKey: event.threadId,
      awaitCompletion: true,
      raw: event,
    }))
  }),
})
```

Foundry supervises connection lifetime and retry, but never acquires or refreshes credentials. Account references contain only metadata and an opaque `accessRef`. Your `accountSessions` or provider adapter owns credential material and refresh.

`receive()` resolves after durable dispatch by default. A stateful consumer that
awaits each event in order can set `awaitCompletion: true`; its Effect then remains
open until every matching run is terminal, preventing successive chat turns from
racing one transcript. Leave it unset for dispatch-oriented streams or manage a
per-conversation queue in a transport that needs unrelated threads to proceed in
parallel.

Connections are desired only when:

- an instance has installed the application and has a matching inbound playbook; or
- an enabled playbook subscription targets the application installation.

This covers webhook/socket ingestion and long-lived provider bots without exposing the execution backend as a framework primitive.

MCP entries can resolve lazily from typed installation data in the same way. The instance owns the selected URL, metadata, and tool exclusions; the agent-owned `mcpAdapter` receives the decoded selections and resolves fresh auth headers only when `glove-mcp` connects.

```ts
const projectMcp = defineMcp({
  description: "Instance-selected project MCP",
  config: z.object({
    serverUrl: z.string().url(),
    tokenEnvironment: z.string(),
  }),
  entry: ({ config }) => ({
    name: "Project tools",
    description: "Project-specific capabilities",
    url: config.serverUrl,
  }),
})

export default defineAgent({
  // ...
  mcpAdapter: ({ resolved, conversationId }) =>
    Effect.succeed(mcpAdapterFor(conversationId, resolved)),
})
```

Credential acquisition and refresh still belong to `mcpAdapterFor`; persisted installation config should contain only a reference such as an environment-variable or vault-record name.

### Apps people connect

When each person connects their own account (Gmail, Linear, a calendar), put the provider's MCP server on a Foundry app. The app opens it with the installation's account, decides per tool, and also owns the sends and incoming events:

```ts
export default defineApp({
  description: "Gmail: read mail, send as the owner, new mail as it arrives",
  outbound: [gmail],                       // glove_app_gmail__gmail_send, delivered by Foundry after approval
  connections: [gmailWatch],               // new mail into a playbook
  mcp: {
    entry: { name: "gmail", description: "Read the owner's mail", url: "https://gmailmcp.googleapis.com/mcp/v1" },
    auth: (session) => ({ authorization: `Bearer ${(session as GoogleSession).accessToken}` }),   // inside accountSessions.withSession
    tools: (tool) => (tool.readOnly ? "allow" : "ask"),                         // or "hide"
  },
})
```

Install it with `accountId`. `defineRepl({ programmaticTools: { select: ({ apps }) => apps.flatMap((app) => app.tools.filter((tool) => tool.readOnly)), keepDirect: false } })` gives the reads to the program as `gmail.search_threads(...)` and takes them out of the direct tool list. Keep accounts in your own store and hand Foundry an `AccountDirectory` through `defineApplication({ services })`; `fileTopologyStore(file)` keeps the routes and bindings you write at runtime.

## Background playbooks and lazy provisioning

A playbook is serializable runtime policy. It is composed by an agent resolver or frontend from transmission primitives, then persisted on the instance. Executable normalization, authentication, predicates, serialization, and delivery live on the transmission definition.

```ts
const [urgentSupport] = agentInstance.playbooks
await runtime.putPlaybookSubscription({
  id: subscriptionId, // runtime data id from your UI/data layer
  workspaceId: agentInstance.workspaceId,
  enabled: true,
  playbook: urgentSupport,
  targets: runtimeSelectedTargets,
  createdAt: now,
  updatedAt: now,
})
```

Provisioning modes:

- `singleton`: one stable instance for the subscription target.
- `per-thread`: one instance per inbound route/thread.
- `per-event`: a new stable instance per external event id.
- `existing`: deliver only to listed persisted instance ids.
- `custom`: delegate one-to-many selection to the application `provisioner` adapter.

The data adapter atomically enforces `provisioningKey`. Inbound delivery claims are also adapter-backed, so retrying the same route/event does not create duplicate runs.

A conversation has one run at a time. An inbound event for a thread whose run is still working joins that run's turn at its next tool step; one that arrives during its final answer starts the thread's next run once it is free. Until a run has finished with an event, the event is kept as pending in the data adapter (`FileFoundryDataAdapter` keeps it on disk; custom adapters implement the optional `putPendingInbound`, `deletePendingInbound` and `listPendingInbound`), and a restart delivers it again.

## Conversations and shared work

Different conversations run in parallel; one conversation runs one run at a time. A run asked for while another holds the conversation waits (pending, holding no concurrency slot, its wait not counted against its timeout) and starts once the run ahead has finished. Steering's replacement goes ahead of waiting runs. Schedule firings wait in their process, before reading history.

One agent instance can own many conversations. Messages use native Glove content parts,
and media parts may retain an optional human-facing filename. The server keeps JSON at
a conservative 1 MB by default; a trusted multimodal deployment can set the typed
`server.messageBodyBytes` bound for larger base64 messages. Foundry also provides
adapter-backed workspace entries, shared inbox items, tasks, and scoped environment
values. These are data primitives, not prompt conventions, so agents can pass documents
and work records by reference instead of copying context.

The built-in **Chat** page is a durable WebChat surface over those same primitives.
It lists conversations per runtime instance, reloads exact native Glove history from
the configured `store`/`conversationStore`, accepts text and file content parts, and
supports cancel plus interrupt-and-restart steering. The typed client exposes the
same read boundary:

```ts
const transcript = await foundry.conversationTranscript(agent.id, conversation.id, {
  limit: 100,
})
```

`transcript.persisted` is `false` when the agent has no configured conversation
store. Foundry does not fabricate history from retained runs or UI state.

## Least-privilege subagents

Subagents may declare fixed tools or project an invocation-time subset from the
fully assembled parent. That lets a subagent inherit an installed application or
MCP read operation without receiving the parent's write/admin surface. The
projection is resolved only when the subagent is called, after instance
installations and message-dependent assembly have completed.

```ts
import { getToolJsonSchema } from "glove-core"

// Names of tools the parent has mounted that the subagent may use.
const READ_ONLY = new Set(["web_search", "web_read", "workspace_read_file"])

defineSubagent({
  name: "researcher",
  description: "Research one bounded question",
  systemPrompt: "Return evidence, uncertainty, and a concise conclusion.",
  tools: ({ parent }) =>
    parent.tools
      .filter((tool) => READ_ONLY.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        jsonSchema: getToolJsonSchema(tool),
        do: (input, _display, _agent, signal) => tool.run(input, undefined, signal),
      })),
})
```

The child keeps its isolated store, compaction policy, model, prompt and skills.
Its `layers` and `subscribers` mount when the subagent is invoked and are
disposed when its request ends. Parent subscribers still receive the subagent
lifecycle bracket, so the subagent call remains visible in the same run trace.

## Layered agents: delegates

Split an assistant by how fast each part must answer, what it must remember,
and how long it runs. The agent that talks to the person stays fast and keeps
their context; sibling agents do the slow, tool-heavy work in their own
processes and conversations, and report back.

```ts
// agents/assistant/agent.ts — the interactor
export default defineAgent({
  description: "Talks with the person and hands work to the others",
  model: fastModel,
  systemPrompt: interactorPrompt,
  memory: [personal],
  delegates: [
    { agent: "coder", description: "Writes and runs code. Takes minutes." },
    { agent: "researcher", description: "Reads the web and cites sources." },
  ],
})

// agents/coder/agent.ts — a worker
export default defineAgent({
  description: "Writes and runs code in a sandbox",
  model: strongModel,
  systemPrompt: coderPrompt,
  workingEnvironment: coderWorkspace,
  answerWaitMs: 120_000,
})
```

`delegates` names siblings by route and adds two tools to the interactor:
`glove_foundry_delegate` hands off a task and returns at once, and
`glove_foundry_reply` answers a worker's question or sends more instructions.
Each delegation runs as its own conversation on a worker instance (one per
interactor instance and worker), which carries the interactor instance's
context. The worker gets `glove_foundry_ask`; its final reply is the result.

Results and questions come back to the conversation that delegated. A handler
registered with `ctx.onDelegationUpdate` (`voiceCall` uses one) takes them
directly. Otherwise, one that arrives while the delegating turn is still
calling tools joins it at the next tool step as a Glove event, read as the same
`<delegation>` message. Anything the run did not read goes back to the runtime
when it ends and, once the conversation is free, starts one run carrying
everything that arrived. A worker's question waits up to `answerWaitMs`
(default 90 s) inside the same run, so a worker holding a browser or sandbox
session keeps it; after that the run suspends and the answer starts a new run
in the same conversation. Follow-up replies reach a worker that is still
working at its next tool step. Open
delegations appear in the interactor's runtime context, and
`runtime.listDelegations()` lists them all. See
[`examples/foundry-layered-assistant`](../../examples/foundry-layered-assistant).

## Messaging existing agents: the hosted mesh

Workers an agent owns belong in `delegates` or `durableSubagents`. When the
agents are peers that already exist, each its own instance in one workspace (a
person's bots, say), Foundry can host [Glove Mesh](../glove-mesh) between
them. `mesh: true` gives an agent `glove_mesh_list_agents`,
`glove_mesh_send_message`, `glove_mesh_broadcast` and `glove_mesh_acknowledge`,
and it messages its peers by instance id. Its peers are the other instances in
its workspace, so who is on a team is data.

```ts
// agents/bot/agent.ts — one definition; every bot is an instance
export default defineAgent({
  description: "One of a person's bots",
  model: botModel,
  systemPrompt: botPrompt,
  mesh: { waitMs: 60_000 },
})

// your application — the bots are instances in the person's workspace
await foundry.createAgent("bot", { id: "ada-sales", workspaceId: "ada", name: "Sales" })
await foundry.createAgent("bot", { id: "ada-ops", workspaceId: "ada", name: "Ops" })
```

A new message starts a thread: a conversation on the recipient. The recipient's
final reply goes back on its own; a failed or cancelled run sends a failure. It
can ask back with `glove_mesh_send_message`, and the sender answers with
`in_reply_to`. Messages reach a run that is listening (`ctx.onMeshMessage`, used
by `voiceCall`) directly. Otherwise they wait until the conversation is free and
start one run (`source.kind` `"mesh"`) carrying everything that arrived, as
`<mesh-message>` blocks. A blocking send waits up to `waitMs` (default 90 s)
inside the same run, so a worker holding a browser or sandbox session keeps it;
after that the run suspends and the reply starts a new run. Open threads appear
in the sender's runtime context, and `runtime.listThreads()` lists them.
Mesh messages ride the same event journal as delegation updates, so they are
handed over again after a restart.

`peers(self, peer)` narrows who an agent may message, from data; an agent can
always answer whoever messaged it. `mount(ctx)` decides per run whether the
tools are there, so a scheduled research run can be kept from messaging anyone.
A `mesh` value with an `adapter` is the raw Glove Mesh transport instead
(`FoundryMeshConfig`). See
[`examples/foundry-bot-crew`](../../examples/foundry-bot-crew).

## Voice calls

`glove-foundry/voice` runs an agent as a live call. Use it as the definition's
`run`; the agent's model must be `s2sDrivenModel(...)`.

```ts
import { voiceCall, webSocketRoom } from "glove-foundry/voice"

run: voiceCall({
  room: (ctx) => webSocketRoom({ port: callPort(ctx), token: callToken(ctx) }),
  greeting: "Greet the caller in one short sentence.",
})
```

The call uses the assembled agent's prompt, tools and runtime context, saves
what both sides say to the conversation store, and speaks delegation results
and questions, and mesh messages, at the next pause. Foundry's bookkeeping tools and any tool that
needs an approval stay off the call; delegate that work instead. A room is any
`{ open(call), close() }`: `webSocketRoom` serves PCM16 over one WebSocket, and
a LiveKit or phone room calls `call.joined()` and `call.left()` the same way.

With GPT-Live, the agent's own model can do the thinking while the voice model
talks: `s2sDrivenModel({ provider: "openai-live", delegation: "client", textModel })`.
Each request it hands over runs as a turn of the agent's loop in the same
conversation. See
[the package guide](../glove-voice-s2s/README.md#the-agent-does-the-thinking).

## Terminals and caches

An agent can answer with something to tap: a choice, a form, a list, a whole
screen. It describes the screen as plain data, in its reply or with a tool, and
people open it from a link. The answer reaches the conversation once, however
much later it comes. A button can call one of the agent's tools, with the tap as
its permission.

```ts
defineApplication({
  data: new FileFoundryDataAdapter({ file: "./.data/foundry.json" }),
  terminals: { url: ({ token }) => `https://app.example.com/t/${token}` },
  caches: new FileCacheStore({ directory: "./.data/caches" }),
})

defineAgent({ terminals: true, caches: true /* model, prompt, tools … */ })
```

Your web server answers the links with `createTerminalHandler` from
`glove-foundry/terminals`, since it knows who is signed in. With `caches`, an
agent designs tables, writes to them and shows them on terminals that keep up.
Playbooks can write to them before the agent starts, and follow changes in them.
See [terminals and caches](./docs/terminals.md).

## The vault

`vault` lets agents use passwords, keys and tokens without ever seeing one. The
agent writes a reference, the person allows the use, and a separate process puts
the value in where it belongs and takes it out of whatever comes back.

```ts
defineApplication({
  vault: { store: new FileVaultStore("./.data/vaults"), executor: { folder: "./.data/executor", keyService: true } },
  owner: (agent) => String(agent.context.customer), // whose vault it is; the workspace by default
})

defineAgent({ vault: true /* … */ })
```

`sender` on the application says who wrote what came in by a route. Only what the
owner wrote themself counts as their word, for a vault and for approvals. See
[the vault](./docs/vault.md) for what it covers and what it doesn't.

## Programmatic tool workflows

`defineRepl` can expose an explicit projection of the fully assembled agent as
sandbox functions. This lets an agent use one Python, JavaScript, or Lisp program
to read, filter, loop, branch, and invoke several approved capabilities while
only the final value enters its conversation context:

```ts
defineRepl({
  language: "python",
  session: PySession.create({ actor: agentId }),
  mount: { frame: "workflow", discovery: "auto" },
  programmaticTools: {
    maxCalls: 50,
    select: ({ tools }) => tools
      .filter((tool) => tool.name.startsWith("workspace_"))
      .map((tool) => ({ tool, server: "workspace" })),
  },
})
```

Selection happens after dynamic installations and `configure`; returned entries
carry direct live tool references rather than parallel ids. The surface is empty
unless the definition opts in. Foundry revalidates Zod inputs, propagates aborts,
records safe per-call events, and refuses permission-gated calls inside the
program so an interactive approval cannot be bypassed.

## Immediate work, future work, and sleep

Schedules are composable agent-local primitives, never a root registry. A lazy `schedules(agent, ctx)` resolver loads desired schedules into Foundry, while running agents can manage their persisted triggers through framework-owned tools:

- `glove_foundry_spawn` invokes work immediately.
- `glove_foundry_schedule` creates a one-time (`at` or `after`), interval (`every`), or calendar-aware (`cron`) activation.
- `glove_foundry_schedules` lists, updates, or cancels triggers owned by the current instance.
- `glove_foundry_sleep` suspends the current logical run until an absolute time or for a duration, then wakes the same instance and conversation with a resolution message.

Both operations persist adapter-backed activation data before Foundry arms them. When one comes due, Foundry stores a schedule occurrence (stable id, `scheduledFor`, run and outcome) before it moves the activation's `nextOccurrenceAt` past it, then hands it to a run; on restart it delivers unfinished occurrences and re-arms from the stored cursor, not the current time. Delivery is at least once; key side effects on `request.source.occurrenceId`. Read occurrences with `runtime.listScheduleOccurrences()` or `client.scheduleOccurrences()`. The bundled memory adapter is for development, while a durable `FoundryDataAdapter` (with the optional occurrence methods) supplies production persistence.

Durations accept compact forms such as `30s`, `20m`, and `2h`, as well as Effect duration forms such as `20 minutes`. The execution backend remains private; agent projects see only these purpose-built tools and correlated activation events.

## Development and inspection

```bash
pnpm dev
```

The inspector presents a causal activation path:

```text
arrival → matching playbook → provisioned workforce → runs and outcomes
```

It also shows instance installations, active playbook subscriptions, application connections, and the correlated trace for each run. Backend-specific runner concepts are not part of the Foundry UI or public client.

Useful endpoints:

```text
GET  /api/manifest
GET  /api/agent-instances
PATCH /api/agent-instances/:id
GET  /api/conversations/:id/messages?agent=:agentId
POST /api/conversations/:id/messages
PATCH /api/conversations/:id
GET  /api/playbook-subscriptions
PUT  /api/playbook-subscriptions
GET  /api/application-connections
POST /api/transmissions/:routeId/fire
GET  /api/runs
GET  /api/events
GET  /api/terminals?agentId=:agentId&status=open
GET  /api/caches/:agentId
GET  /v1/models
POST /v1/chat/completions
```

The `/v1/chat/completions` endpoint accepts an agent instance id as `model`, supports SSE streaming, and returns `x-foundry-conversation-id`. Reuse `user`, `conversation_id`, or that header to continue the same durable Foundry conversation from an OpenAI-compatible client.

See [Building with Foundry](./docs/building-with-foundry.md), [Architecture](./docs/architecture.md), the compact [`examples/foundry-agent`](../../examples/foundry-agent), and the [Braind Storm workforce](../../examples/foundry-braind-storm).

## Where runs execute

Each run gets a process of its own, started by a separate managed Station 3 daemon.
When runs mostly wait for models and tools, or there are many of them, they can share
Foundry's own process and use several cores through a few threads:

```ts
// foundry.config.ts
export default defineConfig({ execution: { mode: "single-process" } });
```

Runs then start in milliseconds, and hundreds fit where a handful did. An agent named in
`execution.ownProcess` still gets a process for each run. See
[what stays the same and what to know first](docs/execution.md#everything-in-one-process).

## Browser, sandbox and daemon execution

Applications can opt into `glove-execution` and call `mountBrowser` / `mountSandbox` in `configure`,
using the same mount approach as other capabilities. Browser workflows run as
scripts through `execute_browser`, with native screenshot observations. See the
[execution guide](docs/execution.md) for setup, ownership and lifecycle limits.

The [Operator example](../../examples/foundry-operator) combines these mounts into a general-purpose browser and coding agent with a local console, persistent sign-in, container services and a documented live verification.

### Optional resources on the managed Station

Use `daemon: stationDaemon({ stationId, resources, onReady })` in your application definition (`stationDaemon` is exported from `glove-foundry/station`). Foundry then runs agent jobs and the application-supplied browser/sandbox adapters on one managed Station. Resource factories run once inside the daemon; agents still receive capabilities through explicit mounts. Omit this option for jobs only. See [setup, ownership and private connections](./docs/execution.md#one-station-for-jobs-and-resources).

See the [execution release handoff](./docs/execution-release.md) for verification, operational limits and publication steps.
