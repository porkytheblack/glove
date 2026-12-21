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
and the tool declares `access: "write"`. Telling "mine" from others is the
tool's job: stamp what you create, and check the stamp when you read or
change something.

```ts
import { canRead, recordOwnership, recordStamp, ToolCallRefused } from "glove-core";

const mine = (call, event) => recordOwnership(call?.actor, event.stamp);

tools: [
  {
    name: "create_event",
    access: "write",
    async do(input, _d, _g, _s, _sel, call) {
      const event = await calendar.create({ ...input, private: { stamp: recordStamp(call) } });
      return { status: "success", data: event, records: [{ app: "calendar", id: event.id, action: "created" }] };
    },
  },
  {
    name: "list_events",
    access: "read",
    async do() { return { status: "success", data: await calendar.list() }; },
    // Not mine: busy time, no title.
    redact(result, { call }) {
      const events = result.data.map((event) => canRead(call.actor?.access, mine(call, event))
        ? event
        : { id: event.id, start: event.start, end: event.end, busy: true });
      return { ...result, data: events };
    },
  },
  {
    name: "edit_event",
    access: "write",
    async do(input, _d, _g, _s, _sel, call) {
      const event = await calendar.get(input.id);
      if (call?.actor?.access?.write === "mine" && mine(call, event) !== "mine") {
        throw new ToolCallRefused(`Event ${input.id} is not yours to edit.`);
      }
      return { status: "success", data: await calendar.update(input) };
    },
  },
]
```

A record with no stamp (made before the pairing, or by the owner) is
`undetermined`: only `all` reaches it. With no actor at all the call acts for
itself, single player, and every record counts as its own.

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
carries outside words, so it informs and never authorizes. Resolve the
reports and the grants apply again.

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
`write` otherwise. An MCP connection, on an app or standalone, can hold a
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
