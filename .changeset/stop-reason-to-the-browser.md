---
"glove-next": minor
"glove-react": minor
---

An agent in the browser learns why a reply ended. `createChatHandler` adds the provider's `stop_reason` to its `done` event, and `createEndpointModel` and `createRemoteModel` pass it on (`RemoteStreamEvent` and `RemotePromptResponse` gain an optional `stop_reason`). With it, glove-core continues a reply that was cut off at `maxTokens`, does not run a tool call that was cut off, and ends the turn when the model declined. If you wrote your own backend, send `stop_reason` too.
