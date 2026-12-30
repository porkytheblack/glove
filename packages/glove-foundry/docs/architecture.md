# Architecture

## Boundary rule

Foundry exposes concepts that belong to an agentic application. Its execution engine is private and replaceable. Agent jobs run in a separate managed Station 3 daemon process, or in the control process itself with `execution.mode: "single-process"`. Both go through the same queue (`src/execution-core.ts`) behind one interface (`ExecutionBackend`), so nothing above it knows which it is. See [execution](execution.md) for the process boundary and lifecycle.

```text
file-routed code definitions           durable data
────────────────                       ────────────
agent definition ────────────────┐      agent instance
application + transmissions ─────┼──▶   installations + playbooks
tools / MCP / memory / layers ───┤      conversations + workspace state
working environment / REPL ──────┘      VFS snapshots + artifacts
                                        subscriptions + delivery claims

              resolve file identity and serialize here
```

No public config, client, HTTP route, manifest, or inspector component requires knowledge of the private runner.

## Definition versus instance

An agent definition is immutable code. Its convention filename owns its identity; the definition never repeats that route as an `id`. It describes the catalogue and lazy assembly functions available to all instances of that route. Applications, transmissions, predicates, connections, shared tools, MCPs, memory profiles, layers, subscribers, and playbook actions are reusable code primitives. Playbooks are runtime policy composed by an agent resolver or frontend. Schedules are agent-local definition values reconciled into runtime activation data; neither playbooks nor schedules have a global static registry.

An agent instance is mutable desired-state data:

```ts
interface AgentInstance {
  id: string
  definitionId: string
  workspaceId: string
  provisioningKey?: string
  context: Record<string, unknown>
  installations: AgentInstallation[]
  playbooks: AgentPlaybook[]
  createdAt: string
  updatedAt: string
}
```

`FoundryDataAdapter` is the source of truth. Every run reloads the instance and conversation, then assembles a fresh Glove from the referenced definition and current message. Lazy `playbooks` and `schedules` resolvers reconcile desired runtime data before Foundry executes subsequent activations. `configureAgent` atomically replaces frontend-editable context, installations, and playbooks.

Foundry ships an in-memory adapter for tests and a dependency-free `FileFoundryDataAdapter` for durable single-host deployments. The file adapter coordinates local worker processes with an advisory lock and commits state through atomic rename. Multi-host deployments provide a database-backed implementation of the same interface so the application model does not change.

Definitions never accept an invocation input or output schema. Foundry owns those contracts.

## Reference normalization

Code references values:

```ts
composePlaybook({
  name: "mention-response",
  transmission: messages,
  match: { event: messageReceived, routes: [inbound], predicate: { definition: isMention } },
  directives: [{ action: respond, instruction: "Answer the message." }],
  applications: [chatApp],
})
```

Persisted records reference ids:

```ts
{
  transmissionId: "messages",
  match: { event: "message-received", routeIds: ["chat-inbound"], predicate: { name: "is-mention" } },
  directives: [{ action: "respond", instruction: "Answer the message." }],
  applications: ["chat-app"]
}
```

File-routed definition helpers retain direct references for reusable code primitives. `composePlaybook` instead runs inside lazy assembly: Foundry derives a stable instance-scoped id, converts its imported references to strings, and persists the resulting policy. Reconstruction accepts the value-only storage/API form.

Runtime records are different: account, route, binding, agent-instance, and conversation IDs are data-owned because those records can be created or edited by a UI or adapter.

## Typed config flow

Config schemas belong to the definition that consumes them. Zod schemas infer the input accepted by `install`, `configureLayer`, and `configureMemory`, and infer decoded config inside their callbacks. Effect transmission schemas infer account metadata, route config, inbound events, and outbound input/output. All schemas are decoded again at runtime boundaries.

`defineConfig` keeps the exact inferred configuration type and rejects unknown framework keys, including nested server, execution, and observability keys.

## Applications and transmissions

An application owns one or many transmission definitions. A transmission may define:

- account metadata schema;
- capability declarations;
- inbound config/event schemas, authentication, normalization, classification, predicates, and serialization; and
- outbound config/input/output schemas and a delivery adapter.

An outbound contract may define `observe(input)` as a secret-safe projection for
retained telemetry. The validated delivery input itself crosses the worker boundary
through a private mode-0600 command record, not the observable event stream, and is
removed after the command settles. Without an explicit projection, Foundry records
only that the payload was redacted.

Applications are not installed by default. Their optional install hook is a headless factory that may contribute tools without receiving the Glove runtime or store. Foundry passes an operation-scoped account-session function when the user provided one; it never passes raw credentials.

## Inbound activation

```text
application connection / HTTP fire
              │
              ▼
 authenticate + normalize + classify
              │
              ▼
 match instance playbooks and durable subscriptions
              │
              ├── existing instances
              └── atomically provision zero, one, or many instances
                          │
                          ▼
              merge serialized event into a conversation
                          │
                          ▼
                    enqueue agent runs
```

The delivery key is `routeId:eventId`. The data adapter claims it before provisioning. A completed claim stores run ids; a retry returns those runs. Failed dispatch releases the pending claim.

## Playbook subscription

A subscription is durable data containing one playbook and one or more targets. It is evaluated even if no matching instance exists.

Each target selects a provisioning policy. The built-in policies derive deterministic `provisioningKey` values. A custom policy calls the application-owned provisioner, which can return multiple instance seeds. `provisionAgent` is atomic at the adapter boundary.

The subscription target also carries desired installations and initial context because these are instance data chosen by a frontend/operator, not static agent-definition defaults.

## Application connections

A connection is colocated with its application and names the inbound transmissions it may emit. It receives a narrow context:

- application/connection/definition/workspace identity;
- safe account metadata and routes;
- an abort signal;
- `ready()`;
- `receive()`; and
- optional user-owned `withAccountSession()`.

The supervisor derives desired connections from installed application + active playbook combinations. It starts, stops, retries, and observes them. Its implementation can use any backend; retry/worker topology is not exposed as an authoring primitive.

`receive()` is dispatch-oriented by default. A connection may set
`awaitCompletion: true` on an event when its transport requires an ordered session:
the Effect then remains open until all runs dispatched for that event are terminal,
or until the connection is aborted. This is an adapter-level ordering choice, not a
global runtime lock.

## Conversations and workspaces

Conversations are independent data records owned by an instance. Transmission conversations derive stable ids from route, instance, and external thread. Direct conversations can be created freely.

Workspace entries, inbox items, tasks, scoped environment values, and optional working-environment snapshots share the data adapter. They are suitable for document handles and coordination state across agents.

Adapters may implement `compareAndSetWorkspaceEntry(entry, expectedUpdatedAt)` for
optimistic atomic coordination. `null` requires absence; a successful replacement
must advance `updatedAt`. The memory and file adapters implement the same contract,
with file writes protected by the existing advisory lock. Consumers validate their
own value schema and retry a conflict against newly read state. Use this contract
consistently for every writer to a coordinated key; an unconditional
`putWorkspaceEntry` is not a compare-and-set. Workspace entries are shared
coordination data, not private memory or credentials.

Session loops and goal continuation are composable
agent policy over this data and normal scheduled activations. They do not introduce
a second scheduler, memory store, filesystem, or agent loop.

## Durable addressed events

Foundry's controller journals events before dispatch. A target is an exact agent instance and owned conversation. Direct durable-worker messages, task starts and updates, and inbound transmissions share this layer. The data adapter atomically claims target-scoped event IDs and stores pending, acknowledged or expired records; completed IDs remain for deduplication. The file adapter persists them across controller restarts.

The controller owns wake/defer deadlines and conversation admission. A live process receives native Glove events; a new event turn calls `processEvents` rather than synthesizing a user message. The internal execution envelope carries events separately from the application payload. Runtime-context providers continue to expose changing snapshots, including open durable-worker tasks. A local handoff directory is a transient transport, not an inbox or a durability boundary.

A successful execution result carries consumed-event receipts. The controller reconciles those receipts before replaying unfinished delivery on startup. A crash can repeat work between a side effect and acknowledgment, so delivery is at least once and effects should use event IDs for idempotency. Archival retains pending events; worker purge removes the owned journal and deduplication records. See [durable subagents](./durable-subagents.md) for authoring, policy, permissions and lifecycle details.

## Handled events and delivery receipts

By default a run consumes the events it was given: the default turn when it injects them, a custom handler when it returns. `context.onEvent(handler, match?)` opts a run into explicit acknowledgement for addressed events (agent messages and transmissions; delegation, mesh and approval deliveries keep their own paths). Matching events that started the run, and matching events that arrive through the run's mailbox while the handler is registered, go to the handler one at a time. Only `ack()` adds an event to the run's consumed receipts. The run waits for handler calls in flight before it reports them. On close, an unacknowledged event that arrived mid-run is handed back to the runtime and follows its idle policy; one that started the run stays pending and is part of the next run's events, which avoids a wake loop.

`prepareEvent` on a definition runs when the run's Glove event queue is taken for a turn. `say` replaces the content the turn sees; `suppress` acknowledges without injecting; a throw keeps the event queued, unacknowledged, and reports it in the result's `retryEventIds`. The controller then delivers it again after an exponential delay (1s to 5 minutes), instead of handing it straight back to wake another run.

`voiceCall({ events })` combines both on a live call. Its handler records a delivery receipt per event in the data adapter's receipt namespace (`claimEventReceipt`, `putEventReceipt`, `getEventReceipt`, `listEventReceipts`), which is separate from workspace entries. The receipt is written before each step with an effect: `dispatching` before the provider is asked, `accepted` after it took the text, the transcript message id after the framework-event line is written, `redirecting` with an event-derived `effectId` before a late-chat effect, `redirected` after. A redelivered event is handled from its receipt: `accepted`, `suppressed` and `redirected` are acknowledged without speaking; `redirecting` retries the same effect; `dispatching` from another run or call generation is held, never replayed and never redirected; `queued` waits for a pause or for the late-chat policy. "Accepted" is local transport acceptance, not audible delivery. Receipts are written in the child process, so the data adapter must be constructible there from `foundry.application.ts`.

## Schedule occurrences

The controller owns every timer: one-shot schedules, sleeps and recurring schedules. Station's scheduler is not used, so no schedule state lives in the execution daemon. An activation persists `nextOccurrenceAt`, the scheduled time of the next occurrence it owes, together with `scheduleRevision`, a hash of the configuration that cursor belongs to (target, message, payload, timing). Status and timestamp writes never change the revision, and neither does the order a store returns object keys in: the hash is taken over JSON with every object's keys sorted, so a PostgreSQL `jsonb` column is fine. A revision stored by 0.10.0, which hashed keys in stored order, still matches its configuration (with the timing keys in any order) and is kept as stored, so the ids of occurrences claimed under it do not change.

When the cursor comes due, under the activation lock, the controller:

1. builds the occurrence: id `occurrence_<sha256(activationId, revision, scheduledFor)>`, the request with `source.occurrenceId` and `source.scheduledFor`, status `pending` (or `skipped` under `misfire: "skip"`);
2. claims it with `claimScheduleOccurrence`, an insert-if-absent;
3. only then writes the activation with the cursor moved to the next occurrence (journal first: a crash before this step fires the same id again, and the claim deduplicates it);
4. admits it to the conversation gate like any other message and records `accepted` with the run id;
5. when that run settles, records `completed`, `failed` or `cancelled`.

On startup the controller first hands over every `pending` or `accepted` occurrence whose activation is still active under the same revision (others become `cancelled` with reason `paused`, `cancelled` or `superseded`), then re-arms activations from their stored cursor. A crash after a run's side effect but before its outcome is stored delivers the occurrence again with the same id, so delivery is at least once and effects should key on `source.occurrenceId`. A run stopped by a clean shutdown is not an outcome either: the next start delivers its occurrence again. A run that finishes during the shutdown is one, and is recorded before `stop()` resolves.

Pause, cancel and update cancel the activation's `pending` occurrences under the same lock that fires them, so a stale configuration never fires after it was replaced; an `accepted` recurring run finishes, and a one-shot's run is cancelled with it. Resume starts the cursor again from now.

The bundled adapters keep every open occurrence and the latest 100 terminal ones per activation. A data adapter without the occurrence methods gets an in-memory journal: occurrences are visible while the process runs but a crash can lose one.

## Working environment and REPL boundary

Foundry owns contextual selection, mounting, lifecycle, and observability. The native packages retain their own semantics:

- `glove-working-environment` owns the guarded VFS, script sandbox, tools, snapshots, limits, adapters, and cleanup;
- `glove-js`, `glove-python`, and `glove-lisp` own their interpreter sessions and capability catalogs; and
- consumer adapters own remote VFS storage, locking, credentials, and persistence policy.

An agent can resolve either surface from its current instance, conversation, workspace, or message. Foundry exposes the mounted environment and guarded VFS to execution contexts, snapshots before cleanup when a persistence adapter is present, and emits safe mount/save telemetry. It permits one REPL per assembled agent to prevent colliding execution and discovery tool names.

A REPL may declare `programmaticTools` as an explicit selector over the complete
live Glove tool registry. Foundry delays that REPL's public mount until calls,
instance installations, memory, mesh, and `configure` have finished, then
registers only the exact tool references returned by the selector. This makes
the primed function catalogue match the current message without turning every
agent tool into ambient authority. The projection owns a bounded call budget,
revalidates Zod inputs, propagates cancellation, and fails closed when a tool
input requires an interactive approval. Programmatic calls emit metadata-only
events; inputs, results, credentials, and interpreter state are not copied into
the trace.

The durable boundary is the VFS. Native REPL interpreter bindings are run-scoped and are not serialized by Foundry.

## Lazy assembly

Goals, facts, forms, and custom context providers are first-class lazy fields too.
Foundry mounts native runners with conversation-local scopes by default. Adapters
retain authoritative workflow state. A definition-provided goal program initializes
only absent state; later changes require an explicit native versioned revision.
See [guidance](./guidance.md) for preparation and persistence boundaries.

Every run resolves model, system prompt, tools, memory, inboxes, subscribers, layers, calls, playbooks, schedules, mesh, working environment, REPL, and custom build/run functions against `AgentAssemblyContext`. Resolvers can use both the instance and the current message, which makes message-dependent provisioning a first-class behavior rather than an environment switch.

Installable applications, shared tools, and MCPs are filtered by the current instance desired state. Memory belongs to the definition but can be selected lazily. Inboxes must always be lazy functions.

## Multiplayer: what lives where

Who a call runs for, what it may touch and the record of what it did are
split between the agent process (a fresh process per run by default) and the controller
(`FoundryRuntime`, which owns data):

| Piece | Where it is decided | How |
| --- | --- | --- |
| Child grants (`AgentInstance.child`) | Controller data | Set by `spawnChild`, changed by `setChildAccess`; the run envelope carries the instance |
| Grants of child ancestors, memory intersection | Controller, per run | `ancestorLimits` walks the parent chain when the envelope is built (`envelope.limits`), so a lowered grant applies from the next run |
| Mesh link policy | Controller, per run | `mesh.link(self, peer)` for the thread being answered; the envelope carries `link` |
| `call.actor` (instance, parents, authority, thread, access) | Agent process | Built from the envelope for every call; access is the narrowest of the child's, its child ancestors' and the link's grants |
| Tool hiding | Agent process | `accessToolFilter` over the same grant sets; conversation tools (`CHILD_CONVERSATION_TOOLS`) stay |
| Access checks, `redact`, `ToolCallRefused` | Agent process | glove-core's executor |
| Permissions for children and everything under one | Agent process | `childPermissions`: unset reads as denied, nothing is asked |
| Report-tainted parent runs | Controller, then agent process | The controller puts pending reports in the envelope; while there are any, `reportPermissions` reads granted as unset |
| Reports | Controller | The agent emits a `report` core command; the controller verifies the sender is a child and posts to the parent's shared inbox |
| Record owners | Controller | The agent's Glove claims created records and looks owners up through a `records` core command; the controller checks the run's agent, scopes by workspace and uses the application's `recordOwners` |
| Ledger | Controller | Written from the `tool_use*` events each run streams, with the app of each tool from `foundry.assembly.composed` |

Both new core commands follow the existing pattern (request file, emitted
command event, settled result), so they work with every execution backend.

## Terminals, caches and the vault: what lives where

A person answers long after the run that asked has ended, so what they do comes
to the controller. What an agent does with its own tools needs a run.

| Piece | Where | How |
| --- | --- | --- |
| Terminals and caches, written by a run | Agent process | Directly on stores every process shares. The run then says which one it changed |
| What follows from a change | Controller | On that event: open screens, terminals that show the records, playbooks |
| An answer, a file, a secret somebody typed | Controller | Stored with a compare-and-set, then delivered to the conversation through the event journal |
| The call of a button | Agent process | The run that takes the delivery makes it, as the agent would |
| Writes of a playbook | Controller | Before the agent starts, under a key made from the event |
| A use of a secret | Executor, asked by the controller | A run sends the request through a private file. The controller adds whose vault, which agent and which task |
| What led to a piece of work | Both | A chain in the request. The run reports it when something it is told becomes part of it |

See [Terminals and caches](./terminals.md) and [The vault](./vault.md).

## Observability

All public events use Foundry categories: agent, run, model, tool, extension, application, inbox, memory, MCP, activation, system, and log. Each event may correlate definition id, run id, sequence, timestamp, and safe data.

The inspector presents the causal chain rather than backend logs. Raw event data remains available behind each run for debugging.

## Credential boundary

Foundry stores only account metadata and opaque access references. It does not:

- acquire credentials;
- refresh tokens;
- persist secret values in manifests;
- choose an account for a user; or
- expose credential material to prompts or the inspector.

Applications define account-session and provider adapters. Playbooks and instance installation data select account references.

A [vault](./vault.md) keeps to the same rule. What it stores is sealed for keys
that Foundry never holds, and only its executor, a process of its own, has a
value while it is used.

The HTTP control plane follows the same rule. A non-loopback listener is rejected
unless the application supplies a `requestAuthorization` adapter. The server passes
only method, path, query, selected credential headers, and peer address directly to
that Effect; it retains neither the credential nor the adapter's internal identity
state. Browser Basic auth, bearer tokens, session cookies, OIDC proxy assertions,
rotation, rate limits, and revocation therefore remain deployment-owned policies.
