---
"glove-core": minor
---

Host tool calls: `glove.runToolCall({ name, input }, options)` runs one of the agent's tools outside the loop, for a button that carries a call out. It passes every check a call of the model's does (access, guards, permission, input, redaction), is reported to the subscribers, and returns the result without saving it to history. `approved: true` says the person has just agreed to this exact call, which counts as an unset permission given once and never gets past a denied one. `retries: 0` runs a tool that throws only once, and `authority` says who asked for the call when that isn't who the agent's actor names.
