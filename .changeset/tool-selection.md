---
"glove-core": minor
---

Choose the tools each model request is offered. A folded tool's `include(tool, { messages, tools, signal })` decides whether it is offered, checked before every model call. A `group` (`ToolGroup`: `include` asked per tool, `filter` once over the set) selects a set of tools together — mounters build one from their options. `filterTools(filter)` on the builder narrows the whole surface last. A tool left out of a request is refused if the model calls it from that request's response. Each tool call also receives the selection context its request chose tools with, as `do`'s fifth argument (`Tool.run`'s fourth), so a tool can decide what it exposes per request. `glove.selectTools(tools, context)` runs the same selection over any list of tools, registered or not.
