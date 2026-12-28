---
"glove-foundry": patch
---

When an occurrence of a schedule came due and couldn't be handed to a run, the next occurrence ran in its place, ahead of its time, and the one that failed waited for a restart. Now that one is tried again after a moment, and the next keeps its time.
