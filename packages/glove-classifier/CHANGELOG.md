# glove-classifier

## 1.1.2

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 1.1.1

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 1.1.0

### Minor Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`2b7ad05`](https://github.com/porkytheblack/glove/commit/2b7ad0535b627e97b11d8f885acd644c5384dd6f) Thanks [@porkytheblack](https://github.com/porkytheblack)! - New `glove-classifier/approvals`: an approval reviewer that answers permission-gated tool calls for the person and escalates the ones they should see.

  `approvalReviewer({ classifier, decider?, escalateAlways?, maxRisk?, escalateKinds?, confidence?, timeoutMs? })` decides in three stages. First, the host's floors (`escalateAlways`) send a call straight to the person without asking any model. Next, a classifier rates the call's risk and whether it plainly serves what the person asked; a clearly low-risk, asked-for call continues and a clearly high-risk, unasked one escalates. Last, a decider reads the conversation and settles everything in between.

  `maxRisk` is the highest chance of high risk at which a call may still run without the person. `escalateKinds` names kinds of call the person always decides, each described in words the classifier judges a call by; the first look asks about each kind in the same model call, and the review reports the kind that escalated a call (`kind`) and the chance of each (`kinds`).

  The decider reads a `conversationDigest()`: the person's own messages, which are the only authority, and the agent's replies and tool calls with their outcomes. It never reads tool output, where injected instructions live. A model error, a timeout or an answer below `confidence` (default 0.8) escalates. `reviewedTool()` and `reviewedTools()` put a reviewer in front of a tool's `requiresPermission`. Pass the store, and a call the person already decided (a resumed approval) keeps their decision instead of being reviewed again. A call is reviewed only in a turn that runs on the person's own words. When `call.actor` says the turn runs on words from outside their trust boundary, on a child instance's report, on another agent's message or an event, or that it started on its own (a schedule, a wake, a spawn, a background task), the call asks as it would without a reviewer. An agent can set a schedule and write its message itself, so the reviewer never takes one for the person's words, in later turns either.

### Patch Changes

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 1.0.2

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0

## 1.0.1

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 1.0.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

  Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

  REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0
  - glove-working-environment@0.8.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0
  - glove-working-environment@0.7.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0
  - glove-working-environment@0.7.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0
  - glove-working-environment@0.7.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0
  - glove-working-environment@0.7.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0
  - glove-working-environment@0.7.0

## 0.1.0

### Minor Changes

- [#186](https://github.com/porkytheblack/glove/pull/186) [`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8) Thanks [@porkytheblack](https://github.com/porkytheblack)! - New package: `glove-classifier` adds structured-decision (classifier) models to Glove. A `ClassifierAdapter` takes a state and typed questions (`noul`, `choice`, `score`) and returns typed answers with probabilities and confidence. It ships these pieces:

  - `jev()` / `typesafe()`: TypeSafe's System One API (Jev) over `fetch`, with the official SDK's env vars, per-attempt timeouts and retries on 408, 429 and 5xx that honour `Retry-After`.
  - `llmClassifier()`: any Glove `ModelAdapter` answering the same typed questions.
  - `cascade()`: re-asks only the low-confidence answers of a stronger fallback.
  - `mountClassifier()`: folds `glove_classify`, `_batch`, `_source` and `_catalog`. Sources are host data the agent classifies without reading. Presets and sources can change at runtime.
  - `classifierTool()` and `defineClassifierTool()`: single-tool variants.
  - `classifierFns()`: `classifier.classify/many/is/pick/rate` for the glove-js, glove-python and glove-lisp REPLs. `many` runs a batch in parallel in one call.
  - `classifierEnv()` (`glove-classifier/env`): `env:classifier` for working environments.
  - `withClassifier()`: adds a `judge` operation to glove-execution browser adapters.
  - `classifierPredicate()` / `classifyInbound()` (`glove-classifier/foundry`): triage for Foundry inbound transmissions.
  - `classifyMany()`, `answersMatch()`, `gate()`, `answerConfidence()`: batch and routing helpers.
  - `normalizeQuestions()`: tool surfaces accept the question shapes models actually write, such as bare strings (a yes/no question), `type: "yes_no"` and `options`/`labels`/`levels`. The result is validated with a readable error. REPL and env functions return plain values (`answers.refund > 0.5`, `answers.team === "billing"`) alongside the full `details`.

  - Other models in Jev's category:
    - `systemOne({ baseURL, model, apiKey? })` works with any `/v1/systemone`-compatible server. It fills in missing confidence, legend, usage and model, ignores extra fields, and checks per-server limits.
    - Presets for the open models that serve that API: `kev()`, `laya()`, `von()`, `rizzo()` and `decider()`.
    - `labelScorer()`, `huggingfaceZeroShot()` and `gliclass()` handle zero-shot "text + labels → scores" classifiers.

  A live benchmark and demo are in `examples/classifier-inbox`.

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0
  - glove-working-environment@0.7.0
