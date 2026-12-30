---
"glove-foundry": patch
---

Starting a run no longer reads every conversation of every agent. Foundry reads the open delegations once and keeps track of them, so a run starts as fast with a thousand agents as with ten, and many schedules due at the same time start sooner.
