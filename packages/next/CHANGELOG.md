# glove-next

## 3.4.0

### Minor Changes

- [#269](https://github.com/porkytheblack/glove/pull/269) [`0b6cb8f`](https://github.com/porkytheblack/glove/commit/0b6cb8fdf3693f758816da859b08aaa510468565) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The ElevenLabs adapters take a `baseUrl`, for a data-residency host or a proxy: on `createElevenLabsAdapters`, on each adapter, on `createElevenLabsSTTToken` / `createElevenLabsTTSToken`, and on `createVoiceTokenHandler` in `glove-next`.

  Transcripts and replies no longer go to the console, neither from these adapters nor from `GloveVoice`. A server's log had every one of them in it. Error messages are still logged as they come.

## 3.3.2

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 3.3.1

### Patch Changes

- [#256](https://github.com/porkytheblack/glove/pull/256) [`5c3755d`](https://github.com/porkytheblack/glove/commit/5c3755dd789228dfd6acffd5701a6d265483ba92) Thanks [@porkytheblack](https://github.com/porkytheblack)! - What a model thinks is kept apart from what it says. `createChatHandler` marks reasoning that it sends as text with `reasoning: true`, for `openai`-style providers and `mimo`. `GloveVoice` neither speaks such text nor puts it in the transcript. When a reply breaks off and comes again, the transcript goes back to where that reply began.

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 3.3.0

### Minor Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`375a0a9`](https://github.com/porkytheblack/glove/commit/375a0a9679282f11675815714a8b30e7d3cc0d1a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - An agent in the browser learns why a reply ended. `createChatHandler` adds the provider's `stop_reason` to its `done` event, and `createEndpointModel` and `createRemoteModel` pass it on (`RemoteStreamEvent` and `RemotePromptResponse` gain an optional `stop_reason`). With it, glove-core continues a reply that was cut off at `maxTokens`, does not run a tool call that was cut off, and ends the turn when the model declined. If you wrote your own backend, send `stop_reason` too.

### Patch Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`35ed490`](https://github.com/porkytheblack/glove/commit/35ed4904c045837815b77fff8b2db9d0af995a5f) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `createChatHandler({ provider: "bedrock" })` now throws a clear error. It never reached Amazon Bedrock: it sent the request to OpenAI's address, with your AWS access key id as the API key. Run the agent on your server with glove-core's `BedrockAdapter` instead. The Anthropic handler now uses the `baseURL` you give it, which it ignored before.

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 3.2.8

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0

## 3.2.7

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 3.2.6

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0

## 3.2.5

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0

## 3.2.4

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0

## 3.2.3

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0

## 3.2.2

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0

## 3.2.1

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0

## 3.2.0

### Minor Changes

- [#186](https://github.com/porkytheblack/glove/pull/186) [`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add the Vercel AI Gateway as a built-in provider. `createAdapter({ provider: "vercel", model: "anthropic/claude-sonnet-4" })` and `createChatHandler({ provider: "vercel" })` route through `https://ai-gateway.vercel.sh/v1` using `AI_GATEWAY_API_KEY`. Inside a Vercel deployment they fall back to the `VERCEL_OIDC_TOKEN` that Vercel injects. With `cache` enabled, `cache_control` breakpoints are placed at the message level, the shape the gateway documents, so they reach Anthropic models upstream.

  `ProviderDef` gains an optional `fallbackEnvVars` list, and the new `resolveProviderApiKey(def)` helper reads `envVar` first, then each fallback in order.

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0

## 3.1.6

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0

## 3.1.5

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0

## 3.1.4

### Patch Changes

- Updated dependencies []:
  - glove-core@4.0.0

## 3.1.3

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1

## 3.1.2

### Patch Changes

- Updated dependencies [[`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-core@3.7.0

## 3.1.1

### Patch Changes

- Updated dependencies [[`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad)]:
  - glove-core@3.6.0
