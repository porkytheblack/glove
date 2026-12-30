---
"glove-foundry": patch
---

A `glove_foundry_background` task with `reconvene` reports to the shared inbox when it ends, however long it takes. Foundry used to wait for 60 seconds and then post the unfinished run, and the result never followed. With a `runQueue` that lasts, a task is also reported when Foundry restarts before it ends.
