---
"glove-foundry": minor
---

Less work around each run, in every mode:

- `waitForRun` hears that a run is over instead of asking ten times a second. It also resolves only once what the run asked for, such as a delegated task, has been taken in.
- A run that waits for room starts when another one ends, not at the next poll, and the queue no longer goes through finished runs to find what is due.
- Schedules of different conversations that are due at the same time start side by side, not one after another. Those of one conversation keep their order.
- The daemon no longer sends a run's whole input along with every line of output, which is every piece of a reply that streams.
- `FileFoundryDataAdapter` parses its file again only when it changed, and commits writes that wait at the same time together.
- `listEvents` of a data adapter gets an optional filter (`ids`, `agentId`, `conversationId`, `status`), so that Foundry needn't read the whole event journal for each run. Adapters that ignore it keep working.
- `glove foundry start` no longer keeps a second process around only to watch the first.

Fixed: cancelling a run could start another one, when somebody had pressed a button of a terminal while that run was still busy with an earlier one. What was pressed now waits for the conversation's next run, like everything else a cancelled run was given, and a message sent after the cancel no longer overtakes it.

Fixed: an event that a run had handled could be delivered again after a restart, when the run ended at the very moment its unread mail was taken back.
