# glove-voice-s2s

## 0.9.0

### Minor Changes

- [#269](https://github.com/porkytheblack/glove/pull/269) [`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The default models are the successors of ones that shut down in 2027:

  - `gpt-realtime` (20 January) → `gpt-realtime-2.1`
  - `gpt-4o-mini-transcribe` (26 February) → `gpt-transcribe` on WebSocket sessions. Browser tokens keep the old one: OpenAI documents no successor for WebRTC yet.
  - `gpt-live-1` (1 June) → `gpt-live-1.2`

  `gpt-5.6-luna` → `gpt-6-luna` and `models/gemini-3.1-flash-live-preview` → `models/gemini-live-1` move to the current model. To stay on an earlier one, pass `model`, `backendModel` or `transcriptionModel`.

  `glove-realtime` follows what `gemini-live-1` changed: ordinary tools are declared `BLOCKING`, and earlier assistant turns are seeded as context, since it refuses turns in the model's name.

- [#269](https://github.com/porkytheblack/glove/pull/269) [`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The Gemini Live adapter connects and transcribes as the others do.

  - `connect()` resolves when Gemini has confirmed the setup, so what is sent at once arrives (`openDelayMs` is no longer needed for it). A refused key or setup rejects it with Gemini's reason; `connectTimeoutMs` (15 s) bounds the wait. A fake socket in your tests must now answer the setup with `{ setupComplete: {} }`.
  - `user_transcript` fragments are partial, with one final for the whole utterance. Each fragment was marked final before, so `user_said` came once per fragment.
  - An interruption now ends the agent's speech (`agent_speech_stopped`).
  - Tools are declared `BLOCKING` on models that would otherwise talk on while one runs.

- [#269](https://github.com/porkytheblack/glove/pull/269) [`edc7352`](https://github.com/porkytheblack/glove/commit/edc73521669a6cb87968553e21e78ccd2021284e) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `voiceCall` now works with GPT-Live. After the first barge-in the caller heard nothing more, news waited for a pause that was never reported, and the transcript had none of the person's words. `RealtimeAgent` has a new `host` option that does what a provider leaves to whoever hosts it, and nothing the provider does itself:

  - it says when the agent is heard, from a playback clock;
  - it lets the agent speak again after an interruption, once the reply that was cut off is over;
  - it makes whole utterances of a continuous transcript, so `user_said` and `agent_said` come;
  - it sends silence while no audio comes, so GPT-Live and Gemini Live don't take a muted caller for a dead line.

  It is on in `voiceCall` and off in `RealtimeAgent`. If you wrapped an adapter to do any of this, or your room calls `notifyPlaybackState()` and `resumeOutput()` itself, pass `realtime: { host: false }` to `voiceCall`: both at once tell everything twice.

  Sound that an interrupted adapter drops now arrives as `audio_muted`.

- [#269](https://github.com/porkytheblack/glove/pull/269) [`f968343`](https://github.com/porkytheblack/glove/commit/f968343064f708c94f73166e19adaff971800512) Thanks [@porkytheblack](https://github.com/porkytheblack)! - GPT-Live can leave the thinking to the agent's own model. It only talks, and until now a model at OpenAI thought for it. With `delegation: "client"` and a `textModel`, each request it hands over runs a turn of the agent's own loop, with its tools, guards, approvals, memory and store, and GPT-Live tells the caller the reply:

  ```ts
  s2sDrivenModel({
    provider: "openai-live",
    delegation: "client",
    textModel: createAdapter({ provider: "anthropic" }),
  });
  ```

  It works in `RealtimeAgent` and in `voiceCall`. What both sides say is saved to the agent's store, where its model reads the request; what is said while a turn runs is saved after it. Requests that come in meanwhile share the next turn. A turn that is running at hang-up is finished: `RealtimeAgent` has `settled()` to wait for it and `cancelDelegations()` to give up on it, and `voiceCall` does the first when a call ends and the second when the run is cancelled.

  GPT-Live is told what the agent can do: its tools by the first line of their descriptions, and its subagents, Foundry delegates and skills by name. With goals, forms, facts or memory mounted it is also told to hand over each answer, since they only learn what is handed over.

  `textModel` works with every provider, and also serves the agent's text turns. The default is unchanged: `delegation: "responses"`.

  Long updates to GPT-Live are now cut between words.

## 0.8.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 0.8.0

### Minor Changes

- [#256](https://github.com/porkytheblack/glove/pull/256) [`c1949b2`](https://github.com/porkytheblack/glove/commit/c1949b25695c1aa957feb94748e4f62ca6991937) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool call guards (`glove.addToolCallGuard`) hold on a live call as well. A `RealtimeSession` and a `RealtimeAgent` ask them about every call before it runs, and the model gets the message of the one that refuses. On a `RealtimeSession` it comes before anybody is asked for permission, and `tool_use_refused` reports it with reason `guard`.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 0.7.1

### Patch Changes

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 0.7.0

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

## 0.6.0

### Minor Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`1f2dc14`](https://github.com/porkytheblack/glove/commit/1f2dc14da91d656c392f76e6529786d35fecab3a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `RealtimeAgent` honours `deferred` tools, so a speech-to-speech agent can end its own call after saying goodbye. A call to a deferred tool is validated and answered at once with an acknowledgement; the tool runs when the speech that follows stops, or after `deferredToolReplyMs` (default 5000) if the model says nothing. A caller who interrupts keeps the call: the queued tool is dropped and the model is told, silently, that it did not run. `onToolCall` and `tool_started` / `tool_finished` fire when the tool runs. A deferred tool may call `rt.stop()` itself.

### Patch Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Deferred tools: close the gaps a review found before the first release.

  - **glove-core**: a queue rebuilt from history after a restart leaves out calls that already have a recorded outcome, so one cannot run twice. A suspended turn that is abandoned after a restart still gets its "did not run" report. A queued call is refused if its tool was replaced (`replaceTools`) after it was acknowledged, since the check it passed was for the old tool.
  - **glove-voice**: if the reply's speech synthesis fails, the calls waiting on it are dropped instead of running after a goodbye nobody heard.
  - **glove-realtime**: queued calls wait for the response to end (not only its speech), are dropped when that response fails, are not queued until their acknowledgement is ready to send, keep the order the model made them in, and stop when a call ahead of them ends the session.
  - **glove-voice-s2s**: queued batches run one at a time, in order, and an interruption or `stop()` while one call runs drops the calls behind it.

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 0.5.1

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0

## 0.5.0

### Minor Changes

- [#230](https://github.com/porkytheblack/glove/pull/230) [`2377ca4`](https://github.com/porkytheblack/glove/commit/2377ca467bf8d723c6bd27e4ffe7780ed6aa97c9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `RealtimeAgent.inject(text, { role: "system" })` passes the role through to the adapter, so product or framework context reaches the model as system text rather than as the caller. The OpenAI adapters already supported it. Gemini Live, which has no system role for mid-session text, now sends it as user text marked `[system]`.

## 0.4.7

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0

## 0.4.6

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0

## 0.4.5

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0

## 0.4.4

### Patch Changes

- [#210](https://github.com/porkytheblack/glove/pull/210) [`b9d4eda`](https://github.com/porkytheblack/glove/commit/b9d4eda4a932ed0b8502f0a1c3b41755990597db) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Gemini Live: nullable tool parameters no longer send a `null` type. `z.toJSONSchema()` writes `.nullable()` as `anyOf: [T, { type: "null" }]`, and `geminiSchema` passed the `{ type: "null" }` branch through to the setup frame. Gemini's Schema has no null type. The null branch now becomes `nullable: true`, folded into `T` when it is the only other branch.

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0

## 0.4.3

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0

## 0.4.2

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0

## 0.4.1

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0

## 0.4.0

### Minor Changes

- [#178](https://github.com/porkytheblack/glove/pull/178) [`d9c745a`](https://github.com/porkytheblack/glove/commit/d9c745afe08cbc01a9f136d26c6ca07a335d6fd6) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add an `openai-live` server WebSocket adapter for GPT-Live, selectable through
  `createS2SAdapter` and `s2sDrivenModel`. Responses delegation exposes existing
  Glove tools, with batched results and graceful session finalization. Add
  continuous transcript capabilities, timestamped fragments, duration usage,
  and host-controlled playback recovery without changing existing providers.

  Keep final usage events observable during `RealtimeAgent.stop()` and prevent
  tools from a stopped session from injecting results into a restarted session.
  Fix the published event emitter declarations for NodeNext TypeScript consumers.

## 0.3.1

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0

## 0.3.0

### Minor Changes

- **Breaking in this pre-1.0 release:** `refreshSession()` now returns `Promise<void>`. Await it and handle context-read errors. `refreshContext()` refreshes silent memory snapshots after external changes. Startup can reject on a context-read failure and cleans up its session.

- Keep changing memory state out of system prompts. Core now resolves live context providers at the model-input tail before each iteration and exposes their snapshots to tracing. Goals, forms, and pinned context use these transient snapshots without changing saved conversation history. Realtime voice injects changed snapshots silently at startup and after tools, with explicit refresh for external changes.

- Updated dependencies []:
  - glove-core@4.0.0

## 0.2.2

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1

## 0.2.1

### Patch Changes

- [#157](https://github.com/porkytheblack/glove/pull/157) [`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Introduce Glove Foundry, the Effect-native, file-routed framework for typed and observable agent applications.

  - Publish the first `glove-foundry` release with composable code definitions, persisted instances, context-aware lazy assembly, applications and transmissions, dynamic playbooks and schedules, conversations, agent working environments, multi-agent composition, and the Foundry inspection workbench.
  - Add Gemini native image generation and editing to `glove-image`.
  - Refresh the Gemini model catalogue in `glove-core`.
  - Move Gemini Live runtime text onto the realtime input protocol and update its default live model.
  - Deprecate the Glovebox package family in favor of Glove Foundry. Existing Glovebox deployments remain supported as a legacy compatibility surface, while new agent runtimes should use Foundry.

- Updated dependencies [[`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-core@3.7.0

## 0.2.0

### Minor Changes

- [#67](https://github.com/porkytheblack/glove/pull/67) [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Run a Glove agent on a realtime speech-to-speech model, with the tools you already wrote.

  **glove-core** exposes `IGloveRunnable.tools` — the registry, read-only, readable _without_ running the loop. That is the enabling change: some runtimes own the agent loop themselves and cannot hand it to Glove, so they need the schemas up front to configure a session and then execute each call back through the same `Tool.run`. Also serves anything else wanting the surface without the loop — exporting over MCP, generating docs, auditing permissions.

  **glove-voice-s2s** gains `RealtimeAgent`, which takes a built Glove and an `S2SAdapter` and wires them together: the agent's system prompt becomes the session instructions, its tools become the provider's function declarations (via the same `getToolJsonSchema` every model adapter uses), and each tool call is validated against the tool's own zod schema and executed through its real implementation. One definition, two runtimes.

  It is a wrapper rather than a `ModelAdapter`, deliberately. Every other model in glove-core is a function — messages in, messages out, Glove owns the loop. A realtime model owns that loop itself: it listens continuously, decides on its own when you stopped talking, emits tool calls mid-utterance, and keeps conversation state provider-side. Dressing that up as a `ModelAdapter` would be a lie about who is driving.

  The adapter contract is now transport-neutral. Adapters declare `mode`:

  - `device` — opens the microphone and plays the reply itself. Browser-only, least code at the call site. `OpenAIRealtimeAdapter` (WebRTC) is this, and now refuses `sendAudio` loudly rather than accepting PCM it would never transmit.
  - `transport` — moves PCM and nothing else. Runs in Node and the browser, and is the only mode a server-hosted room or phone bridge can use, because there is no microphone in the process.

  New `GeminiLiveAdapter` is transport-mode over a plain WebSocket. Note its asymmetric rates — 16 kHz in, 24 kHz out — both declared on the adapter so hosts resample instead of guessing; get it wrong and the agent sounds drunk in one direction and like a chipmunk in the other.

  Also a conformance suite (`runConformance`) every adapter must pass against a fake socket: event mapping, tool-call round trips, PCM handling, teardown. That is what makes "swap the provider" a claim rather than a hope, since the adapters share no code. It cannot verify that a provider _accepts_ the frames an adapter sends — only a live call proves that.

- [#45](https://github.com/porkytheblack/glove/pull/45) [`1809a99`](https://github.com/porkytheblack/glove/commit/1809a99d7c9d9fb5d966bcc138f66461e51abfc5) Thanks [@porkytheblack](https://github.com/porkytheblack)! - New package — speech-to-speech adapters, the architecture step past the cascaded pipeline.

  `glove-voice`'s cascade (VAD → STT → LLM → TTS) bottoms out around **1.3–1.6s** voice-to-voice: every stage adds serial latency, and end-of-turn has to be _reconstructed_ from transcripts with heuristics or an EOU model. A speech-to-speech model collapses the cascade — audio in, one model, audio out — with turn-taking decided by the model actually listening. Production S2S APIs run **500–800ms**.

  - **`S2SAdapter`** — a provider-agnostic contract, so Gemini Live and Amazon Nova Sonic implementations slot in beside the OpenAI one without touching call sites.
  - **`OpenAIRealtimeAdapter`** — the first implementation. Tool calls surface as a `tool_call` event and results go back with `sendToolResult`, which is what lets the layered-agents pattern survive intact: the realtime model takes over the thin front agent's job (persona, addressing, voice), while the heavy text worker runs unchanged behind a tool.
  - **`createOpenAIRealtimeToken`** (from `glove-voice-s2s/server`) — mints ephemeral tokens so API keys never reach the browser.

  What this deletes is as notable as what it adds: client endpointing — VAD, holds, EOU scoring — goes away entirely in favour of provider semantic VAD, as does the heard-prefix barge-in repair. Note the tradeoff that comes with it: turn-taking becomes a black box you cannot inspect or tune, which is the right trade for some products and the wrong one for others.

  See `examples/layered-voice` (`/s2s`) for a working integration with true voice-to-voice measurement.

### Patch Changes

- Updated dependencies [[`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad)]:
  - glove-core@3.6.0
