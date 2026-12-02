---
"glove-foundry": minor
---

Per-request control in Foundry agents, following glove-core's tool selection and model functions:

- **Programmatic tools follow tool selection.** A tool reached from the REPL (`repl.programmaticTools`) is callable in a request only when the agent would offer it then: its own `include`, its group's filter and the agent's `filterTools`. That holds with `keepDirect: false` too. Code calling a tool the model was not given fails with "… is not available in this request". The REPL's own `mount.include` / `mount.filter` still apply. When nothing could narrow the selected tools, the REPL mounts as before. Otherwise `discovery: "full"` is refused, because the function list changes per request.
- **`filterTools`** on an agent definition narrows every model request's tools, built-ins included, after each tool's `include` and its group's filter. Its third argument is the run's context (instance, conversation, message); a plain `ToolFilter` works too. New type: `FoundryToolFilter`.
- **Per-request model and compaction.** `model` can resolve to a function (`model: () => () => (urgent() ? fast : thorough)`), which Glove asks before every model request. `maxTurns`, `compactionLimit` and `compactionInstructions` can resolve to functions read each time Glove needs them. Subagents without their own `model` follow the parent's model as given, so a per-request function keeps choosing for them too; `defineSubagent` takes the same forms. New type: `PerRequest<T>`.
- **`include` / `filter` on every surface.** App-backed MCP (`mcp.include` / `mcp.filter`), installed MCP servers (`defineMcp({ include, filter })`, each routed to its own server's tools), memory surfaces (`entity`, `episodic`, `resources` and `context` take `include` / `filter`), facts (`defineFacts({ include, filter })`), and the mesh (hosted `mesh: { include, filter }` and an adapter-backed mesh config). Goals and forms already took them.
