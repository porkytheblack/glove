---
"glove-js": minor
"glove-lisp": minor
"glove-python": minor
"glove-scratchpad": minor
"glove-execution": minor
"glove-image": minor
"glove-video": minor
"glove-classifier": minor
"glove-mesh": minor
"glove-mcp": minor
"glove-memory": minor
"glove-facts": minor
"glove-working-environment": minor
"glove-react": minor
---

Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.
