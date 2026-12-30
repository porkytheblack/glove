# glove-react

## 4.5.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 4.5.0

### Minor Changes

- [#259](https://github.com/porkytheblack/glove/pull/259) [`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A tool can ask for permission on every call. So far a person's answer was kept for a tool and its input, and it also answered the same call when the agent made it again. With `rememberPermission: false` an answer counts for the one call it was given for: a payment that was allowed once is asked about the next time, and a no doesn't refuse it for good. It holds in the agent's loop and on a `RealtimeSession`, and for a decision that arrives late: the call that takes it uses it up. For runtimes that run an agent's tools themselves, `glove-core` exports `takePermission` and `keepPermission`.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`5c3755d`](https://github.com/porkytheblack/glove/commit/5c3755dd789228dfd6acffd5701a6d265483ba92) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A chat shows the terminals of `glove-terminals` where the agent wrote them. The timeline has a new kind of entry, `terminal`, with a `draft` while the agent still writes it, and its `id` and `url` once it is open. It is there again after a reload, and what the agent wrote to describe it is never shown. `<Render>` shows its link, or whatever `renderTerminal` gives.

  `glove-react/terminals` draws terminals with your own components. Say once what each part looks like, and plain elements stand in for the parts you leave out:

  ```tsx
  import { createTerminalView } from "glove-react/terminals";

  const Terminal = createTerminalView({
    Card: ({ terminal, children }) => (
      <section className="card">
        <h3>{terminal.title}</h3>
        {children}
      </section>
    ),
    Button: ({ button }) => (
      <button className="btn" onClick={button.press} disabled={button.disabled}>
        {button.label}
      </button>
    ),
  });

  <Render
    glove={glove}
    renderTerminal={({ entry }) => (
      <Terminal url={entry.url} draft={entry.draft} />
    )}
  />;
  ```

  It reads the terminal's data from its link, keeps it up to date, holds what people put in and sends their answer. `useTerminal({ url, draft })` gives all of that without the parts. It needs `glove-terminals`, an optional peer dependency.

  `TimelineEntry` has one member more, so code that takes every entry but `tool` for text no longer compiles. Ask for the `kind` you mean, or leave out `terminal`.

  `createEndpointModel` and `createRemoteModel` pass on that a `text_delta` holds reasoning (`reasoning: true`), so a reply reader in the browser doesn't take it for something the agent said.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 4.4.0

### Minor Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`375a0a9`](https://github.com/porkytheblack/glove/commit/375a0a9679282f11675815714a8b30e7d3cc0d1a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - An agent in the browser learns why a reply ended. `createChatHandler` adds the provider's `stop_reason` to its `done` event, and `createEndpointModel` and `createRemoteModel` pass it on (`RemoteStreamEvent` and `RemotePromptResponse` gain an optional `stop_reason`). With it, glove-core continues a reply that was cut off at `maxTokens`, does not run a tool call that was cut off, and ends the turn when the model declined. If you wrote your own backend, send `stop_reason` too.

### Patch Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`4c48dd6`](https://github.com/porkytheblack/glove/commit/4c48dd6174fa31d3c0eee452ae00c418ca55d777) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `useGlove` shows each reply once. When a model request fails halfway and Glove sends it again, the timeline drops what the failed attempt wrote and the tool calls it announced; before, the reply appeared twice. The text of a reply that the model declined is removed too, as nothing of it is kept in the conversation. To tell the person, add a subscriber for `model_response_incomplete` with `reason: "declined"`.

  `stats` now counts the prompt cache tokens that a glove-next endpoint reports.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`6841121`](https://github.com/porkytheblack/glove/commit/68411219b58f9e62dfce8893f6fe02506e9fb056) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `useGlove` shows the replies of a model that answers whole. With `createRemoteModel(name, { prompt })` and no `promptStream`, the timeline had neither the reply's text nor its tool calls until the page was loaded again.

  The timeline no longer shows what Glove writes for the model: a compaction summary appeared as a reply while it was written, and after a reload it and the text of a skill appeared as messages from the person. `isCompacting` also goes back to `false` when a compaction fails.

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 4.3.0

### Minor Changes

- [#249](https://github.com/porkytheblack/glove/pull/249) [`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool calls have a uid that Glove works with, issued by an id source you choose, and a tool is told which call it is running for.

  Until now the only id on a tool call was the provider's. Some providers repeat theirs from turn to turn, some calls have none, and a tool was never given either. Anything stored outside the turn, such as an approval or a confirmation, could only be tied to its call by guessing, for example by comparing timestamps.

  - **glove-core**: every call gets `ToolCall.uid` when the model makes it. It is never sent to a provider and is saved with the call, so it is the same after a restart. The result carries it as `ToolResult.call_uid`, and the `tool_use`, `tool_use_start`, `tool_use_deferred`, `tool_use_result` and subagent events carry it too. A tool receives a `ToolCallContext` (`{ uid, id?, name }`) as the last argument of `do` / `Tool.run`, and so does a `requiresPermission` function. A permission request's input has `toolCallUid`. The uid is the same across retries of a `do` that throws, across a deferred permission's suspend and resume, and for a deferred tool run at the end of the turn. Calls and results are paired by uid, so a provider that reuses its ids no longer confuses a queued or waiting call with a later one. History saved by older versions has no uids and is still matched by provider id.
  - **glove-core, where the uid comes from**: Glove asks a `ToolCallIdAdapter` (`{ newToolCallUid(call) }`, sync or async) once per call and manages the rest. The source is `toolCallIds` on the Glove config when given; else the store, when it implements the new optional `StoreAdapter.newToolCallUid`; else `defaultToolCallIds`, a random `tc_…` value that needs no storage and works in a browser and in Node. The built agent exposes the resolved source as `agent.toolCallIds`. A slow source does not reorder streamed events, and a source that fails fails the request before any tool runs. New exports: `ToolCallIdAdapter`, `ToolCallSeed`, `ToolCallContext`, `defaultToolCallIds`, `resolveToolCallIds`, `issueToolCallUid`, `identifyToolCalls`, `toolCallContext`, `toolResultAnswers`.
  - **glove-react**: `toolCallIds` on `useGlove` and `GloveClient`, and a `newToolCallUid` action on `createRemoteStore` so a backend can issue the ids. `ToolConfig.do` and `defineTool`'s `do` are typed with the arguments after `display` that a core tool gets (`glove`, `signal`, `selection`, `call`), and tools with a `render` now receive them as well. A timeline tool entry has `uid`, and results are matched to entries by it.
  - **glove-foundry**: `toolCallIds` on `defineAgent` and `defineApplication`, a factory given the definition, agent, conversation and workspace ids; without either, a conversation store that implements `newToolCallUid` issues the ids. An approval carries `toolCallUid`, the same value the tool gets as `call.uid` when it runs, in the same process or after a restart. Subagents use their parent's source unless their own store issues ids. Workbench and REPL tool runs get a `call` from the same source, and request traces carry the uid.
  - **glove-realtime**: tools are told their call, the stored call, its result and the events share its uid, and a permission policy function receives it as `request.call`. Uids come from the agent's id source; if it fails the provider is still answered and the tool does not run.
  - **glove-voice-s2s**: `RealtimeAgent` passes each tool its call from the agent's id source, and a deferred call keeps it until it runs.
  - **glove-mcp**: the discovery subagent uses its parent's tool call id source unless its own store issues ids.

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0

## 4.2.0

### Minor Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `deferred` on `defineTool` and `ToolConfig`: the tool runs when the turn ends instead of when the model calls it. A timeline hydrated from history shows what a deferred call did rather than its acknowledgement, and the message that reports it is not shown as something the user typed.

- [#239](https://github.com/porkytheblack/glove/pull/239) [`cce629d`](https://github.com/porkytheblack/glove/commit/cce629d592ebacad0505fdc7ab2f038f07fcb301) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The optional `glove-voice` peer dependency is published as a caret range (`^x.y.z`) instead of an exact version, so a new minor release of `glove-voice` satisfies it.

  `useGloveVoice` returns `speakers`, `dominantSpeaker()` and `nameSpeaker()` for pipelines whose STT adapter labels speakers (`ElevenLabsSTTAdapter({ diarize: true })`).

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 4.1.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

  Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

  REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0
  - glove-voice@3.6.12

## 4.0.11

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0
  - glove-voice@3.6.11

## 4.0.10

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0
  - glove-voice@3.6.10

## 4.0.9

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0
  - glove-voice@3.6.9

## 4.0.8

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0
  - glove-voice@3.6.8

## 4.0.7

### Patch Changes

- [#211](https://github.com/porkytheblack/glove/pull/211) [`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1) Thanks [@porkytheblack](https://github.com/porkytheblack)! - History hydration skips saved runtime context and delivered events, so they do not show as user messages: `framework_context` `"runtime"` or `"event"`, or, for stores that drop that field, text matching Glove's complete `<context key>` or `<events>` wrapper (a user message that merely starts with the same tag stays visible). A final model answer is flushed into the timeline when it completes, so a turn an event started shows its reply. `requiresPermission` on `defineTool` and tool types accepts async predicates.

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0
  - glove-voice@3.6.7

## 4.0.6

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0
  - glove-voice@3.6.6

## 4.0.5

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0
  - glove-voice@3.6.5

## 4.0.4

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0
  - glove-voice@3.6.4

## 4.0.3

### Patch Changes

- Updated dependencies []:
  - glove-core@4.0.0
  - glove-voice@3.6.3

## 4.0.2

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1
  - glove-voice@3.6.2

## 4.0.1

### Patch Changes

- Updated dependencies [[`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-core@3.7.0
  - glove-voice@3.6.1

## 4.0.0

### Minor Changes

- [#42](https://github.com/porkytheblack/glove/pull/42) [`866e30b`](https://github.com/porkytheblack/glove/commit/866e30bb791a0d8459f31e6ecff8cb95b025316d) Thanks [@porkytheblack](https://github.com/porkytheblack)! - First-class conversation/session management in `useGlove` — no more sessionId plumbing:

  - **Zero-config sessions**: `useGlove()` no longer throws when no `sessionId` / `getSessionId` / `store` is configured — a fresh `glove_<uuid>` is generated automatically.
  - **`newConversation(id?)`**: start a fresh conversation in place. Mints an id (explicit arg → `GloveClient.createSessionId` → generated uuid), aborts in-flight requests, resets the timeline, and rebuilds the store/agent. Returns the new session id.
  - **`switchConversation(id)`**: switch to an existing conversation in place — store swap + timeline rehydration, no `key=` remount tricks.
  - **Reactive `sessionId` prop**: passing a different `sessionId` to `useGlove` now switches the conversation (previously the initial value was frozen and consumers had to remount).
  - **`onSessionChange(sessionId)`** config callback: fires whenever the active session resolves or changes (initial async resolution included) — replaces hand-rolled "session resolved" notification effects.
  - **`persistSession`** (client or hook config): opt-in localStorage persistence of the active session id so reloads resume the same conversation (pair with a persistent store). `true` or `{ storageKey }`.
  - **`GloveClient.createSessionId`**: factory for minting new-conversation ids (e.g. create the session row on your backend first).
  - **`generateSessionId()`** exported for apps that want to mint ids with the same shape.
  - UI state (timeline, stats, tasks, inbox, slots) now resets correctly when the session changes in place.

### Patch Changes

- Updated dependencies [[`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad), [`1809a99`](https://github.com/porkytheblack/glove/commit/1809a99d7c9d9fb5d966bcc138f66461e51abfc5), [`857fc41`](https://github.com/porkytheblack/glove/commit/857fc41b4139b569e6eebd794dc3ee38a5326360), [`ca951e2`](https://github.com/porkytheblack/glove/commit/ca951e265e7c1a8677e07e06d61f97702cf28e06), [`1809a99`](https://github.com/porkytheblack/glove/commit/1809a99d7c9d9fb5d966bcc138f66461e51abfc5)]:
  - glove-core@3.6.0
  - glove-voice@3.6.0
