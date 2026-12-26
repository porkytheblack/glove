---
"glove-core": patch
---

The MiMo adapter now runs tool calls MiMo writes out as text instead of leaving them in the reply. When MiMo calls a tool in its own syntax (`<tool_call><function=…><parameter=…>`, or the JSON form) rather than through `tool_calls`, as it does for a tool that wasn't offered, nothing ran before, and the model went on to describe results it never got. Now each complete call becomes a real tool call, its values typed by the tool's schema. An offered tool runs, and an unknown one gets core's "No tool called … exists" error. The reply keeps only its text before the first call, and the stream never shows the written-out call. A call cut off before it closed is left as text and never run.
