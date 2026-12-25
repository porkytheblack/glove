---
"glove-foundry": patch
---

When an agent updates a shared task or inbox item that doesn't exist, `glove_foundry_tasks` and `glove_foundry_shared_inbox` now tell the model that it was not found. Before, the model got an error without a reason.
