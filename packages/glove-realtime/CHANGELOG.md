# glove-realtime

## 0.5.0

### Minor Changes

- [#269](https://github.com/porkytheblack/glove/pull/269) [`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The default models are the successors of ones that shut down in 2027:

  - `gpt-realtime` (20 January) → `gpt-realtime-2.1`
  - `gpt-4o-mini-transcribe` (26 February) → `gpt-transcribe` on WebSocket sessions. Browser tokens keep the old one: OpenAI documents no successor for WebRTC yet.
  - `gpt-live-1` (1 June) → `gpt-live-1.2`

  `gpt-5.6-luna` → `gpt-6-luna` and `models/gemini-3.1-flash-live-preview` → `models/gemini-live-1` move to the current model. To stay on an earlier one, pass `model`, `backendModel` or `transcriptionModel`.

  `glove-realtime` follows what `gemini-live-1` changed: ordinary tools are declared `BLOCKING`, and earlier assistant turns are seeded as context, since it refuses turns in the model's name.

## 0.4.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 0.4.0

### Minor Changes

- [#259](https://github.com/porkytheblack/glove/pull/259) [`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A tool can ask for permission on every call. So far a person's answer was kept for a tool and its input, and it also answered the same call when the agent made it again. With `rememberPermission: false` an answer counts for the one call it was given for: a payment that was allowed once is asked about the next time, and a no doesn't refuse it for good. It holds in the agent's loop and on a `RealtimeSession`, and for a decision that arrives late: the call that takes it uses it up. For runtimes that run an agent's tools themselves, `glove-core` exports `takePermission` and `keepPermission`.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`c1949b2`](https://github.com/porkytheblack/glove/commit/c1949b25695c1aa957feb94748e4f62ca6991937) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool call guards (`glove.addToolCallGuard`) hold on a live call as well. A `RealtimeSession` and a `RealtimeAgent` ask them about every call before it runs, and the model gets the message of the one that refuses. On a `RealtimeSession` it comes before anybody is asked for permission, and `tool_use_refused` reports it with reason `guard`.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 0.3.1

### Patch Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Everything Glove writes into a conversation itself is now in tags, so the model can tell it from what a person or a tool said:

  - A compaction summary is `<conversation-summary note="…">…</conversation-summary>`. The request being worked on, word for word, is `<request note="…">`, and a host's note is `<host-note note="…">`.
  - Resolved inbox items are `<inbox status="resolved" count="N">`, with one `<item tag="…" resolved_at="…">` each. Pending blocking items are `<inbox status="pending" blocking="N" note="…">`.
  - A skill's injection is `<skill name="…">…</skill>`, for text and for content parts.

  New exports, for hosts that write their own: `frameworkBlock(tag, body, attrs)` and `frameworkTag(tag, attrs)` (attribute values are escaped), `compactionSummaryText(summary)`, `resolvedInboxText(items)` and `pendingBlockingInboxText(items)`.

  A prompt or test that matched the old bracketed wording (`[Conversation summary from compaction]`, `[Inbox: 1 item(s) resolved]`, `[Skill: name]`) needs updating. glove-realtime's session summaries and inbox texts use the same builders.

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 0.3.0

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

## 0.2.0

### Minor Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`1f2dc14`](https://github.com/porkytheblack/glove/commit/1f2dc14da91d656c392f76e6529786d35fecab3a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `RealtimeSession` honours `deferred` tools. A call to one is checked and acknowledged when the model makes it, and runs once the model's reply to the acknowledgement is over: no response in flight or expected, nothing being spoken, no other tool running. If the person speaks over that reply, or the session is stopped first, the call is dropped. Either way the outcome is saved to the store as the same `deferred_tools` message a text turn writes, and given to the live model silently. `tool_finished` for a deferred call fires when it runs or is dropped, not when it is acknowledged. A deferred tool may call `session.stop()` itself.

- [#244](https://github.com/porkytheblack/glove/pull/244) [`abaea23`](https://github.com/porkytheblack/glove/commit/abaea23fd115d4089e84a28799fa1f86dc2ee2f1) Thanks [@porkytheblack](https://github.com/porkytheblack)! - ElevenLabs Realtime as a provider.

  - **`provider: "elevenlabs"`** in `realtimeModel` and `createRealtimeAdapter` runs an agent on ElevenLabs' Realtime API with `eleven_realtime_v1_mini` (the default) or `eleven_realtime_v1_max`. `REALTIME_PROVIDER=elevenlabs` selects it from the environment, and `ELEVENLABS_API_KEY` alone selects it when no OpenAI or Gemini key is set.
  - **`ElevenLabsRealtimeAdapter`** extends `OpenAIRealtimeAdapter`: ElevenLabs speaks OpenAI's Realtime protocol. The API key mints a client secret for each session and only the secret goes over the socket. In a browser, pass `getClientSecret(session)`.
  - **Options:** `model`, `voice`, `language`, `turnDetection`, `pacing`, `temperature`, `maxDurationSeconds`, `maxResponseOutputTokens`, `toolResponseTimeoutSecs`, `truncation`, `conversationEditing`, `clientSecretTtlSeconds`, `url`, `apiUrl`.
  - **Capabilities** cover what ElevenLabs documents: audio and text in, audio out at 24 kHz, live tool and instruction updates, turn transcripts. Keyed injections append, compaction is left to the provider and images are refused, unless `conversationEditing: true` turns OpenAI-style item editing on.
  - **`check:elevenlabs`** runs a short session against the real API and reports what it accepted. The adapter has not been run against the live API yet.
  - `OpenAIRealtimeAdapter` is unchanged in behaviour. Its connection, session payload and interruption steps are now overridable by a subclass.

### Patch Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Deferred tools: close the gaps a review found before the first release.

  - **glove-core**: a queue rebuilt from history after a restart leaves out calls that already have a recorded outcome, so one cannot run twice. A suspended turn that is abandoned after a restart still gets its "did not run" report. A queued call is refused if its tool was replaced (`replaceTools`) after it was acknowledged, since the check it passed was for the old tool.
  - **glove-voice**: if the reply's speech synthesis fails, the calls waiting on it are dropped instead of running after a goodbye nobody heard.
  - **glove-realtime**: queued calls wait for the response to end (not only its speech), are dropped when that response fails, are not queued until their acknowledgement is ready to send, keep the order the model made them in, and stop when a call ahead of them ends the session.
  - **glove-voice-s2s**: queued batches run one at a time, in order, and an interruption or `stop()` while one call runs drops the calls behind it.

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0

## 0.1.1

### Patch Changes

- [#218](https://github.com/porkytheblack/glove/pull/218) [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Normalize object-union tool schemas at OpenAI-compatible and OpenAI realtime provider boundaries. Preserve common root fields and constraints when merging branch properties into an object-shaped wire schema, including keys allowed by branch patternProperties, while retaining the original Zod discriminated-union validation in the executor. Custom realtime adapters keep the original schema; raw JSON Schema tools retain their existing pass-through validation behavior. This fixes OpenAI rejecting built-in Foundry tools such as schedule management.

- [#218](https://github.com/porkytheblack/glove/pull/218) [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Queue and coalesce OpenAI Realtime response requests from typed input, spontaneous events and tool results. Wait for the current response and outstanding tool batch to finish, recover from correlated request rejections, isolate late summary completions, and defer queued responses through user speech and the automatic VAD response. This prevents overlapping-response errors and dropped continuations during agent-to-agent exchanges.

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0

## 0.1.0

### Minor Changes

- [#210](https://github.com/porkytheblack/glove/pull/210) [`7cbbbfb`](https://github.com/porkytheblack/glove/commit/7cbbbfbdec186a185c30fa28de3365fd5e477ff6) Thanks [@porkytheblack](https://github.com/porkytheblack)! - New package: run a built Glove agent on realtime multimodal models (OpenAI Realtime, GPT-Live, Gemini Live).

  - `RealtimeAdapter` puts the boundary where the provider's side ends. The adapter owns tool registration (schema projection, live patch or reconnect), synthetic prompts (`inject` with keyed supersession), compaction (`compact` in place or by reconnect, `summarize` out of band) and modalities (audio, text, images, video frames in; audio or text out). It declares its `capabilities` and reports through one standardized `RealtimeEvent` stream.
  - `RealtimeSession` translates Glove primitives onto the live session. Tool calls run through glove-core's `Executor`. `requiresPermission` is enforced through a policy (`display`, `deny`, `allow`, or a function). Turns, tool call/result pairs and compaction summaries are written to the store, and fresh sessions are seeded from it. Runtime context follows each provider's `delivery`. `"iteration"` context is refreshed after every tool. `"request"` context is read when the session opens and at each user turn. `"history"` context is saved to the store when its value changes and told to the call once. The inbox is injected. The session holds the agent's turn queue (`holdTurns`), so events emitted on the agent (Foundry delegation updates, webhooks) join the call instead of waking the text model. They go in silently at the next user turn or tool result, or are spoken about at the next pause. `events: false` turns this off. Async `requiresPermission` predicates are awaited. Both session subscribers and the agent's own subscribers (via `notifySubscribers`) receive the usual `SubscriberEvent`s. Tools folded mid-call, and system-prompt changes a tool makes, are sent to the provider. The agent's turn preparers (`prepareTurn`, which glove-memory goals and forms register) run before the session opens and at each user turn. `beforeTurn` adds other per-turn work.
  - Session management: reconnect with backoff, resumption handles, a move to a resumed connection before Gemini's `goAway`, Glove-driven compaction on a context limit, and a maximum duration.
  - `createRealtimeAdapter` / `realtimeModel` follow the shape of `createAdapter`: explicit args, then `REALTIME_*` env.

  - GPT-Live host integration: `notifyUserSpeech` supplies input boundaries for turn preparation and request/history context, `transcript` preserves overlapping timestamped fragments, and `resumeOutput` resumes manually muted playback. Typed input prepares and refreshes context before being sent. Startup waits for Glove turn queue ownership, and all callers of `stop` await the same finalization; final usage failures reject after cleanup.
  - GPT-Live typed input is queued as Responses user messages and waits for outstanding function results before backend continuation. Includes a runnable sales discovery demo with real Glove goals, product tools, spontaneous offer updates and an opt-in live verification script.

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0
