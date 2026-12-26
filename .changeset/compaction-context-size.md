---
"glove-core": minor
---

Compaction now runs when the context is nearly full, as documented, not when the conversation has spent that many tokens. The observer added every request's whole prompt and reply to one counter, so a context of 60k tokens reached a 100k limit on its second request. A coding session on a 1M-token model compacted 18 times while its context never passed about 75k, losing working detail each time.

- The observer now decides on the latest request's prompt and reply (`Observer.getContextTokens()`, `Observer.recordContext()`). `getCurrentTokenConsumption()` and the store's `getTokenCount()` still count what was spent, for billing.
- `ModelPromptResult.prompt_tokens` is the whole prompt, cached or not. The Anthropic, Anthropic-compatible and Bedrock adapters set it, since their `tokens_in` leaves cached tokens out (`wholePrompt()` adds them back). Other adapters' `tokens_in` is already the whole prompt.
- `StoreAdapter` gains optional `getContextTokens()` and `setContextTokens()`, so a new process (a Foundry run) knows how full the context is before its first request. `MemoryStore` implements both. A store without them keeps the reading in memory, and the first request of a run measures it.
- A summary cut off at the output limit is continued, and an empty one (a reasoning model can spend its whole output limit thinking) is asked for again. When three attempts write nothing, the summary keeps the person's latest requests and the agent's last words, instead of "No summary was generated" in place of the whole conversation.

A request can now come from the host: `processRequest(request, signal, { from: "host" })` stores it with `framework_context: "host"`. The model reads it as usual, but whatever looks for what the person asked passes over it: compaction, `latestTrigger`, and glove-classifier's approval reviewer. Its text runs no `/hook` or `/skill`. When compaction runs during such a request, the summary carries the person's request word for word, then the host's note.
