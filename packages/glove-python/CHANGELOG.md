# glove-python

## 0.5.5

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0
  - glove-scratchpad@5.0.1

## 0.5.4

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0
  - glove-scratchpad@5.0.0

## 0.5.3

### Patch Changes

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0
  - glove-scratchpad@4.0.3

## 0.5.2

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0
  - glove-scratchpad@4.0.2

## 0.5.1

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0
  - glove-scratchpad@4.0.1

## 0.5.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

  Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

  REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0
  - glove-scratchpad@4.0.0

## 0.4.7

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0
  - glove-scratchpad@3.0.7

## 0.4.6

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0
  - glove-scratchpad@3.0.6

## 0.4.5

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0
  - glove-scratchpad@3.0.5

## 0.4.4

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0
  - glove-scratchpad@3.0.4

## 0.4.3

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0
  - glove-scratchpad@3.0.3

## 0.4.2

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0
  - glove-scratchpad@3.0.2

## 0.4.1

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0
  - glove-scratchpad@3.0.1

## 0.4.0

### Minor Changes

- [#176](https://github.com/porkytheblack/glove/pull/176) [`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Integrate Foundry's production application controls with the current core runtime-context and multimodal contracts. Add durable single-host Foundry data, authoritative conversation transcripts, adapter-owned HTTP authorization, expiring tool approvals, interrupt-and-restart steering, and bounded programmatic tool composition. Preserve message-aware assembly, schedules, sleep, native working environments, and voice host boundaries.

  Add first-class lazy goals, facts, forms and native context-provider fields with typed execution handles, conversation/instance scoping, opt-in shared preparation, and metadata-only inspector progress. Extend the SQLite bundle with durable native goal/form adapters and independently committed fact saves protected by process-death-safe SQLite locks. Add guided-intake documentation and restart/concurrency tests.

  Require Station 2.3.0 or newer for completed-worker drain and cancellation escalation fixes. Add a real-process regression for leaked handles and cancellation.

  Add a Clack-based interactive project initializer with target, starter and package-manager choices, a review before writing files, cancellation and optional dependency installation. Preserve non-interactive automation with explicit flags. Require Node 20.12+ for the initializer (Node 22.13+ recommended for SQLite memory). Resolve scaffold versions against the installed workspace instead of obsolete fallback majors. Expand the package and starter READMEs and the documentation site's setup wizard and CLI reference.

  Add opt-in `glove-memory/sqlite` durable entity, episodic, resource and pinned-context adapters for Node 22.13+ with isolated namespaces, transactional writes, cross-process reads and corruption checks. Existing browser-safe entry points remain unchanged.

  Add MCP stdio transport, tool allowlists, sanitized resources and prompts, bounded timeouts, lease-safe child recycling, live tool refresh and deactivation cleanup. Core tool-registry updates are atomic; Gemini compatibility retains provider thought signatures across tool turns. REPL workflow frames remain bounded and capability-selected.

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0
  - glove-scratchpad@3.0.0

## 0.3.3

### Patch Changes

- Updated dependencies []:
  - glove-core@4.0.0
  - glove-scratchpad@2.0.3

## 0.3.2

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1
  - glove-scratchpad@2.0.2

## 0.3.1

### Patch Changes

- Updated dependencies [[`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-core@3.7.0
  - glove-scratchpad@2.0.1

## 0.3.0

### Minor Changes

- [#40](https://github.com/porkytheblack/glove/pull/40) [`5807ad0`](https://github.com/porkytheblack/glove/commit/5807ad0d497d51e0bc89b84571d6c1930529767e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Eval-tool framing: choose `execute_*` vs `execute_*_program` vs `execute_*_workflow` at mount time. All three surfaces (`glove-js`, `glove-python`, `glove-lisp`) now take a `frame` option on the mount config and tool builders — `"repl"` (default, unchanged: `execute_js` / `execute_python` / `execute_lisp`), `"program"` (`execute_*_program`), or `"workflow"` (`execute_*_workflow`, plus `explain_lisp_workflow` for the Lisp explain companion). The runtime is identical across framings — only the tool NAME and the primed preamble change. The `workflow` framing actively de-REPLs the priming (author the WHOLE task as one program; cross-call persistence is demoted to a retry-only recovery aid) to counter models degrading the single-eval surface back into an incremental, line-by-line tool-call loop. New exports: `Frame` type, `jsToolName` / `pyToolName` / `lispToolName` / `lispExplainName`, `buildJsPreambleBody` / `buildPyPreambleBody` / `buildLispResourcePreamble` / `buildLispFnPreamble`, and `buildDiscoveryTools` (glove-js). Default is `repl`, so existing mounts are byte-for-byte unchanged. See `benches/scratchpad-bench/FRAME-PAPER.md` for the A/B benchmark, the discovery-mode contrast, and the revealed-preference (choice) study that motivated it.

- [#43](https://github.com/porkytheblack/glove/pull/43) [`618528a`](https://github.com/porkytheblack/glove/commit/618528a4d135b35830c0ccf7176f9c22e1913be0) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Fold the native discovery TOOL names into the REPL so models primed on them land their call.

  The function-mode REPLs already exposed progressive discovery two ways: as native tools (`search_functions` / `list_servers` / `list_functions` / `describe_function`) and as short in-REPL builtins (`search` / `servers` / `fns` / `describe`). But a model primed on the tool names routinely tries to call `search_functions(...)` / `list_functions(...)` _inside_ the eval program, where only the short names existed — so the call silently failed.

  - **glove-scratchpad/fns** — new shared source of truth for the discovery builtin names: `DISCOVERY_BUILTINS` (short + native-tool alias per tier), `DISCOVERY_BUILTIN_NAMES`, and `discoveryArg` / `hasDiscoveryArg` (read a call's argument from either a positional value or the tool's object form). Exported from `glove-scratchpad` and `glove-scratchpad/fns`.
  - **glove-js** — the native-tool names are now callable in-REPL as aliases of the short builtins: `search_functions({ query })`, `list_functions({ server })`, `list_servers()`, `describe_function({ name })` — each accepting the `{ … }` object form OR a bare positional value. The names are reserved (a capability can't be registered under them).
  - **glove-python** — same aliases, accepting a keyword arg (`search_functions(query=…)`), a positional string, or a dict.
  - **glove-lisp** — same aliases bound to the identical handlers: `(list_functions :github)`, `(search_functions "send email")`, `(list_servers)`, `(describe_function :name)`.

  Priming text on all three surfaces now tells the model both name forms work inside the code. Purely additive — the short names and the native tools are unchanged.

### Patch Changes

- Updated dependencies [[`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`ae39b72`](https://github.com/porkytheblack/glove/commit/ae39b725b244e147999e71d416a74447ca1b2169), [`7b4aa99`](https://github.com/porkytheblack/glove/commit/7b4aa9912c23540e5a91a6f3b2047b826de65297), [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109), [`618528a`](https://github.com/porkytheblack/glove/commit/618528a4d135b35830c0ccf7176f9c22e1913be0), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad)]:
  - glove-core@3.6.0
  - glove-scratchpad@2.0.0
