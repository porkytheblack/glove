---
"glove-foundry": minor
---

`ctx.defaultRun(message, { from: "host" })` runs a message that a custom `run` sends the agent itself, such as a note after its checks fail, as Glove's host request. The model reads it as usual. Compaction and approval reviewers don't take it for what the person asked, and its text runs no `/hook` or `/skill`. The conversation transcript also reports `contextTokens`, how full the context was at the latest model request, when the store keeps it.
