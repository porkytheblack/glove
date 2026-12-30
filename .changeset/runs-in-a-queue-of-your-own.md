---
"glove-foundry": minor
---

An application can say where its runs are kept. `runQueue` on `defineApplication` is a function that opens a queue adapter of Station's, such as `() => new SqliteAdapter({ dbPath: ".data/runs.sqlite" })` from `station-adapter-sqlite`. Runs stay in memory when it is left out.

With a queue that lasts, runs that waited go on after a restart under their own ids, in order and one at a time per conversation. A run that was at work has failed, with the reason in its `error`, or is tried again when `execution.maxAttempts` is more than 1. Events and schedule occurrences still come from the data adapter's journal, and the runs that waited for them are cancelled, so nothing is done twice. A run that finished just as Foundry stopped counts as finished: its result still reaches whoever handed it the work, and an occurrence isn't delivered again.

`runtime.listRuns` and `GET /api/runs` return every run that waits or is at work and the newest 1,000 that ended. Ended runs are deleted after 30 days.

Purging a durable worker also removes its runs, with the messages and results in them.
