---
"glove-foundry": patch
---

Foundry starts again after a crash in the middle of a write to `FileFoundryDataAdapter`'s file. A lock that a dead process left is given up after `staleLockMs` (30 seconds), but a write waited only 10 seconds for it, so a restart in between failed. `lockTimeoutMs` is now 10 seconds longer than `staleLockMs` unless you set it.
