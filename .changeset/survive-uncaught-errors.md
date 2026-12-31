---
"glove-foundry": minor
---

One agent's uncaught error no longer takes the server down, in any mode.

- `glove foundry dev` and `start` go on after an error that nobody catches, such as one thrown in a timer that an agent's module started. It is logged, told as a `runtime.uncaught-error` event, and counted as `uncaughtErrors` in the health check. The daemon and the threads that runs share go on too. An error while Foundry starts still ends it.
- `server.onUncaughtError: "exit"` ends the server instead, for whatever runs it to start it again.
- An application connection that throws where nobody catches it, as from a socket without an `"error"` listener, is marked failed and opened again.
- With `execution.mode: "single-process"`, an error in what a module keeps for everyone no longer fails the run that happened to load the module, and one in what a finished run left behind is told instead of lost. What a module prints while it loads on a shared thread goes to the server's output, not into that run's log.
- A server that can't have its port, as when another process has it, ends with an error. It used to go on where nothing could reach it.
- A run that crashes says why (`Uncaught error: …`, or `The run called process.exit(1).`, where it said `Child process exited unexpectedly`), its stack is on the server's output too, and the next run of its conversation starts at once, not 10 seconds later. On a shared thread it starts when the code of the one that crashed has stopped, 5 seconds later at most.
- The inspector's Overview shows errors that nobody caught. The banner of `glove foundry` and `runs` in `GET /health` say where runs execute.
- `GET /health` answers 503 when the process that starts runs is gone. It answered 400. The server's output says it too.
- `glove foundry` warns of names in the config that it doesn't know, and of `threads` and `ownProcess` without single-process mode. Editors show the documentation of `defineConfig`'s fields again.
- In single-process mode, `glove foundry dev` starts again when any source file of the project changes, because shared threads keep what they loaded.
- A server that is told to stop ends, also when something fails meanwhile or a module holds a timer, and ends the processes of runs that don't stop. No run's process outlives a server that was killed.
- A connection's error has secrets masked in `application.connection.failed` and `/api/application-connections`. The pause before it is opened again starts over once it was open for a minute, and stopping doesn't wait for that pause.
- The secrets of a factory that is only checked, or refused, are masked too in what is told of its errors.
- When the run queue fails to store the result of a run, it is tried again, so that the run isn't at work for ever.
- A listener of `observability.subscribe` that throws no longer disturbs the run that the event is about.
