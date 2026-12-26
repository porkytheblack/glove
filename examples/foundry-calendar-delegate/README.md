# Calendar delegate

Maya's assistant sends out a copy of itself to book a meeting with Sam. The
copy is a **child instance**: the same agent, with grants Maya fixed before it
spoke to anyone. It sees Maya's week as busy blocks, keeps what it books as its
own, cannot touch Maya's events, and never asks Sam to approve anything. What it
cannot do, and what Sam asks for, it reports to Maya. Sam's words inform Maya's
assistant but never authorize it: while those reports are pending, Maya is
asked again for things she had already allowed.

## Run it

```bash
pnpm verify
```

`pnpm verify` runs the whole story against a real Foundry runtime with a
scripted model: no API key, no network, the same every time. Every claim below
is an assertion in `scripts/verify.ts`.

```bash
ANTHROPIC_API_KEY=… pnpm start
```

`pnpm start` runs it with a real model behind Foundry's server on port 4151,
with `maya` and `maya.sam` already made.

## What to look at

| Claim | Where |
| --- | --- |
| The child's grants are data on the instance | `scripts/verify.ts`, `runtime.spawnChild` |
| Tools it has no grant for are not offered | `share_deck` has no grant; the model never sees it |
| Others' events read as busy blocks | `redact` on `list_events` in `agents/assistant/agent.ts` |
| What it books is its own, with no stamp on the event | `records: [{ action: "created" }]` in `create_event`; `recordOwners` in `foundry.application.ts` |
| "Write mine" is enforced by the tool | `ToolCallRefused` in `move_event` |
| Refusals and reports go to Maya, never to an approval | `runtime.listReports("maya")`, `listApprovals` stays empty |
| Reports set standing grants aside; Maya's own answer counts | the `asked` / `approved` steps in `scripts/verify.ts` |
| Every call is in the ledger | `ledger: new MemoryToolCallLedger()`, `runtime.listLedger()` |

## Files

- `agents/assistant/agent.ts`: the one agent definition, for Maya and every child.
- `foundry.application.ts`: data, record owners, ledger, approvals.
- `lib/calendar.ts`: the calendar, a JSON file. Events carry no owner.
- `lib/model.ts`, `lib/scripted-model.ts`: the scripted model for `pnpm verify`, or a real one.
- `lib/file-store.ts`: transcripts and saved decisions per conversation.
- `scripts/verify.ts`: the story, as assertions. `scripts/start.ts`: the server.
