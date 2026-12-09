---
"glove-react": minor
---

`deferred` on `defineTool` and `ToolConfig`: the tool runs when the turn ends instead of when the model calls it. A timeline hydrated from history shows what a deferred call did rather than its acknowledgement, and the message that reports it is not shown as something the user typed.
