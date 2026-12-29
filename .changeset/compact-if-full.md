---
"glove-core": minor
---

`compactIfFull()` on a built Glove compacts the conversation if its context was at the limit at the latest model request. It is for models that run a whole turn in one request, which never reach the point between tool steps where Glove's loop compacts.

`runToolCall` takes `inTurn`, for the same models: a `deferred` tool they call is checked and acknowledged at once, and runs when Glove ends the turn.
