---
"glove-foundry": minor
---

Foundry can run everything in one process: `execution: { mode: "single-process" }` in `foundry.config.ts`. Runs share a few threads instead of getting a process each, so they start in milliseconds and hundreds of them fit in the memory of a few. Threads start as they are needed, up to `execution.threads` (one less than the machine's cores by default), and the API keeps its own. `threads: 0` puts runs on Foundry's own thread. Agents listed in `execution.ownProcess` still get a process for each run. An uncaught error or `process.exit()` in a run ends only that run, its output stays its own, and a run that never lets go of its thread is ended with that thread. A process for each run stays the default. See `docs/execution.md`.
