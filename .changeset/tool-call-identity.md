---
"glove-core": minor
"glove-react": minor
"glove-foundry": minor
"glove-realtime": minor
"glove-voice-s2s": minor
---

Tool calls have an id of Glove's own, and a tool is told which call it is running for.

Until now the only id on a tool call was the provider's. Some providers repeat theirs from turn to turn, some calls have none, and a tool was never given either. Anything stored outside the turn, such as an approval or a confirmation, could only be tied to its call by guessing, for example by comparing timestamps.

- **glove-core**: every call gets `ToolCall.uid` (`tc_…`) when the model makes it. It is never sent to a provider and is saved with the call, so it is the same after a restart. The result carries it as `ToolResult.call_uid`, and the `tool_use`, `tool_use_start`, `tool_use_deferred`, `tool_use_result` and subagent events carry it too. A tool receives a `ToolCallContext` (`{ uid, id?, name }`) as the last argument of `do` / `Tool.run`, and so does a `requiresPermission` function. A permission request's input has `toolCallUid`. The uid is the same across retries of a `do` that throws, across a deferred permission's suspend and resume, and for a deferred tool run at the end of the turn. Calls and results are paired by uid, so a provider that reuses its ids no longer confuses a queued or waiting call with a later one. New exports: `ToolCallContext`, `toolResultAnswers`, `toolCallContext`, `identifyToolCalls`, `newToolCallUid`. History saved by older versions has no uids and is still matched by provider id.
- **glove-react**: `ToolConfig.do` and `defineTool`'s `do` are typed with the arguments after `display` that a core tool gets (`glove`, `signal`, `selection`, `call`), and tools with a `render` now receive them as well. A timeline tool entry has `uid`, and results are matched to entries by it.
- **glove-foundry**: an approval carries `toolCallUid`, the same value the tool gets as `call.uid` when it runs, in the same process or after a restart. Tools run from the workbench or a REPL get a `call` too.
- **glove-realtime**: tools are told their call, the stored call, its result and the events share its uid, and a permission policy function receives it as `request.call`.
- **glove-voice-s2s**: `RealtimeAgent` passes each tool its call, and a deferred call keeps it until it runs.
