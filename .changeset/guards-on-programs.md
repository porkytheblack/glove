---
"glove-foundry": minor
---

Tool call guards hold for the calls that a program makes too. When an agent uses its tools from code in a REPL (`programmaticTools`), every guard added with `glove.addToolCallGuard` is asked before the tool runs, sees `call.program: true`, and can refuse. The program gets the guard's message as an error.
