# Multiplayer agent instances

Most agents act for one person. Once an agent acts among other people (it
answers a client for you, books time with a colleague's assistant, takes
requests from someone you do not fully trust), each tool call has to say
which instance made it and who asked. Then a tool can tell your records from
everyone else's, refuse what is not granted, and leave a trail.

Foundry builds this from a few primitives in glove-core and Foundry:

| Primitive | Where | What it does |
| --- | --- | --- |
| Actor on every call | glove-core | `call.actor`: the acting instance, the instances it was sent out from, who asked, the mesh thread, and the access dials for this tool |
| Access dials | glove-core | Two dials, `read` and `write`, each `none`, `mine` or `all`; write is never wider than read |
| `access` on a tool | glove-core | Whether a call reads or writes, so a `write: "none"` grant can refuse writes |
| `redact` on a tool | glove-core | Filters a result before the model sees it: show, redact or omit records that are not the caller's |
| `ToolCallRefused` | glove-core | Thrown from a tool to refuse a call outside a partial grant |
| `tool_use_refused` event | glove-core | Reports every refusal, with a reason |
| Record owners | glove-core + Foundry | Records a call reports as created are kept as the acting instance's; tools ask `recordOwnershipOf(call, refs)` |
| Ledger | glove-core + Foundry | One row per tool call: actor, input, outcome, records touched |
| Child instances | Foundry | `spawnChild`: the same agent with fixed, narrower grants that reports to its parent |
| Reports | Foundry | Child-to-parent messages in the shared inbox, marked as carrying outside words |
| Mesh link policy | Foundry | `mesh.link(self, peer)`: what a peer's message can make an instance do |
| MCP redact rules | Foundry | `redact` on an MCP connection, per tool |

## Child instances

A child is the same agent definition as its parent, with other data: access
fixed before it talks, memory cut down, and tools it has no grant for hidden.
Nothing said in its conversation can change any of that.

```ts
const sam = await runtime.spawnChild("maya", {
  name: "Maya's assistant",
  access: {
    // By tool name, or by the id of the app or MCP connection a tool came from.
    create_event: "mine",                          // read mine, write mine
    list_events: { read: "all", write: "none" },   // see everything, change nothing
    "google-drive": { read: "mine" },              // a missing write is none
  },
  memory: ["public-profile"],                      // the child's whole memory; none by default
  instructions: "Book at most 30 minutes.",
});
// sam.id: "maya.<8 hex>", sam.definitionId: the parent's definition
```

- A tool with no entry, or with `read: "none"`, is not offered. A call to it
  reads as "No tool called X exists".
- `write` wider than `read` throws when you spawn: `{ read: "mine", write: "all" }`
  is refused.
- A child keeps the tools it needs to talk and report whatever its grants:
  `glove_foundry_report`, `glove_foundry_reply`, `glove_mesh_send_message`,
  `glove_mesh_acknowledge` (`CHILD_CONVERSATION_TOOLS`).
- The child gets the parent's installations, so it reaches the same apps,
  through the dials.
- Anything that needs permission is denied, not asked: a child never puts an
  approval to the person it talks with, or to anyone else.

Raising a child's grants is an edit to data, applied from its next run:

```ts
await runtime.setChildAccess("maya.sam", { access: { ...access, share_deck: "all" } });
```

`createAgent` refuses a `child` option: children are made with `spawnChild`.

### Everything under a child is held to its grants

A child can send out a child of its own, and can own durable workers. Nothing
under a child can do more than the child:

- Every run of an instance below a child takes its own grants and the grants
  of every ancestor that is a child, tool by tool; the narrowest wins.
- Its memory is the intersection of its own memory grant and every such
  ancestor's.
- It asks no one for approval: a call that needs permission and has no saved
  decision is denied and reported.
- Ancestors' grants are read at the start of each run, so lowering a child's
  grants with `setChildAccess` lowers everything under it from its next run.
- `call.actor.parents` lists the whole chain, nearest first:
  `["maya.sam", "maya"]` for a grandchild.
- What reaches it came through the child, so its calls carry `outside: true`
  as the child's own do.

### What the child's tools are told

Every call the child makes carries an actor:

```ts
{
  instanceId: "maya.sam",
  parents: ["maya"],
  authority: { kind: "person", outside: true }, // words from outside the owner's trust boundary
  thread: "thread_…",                           // when the turn answers a mesh thread
  access: { read: "mine", write: "mine" },      // the dials for this tool
}
```

Glove itself refuses a call when `read` is `none`, or when `write` is `none`
and the tool declares `access: "write"`. Telling "mine" from others takes two
things, and Foundry does the first:

- **Who created a record.** When a call returns `records` with
  `action: "created"`, Foundry claims them for the acting instance in the
  application's record owner store, scoped to the workspace. The tool writes
  nothing onto the record.
- **Asking.** The tool calls `recordOwnershipOf(call, refs)` when it reads or
  changes records, and gets `mine`, `others` or `undetermined` for each.

```ts
import { canRead, recordOwnershipOf, ToolCallRefused } from "glove-core";

const owned = (call, events) =>
  recordOwnershipOf(call, events.map((event) => ({ app: "calendar", id: event.id })));

tools: [
  {
    name: "create_event",
    access: "write",
    async do(input) {
      const event = await calendar.create(input);
      // "created" is all it takes: Foundry keeps this event as the caller's.
      return { status: "success", data: event, records: [{ app: "calendar", id: event.id, action: "created" }] };
    },
  },
  {
    name: "list_events",
    access: "read",
    async do() { return { status: "success", data: await calendar.list() }; },
    // Not mine: busy time, no title.
    async redact(result, { call }) {
      const ownership = await owned(call, result.data);
      return { ...result, data: result.data.map((event, i) => canRead(call.actor?.access, ownership[i])
        ? event
        : { id: event.id, start: event.start, end: event.end, busy: true }) };
    },
  },
  {
    name: "edit_event",
    access: "write",
    async do(input, _d, _g, _s, _sel, call) {
      const event = await calendar.get(input.id);
      const [ownership] = await owned(call, [event]);
      if (call?.actor?.access?.write === "mine" && ownership !== "mine") {
        throw new ToolCallRefused(`Event ${input.id} is not yours to edit.`);
      }
      return { status: "success", data: await calendar.update(input) };
    },
  },
]
```

A record no one claimed (made before the pairing, or by the owner outside
Glove) is `undetermined`: only `all` reaches it. The first claim on a record
wins, so a later call cannot take over a record another instance created.
With no actor at all the call acts for itself, single player, and every
record counts as its own.

### Where ownership is kept

The store belongs to the application. Runs reach it through the controller
with a `records` core command, and may claim or look up records only in their
own agent's name.

```ts
import { defineApplication, FileRecordOwnerStore } from "glove-foundry";

export default defineApplication({
  name: "Assistants",
  // Default: in memory, forgotten on restart (records then read as undetermined).
  recordOwners: new FileRecordOwnerStore({ file: ".foundry/record-owners.json" }),
});
```

A `RecordOwnerStore` is `{ claim(claims, scope?), owners(refs, scope?) }`;
write one over your database for production. A record can also carry a stamp
of its own, from `recordStamp(call)`: pass the stamps as the third argument,
`recordOwnershipOf(call, refs, stamps)`, and a record the store has no claim
for is judged by its stamp. A failed claim leaves a record undetermined,
which narrows what a child can do and never widens it.

## Reports

A child reports; it never escalates. It calls `glove_foundry_report` with a
summary and the other party's words, quoted exactly. Every refused call is
reported too, with its tool, input and reason (`permission`, `access`,
`unavailable` or `tool`).

Reports go to the parent's shared inbox under the topic `report`, with
`from` set to the child and `outside: true`:

```ts
const reports = await runtime.listReports("maya");             // pending by default
for (const item of reports) {
  item.payload.kind;     // "report" | "refused"
  item.payload.summary;
  item.payload.quote;    // the other party's words
  item.payload.call;     // for a refusal: { tool, input, reason, message }
}
await runtime.updateSharedInbox(item.workspaceId, item.id, "resolved");
```

The parent's next run sees its pending reports in a `<reports>` block. A run
that has pending reports in front of it runs with authority
`{ kind: "report", … }`, and its standing grants do not apply: anything that
needs permission asks the owner again, whatever they granted before. A report
carries outside words, so it informs and never authorizes. The owner's answer
to that approval is a decision made for this run, so the resumed run carries the
call out. The same decision delivered again is not a new answer. Resolve the
reports and the standing grants apply again.

An approval reviewer (`glove-classifier/approvals`) judges a call by what the
person asked for, so it only acts in a turn that runs on their own words. On
outside words, on reports, on another agent's message, and in a run that
started on its own (a schedule, a wake, a spawn, a background task), the call
asks as it would without a reviewer. The agent can set a schedule itself, and
`call.actor` doesn't say who set it, so that goes for every schedule, the
person's and the definition's too. Foundry also notes on the stored request
what started such a run, and the reviewer never counts it as the person's in a
later turn. The same goes for a channel's or another agent's words that a
definition's own `run` passes on with `ctx.defaultRun(text)`. Words that it
gives to `agent.processRequest()` itself are stored as the person's.

## Mesh link policy

The link between two instances can limit what a peer's message can make an
instance do. Decide it from data:

```ts
export default defineAgent({
  // …
  mesh: {
    // A peer marked trusted talks freely; anyone else may only make this
    // instance read its calendar.
    link: (self, peer) => peer.context.trusted === true
      ? undefined
      : { access: { list_events: { read: "all" } } },
  },
});
```

`undefined` sets no limit. `{ access: {} }` is talk only, no tools across. The
policy applies to every run answering that peer's thread; for a child, it
narrows the child's own grants further and never widens them.

## MCP connections

Bridged MCP tools are marked `read` when the server sets `readOnlyHint`, and
`write` otherwise. A server can report what a call touched as
`structuredContent.records` (`[{ app?, id, action? }]`); records it reports as
`created` are claimed for the acting instance like any other tool's. An MCP connection, on an app or standalone, can hold a
redact rule per tool, keyed by the server's tool name:

```ts
defineAgentApplication({
  id: "mail",
  mcp: {
    entry: mailServer,
    redact: {
      search_mail: (result, { call }) => call.actor?.parents?.length
        ? { ...result, data: withoutOthersThreads(result.data, call.actor) }
        : result,
    },
  },
});
```

If a redact rule throws, the result is withheld and the model is told so.

## From your app: the client and REST API

```ts
import { createFoundryClient } from "glove-foundry/client";

const client = createFoundryClient({ baseUrl: process.env.FOUNDRY_URL! });
const child = await client.spawnChild("maya", { name: "Maya's assistant", access: { create_event: "mine" } });
const pending = await client.reports("maya");          // or "resolved", "dismissed", "all"
await client.setChildAccess(child.id, { access: { create_event: "mine", share_deck: "all" } });
const calls = await client.ledger({ instanceId: child.id, limit: 50 });
```

| Route | Does |
| --- | --- |
| `POST /api/agent-instances/:id/children` | Send out a child of `:id`. Body `{ access, id?, name?, description?, context?, memory?, instructions? }`; 201 with the child |
| `PUT /api/agent-instances/:id/child-access` | Change a child's `access`, `memory` or `instructions` from its next run |
| `GET /api/agent-instances/:id/reports?status=` | Reports sent to `:id`; `pending` by default, or `resolved`, `dismissed`, `all` |
| `GET /api/ledger?instance=&uid=&limit=` | Ledger rows, newest first; 404 without an application `ledger` |

Each route is also served under `/v1/`. Write wider than read, or an unknown
parent, answers 400 with the reason.

## The ledger

Set `ledger` on the application to keep one row per tool call:

```ts
import { MemoryToolCallLedger } from "glove-core";

export default defineApplication({
  name: "Assistants",
  ledger: new MemoryToolCallLedger(),   // write your own store for production
});
```

Each row has the call's `uid`, `tool`, `app` (when the tool came from one),
`actor`, `input`, `status` (`success`, `error`, `aborted` or `refused`),
`refusal`, `message`, the `records` the tool reported, whether `redact`
filtered it, `at` and `durationMs`.

Read it back with `runtime.listLedger({ instanceId, uid, limit })`, over HTTP
at `GET /v1/ledger?instance=…&limit=…`, or on an instance's page in the
inspector ("Tool calls"). An application with no ledger answers 404.

A `ToolCallLedger` is `{ record(entry), list?(query) }`; `list` is only
needed to read it back.
