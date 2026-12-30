# glove-memory

## 2.5.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0
  - glove-facts@0.2.5

## 2.5.0

### Minor Changes

- [#259](https://github.com/porkytheblack/glove/pull/259) [`2d932e1`](https://github.com/porkytheblack/glove/commit/2d932e188244c61ef27682ae1c83d17fddcf9ba4) Thanks [@porkytheblack](https://github.com/porkytheblack)! - What a form does with its answers survives a crash. The hooks that a commit sets off (`onFill`, `onSkip`, a step's or the form's `onComplete`, a checkpoint's `run`) are written down together with the answers, and `useFormRunner` finishes interrupted ones before the next turn, under the same `idempotencyKey`. Until now that was so only for skipped fields and for forms with `preparation`, so a process that died between keeping the last answer and running `onComplete` lost it. Without `useFormRunner`, call `runner.recover()`. When a hook that was finished late fails, the agent is told in that turn. A form that waits at a blocking checkpoint still waits for `resolveCheckpoint`. A form adapter of your own has to keep `pendingHooks`, as `FormAdapter` describes.

  `onComplete(run, { rerunOnChange: true })` also runs the hook when an answer changes while the form stays complete, so that a record it wrote follows the answers. A failure isn't shown as open any more once the same hook has gone well.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0
  - glove-facts@0.2.4

## 2.4.3

### Patch Changes

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0
  - glove-facts@0.2.3

## 2.4.2

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0
  - glove-facts@0.2.2

## 2.4.1

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0
  - glove-facts@0.2.1

## 2.4.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

  Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

  REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0
  - glove-facts@0.2.0

## 2.3.4

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0
  - glove-facts@0.1.9

## 2.3.3

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0
  - glove-facts@0.1.8

## 2.3.2

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0
  - glove-facts@0.1.7

## 2.3.1

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0
  - glove-facts@0.1.6

## 2.3.0

### Minor Changes

- [#211](https://github.com/porkytheblack/glove/pull/211) [`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Goals render as XML and can be saved to history.

  - `renderGoalStatus` returns an escaped `<goals program version status active_goal>` section with `<goal>`, `<item>`, `<deferred>` and `<preparation>` children, wherever it appears (runtime context, the status tool, history). Labels and notes are escaped. The text format it replaces began with `GOALS —`; update anything that matched on it.
  - `useGoalRunner`, `useFormRunner` and `useContext` take `delivery: "iteration" | "request" | "history"` (default `"iteration"`, unchanged). With `"history"`, goals are saved before the next request's message once per version (key `GOAL_CONTEXT_KEY`, `glove.goals`) and never ride on tool-step prompts. They age into the background, and the model can reason over them without a status call. Forms use key `glove.forms`, pinned context `glove.context` (or `key`). Needs glove-core with `addContextProvider` options; proxies must forward the second argument.
  - Goal and form preparation (`synchronize`) registers through `addTurnPreparer` when the runnable has it, so turns started by events get the same recovery and configuration as requests. Runnables without it keep the `processRequest` wrapper.

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0
  - glove-facts@0.1.5

## 2.2.3

### Patch Changes

- [#190](https://github.com/porkytheblack/glove/pull/190) [`cddf7fd`](https://github.com/porkytheblack/glove/commit/cddf7fd1f21379fb7b1b842dc7b0d65aeb65c50f) Thanks [@porkytheblack](https://github.com/porkytheblack)! - README corrections. `glove-memory`: `useFormRunner` registers a runtime context provider that appends the form's status line at the model-input tail before every model call (`injectStatus: false` turns it off), and wraps `processRequest` only when `preparation` is configured. `glove-image`: remove references to the retired Glovebox runtime.

## 2.2.2

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0
  - glove-facts@0.1.4

## 2.2.1

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0
  - glove-facts@0.1.3

## 2.2.0

### Minor Changes

- [#183](https://github.com/porkytheblack/glove/pull/183) Add opt-in `skippable` form fields, `runner.skip(field, reason)`, and `glove_form_revise` action `skip`. Skips resolve completion without fabricated values, survive history, undo/redo and SQLite restarts, and are protected from automatic fact preparation.
- Add durable `onSkip` side effects with the skip reason, the normal executor context, and per-occurrence idempotency keys. Expose skip policy and reasons in form views, history, and runtime context; infer skippable values as possibly undefined.

## 2.1.0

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
  - glove-facts@0.1.2

## 2.0.0

### Major Changes

- **Breaking:** default goals, forms, and pinned-context mounting requires the native runtime-context API from glove-core 4. Upgrade core and memory together. Runnable proxies must forward `addContextProvider` (and `getRuntimeContext` for external runtimes). Forms/goals can use `injectStatus: false` with a custom renderer. Stored adapter data needs no migration; dynamic snapshots no longer appear in `getSystemPrompt()`.

- Keep changing memory state out of system prompts. Core now resolves live context providers at the model-input tail before each iteration and exposes their snapshots to tracing. Goals, forms, and pinned context use these transient snapshots without changing saved conversation history. Realtime voice injects changed snapshots silently at startup and after tools, with explicit refresh for external changes.

- Updated dependencies []:
  - glove-core@4.0.0
  - glove-facts@0.1.1

## 1.2.0

### Minor Changes

- Run shared fact preparation through a caller-supplied Glove agent with normal message persistence, tool execution, usage accounting and subscriber tracing. Agent presence enables preparation; remove the direct model helper and separate enable flag.

- [#171](https://github.com/porkytheblack/glove/pull/171) [`13c6385`](https://github.com/porkytheblack/glove/commit/13c6385497322e1c1f3d504ff7ef95b1c5eced79) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add a standalone dynamic goals subsystem with persisted definitions and checklist progress, versioned revisions, protected obligations, deferred follow-ups, a CAS storage contract and in-memory adapter, and model tools through useGoalRunner. Compose goal, form, and context prompt sections without overwriting each other. Include durable progression hooks with leased replay and idempotency keys, plus per-runnable configuration from current goal state.

- [#171](https://github.com/porkytheblack/glove/pull/171) [`5e7a590`](https://github.com/porkytheblack/glove/commit/5e7a590a2efca6de39f876c57535e075e813e132) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add glove-facts as a shared, scoped and revisioned evidence layer with explicit capture, reusable consumer links, urgency delivery and model-backed preparation. Integrate opt-in preparation into goal and form commits with authoritative validation, source revision checks, action/approval policies and explicit correction review. Persist prepared form effects for restart recovery and expose full prepared context in status and tool responses.

### Patch Changes

- Updated dependencies [[`5e7a590`](https://github.com/porkytheblack/glove/commit/5e7a590a2efca6de39f876c57535e075e813e132)]:
  - glove-facts@0.1.0

## 1.1.2

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1

## 1.1.1

### Patch Changes

- Updated dependencies [[`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-core@3.7.0

## 1.1.0

### Minor Changes

- [#38](https://github.com/porkytheblack/glove/pull/38) [`fb2d7ca`](https://github.com/porkytheblack/glove/commit/fb2d7ca8647a1625b8fd65e9ceee2fa0e13b57f5) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Episodic memory: embedding-free fuzzy search. `InMemoryEpisodicAdapter` now accepts `fuzzySearch: true` (no embedder) to run in-process lexical/fuzzy matching over episode content — exact-phrase and substring hits plus a bigram-Dice typo-tolerant fallback. It sets `supportsSemanticSearch: true` (so `glove_episodic_search` is registered) with zero external services, no vectors, and no out-of-band embed loop. `embedder` still takes precedence when both are supplied. Clarifies that `supportsSemanticSearch` advertises that `searchEpisodes` is callable, not how it ranks, so BYO adapters can offer fuzzy, embedding, or hybrid search behind the same contract.

- [#65](https://github.com/porkytheblack/glove/pull/65) [`a7823c5`](https://github.com/porkytheblack/glove/commit/a7823c5e396f4d555885bed813cbe66c9bf3c2ef) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Forms: structured collection over a conversation, as a fifth memory subsystem. Definitions are code — `defineForm(...).step(...).field(...).checkpoint(...).onComplete(...).build()` — with zod schemas, gate closures and executors colocated in one type-threaded builder chain, so `ctx.values` narrows to the real shape at every callsite. `required` and the agent-facing `type` string are both derived from the schema (`safeParse(undefined)` and `z.toJSONSchema`), so there is no field-type vocabulary and no flag that can disagree with the inferred values type.

  Writes are never gated: `glove_form_fill` takes a patch of any field ids, validates each independently, and keeps what isn't applicable yet as a held entry rather than dropping it. Liveness is recomputed on each commit by a shrink-only repartition, so a correction that orphans an answer is always recoverable by changing it back. Completion counts applicable required fields only.

  Storage is per-field history: `entries` maps each field to an append-only log of revisions plus a cursor saying which one is in force. Nothing is ever removed or rewritten, so §5.1's "nothing is ever deleted" is literally true of revisions and not just of applicability changes. A retraction is itself a revision, which makes `retract`, `undo` and `redo` pure cursor moves over a log that cannot lose an answer — and makes every one of them reversible. All four moves ride on `glove_form_revise` behind an `action` parameter rather than three new tools, because tool schemas are re-sent on every completion call and an eval measured them at roughly three quarters of this surface's whole context cost.

  Executors colocate at four points (`field.onFill`, `step.onComplete`, `checkpoint.run`, `form.onComplete`) behind one signature, dispatched commit-then-run and at-least-once with a per-occurrence idempotency key, and can hand back `{ patch }`, `{ fail }`, `{ jump }` or `{ complete }`. `ctx.memory` bridges to entity, episodic, resources and context with engine-supplied provenance.

  Field ids resolve through a compile-time alias index built over normalised ids _and_ labels, so `full_name`, `Full name` and `fullName` all land on the same field; `compileForm` rejects any definition whose fields would collide once case and punctuation are stripped, so resolution is never a guess. Ids that still don't resolve come back with `did_you_mean` suggestions instead of a bare rejection. An agentic evaluation across four models found this was the largest source of friction on the surface — 17% of write calls had every field rejected — and fixing it took the collection rate from 69% to 85%.

  Type strings name what the schema accepts, not a friendly paraphrase of it: a boolean renders as `true or false`, because rendering it as `yes / no` had models sending the literal string `"yes"` for half of all writes to a boolean field and then looping on the rejection. A type mismatch on a quoted number or boolean gets a hint naming the JSON shape to send.

  A checkpoint is a trigger — a condition over values, fired on its rising edge — and `{ jump }` lets it steer the conversation. Forward was already supported; a jump _back_ to a step that had already completed was silently dropped, which is the one thing a routing trigger could ask for and not get. A backwards jump is now a **revisit**: the step reopens, its answers stay `filled` but come back with `ask: true`, `FormView.revisiting` is set, and tier 0 renders `back at step N/M "Title" — go through it again` even on an otherwise-complete form. The override is released by the next write into that step, so a jump nudges rather than pins. An executor may now return an array of effects, so a router can stamp a derived value and move in the same firing.

  Executors receive the same `FormState` their gates do — `stepComplete`, `checkpointFired`, `complete` — so a router branches on where the conversation has been, not only on the values it holds; `checkpointFired` reads the counters the gate saw, so it reports prior firings rather than the one in progress. `{ terminate: reason }` stops collection outright for the ineligible / duplicate / withdrawn cases, closing the instance with `closedReason`, stopping every field asking, refusing further writes, and beating a completion that would otherwise have landed on the same commit.

  Loading is tiered like the inbox: a one-line tier-0 notification injected into the system prompt each turn (open step, pending labels, one-line preview per remaining step), `glove_form_status` for the open step in full, `glove_form_inspect` for anything else. Form modules aren't imported until a form is started — `glove_form_list` renders registration data only.

  `FormAdapter` is documented as a storage-and-retrieval contract: four invariants the engine relies on (entries append rather than replace, `version` is compare-and-set, a commit is all-or-nothing, reads hand back snapshots), a per-method note on what to set and which error to throw, and an explicit list of what is left to the implementer — storage engine, indexing, retention, how atomicity is achieved, how much provenance to keep. `applyEntryCommit` is exported so an adapter can reuse the append-and-clamp semantics rather than re-derive them.

  Adds `glove-memory/forms`, `InMemoryFormAdapter`, `useFormRunner` / `useFormReader`, the `FormAdapter` contract, and the `form_conflict` / `form_validation_failed` / `form_blocked` / `form_stale` / `form_definition_error` error codes.

- [#79](https://github.com/porkytheblack/glove/pull/79) [`eb277a4`](https://github.com/porkytheblack/glove/commit/eb277a4ad1a75848a729c9141cfbc02fe1972ccb) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Memory: layered strata. `layerEntity` / `layerEpisodic` / `layerResources` / `layerContext` (new `glove-memory/layered` subpath) take a stack of adapters and return one adapter of the ordinary contract, so the existing `use*` helpers fold the ordinary tool surface over it.

  The shape this exists for: memory arrives in strata. Some is shared and authored elsewhere — an org handbook, a common ontology, published events, standing instructions — and the agent must read it but never change it. Some is the agent's own. The two live in different stores, because a shared corpus can't be copied into every private one, and the agent shouldn't have to know that.

  ```ts
  const resources = layerResources([
    {
      name: "handbook",
      adapter: sharedFs,
      access: "read",
      paths: ["/handbook"],
    },
    { name: "notes", adapter: privateFs, access: "write" },
  ]);
  useResourcesCurator(glove, resources);
  ```

  Invariants across all four: exactly one `access: "write"` stratum per stack (zero or two throws at construction rather than at the first write); reads merge in layer order, earlier layers winning a collision; writes route to the stratum owning the target and are refused with `MemoryLayerError` (`code: "layer_read_only"`) naming it; `limit`/`offset` apply to the merged result; `setEmbedding` is permitted against read-only strata because indexing runs on the host's behalf, not the agent's.

  Resources layers scope with `paths`, and since order is precedence, disjoint prefixes give a mounted arrangement while overlapping ones give a union with private-first shadowing. Paths are not translated — the shared store must be authored under its prefix, or its stored `metadata.links` targets would be silently invalidated. Writes route to whoever already holds a path, which is what makes `remove("/handbook/pay.md")` report a read-only stratum instead of "not found". There is no copy-on-write; cross-stratum moves and recursive removes that would reach a shared stratum are refused.

  Entity carries the two consequences worth knowing. `addNode` resolves the class's `identityKeys` against the read-only strata before writing and returns the shared node's id with `created: false`, so a shared graph doesn't fork into a private duplicate per agent — the returned id may then be immutable. And edges cannot straddle strata: `EntityMemoryAdapter.connect` validates both endpoints inside one adapter, so a cross-stratum connect is refused with `code: "cross_layer_unsupported"` rather than half-written. Episodic participants and resource links are unvalidated plain ids and cross strata freely, which is the documented workaround.

  Layering composes with the path-scoped access policies rather than replacing them: layering answers which store something lives in, `withResourceAccess` answers what may be done inside one store.

- [#79](https://github.com/porkytheblack/glove/pull/79) [`671c913`](https://github.com/porkytheblack/glove/commit/671c913657f58ae928ac23d752d10425293a6a5f) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Memory: hold back what the agent may do, two independent ways.

  **Tool allowlists.** Every `use*` helper now takes an options bag selecting which tools of the surface get folded — `useResourcesCurator(glove, resources, { tools: { deny: ["remove", "move"] } })`, `useContext(glove, ctx, { tools: { allow: ["get"] } })`, `useFormRunner(..., { tools: { deny: ["abandon"] } })`. Names resolve in full (`"glove_resources_remove"`) or short (`"remove"`); `allow` narrows first, `deny` subtracts. A selector matching nothing throws `MemoryToolSelectionError` rather than silently doing nothing, since a typo in a `deny` entry would otherwise leave the tool registered. `selectTools` is exported for surfaces you build yourself.

  **Path-scoped access policies.** `withResourceAccess(adapter, policy)` wraps a `ResourceFsAdapter` so every call is checked against per-path modes — `"write"`, `"read"` (readable, every mutation refused with `ResourceAccessError`), `"none"` (invisible, and filtered out of `ls` / `grep` / `glob` / `search` / `links_for` results). Rules take a directory prefix or a glob and cascade last-match-wins over a `default`. Enforcement is on the adapter, not the tool list, so a write into a read-only folder is refused whichever tool asks: the affordance and the capability are removed separately, and the two compose.

  Recursive removes and directory moves are checked against the whole subtree, so `rm -r /` can't take a protected folder with it; directories on the path to a granted subtree stay listable so an allowlist policy is still navigable; and the active policy is rendered into every resource tool description (`describe: false` suppresses the text, never the enforcement).

### Patch Changes

- Updated dependencies [[`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad)]:
  - glove-core@3.6.0
