---
"glove-foundry": patch
---

`FoundryRuntime.stop()` resolves once everything that finished runs left to record is stored: acknowledged events, delegation results, approvals, schedule occurrences and the tool call ledger. It used to resolve as soon as the execution daemon had stopped, so a process that exited then could lose the last writes. A data adapter that doesn't answer holds it up for at most 5 seconds, and a `runtime.stop.write-timeout` event says that something was left unwritten.

A run that finishes while the runtime is stopping now counts as finished. Its event, inbound message or schedule occurrence used to stay open, so the next start ran it a second time.

If the result of a background run can't be read or put in the shared inbox (`reconvene`), a `core.command.failed` event reports it. It used to be an unhandled rejection, which ends a Node.js process.
