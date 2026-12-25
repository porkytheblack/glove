---
"glove-foundry": minor
---

Run lifecycle events (`run.dispatched`, `run.started`, `run.completed`, `run.failed`, `run.cancelled` and the rest) now carry the run's `agentId` and `conversationId` in their data, so a client following the event stream can tell which conversation a run belongs to without fetching it.
