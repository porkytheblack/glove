---
"glove-core": minor
"glove-foundry": minor
"glove-mcp": patch
---

Agents can act among other people: every tool call says which instance made it and who asked, tools can tell their owner's records from everyone else's, and Foundry can send out a scoped child of an agent that reports to its parent instead of escalating.

glove-core:

- `actor` on the Glove config (a value or a per-call function) gives each call `call.actor`: the acting instance, the instances it was sent out from, who asked (`person`, `instance`, `report` or `system`, and whether the words came from outside the owner's trust boundary), the mesh thread and the access dials for this tool.
- Access dials: `read` and `write`, each `none`, `mine` or `all`, write never wider than read (`accessGrant`, `narrowAccess`). Tools declare `access: "read" | "write"`; Glove refuses a call when `read` is `none`, or `write` is `none` on a write.
- `redact(result, { input, call })` on a tool filters every result before the model sees it. If it throws, the result is withheld.
- `recordOwners` on the Glove config keeps who created each record: every record a successful call lists in `result.records` with `action: "created"` is claimed for the acting instance before `redact` runs, and the first claim wins. `MemoryRecordOwnerStore` is the in-memory store; any `{ claim, owners }` works. Tools ask with `await recordOwnershipOf(call, refs, stamps?)` (`mine`, `others` or `undetermined`) and decide with `canRead` and `canWrite`, so they need not stamp records themselves; `recordStamp` and `recordOwnership` remain for records that carry a stamp. A failed claim leaves the record undetermined, which narrows access.
- `throw new ToolCallRefused(message)` refuses a call outside a partial grant; it is not retried.
- A `tool_use_refused` event reports every refusal, with a reason: `permission`, `access`, `unavailable` or `tool`. A hidden tool still reads as one that does not exist.
- Results can list the `records` they touched. `toolCallLedgerSubscriber(ledger)` writes one `ToolCallLedgerEntry` per call to a `ToolCallLedger`; `MemoryToolCallLedger` is a development store.

glove-foundry:

- `runtime.spawnChild(parentId, { access, memory?, instructions? })` makes a child instance: the same definition and installations, grants fixed as data, tools with no grant hidden. A child asks no one: a permission-gated call with no saved decision is denied. `runtime.setChildAccess` changes grants from the next run.
- Everything under a child is held to its grants: a child's own child, or a durable worker it owns, runs with its own grants and those of every ancestor that is a child, the narrowest winning. Ancestor grants are read at each run, so lowering a child's grants lowers everything under it from the next run. Memory is the intersection of every such memory list, such runs ask no one for approval, and `actor.parents` lists the whole chain, nearest first.
- A child reports with `glove_foundry_report`, and its refused calls are reported too, into the parent's shared inbox (topic `report`, marked `outside`). `runtime.listReports(parentId)` lists them. A parent run with pending reports gets no standing grants: its owner is asked again.
- `mesh.link(self, peer)` on a definition limits what a peer's message can make an instance do.
- MCP connections take per-tool `redact` rules.
- Records are claimed automatically: `defineApplication({ recordOwners })` (default `MemoryRecordOwnerStore`) holds the claims, scoped by workspace, and `FileRecordOwnerStore({ file })` keeps them on disk. Claims made in a run go through the controller, which checks they are in the running agent's own name.
- The typed client and REST API cover child instances, reports and the ledger: `client.spawnChild` (`POST /api/agent-instances/:id/children`), `client.setChildAccess` (`PUT /api/agent-instances/:id/child-access`), `client.reports` (`GET /api/agent-instances/:id/reports?status=`) and `client.ledger` (`GET /api/ledger`), each also under `/v1`.
- `defineApplication({ ledger })` keeps one row per tool call: `runtime.listLedger`, `client.ledger`, `GET /api/ledger` (and `/v1/ledger`), and "Tool calls" on an instance's page in the inspector. Reading the ledger waits for rows still being written, so a run's calls are there as soon as it has finished.

glove-mcp: bridged tools are marked `read` when the server sets `readOnlyHint`, and `write` otherwise. A server can report the records a call touched as `structuredContent.records` (`[{ app?, id, action? }]`); the bridge passes well-formed ones on as `result.records`, so records an MCP tool creates are claimed like any other.
