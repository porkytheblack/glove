---
"glove-foundry": minor
---

One agent's uncaught error no longer takes the server down, in any mode.

- `glove foundry dev` and `start` go on after an error that nobody catches, such as one thrown in a timer that an agent's module started. It is logged, told as a `runtime.uncaught-error` event, and counted as `uncaughtErrors` in the health check. The daemon and the threads that runs share go on too. An error while Foundry starts still ends it.
- `server.onUncaughtError: "exit"` ends the server instead, for whatever runs it to start it again.
- An application connection that throws where nobody catches it, as from a socket without an `"error"` listener, is marked failed and opened again.
- With `execution.mode: "single-process"`, an error in what a module keeps for everyone no longer fails the run that happened to load the module, and one in what a finished run left behind is told instead of lost. What a module prints while it loads on a shared thread goes to the server's output, not into that run's log.
- A server that can't have its port, as when another process has it, ends with an error. It used to go on where nothing could reach it.
