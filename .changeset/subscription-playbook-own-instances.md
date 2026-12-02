---
"glove-foundry": patch
---

A playbook that a subscription also uses wakes the instances that hold it as their own again. Since the subscription fan-out change, an inbound event skipped a subscribed playbook on every instance, so an agent whose definition carries the same playbook (or one given it directly) stopped waking. Now only the copies on instances the subscription provisioned are left to the subscription's routing.
