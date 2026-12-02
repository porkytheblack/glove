---
"glove-core": patch
---

Gloves sharing one model adapter no longer send each other's system prompt. An adapter holds one prompt, and Glove used to set it only at construction and on `setSystemPrompt`, so a subagent built on its parent's adapter overwrote the parent's prompt, and concurrent runs on one adapter could swap prompts. Glove now gives the adapter its own prompt immediately before every request. Custom adapters must read the prompt synchronously when `prompt()` is called, before the first `await`, as the built-in adapters do.
