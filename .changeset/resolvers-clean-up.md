---
"glove-foundry": minor
---

A resolver can close what it opens. `ctx.onCleanup(fn)` was only there in `configure` and `run`, and is now in the context of every resolver, so `tools: async (_agent, ctx) => { const crm = await connect(); ctx.onCleanup(() => crm.close()); return crm.tools(); }` leaves nothing open. It is called when the run ends, however it ends, and also when the run never starts because another resolver fails.
