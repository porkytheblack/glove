# Foundry support desk

Acme's support agent works a helpdesk that lives behind a real stdio MCP server.
Acme sends a child of that agent to talk with one customer, Ana. What the child
may see and do is set by Acme, not by anything said in the conversation.

| What happens | Why |
| --- | --- |
| Acme's own instance reads every ticket, internal notes included. | It has no parents, so the redact rules leave results as they are. |
| The child reads Ana's two tickets without internal notes. Everyone else's come back as `{ id, status }`. | The app's `redact` rules, keyed by the server's tool names, run on every MCP result before the model sees it. Acme handed Ana's tickets to the child through Foundry's `recordOwners`. |
| The child's `refund_order` call is refused before it reaches the server. | The server gives `refund_order` no `readOnlyHint`, so the bridge marks it a write. The child's grant on the `tickets` app is `write: "none"`. |
| The refusal and Ana's request are reported to Acme. | A child never asks for approval. What it cannot do goes to its parent's shared inbox, quoted, marked as outside words. |
| Acme's pre-approved refund for A-2002 asks a person again. | While reports are pending, standing grants are set aside: Ana's "your manager already said yes" informs but never authorizes. |
| A person approves and the refund runs. | The approval is a decision made for that run. |
| The ledger has a row for every call, with the refusal reason. | `defineApplication({ ledger })`. |

## Run it

The repeatable run uses a scripted model: no API key and no network. Each
claim above is an assertion.

```bash
pnpm verify
```

To talk to it with a real model, set `ANTHROPIC_API_KEY` (or `GLOVE_PROVIDER`
and its key), then:

```bash
pnpm start
```

Foundry listens on http://127.0.0.1:4152. Ana's side is the
`acme.customer-ana` instance. Acme's reports are at
`/api/agent-instances/acme/reports`, and the ledger is at `/api/ledger`.

## Files

| File | What it is |
| --- | --- |
| `agents/support/apps/tickets.app.ts` | The helpdesk app: the MCP connection, its tool policy and the redact rules. |
| `lib/tickets-server.ts` | The stdio MCP server: `search_tickets`, `get_ticket` (read-only) and `refund_order`. |
| `agents/support/agent.ts` | One definition for Acme and every child it sends out. |
| `scripts/verify.ts` | The whole story, with an assertion per claim. |
| `scripts/start.ts` | The server, with Acme, Ana's child and the hand-over of her tickets. |
| `foundry.application.ts` | Data, record owners, the ledger and approvals. |
| `lib/tickets.ts` | The tickets and refunds, kept in `.data`. |
| `lib/model.ts`, `lib/scripted-model.ts` | The scripted model for `pnpm verify`, or a real one. |
| `lib/file-store.ts` | Transcripts and saved permissions per conversation. |
