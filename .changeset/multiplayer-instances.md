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
- `recordStamp`, `recordOwnership`, `canRead` and `canWrite` tell mine from others.
- `throw new ToolCallRefused(message)` refuses a call outside a partial grant; it is not retried.
- A `tool_use_refused` event reports every refusal, with a reason: `permission`, `access`, `unavailable` or `tool`. A hidden tool still reads as one that does not exist.
- Results can list the `records` they touched. `toolCallLedgerSubscriber(ledger)` writes one `ToolCallLedgerEntry` per call to a `ToolCallLedger`; `MemoryToolCallLedger` is a development store.

glove-foundry:

- `runtime.spawnChild(parentId, { access, memory?, instructions? })` makes a child instance: the same definition and installations, grants fixed as data, tools with no grant hidden, permission-gated calls denied and never asked. `runtime.setChildAccess` changes grants from the next run.
- A child reports with `glove_foundry_report`, and its refused calls are reported too, into the parent's shared inbox (topic `report`, marked `outside`). `runtime.listReports(parentId)` lists them. A parent run with pending reports gets no standing grants: its owner is asked again.
- `mesh.link(self, peer)` on a definition limits what a peer's message can make an instance do.
- MCP connections take per-tool `redact` rules.
- `defineApplication({ ledger })` keeps one row per tool call: `runtime.listLedger`, `GET /v1/ledger`, and "Tool calls" on an instance's page in the inspector.

glove-mcp: bridged tools are marked `read` when the server sets `readOnlyHint`, and `write` otherwise.
