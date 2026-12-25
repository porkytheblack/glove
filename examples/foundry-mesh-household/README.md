# Foundry mesh household

Four agent instances on one street message each other over Foundry's mesh.
What a peer's message can make another instance do is the **link** between
them. The receiving side decides it from both instances' data (`mesh.link`),
once per thread. Prompts and tool code play no part in it.

| From → to | Link | What happens |
| --- | --- | --- |
| Jo (her own conversation) | none, no peer | reads and changes the list |
| Jo's phone → Jo | same `person`: no limit | adds oat milk: done |
| Kim → Jo | same `household`: read all, write none | reads the list; a removal is **refused** before the tool runs |
| Neighbour → Jo | anyone else: `{ access: {} }` | the list tools are **hidden**: talk only |

Every call Jo makes is in the ledger. Each row names the instance whose
message caused it (`authority: { kind: "instance", id, via: "mesh" }`), the
thread, and the dials that applied.

## Run it

```bash
pnpm verify
```

This runs the whole story with a scripted model, so it needs no API key and
gives the same result every time. Every claim above is an assertion. The
scripted model only picks which tool to call. Foundry and Glove decide what is
offered, what runs and what is refused, exactly as they would for a real model.
Set `WALKTHROUGH_RECORD=<file>` to also write the steps, checks and ledger as
JSON.

```bash
pnpm start
```

This serves the same four instances with a real model (`ANTHROPIC_API_KEY`,
or `GLOVE_PROVIDER` and its key) on http://127.0.0.1:4153. Data is kept in
`./.data`. Send Kim's agent a message such as "ask Jo what's on the shopping
list", then read `GET /api/ledger`.

## Files

| File | What it holds |
| --- | --- |
| `lib/household.ts` | The link policy: same person, same household, anyone else |
| `agents/household/agent.ts` | The one definition every instance uses: three list tools marked `read`/`write`, and `mesh: { link }` |
| `scripts/verify.ts` | The scenario, with every claim asserted, including the ledger rows |
| `foundry.application.ts` | File-backed Foundry data and the tool-call ledger |
| `lib/model.ts` | The scripted model's commands (`list`, `add X`, `remove X`, `ask <peer>: <command>`) and the real-model switch |
| `lib/scripted-model.ts` | A model adapter that follows the script and answers with tool results as JSON |
| `lib/shopping.ts` | The shopping list: a JSON file |
| `lib/file-store.ts` | Transcripts on disk, since every run is its own process |
| `scripts/start.ts` | Serves the household over HTTP with a real model |
| `scripts/walkthrough.ts` | Records steps and checks for the walkthrough page |
