---
"glove-foundry": patch
---

The stored request of a run that nobody sent (a schedule, a wake after a sleep, a spawn, a background task) now carries what started it. So does a channel's or another agent's message that a definition's own `run` passes on with `ctx.defaultRun(text)`. Both are stored like a message from the person, so a later turn could not tell them apart. The approval reviewer in `glove-classifier/approvals` reads the note, and never counts such a message as something the person asked. The text, and what the model reads, stay the same.
