---
"glove-core": minor
---

`model` and `compaction_config` take the value or a sync function that returns it. A model function is called before every model request (each turn, each step between tools, and compaction's summary request), and its adapter is given the system prompt first. `setModel` takes either form, and `glove.model` returns the function's current answer. A compaction config function is called each time a setting is read; `Observer` accepts one in place of the instructions and limits, and its setters still win. New exported types: `ModelSource`, `CompactionConfig`, `CompactionConfigSource`.
