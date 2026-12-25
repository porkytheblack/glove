---
"glove-foundry": patch
---

The stored request of a run that nobody sent (a schedule, a wake after a sleep, a spawn, a background task) now carries what started it. It is stored like a message from the person, so a later turn could not tell the two apart. The approval reviewer in `glove-classifier/approvals` reads the note, and never counts such a message as something the person asked. The text, and what the model reads, stay the same.
