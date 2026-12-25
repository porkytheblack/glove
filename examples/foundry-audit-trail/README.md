# Audit trail: a bookkeeper driven over REST

A team bookkeeper agent that sends out a child for each contractor. The
example drives everything from outside the process, over Foundry's HTTP API,
with the typed client and once with plain `fetch`. Everything it keeps is in
files, so a restart loses nothing.

What it shows:

- **Children over REST.** `client.spawnChild` (`POST /api/agent-instances/:id/children`) sends out
  `finance.alex` with fixed grants. `client.setChildAccess` (`PUT …/child-access`)
  narrows it, and the next run is offered fewer tools.
- **Who filed what, without stamping.** `add_expense` reports the record as `created`;
  Foundry claims it for the acting instance in a `FileRecordOwnerStore`. With
  `read: "mine"`, a child reads its own expenses in full and everyone else's as bare ids.
- **Refusals and reports.** Editing the owner's expense throws `ToolCallRefused`; calling a
  tool that was taken away reads as a tool that does not exist. Both are reported to
  the parent, with the child's own report, and read back with `client.reports`.
- **A ledger of your own.** `lib/jsonl-ledger.ts` implements glove-core's `ToolCallLedger`
  as an append-only JSONL file. `client.ledger({ instanceId })` (`GET /api/ledger`)
  reads it back: every call, who made it, for whom, what it touched, what was refused.
- **Restart.** The verify script stops the runtime and server and boots a fresh
  application from the same directory. The grants, the ownership and the ledger
  are all still there.

## Run it

`pnpm verify` runs the whole story with a scripted model (no API key, no network
beyond loopback) and asserts every claim:

```bash
pnpm verify
```

`pnpm start` runs the bookkeeper with a real model on http://127.0.0.1:4154. Set
`ANTHROPIC_API_KEY` (or `GLOVE_PROVIDER` and its key) in `.env` first. The owner
`finance` and the child `finance.alex` are made on first start; data lives in `.data/`.

```bash
pnpm start
```

```bash
curl -s -XPOST localhost:4154/api/conversations -H 'content-type: application/json' -d '{"agentId":"finance.alex","id":"alex-1"}'
```

```bash
curl -s -XPOST localhost:4154/api/conversations/alex-1/messages -H 'content-type: application/json' -d '{"agentId":"finance.alex","message":"File my train ticket, 64 euros"}'
```

```bash
curl -s "localhost:4154/api/ledger?instance=finance.alex"
```

## Files

| File | What it is |
| --- | --- |
| `agents/bookkeeper/agent.ts` | The one agent definition: four expense tools, read/write marks, `redact`, `ToolCallRefused` |
| `lib/application.ts` | The application: file data, `FileRecordOwnerStore`, the JSONL ledger |
| `lib/jsonl-ledger.ts` | A custom `ToolCallLedger`: append-only JSONL, read back newest first |
| `scripts/verify.ts` | The scenario over HTTP, with an assertion per claim, then the restart |
| `scripts/boot.ts` | Starts the runtime and `FoundryServer` from disk and returns a typed client |
| `scripts/start.ts` | The same, with a real model, for trying it by hand |
| `lib/expenses.ts` | The expense sheet, a JSON file standing in for your accounting system |
| `lib/model.ts`, `lib/scripted-model.ts` | The scripted model for `pnpm verify`, or a real one |
| `lib/file-store.ts` | Conversation history on disk, since each run is its own process |
| `scripts/walkthrough.ts` | Records what `verify` saw, for the walkthrough page |
