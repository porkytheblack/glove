---
"glove-core": minor
"glove-react": minor
"glove-foundry": minor
"glove-realtime": minor
"glove-voice-s2s": minor
"glove-mcp": patch
---

Tool calls have a uid that Glove works with, issued by an id source you choose, and a tool is told which call it is running for.

Until now the only id on a tool call was the provider's. Some providers repeat theirs from turn to turn, some calls have none, and a tool was never given either. Anything stored outside the turn, such as an approval or a confirmation, could only be tied to its call by guessing, for example by comparing timestamps.

- **glove-core**: every call gets `ToolCall.uid` when the model makes it. It is never sent to a provider and is saved with the call, so it is the same after a restart. The result carries it as `ToolResult.call_uid`, and the `tool_use`, `tool_use_start`, `tool_use_deferred`, `tool_use_result` and subagent events carry it too. A tool receives a `ToolCallContext` (`{ uid, id?, name }`) as the last argument of `do` / `Tool.run`, and so does a `requiresPermission` function. A permission request's input has `toolCallUid`. The uid is the same across retries of a `do` that throws, across a deferred permission's suspend and resume, and for a deferred tool run at the end of the turn. Calls and results are paired by uid, so a provider that reuses its ids no longer confuses a queued or waiting call with a later one. History saved by older versions has no uids and is still matched by provider id.
- **glove-core, where the uid comes from**: Glove asks a `ToolCallIdAdapter` (`{ newToolCallUid(call) }`, sync or async) once per call and manages the rest. The source is `toolCallIds` on the Glove config when given; else the store, when it implements the new optional `StoreAdapter.newToolCallUid`; else `defaultToolCallIds`, a random `tc_…` value that needs no storage and works in a browser and in Node. The built agent exposes the resolved source as `agent.toolCallIds`. A slow source does not reorder streamed events, and a source that fails fails the request before any tool runs. New exports: `ToolCallIdAdapter`, `ToolCallSeed`, `ToolCallContext`, `defaultToolCallIds`, `resolveToolCallIds`, `issueToolCallUid`, `identifyToolCalls`, `toolCallContext`, `toolResultAnswers`.
- **glove-react**: `toolCallIds` on `useGlove` and `GloveClient`, and a `newToolCallUid` action on `createRemoteStore` so a backend can issue the ids. `ToolConfig.do` and `defineTool`'s `do` are typed with the arguments after `display` that a core tool gets (`glove`, `signal`, `selection`, `call`), and tools with a `render` now receive them as well. A timeline tool entry has `uid`, and results are matched to entries by it.
- **glove-foundry**: `toolCallIds` on `defineAgent` and `defineApplication`, a factory given the definition, agent, conversation and workspace ids; without either, a conversation store that implements `newToolCallUid` issues the ids. An approval carries `toolCallUid`, the same value the tool gets as `call.uid` when it runs, in the same process or after a restart. Subagents use their parent's source unless their own store issues ids. Workbench and REPL tool runs get a `call` from the same source, and request traces carry the uid.
- **glove-realtime**: tools are told their call, the stored call, its result and the events share its uid, and a permission policy function receives it as `request.call`. Uids come from the agent's id source; if it fails the provider is still answered and the tool does not run.
- **glove-voice-s2s**: `RealtimeAgent` passes each tool its call from the agent's id source, and a deferred call keeps it until it runs.
- **glove-mcp**: the discovery subagent uses its parent's tool call id source unless its own store issues ids.
