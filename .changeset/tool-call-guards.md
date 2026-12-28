---
"glove-core": minor
---

Tool call guards: `glove.addToolCallGuard(guard)` applies a rule to every tool call, whichever tool it is for. The guard sees the tool, the arguments as the model wrote them and who the call runs for, and can refuse it with a message for the model. It is asked after the actor's access and before the permission gate, so a person is never asked to approve a call that would be refused anyway. `tool_use_refused` reports it with reason `guard`. Runtimes that run the agent's tools themselves can ask with `glove.guardToolCall(call)`. When a program that the agent wrote makes the call, `call.program` is true.
