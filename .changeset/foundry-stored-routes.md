---
"glove-foundry": patch
---

A runtime starts again when a stored playbook names a route that was added while an earlier runtime ran. With a topology store that lasts, such as `fileTopologyStore`, the start failed before with "references invalid inbound route", unless the application declared the route too.
