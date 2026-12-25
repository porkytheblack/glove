---
"glove-foundry": patch
---

A voice agent's conversation keeps what other agents sent (a delegation's result or question, a mesh message) as an event, as text agents do. Before, it was stored as something the caller had said, and a UI, a later turn or `glove-classifier/approvals` read it that way.
