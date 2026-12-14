# glove-classifier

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
