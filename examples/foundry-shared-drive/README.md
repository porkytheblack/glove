# Shared drive: a contractor, and the contractor's intern

A team keeps its documents in a drive, and its agent keeps the drive. The team
sends out a child instance for a contractor. The contractor may read every
document, change only what it wrote, and delete nothing. Then the contractor
sends out an intern of its own and asks for more than it has. Foundry holds
the intern to the contractor's grants anyway.

`pnpm verify` runs the whole story for real, through Foundry's runtime, with a
scripted model in place of the language model: no API key, the same result
every time. Every sentence below is an assertion in `scripts/verify.ts`.

## What it shows

| | |
|---|---|
| **Fixed grants** | `spawnChild("team", { access, memory, instructions })`. Read `"all"`, write `"mine"`, and `delete_document` with write `"none"`. Nothing said in a conversation changes them. |
| **Omit** | `list_documents`' `redact` drops the confidential document from the list. The contractor cannot tell it exists. |
| **Mask** | `get_document`'s `redact` keeps the shape and withholds fields. Asked for by id, the confidential document comes back as `[withheld]`. The author's working notes are withheld on documents the caller did not write. |
| **Record owners** | `create_document` returns `records: [{ app: "drive", id, action: "created" }]`. Foundry claims the record for the acting instance. Nothing is stamped on the document. |
| **Refusals** | Editing the team's document: the tool throws `ToolCallRefused`. Deleting anything: Glove refuses the call before the tool runs, because write is `"none"`. |
| **Ancestor limits** | The intern asks for write `"all"` and delete. It gets the narrowest of its own grants and the contractor's: write `"mine"`, no delete. `call.actor.parents` is `["team.contractor", "team"]`. |
| **Memory** | The team has three memory profiles. The contractor is granted two. The intern asks for style guide and payroll, and gets the intersection: style guide only. |
| **Instructions** | The contractor's instructions are added to its system prompt, after Foundry's guidance for a child. |
| **Reports** | Each child's refusals, and what it reports with `glove_foundry_report`, reach the instance it was sent out from. |
| **Ledger** | One row per call: who acted, under whom, with which dials, and why a call was refused. |

## Run it

```bash
pnpm install
```

```bash
pnpm verify
```

To keep what happened as JSON:

```bash
WALKTHROUGH_RECORD=walkthrough.json pnpm verify
```

To talk to it with a real model, set `ANTHROPIC_API_KEY` (or `GLOVE_PROVIDER`
and its key) in `.env`, then:

```bash
pnpm start
```

The server listens on http://127.0.0.1:4155. The team's instance and the
contractor are made on first start; everything is kept in `.data/`.

## Files

| File | What it does |
|---|---|
| `agents/team/agent.ts` | The one agent definition: five drive tools, with `access`, `redact` and `ToolCallRefused`. |
| `lib/grants.ts` | What the contractor is granted, and what it asks for its intern. |
| `lib/memory.ts` | Three memory profiles: style guide, client list, payroll. |
| `lib/drive.ts` | The drive, a JSON file, and the team's three documents. |
| `foundry.application.ts` | Data, the record owner store and the ledger. |
| `scripts/verify.ts` | The story, with every claim asserted. |
| `scripts/start.ts` | The server, with a real model. |
| `lib/model.ts`, `lib/scripted-model.ts` | The scripted model for `verify`, or a real one. |
| `lib/file-store.ts` | Conversations on disk: each run is a fresh process. |
| `scripts/walkthrough.ts` | Prints each step and records it for the walkthrough page. |
