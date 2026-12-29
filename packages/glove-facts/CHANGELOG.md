# glove-facts

## 0.2.5

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 0.2.4

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 0.2.3

### Patch Changes

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 0.2.2

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0

## 0.2.1

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 0.2.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

  Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

  REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0

## 0.1.9

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0

## 0.1.8

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0

## 0.1.7

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0

## 0.1.1

### Patch Changes

- Updated dependencies []:
  - glove-core@4.0.0

## 0.1.0

### Minor Changes

- Run shared fact preparation through a caller-supplied Glove agent with normal message persistence, tool execution, usage accounting and subscriber tracing. Agent presence enables preparation; remove the direct model helper and separate enable flag.

- [#171](https://github.com/porkytheblack/glove/pull/171) [`5e7a590`](https://github.com/porkytheblack/glove/commit/5e7a590a2efca6de39f876c57535e075e813e132) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add glove-facts as a shared, scoped and revisioned evidence layer with explicit capture, reusable consumer links, urgency delivery and model-backed preparation. Integrate opt-in preparation into goal and form commits with authoritative validation, source revision checks, action/approval policies and explicit correction review. Persist prepared form effects for restart recovery and expose full prepared context in status and tool responses.
