# glove-realtime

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
