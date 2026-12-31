# Building with Glove Foundry

Foundry uses the filesystem for code identity and imported values for code relationships. You should not maintain matching string IDs for static definitions.

## Create and run

Use Node 22 or newer; Node 22.13+ is recommended and required by optional SQLite memory adapters. In a terminal, `init` opens a guided wizard: choose a directory, standalone or Next.js integration, guided or minimal starter, package manager, and dependency installation. Review the plan before any files are written. Arrow keys select, Enter confirms, and Ctrl+C cancels without creating the project. The wizard never requests credentials.

For CI or repeatable setup, use explicit choices:

```bash
npx glove-foundry init support-workforce --yes --target standalone --template travel-concierge --package-manager pnpm --no-install
```

`--no-interactive` also skips prompts; piped input never opens them. `--interactive` requires a terminal. `--install` opts into installation in scripts; otherwise install dependencies yourself. Existing project files are preserved; installation failures leave the generated project available for retry. Use `glove foundry init --help` for all setup and runtime flags. The [setup wizard and CLI reference](https://glove.dterminal.net/foundry/docs/getting-started) walks through the entire first run.

```bash
npx glove foundry init support-workforce
cd support-workforce
cp .env.example .env.local
pnpm install
pnpm dev
```

`glove foundry dev` discovers the source graph, derives identities, generates `.foundry/routes.d.ts`, and starts the runtime and inspector. Run the generated `typecheck` and `lint` scripts separately to validate types and authoring conventions.

The HTTP server keeps JSON requests at 1 MB by default. For a trusted multimodal
client that sends base64 images or documents, raise the explicit typed bound rather
than removing it:

```ts
export default defineConfig({
  server: { port: 4141, messageBodyBytes: 40 * 1024 * 1024 },
})
```

Native Glove media parts may include a human-facing `name`. A custom `run` handler can
persist or normalize those parts and then call `context.defaultRun(enrichedMessage)`
to keep the standard Glove loop and conversation semantics.

The generated project depends on caret ranges of the Glove versions the `glove-foundry` that created it was built against (for example `^0.4.2` when it was built with `glove-js@0.4.2`). That is not tidiness: an older range makes the package manager install a second copy of `glove-js`, and the two `JsSession` classes then fail to type-match.

### Templates

| `--template` | What you get |
| --- | --- |
| `travel-concierge` (default) | A travel agent that searches flights, installs a calendar application, replies over a chat transmission, remembers the traveller, wakes on a schedule, and owns a sandboxed VFS and REPL. One example per convention. |
| `minimal` | One agent and one tool. |

The travel concierge runs before you configure a provider — `lib/demo-model.ts` answers deterministically until `OPENROUTER_API_KEY` is set, so the first run produces a real trace with real tool calls.

### Adding Foundry to an existing Next.js app

```bash
cd my-next-app
npx glove foundry init . --target nextjs   # or just: npx glove foundry init .
```

A directory holding a Next.js app is detected, so `--target` is usually unnecessary. Foundry then joins the project rather than taking it over:

| Path | What lands there |
| --- | --- |
| `foundry/agents/**` | The agents |
| `foundry/foundry.application.ts` | Data adapter, accounts, routes |
| `foundry/package.json` | `{"type":"module"}`, scoping ESM to the agents |
| `foundry/lib/**` | The template's helpers, such as the durable transcript store |
| `foundry/.gitignore` | Ignores `foundry/.data/`, where runtime data, transcripts and memory are written |
| `foundry.config.mts` | Points the runtime at `foundry/agents` |
| `lib/foundry.ts` | A typed client your app imports |
| `app/api/<agent>/route.ts` | An example route handler |

Your `package.json` keeps its name, scripts, and unrelated dependencies; it gains `foundry:dev` and `foundry:start`. The Glove packages, `effect` and `zod` are set to the ranges this Foundry requires, replacing any version the app already declared (an app on `zod@3` is moved to `zod@4`). Every other file the app owns is left untouched; Foundry's runtime data goes to `foundry/.data/`, ignored by `foundry/.gitignore`.

The runtime is a separate process from `next dev`, deliberately — it holds durable state and should not restart when a component changes. The app reaches it over HTTP through `lib/foundry.ts`, so no part of the agent graph is bundled into your app, and `FoundryRoutes` stays a type-only import.

Two details make this work in a Next.js project specifically. A Next.js app is not `"type": "module"`, so Node would load the agents through the CommonJS resolver and fail on Foundry's ESM-only export map; the nested `foundry/package.json` scopes ESM to the agent tree, and `.mts` makes the config unambiguous whatever the root declares.

In production, set `FOUNDRY_URL` to wherever the runtime is deployed and keep it
inside a deliberate trust boundary. Loopback is the default. Foundry refuses to bind
another interface unless `foundry.application.ts` supplies an Effect-native request
authorization adapter:

```ts
import { Effect } from "effect"
import { defineApplication } from "glove-foundry"

export default defineApplication({
  name: "Support workforce",
  requestAuthorization: {
    identifier: "company-control-auth",
    challenge: 'Bearer realm="Support Foundry"',
    authorize: request => Effect.tryPromise({
      try: () => companyIdentityAdapter.authorize({
        authorization: request.authorization,
        cookie: request.cookie,
        path: request.path,
      }),
      catch: cause => new Error("Control authorization unavailable", { cause }),
    }),
  },
})
```

This is verification, not credential acquisition: your adapter owns tokens, cookies,
OIDC/trusted-proxy identity, refresh, revocation, and rate policy. The result is only
a boolean; credential material does not enter Foundry state, manifests, prompts, or
events. Put TLS and a restrictive firewall/proxy in front of any network-visible
listener.

A remote typed client resolves its own headers at request time:

```ts
const foundry = createFoundryClient({
  baseUrl: process.env.FOUNDRY_URL,
  authorization: {
    identifier: "company-control-client",
    headers: () => companyIdentityAdapter.requestHeaders(),
  },
})
```

For a single-host deployment, persist Foundry's mutable data with the bundled atomic file adapter:

```ts
import { FileFoundryDataAdapter, defineApplication } from "glove-foundry"
import { join } from "node:path"

const data = new FileFoundryDataAdapter({
  file: join(process.env.AGENT_DATA_DIR ?? ".data", "foundry.json"),
  agents: [primaryInstance],
  conversations: [primaryConversation],
  subscriptions: [inboundSubscription],
})

export default defineApplication({
  name: "Support workforce",
  data,
  conversationStore: createConversationStore,
})
```

`FileFoundryDataAdapter` coordinates sibling execution processes with an advisory lock and commits by atomic rename. It persists instances, subscriptions, delivery claims, addressed events and receipts, activations, conversations, workspace data, VFS snapshots, inbox items, tasks, and non-secret environment data. Use a transactional database adapter when several hosts need to share the same state.

## The filesystem is the static registry

```text
agents/
  lead/
    agent.ts                              -> agent id: lead
    apps/helpdesk.app.ts                  -> application id: helpdesk
    transmissions/tickets.transmission.ts -> transmission id: tickets
    predicates/is-urgent.predicate.ts      -> predicate id: is-urgent
    connections/ticket-events.connection.ts
    tools/customer-lookup.tool.ts
    mcp/notion.mcp.ts
    memory/customer.memory.ts
    layers/request-context.layer.ts
    subscribers/audit.subscriber.ts
    schedules/daily-review.ts
```

Nested files produce nested IDs: `tools/calendar/today.tool.ts` becomes `calendar/today`. Every convention file default-exports one definition. That default export is the value other files import and reference.

An explicit `id` remains a compatibility escape hatch for programmatic definitions, but the packaged ESLint preset rejects it in normal file-routed authoring.

## Define an agent

```ts
// agents/lead/agent.ts
import { MemoryStore } from "glove-core"
import { createAdapter } from "glove-core/models/providers"
import { defineAgent } from "glove-foundry"
import { components } from "./composition.js"

export default defineAgent({
  description: "Coordinates customer work",
  components,
  store: ({ conversationId }) => new MemoryStore(`lead:${conversationId}`),
  model: () => createAdapter({
    provider: "openrouter",
    model: process.env.OPENROUTER_MODEL ?? "openai/gpt-4.1-mini",
  }),
  systemPrompt: (_agent, ctx) =>
    `You are the lead. Workspace: ${ctx.workspaceId}. Message: ${ctx.message.text}`,
  tools: (_agent, ctx) =>
    ctx.message.text.includes("customer") ? [customerLookupTool] : [],
  inboxes: (_agent, ctx) => loadInbox(ctx.workspaceId, ctx.agentId),
})
```

An agent definition describes lazy assembly. It never declares request input or result output; those are Foundry contracts. An agent definition is also not an instance. Instances are durable data and may be created, updated, removed, or reconstructed independently.

### Agents are data

A definition is everything a kind of agent can be, like a server-rendered page
that renders any props. Each agent is an instance, and who it is lives on the
instance: `name`, `description`, `context`, `installations` and `workspaceId`.
Write one definition per kind of agent, never one per agent. A person making a
bot, renaming it or giving it an app is a write (`createAgent`,
`configureAgent`, `install`), not a deploy. Read names, jobs and per-user
settings from the instance in resolvers, branch on its data (`context.routines`)
rather than its id, and let agents change their own data with tools, such as a
`take_job` tool that writes `name` and `description` with `ctx.data.putAgent`.
A workspace is a tenant: its agents share workspace entries, and with `mesh` they are peers.
Add a definition only when a kind of agent runs differently, loads different
dependencies, or must never have another kind's tools.

An agent can also be written in YAML, in an `agents/<folder>/factory.yaml` with the same
fields. See [Factories](./factories.md).

## Define and compose colocated pieces

```ts
// agents/lead/tools/customer-lookup.tool.ts
import { defineSharedTool } from "glove-foundry"
import { Effect } from "effect"
import { z } from "zod"

const customerLookup = defineSharedTool({
  description: "Look up a customer",
  config: z.object({ region: z.string() }),
  create: ({ config }) => Effect.succeed(makeCustomerLookupTool(config.region)),
})

export default customerLookup
```

```ts
// agents/lead/composition.ts
import { composeAgent } from "glove-foundry"
import helpdesk from "./apps/helpdesk.app.js"
import customerLookup from "./tools/customer-lookup.tool.js"
import customerMemory from "./memory/customer.memory.js"

export const components = composeAgent(helpdesk, customerLookup, customerMemory)
```

`composeAgent` builds the agent-local catalogue. It does not install applications, MCPs, or shared tools. An instance selects those dynamically.

### HTTP and stdio MCP definitions

An MCP definition is a typed catalogue entry, not a global connection. Its instance
installation decides whether it is present for an agent. HTTP remains concise; stdio
uses an explicit transport:

```ts
const projectTools = defineMcp({
  description: "Approved project operations",
  entry: {
    name: "Project tools",
    description: "Search and update the mounted project",
    transport: {
      kind: "stdio",
      command: "/opt/agents/project-mcp",
      args: ["--stdio"],
    },
    includeTools: ["search_*", "read_*", "create_issue"],
    excludeTools: ["delete_repository"],
    resources: true,
    prompts: false,
    connectTimeoutMs: 15_000,
    requestTimeoutMs: 60_000,
    idleTimeoutMs: 15 * 60_000,
    maxLifetimeMs: 24 * 60 * 60_000,
  },
})
```

For HTTP, return `{ url: "https://mcp.example.com/mcp", ... }` or an explicit
`{ transport: { kind: "http", url }, ... }`. Authentication and stdio environment
values are connection-time adapter concerns: implement `getAuthHeaders` /
`getAccessToken` for HTTP and `getStdioEnvironment` for stdio. Never place their
resolved values in definition config, installation data, manifests, or events.

`includeTools` and `excludeTools` accept exact un-namespaced names or globs. A
non-empty allowlist is authoritative. `resources` and `prompts` independently control
capability-aware list/read and list/get utility tools. Selection and defensive result sanitization happen at the shared MCP
connection boundary, so boot reload, lazy activation, and scratchpad bridges see
the same safe capability set. Finite connection and request timeouts keep broken
servers from stalling a run indefinitely.
Stdio-only idle and lifetime limits can recycle memory-heavy children without
interrupting in-flight calls; adapter environment values are resolved again on reopen.

### Apps people connect

When a person connects one of their own accounts (their Gmail, their Linear),
connect it through an app, not a bare MCP definition. The app is the unit they
connect, and it holds everything about that provider: the MCP server whose
tools the agent uses, the account they open with, the transmissions that carry
events in and deliveries out, and the connection that listens.

```ts
// agents/assistant/apps/gmail.app.ts
export default defineApp({
  description: "Gmail: search, read and draft, send with approval, hear about new mail",
  config: z.object({ alwaysAllow: z.array(z.string()).default([]) }),
  inbound: [gmail],             // new mail, as events
  outbound: [gmail],            // sending, delivered by Foundry
  connections: [gmailWatch],    // users.watch + Pub/Sub, one per account
  mcp: {
    entry: { name: "Gmail", url: "https://gmailmcp.googleapis.com/mcp/v1" },
    // Runs inside the agent's accountSessions; Foundry never holds the token.
    auth: (session) => ({ authorization: `Bearer ${(session as GoogleSession).accessToken}` }),
    // "allow", "ask" or "hide" per tool. Default: read-only tools run, the rest ask.
    tools: (tool, { config }) =>
      tool.readOnly || config.alwaysAllow.includes(tool.name) ? "allow" : "ask",
  },
})
```

Install it with the person's account: `install(gmailApp, config, { account })`
in code, or `{ kind: "application", id: "gmail", accountId }` over HTTP. The
server's tools mount as `gmail__search_threads` and so on, opened with that
account; a stdio server gets `auth`'s result as its environment instead. An app
whose `mcp` has `auth` refuses an installation without an account, and its
connection closes when the run ends.

Splitting the work this way keeps each part where it is safest:

- **Reads and drafts** come from the provider's MCP server, through the app's
  tool policy.
- **Sends** belong in an outbound transmission when the provider's server has
  none or when the send should not run in the agent: Foundry delivers it in its
  own process, with the route's account session, after the exact input is
  approved, and only for a run whose bindings grant the route.
- **Incoming events** (new mail, a webhook) are an inbound transmission. A
  connection keeps the provider subscription alive per account; a playbook on
  the instance decides which agent hears them.

An app that is only an MCP server (Linear's, Google Calendar's) needs only
`mcp`. Accounts belong to your application: your OAuth callback stores the
account and its tokens, your `accountSessions` resolves and refreshes them,
and Foundry reads accounts through your account directory (see "Runtime
topology is data").

An agent can put its own policy around an app's generated send in
`configure(agent, ctx)`: replace the tool with one whose `requiresPermission`
applies the person's rules and whose `do` calls the original tool's `run`.
Glove asks for approval from the tool the model calls, so the wrapper's rule
is the one that counts, and delivery still happens in Foundry's process.
`configure` sees the instance, its conversation and the data adapter.

## Mount optional capabilities

Use `configure(agent, context)` to call capability packages' mount functions on the assembled agent. Register resource teardown with `context.onCleanup(() => handle.close())`; callbacks run in reverse order after execution, including failed setup or cancellation. Register cleanup as soon as you acquire a resource, before any later setup can fail.

Browser and persistent sandbox capabilities follow this pattern through the optional `glove-execution` package and its `mountBrowser` / `mountSandbox` functions. See the [execution guide](./execution.md#optional-capability-mounts) for Station adapter examples. These capabilities add no browser or sandbox API to `glove-core` or Foundry agent definitions.

## Mount a working environment, VFS, and REPL

Foundry mounts the native Glove packages; it does not reimplement their sandboxes. A working environment supplies a persistent virtual filesystem, named scripts, checkpoints, history, artifact export, and a closed model-facing verb set. A REPL is a separate computation surface over registered functions.

```bash
pnpm add glove-working-environment glove-js
# Use glove-python or glove-lisp instead when that is the better agent surface.
```

```ts
// agents/lead/workbench.ts
import { JsSession, defineFn } from "glove-js"
import {
  defineRepl,
  defineWorkingEnvironment,
  foundryDataEnvironmentPersistence,
} from "glove-foundry"
import { z } from "zod"

export const workspace = defineWorkingEnvironment({
  options: ({ assembly }) => ({
    limits: { maxVfsBytes: 64 * 1024 * 1024 },
    onVerb: event => assembly.controls.emit({
      type: "lead.workspace.verb",
      data: event,
    }),
  }),
  persistence: foundryDataEnvironmentPersistence({ scope: "agent" }),
})

export function createRepl(actor: string) {
  const session = JsSession.create({ actor })
  session.register(defineFn({
    name: "customers__active",
    description: "List active customers",
    input: z.object({ region: z.string().optional() }),
    readOnlyHint: true,
    handler: input => customerAdapter.listActive(input),
  }))
  return defineRepl({
    language: "javascript",
    session,
    mount: { discovery: "auto" },
    programmaticTools: {
      maxCalls: 50,
      select: ({ tools }) => tools
        .filter((tool) => tool.name.startsWith("workspace_"))
        .map((tool) => ({
          tool,
          name: `workspace__${tool.name.slice("workspace_".length)}`,
          server: "workspace",
          readOnly: ["workspace_read_file", "workspace_ls", "workspace_grep"]
            .includes(tool.name),
        })),
    },
  })
}
```

```ts
// agents/lead/agent.ts
export default defineAgent({
  workingEnvironment: workspace,
  repl: (_agent, ctx) =>
    ctx.messageText.includes("analyse") ? createRepl(ctx.agentId) : undefined,
  run: async (_agent, ctx) => {
    await ctx.vfs?.writeFile("/tmp/request.txt", ctx.messageText)
    return ctx.defaultRun()
  },
  // model, prompt, and other surfaces...
})
```

`workingEnvironment` and `repl` accept the same direct-value-or-lazy-resolver shape as the other assembly fields. JavaScript, Python, and Lisp sessions are supported through one discriminated `defineRepl` API. Foundry exposes the mounted `workingEnvironment`, its guarded `vfs` handle, and the native `repl` session to layers, `configure`, calls, and `run` handlers.

Installed apps arrive grouped. `select` receives `apps`, one entry per
installed app with its live tools already named for code, grouped under the
app and marked read-only where the server says so. Selecting an app's reads
gives the agent `gmail.search_threads(...)` and `linear.list_issues(...)` in one
program. `keepDirect: false` takes the selected tools out of the model's direct
tool list, so a large app catalogue stays out of context; a tool that needs
approval always stays direct.

```ts
programmaticTools: {
  select: ({ apps }) => apps.flatMap((app) => app.tools.filter((tool) => tool.readOnly)),
  keepDirect: false,
}
```

`programmaticTools` turns an explicit least-privilege projection of the live
agent tool registry into functions inside that sandbox. The selector runs after
application transmissions, instance-installed tools and MCPs, calls, memory,
mesh, and `configure`, so it sees the actual message-specific assembly. It must
return those exact tool objects (or `{ tool, ...discoveryMetadata }` wrappers),
not copied names. Nothing is projected by default.

This is the programmatic tool-calling path for workflows with several reads,
loops, filters, or branches: the model writes one complete program and only its
last, structurally bounded value returns to conversation context. A shared
`maxCalls` budget defaults to 50 for the assembled run. Foundry validates Zod
inputs again, forwards cancellation, records safe started/completed/failed
events for each underlying call, and refuses to execute a tool whose current
input requires interactive approval. The agent must call that tool normally so
the approval surface remains visible. Do not select outbound or destructive
tools merely because a sandbox can call them.

The working environment is closed after every Foundry run. Add a persistence adapter to restore its VFS on the next run. `foundryDataEnvironmentPersistence` uses the data adapter's private snapshot seam, derives ownership from the definition and instance or conversation, and never exposes VFS contents as workspace entries. It requires a durable `FoundryDataAdapter` shared by execution workers. For high-concurrency or large trees, provide a native persistent `Vfs` such as `cachedRemote` in the environment options and let that adapter own locking and storage credentials.

For HTTP requests and file transfers, put `fetchFiles()` from `glove-env-fetch` in the environment options’ `stdlib`. Mount `secret()` from `glove-env-secret` when scripts need scoped key metadata or references, and supply the same instance-scoped host store to fetch credential aliases. Neither credentials nor the store are included in the VFS snapshot; re-supply them each run. The [HTTP and secrets guide](../../glove-working-environment/HTTP-AND-SECRETS.md) covers the complete setup, private-network opt-ins, cancellation, and persistent store boundaries.

REPL bindings persist for the duration of the assembled run. Glove's native REPL packages intentionally do not define a cross-process snapshot format, so durable artifacts belong in the working environment VFS rather than hidden interpreter variables.

## Definitions reference definitions

Keep each transmission primitive atomic:

```ts
// agents/lead/predicates/is-urgent.predicate.ts
import { Effect } from "effect"
import { defineTransmissionPredicate } from "glove-foundry"

export default defineTransmissionPredicate({
  match: (event: { priority: number }, parameters) =>
    Effect.succeed(event.priority >= Number(parameters.minimum ?? 1)),
})
```

```ts
// agents/lead/events/ticket-created.event.ts
import { defineTransmissionEvent } from "glove-foundry"

export default defineTransmissionEvent({ direction: "inbound" })

// agents/lead/actions/resolve.action.ts
import { definePlaybookAction } from "glove-foundry"

export default definePlaybookAction({
  description: "Resolve the event that activated the playbook",
})
```

```ts
// agents/lead/transmissions/tickets.transmission.ts
import { Effect, Schema } from "effect"
import { defineTransmission } from "glove-foundry"
import ticketCreated from "../events/ticket-created.event.js"
import isUrgent from "../predicates/is-urgent.predicate.js"

const tickets = defineTransmission({
  name: "Tickets",
  description: "Ticket provider contract",
  events: [ticketCreated],
  account: {
    required: true,
    metadata: Schema.Struct({ workspace: Schema.String }),
  },
  inbound: {
    config: Schema.Struct({ queue: Schema.String }),
    event: Schema.Struct({
      id: Schema.String,
      threadId: Schema.String,
      priority: Schema.Number,
      body: Schema.String,
    }),
    classify: () => Effect.succeed(ticketCreated),
    predicates: [isUrgent],
  },
  outbound: {
    config: Schema.Struct({ queue: Schema.String }),
    input: Schema.Struct({ threadId: Schema.String, body: Schema.String }),
    output: Schema.Struct({ messageId: Schema.String }),
    observe: ({ threadId, body }) => ({ threadId, characters: body.length }),
    adapter: { deliver: (input) => userTicketAdapter.deliver(input) },
  },
})

export default tickets
```

```ts
// agents/lead/apps/helpdesk.app.ts
import { defineApp } from "glove-foundry"
import tickets from "../transmissions/tickets.transmission.js"
import ticketEvents from "../connections/ticket-events.connection.js"

export default defineApp({
  description: "Ticket application",
  inbound: [tickets],
  outbound: [tickets],
  connections: [ticketEvents],
})
```

The application can own multiple inbound and outbound transmissions. Installing it mounts outbound transmissions as validated tools. Each generated tool awaits the parent-owned delivery adapter and returns its output after the transmission's output schema validates it. The agent subprocess never receives provider credentials or an account session. Cancellation propagates back to adapters through `context.signal`. Connections remain dormant until an active instance or subscription needs the installed app and playbook.

Outbound inputs cross the worker boundary through a private, mode-0600 command record rather than the event stream or child stdout. Foundry deletes a settled exchange. Retained observability is redacted by default; define `outbound.observe(input)` when the transmission can expose a deliberate, secret-safe projection such as a route, byte count, or digest. Never return credentials or file bodies from that projection.

Outbound adapters that select an account receive `context.withAccountSession`. Use it to enter the same user-owned, operation-scoped credential boundary used by application installers and inbound connections:

```ts
adapter: {
  deliver: (input, context) => context.withAccountSession!(
    "tickets:reply",
    session => sendTicketReply(session, input, context.signal),
  ),
}
```

The session value is never added to Foundry data or observability. Credential acquisition, refresh, SDK construction, and cleanup remain responsibilities of the adapter supplied on the agent definition.

Inbound connections normally isolate conversations by route and `threadKey`. A
trusted identity adapter can additionally provide an agent-scoped
`conversationKey` when two authenticated external identities represent the same
principal:

```ts
yield* context.receive({
  route,
  eventId: event.id,
  threadKey: providerThread.id,
  conversationKey: `principal:${resolvedIdentity.id}`,
  conversationScope: "agent",
  awaitCompletion: true,
  raw: event,
})
```

Foundry reuses an existing conversation whose data context has that key, or creates
a deterministic conversation for the agent. The transport thread remains on the
event and outbound route, so joining private history never changes where a reply is
delivered. Only use this after an adapter authenticates and explicitly links the
identities; route-scoped isolation remains the default.

`receive()` normally resolves once matching runs have been durably dispatched. Set
`awaitCompletion: true` for a stateful chat or voice transport that must not accept
the next turn until every subscribed run reaches a terminal state. This keeps a
conversation transcript ordered without changing direct requests or unrelated
connections. A high-throughput adapter can instead keep the default and implement
its own per-conversation queue.

## Config is inferred from its definition

Zod config schemas flow into `install`, layer and memory selection, and the install callback:

```ts
const helpdesk = defineApp({
  description: "Ticket application",
  config: z.object({ queue: z.string(), retries: z.number().default(2) }),
  install: ({ config }) => {
    config.queue   // string
    config.retries // number
    return Effect.void
  },
})

install(helpdesk, { queue: "support" })        // valid
install(helpdesk, { queue: 42 })               // TypeScript error
```

Effect transmission schemas flow into account metadata, route config, inbound events, outbound inputs, and outbound outputs. Use `configureLayer(layer, config)` and `configureMemory(memory, config)` when those definitions expose config schemas. `defineConfig({...})` rejects unknown top-level and nested framework keys while retaining the exact inferred value type.

Runtime decoding still runs at every persistence or execution boundary; TypeScript is not the only validator.

## Runtime topology is data

Accounts, routes, bindings, agent instances, and conversations are data records. Their IDs are not static code identities: a UI or adapter may create and update them, so their IDs remain explicit.

```ts
// agents/lead/topology.ts
import { defineAccount, defineInboundRoute } from "glove-foundry"
import tickets from "./transmissions/tickets.transmission.js"

export const supportAccount = defineAccount({
  id: "support-account",
  transmission: tickets,
  externalAccountId: "support-team",
  accessRef: "my-adapter://support-team",
  metadata: { workspace: "support" },
})

export const ticketInbound = defineInboundRoute({
  id: "ticket-inbound",
  transmission: tickets,
  account: supportAccount,
  visibility: "workspace",
  enabled: true,
  config: { queue: "support" }, // inferred from tickets.inbound.config
})
```

`accessRef` is opaque to Foundry. Credential acquisition and refresh belong to the user-owned account-session adapter.

Foundry never creates accounts. When people connect accounts at runtime, keep
them in your own store and give Foundry a read-only `AccountDirectory` over it.
Supplying `services` replaces `defineApplication({ accounts })`, so list any
code-defined accounts in your directory too. Routes and bindings you write when
someone connects (`putRoute`, `putBinding`) live in the topology store; on a
single host, `fileTopologyStore(file)` keeps them across restarts.

```ts
export default defineApplication({
  name: "Assistants",
  data,
  services: Layer.mergeAll(
    myAccountDirectory,                         // reads your accounts table
    fileTopologyStore(join(dataDir, "topology.json")),
    memoryEventStore,
  ),
})
```

Application connections find their account through that directory, so a newly
connected account starts its connection on the next reconciliation.

## Runtime-composed playbooks and dynamic installations

```ts
// agents/lead/agent.ts
import { composePlaybook, defineAgent } from "glove-foundry"
import resolve from "../actions/resolve.action.js"
import helpdesk from "../apps/helpdesk.app.js"
import ticketCreated from "../events/ticket-created.event.js"
import isUrgent from "../predicates/is-urgent.predicate.js"
import tickets from "../transmissions/tickets.transmission.js"
import { supportAccount, ticketInbound } from "../topology.js"

export default defineAgent({
  description: "Support lead",
  playbooks: (_agent, ctx) => [composePlaybook({
    name: "urgent-ticket",
    transmission: tickets,
    match: {
      event: ticketCreated,
      routes: [ticketInbound],
      predicate: { definition: isUrgent, parameters: { minimum: ctx.agentInstance.context.minimum ?? 3 } },
    },
    directives: [{ action: resolve, instruction: "Investigate and respond." }],
    applications: [helpdesk],
  })],
  // model and other surfaces...
})
```

```ts
import { defineAgentInstance, install } from "glove-foundry"
import lead from "./agent.js"
import helpdesk from "./apps/helpdesk.app.js"

export const leadInstance = defineAgentInstance(lead, {
  workspaceId: "support",
  installations: [install(helpdesk, { queue: "support", retries: 3 })],
  playbooks: [], // populated by the lazy agent resolver on its first assembly
})
```

`composePlaybook` is called at runtime, not exported as a static playbook definition. Foundry derives the playbook id, converts direct primitive references into a value-only record, and reconciles it onto the instance. A frontend can also provide instance playbook data directly; definition-origin policy and frontend-origin policy remain distinguishable.

## Background activation without an existing instance

```ts
const [urgentTicket] = persistedAgent.playbooks
await runtime.putPlaybookSubscription({
  id: subscriptionId,
  workspaceId: persistedAgent.workspaceId,
  enabled: true,
  playbook: urgentTicket,
  targets: runtimeSelectedTargets,
  createdAt: now,
  updatedAt: now,
})
```

The subscription is evaluated even when no matching instance exists. A matching inbound event can atomically provision one or many subscribed agents, create their conversations, and start their runs.

## Agent-local schedules and future work

```ts
const dailyReview = defineSchedule({
  name: "daily-review",
  timing: { kind: "cron", expression: "0 9 * * 1-5", timezone: "UTC" },
  message: "Review unresolved support work.",
})

export default defineAgent({
  schedules: (_agent, ctx) => ctx.agentInstance.context.paused ? [] : [dailyReview],
  // ...
})
```

```ts
// A running agent uses the framework-owned tool:
glove_foundry_schedule({
  message: "Review open support work.",
  timing: { kind: "every", interval: "24h" },
})

// Deliver through an outbound route this instance's playbooks declare.
// It asks for approval whenever the route's transmission requires it:
glove_foundry_transmit({ routeId: "support-replies", payload: { message: "Done." } })

// Suspend this conversation and wake the same instance later:
glove_foundry_sleep({
  kind: "for",
  duration: "20m",
  message: "Check whether the deployment has finished, then resolve it.",
})

glove_foundry_schedules({ action: "list" })
glove_foundry_schedules({ action: "update", activationId, timing: { kind: "every", interval: "2h" } })
glove_foundry_schedules({ action: "pause", activationId })
glove_foundry_schedules({ action: "resume", activationId })
glove_foundry_schedules({ action: "cancel", activationId })
```

Schedules are agent-local composable values; Foundry has no root schedule registry or automatically discovered schedule files. Immediate spawning, future activation, recurrence, management, and suspension are separate runtime operations. Pausing disarms a trigger without losing its message, timing, payload, ownership, or definition provenance; edits made while paused remain paused until an explicit resume. Foundry stores activation state through `FoundryDataAdapter` before arming it, so a durable adapter can reconstruct active work—and keep paused work disarmed—on startup. Each due occurrence is stored before the activation's cursor moves past it, so a crash between coming due and running never loses it; see [schedule occurrences](./architecture.md#schedule-occurrences). Sleep preserves the instance and conversation so the wake-up resumes with the same stored context.

Schedule management reloads the owning instance's persisted activations on each
tool call and overlays the current run's pending commands. A recurring run can
therefore inspect and cancel its own trigger even when it was inserted after the
assembly snapshot. Another instance's schedules do not appear in that tool view.

For an application-specific loop or goal controller, reuse these tools and store
the policy in `FoundryDataAdapter`; do not create another timer service. Mount native
`glove-memory/goals` for goal tracking. Durable coordination can use the optional
`compareAndSetWorkspaceEntry(entry, expectedUpdatedAt)` adapter method: `null`
means the key must be absent, an update compares the previously read timestamp,
and every accepted replacement must advance that timestamp. Validate the value
with the consumer's schema and retry conflicts against fresh state. Both bundled
adapters support it; database adapters should implement it transactionally. Every
writer to that coordinated key must use the same contract.

## Client and control protocols

Foundry exposes one runtime through three HTTP shapes. The native `/api` routes are
the typed control plane used by `createFoundryClient`. OpenAI-compatible clients can
use streaming or non-streaming `/v1/chat/completions` and `/v1/responses`. Automation
hosts can create an asynchronous run, inspect it, follow its events, and stop it:

```text
POST /v1/runs
GET  /v1/runs/:runId
GET  /v1/runs/:runId/events
POST /v1/runs/:runId/stop
POST /v1/runs/:runId/steer
GET  /v1/capabilities
GET  /health/detailed
```

All three paths resolve the supplied model to a persisted agent instance and write
into a durable conversation. Reuse `conversation_id`, `user`, or the returned
`x-foundry-conversation-id` header to continue the same conversation. Run-event
requests return JSON by default and become live server-sent events when the client
sends `Accept: text/event-stream`.

`/v1/capabilities` is authoritative: a client must inspect it instead of assuming a
control feature exists. Steering is explicitly `interrupt-and-restart`: Foundry
cooperatively cancels active work, waits for a terminal boundary, then starts the
guidance as a replacement run in the same durable conversation with lineage back to
the source. It never injects arbitrary text halfway through a tool side effect.
The typed client exposes the same boundary as `handle.steer(message)`, returning a
new run handle plus the source id and whether active work was interrupted.

Build chat hosts with `createFoundryClient`: resume durable conversations, read
`conversationTranscript`, follow correlated run events, and route new guidance
during active work through the typed steering operation.

## Effect approvals

A Glove tool can set `requiresPermission: true` or return a boolean from
`requiresPermission(input)`. In Foundry, an unset decision becomes a stored
approval record rather than an unresolved in-process display promise. The worker
waits `approvals.waitMs` (60 s); if nobody decides, the run suspends at that call
and the approval stays open (7 days, through restarts). A trusted host lists and
resolves the exact request, or opens one by id from a link
(`client.approval(id)`); a decision after the run suspended resumes the
conversation at the waiting call:

```ts
const [approval] = await client.approvals({
  runId: handle.id,
  status: "pending",
});

if (approval) {
  await client.resolveApproval(approval.id, "approve"); // or "deny"
}
```

Approval identity includes the agent instance, conversation, run, tool name, and
serialized tool input. Decisions are fail-closed when the channel is unavailable,
the run is cancelled, or the request expires. A custom conversation store that
omits permission methods receives a per-run exact-input overlay; stores that
implement Glove permissions may persist the decision under their own policy.
The inspector shows pending decisions on its overview and on the blocked run, with
the exact payload and direct approve/deny controls.

A button on a terminal is a permission of its own: the person pressed what it
says. Uses of a secret aren't Foundry approvals. The person allows those in their
[vault](./vault.md), with something that holds a key.

## Screens, tables and secrets

Three fields are off until you ask for them, and each needs a word from the
application:

```ts
// foundry.application.ts
export default defineApplication({
  name: "travel",
  data: new FileFoundryDataAdapter({ file: "./.data/foundry.json" }),
  terminals: { url: ({ token }) => `https://app.example.com/t/${token}` },
  caches: new FileCacheStore({ directory: "./.data/caches" }),
  vault: { store: new FileVaultStore("./.data/vaults"), executor: { folder: "./.data/executor", keyService: true } },
  owner: (agent) => String(agent.context.customer),
  sender: ({ event }) => (event as { from?: string }).from,
});

// agents/travel/agent.ts
export default defineAgent({
  description: "Finds and books buses",
  terminals: { templates: [busChoice], scope: "conversation" },
  caches: true,
  vault: { tools: [bookBus] },
  // model, prompt, tools …
});
```

- **`terminals`** lets the agent answer with something to tap. Serve the links
  from your web server with `createTerminalHandler`, since it knows who is signed
  in. Choose `scope: "conversation"` when one instance talks with several people.
- **`caches`** gives the agent tables of its own, which terminals can show and
  playbooks can write to and follow.
- **`vault`** lets it use secrets without seeing them. Tools of yours that take
  one are declared with `vaultTool` or `markTool`.
- **`owner`** and **`sender`** use the same ids. `owner` says whom an agent works
  for, the workspace unless you say otherwise. `sender` says who wrote what came
  in by a route. When it is the owner, it is their word. Otherwise it is
  information, and what they allowed for good is asked again.

The defaults for all of them keep data in files, which suits one machine. See
[terminals and caches](./terminals.md) and [the vault](./vault.md).

## Agents that act among other people

When an agent acts for its owner with someone outside the owner's trust
boundary, send out a child instead of writing a second definition:

```ts
const child = await client.spawnChild(owner.id, {
  name: "Maya's assistant",
  access: { create_event: "mine", list_events: { read: "all" } },
});
```

Mark each tool `access: "read"` or `"write"`; return `records` with
`action: "created"` from tools that create things, and ask
`recordOwnershipOf(call, refs)` in tools that read or change them; filter
results with `redact`; refuse with `ToolCallRefused`. The child reports what
it cannot do to the parent's shared inbox (`client.reports(owner.id)`), and a
parent run acting on reports asks the owner again. Set `ledger` and
`recordOwners` on the application for an audit trail and durable ownership.
See [Multiplayer instances](./multiplayer.md).

## Voice hosts

For typed `goals`, `facts`, `forms`, and `contextProviders` fields, see
[Guided conversations](./guidance.md). They mount native runners and providers
and expose typed execution handles; no custom layer is required.

A voice agent is an ordinary definition whose model is `s2sDrivenModel(...)`
and whose `run` is `voiceCall(...)` from `glove-foundry/voice`. The call hosts
`RealtimeAgent` over the assembled Glove, so the session gets the definition's
prompt, tools, memory and runtime context. It saves what both sides say to the
conversation store and ends when the room closes, nobody is connected for
`idleMs`, the run is cancelled, or `maxDurationMs` passes. A room is any
`{ open(call), close() }`; `webSocketRoom` serves PCM16 over one WebSocket and
other transports (LiveKit, a phone bridge) report `call.joined()` and
`call.left()` the same way.

Keep the call thin. Durable, slow or approval-gated work belongs to a delegate:
list workers in `delegates`, and the call speaks their results and questions at
the next pause in speech. `voiceCall` keeps Foundry's bookkeeping tools and any
tool with `requiresPermission` off the call, because a realtime session runs
tools directly and would skip the approval. A delegation result that arrives
after the caller hangs up runs as an ordinary turn (`source.kind` is
`"delegation"`); by default `voiceCall` saves it to the conversation, or pass
`offCall` to handle it, for instance with a text model. A call's agent on the
hosted mesh hears messages from its peers the same way (`announceMeshMessage`,
or your own `announce`); one that arrives after the call is a `"mesh"` turn.

Use `glove-voice-s2s` for Gemini Live, OpenAI Realtime, or GPT-Live and `glove-voice` for a
speech-to-text / Glove / text-to-speech pipeline.

GPT-Live selects `provider: "openai-live"` in `s2sDrivenModel` or
`createS2SAdapter`. It leaves work to its host that `voiceCall` does: saying when
the agent is heard, letting it speak again after a barge-in, making whole
utterances for the transcript, and sending silence while the caller is muted.
Tune that with `realtime: { host: { ... } }`, or pass `host: false` when a wrapped
adapter or your own room already does it. The adapter does not implement browser
WebRTC, and Realtime VAD settings do not apply. See the
[GPT-Live guide](../../glove-voice-s2s/README.md#gpt-live).

GPT-Live only talks, and by default a model at OpenAI thinks for it. To have the
agent's own model do that, set `delegation: "client"` and a `textModel`:

```ts
model: s2sDrivenModel({
  provider: "openai-live",
  delegation: "client",
  textModel: createAdapter({ provider: "anthropic" }),
}),
run: voiceCall({ room }),
```

Each request the voice model hands over is then a turn of the agent's loop in the
call's conversation, with its tools, guards, memory and subscribers, and the reply
is told to the caller. The tools kept off the call are kept from these turns too,
so approvals still belong to a delegate. A turn that is running when the call ends
is finished before the run ends, unless the run is cancelled; the run keeps its
slot until then. `transcript` can't be `false`, because the model reads the
request in the conversation. The trace shows `foundry.voice.request.started` and
`.finished`. An event that wakes the agent during a call also runs on the text
model: its reply is saved and not spoken, so pass `events` to tell it.

`examples/foundry-layered-assistant` is a fast interactor with personal memory
that takes text or calls and delegates to a coder and a researcher.
`examples/foundry-braind-storm` runs its briefing line on `voiceCall`. Phone bridges, LiveKit rooms and native audio hosts can use the
same instance/conversation boundary. Messenger-specific voice gateways and codecs
are consumer adapters, not built-in Foundry telephony services.

Core 4 runtime context is transient: goals, forms and pinned memory reach the model
without rewriting system instructions or persisted user turns. Native realtime
agents refresh that context silently at startup and after tool calls. Call
`await realtime.refreshContext()` after externally changing it, and forward
`addContextProvider` and `getRuntimeContext` from any custom runnable wrapper.

### Durable knowledge and documents

Persist conversation history, structured memory and VFS files separately. A durable
Foundry data adapter alone does not make an in-memory Glove store durable. For
single-host Node 22.13+ deployments, `glove-memory/sqlite` provides
`createSqliteMemoryAdapters({ file, namespace, schema })` for entity, episodic,
resource and pinned-context memory. Select namespaces from trusted instance
identity, not incoming tool input. See the [memory persistence guide](../../glove-memory/README.md).

Mount `documents()` from `glove-env-documents` through
`defineWorkingEnvironment({ options: { stdlib: [documents()] }, persistence })`.
It supplies native PDF and DOCX creation, inspection, editing and extraction within
the guarded VFS. Add the optional PDF extraction and rendering dependencies where
needed. Pass documents between agents as authorized durable artifact references;
do not copy entire file bodies into orchestration events. Persist the VFS before
run cleanup. See the [document adapter](../../glove-env-documents/README.md).

## Boundary checklist

- Static code identity comes from the convention filename.
- Static code relationships use imported values.
- IDs appear when definitions are serialized into durable data.
- Runtime data IDs remain explicit because users and adapters create those records.
- Applications, shared tools, and MCPs mount only when an instance installs them.
- A person's accounts connect through apps: MCP for tools, transmissions for sends and events, connections for subscriptions, your own account directory and `accountSessions` for credentials.
- Memory and inboxes are agent-definition surfaces and may resolve from current context/message.
- Working environments and one native REPL are agent-definition surfaces and may resolve from current context/message.
- VFS persistence, remote storage, and locking remain adapter-owned.
- Transmissions own executable integration logic; playbooks remain serializable policy.
- Provider adapters own credential acquisition and refresh.
- Voice rooms own audio transport; `voiceCall` owns the session and the transcript; Foundry owns the durable run.
- Product events reach a call through `voiceCall({ events })`: told at a pause from freshly prepared facts, as system context, with a durable delivery receipt per event. `call.say` is caller input and never carries notices.
- A definition is what a kind of agent can be; each agent, its name and its job are instance data.
- Interactors keep the person's context; workers keep one task's. Delegation results and questions come back to the conversation that delegated.
- Agents that already exist as peers in one workspace can message each other on the hosted mesh. Replies come back to the conversation that sent the message.
- A terminal belongs to the conversation that opened it, and that conversation hears of the answer. Your web server says who is answering.
- A cache belongs to one instance. Code reaches it through `runtime.caches`, other agents don't.
- A vault belongs to a person, whichever of their agents uses it. A run holds references and never a value.

## Durable subagents

Use `defineAgent({ durableSubagents: { research: { agent: researcher, inherit: { memory: "shared" } } } })`
for persistent owned workers. Existing task delegation can target the `research` name;
`glove_foundry_message` sends spontaneous messages to that worker or back to its parent.
See [Durable subagents](durable-subagents.md) for app permission modifiers, independent
run limits, direct client messaging, persistence boundaries, and archive/purge semantics.
