# glove-voice

## 3.8.0

### Minor Changes

- [#269](https://github.com/porkytheblack/glove/pull/269) [`0b6cb8f`](https://github.com/porkytheblack/glove/commit/0b6cb8fdf3693f758816da859b08aaa510468565) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The ElevenLabs adapters take a `baseUrl`, for a data-residency host or a proxy: on `createElevenLabsAdapters`, on each adapter, on `createElevenLabsSTTToken` / `createElevenLabsTTSToken`, and on `createVoiceTokenHandler` in `glove-next`.

  Transcripts and replies no longer go to the console, neither from these adapters nor from `GloveVoice`. A server's log had every one of them in it. Error messages are still logged as they come.

### Patch Changes

- [#269](https://github.com/porkytheblack/glove/pull/269) [`0b6cb8f`](https://github.com/porkytheblack/glove/commit/0b6cb8fdf3693f758816da859b08aaa510468565) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `SentenceBuffer` and `splitSentences` no longer break "3.50", "glove.dev", "e.g. this" or "Dr. Smith" in two. A sentence ends at a stop with a space after it; the last one still comes from `flush()`.

## 3.7.4

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 3.7.3

### Patch Changes

- [#256](https://github.com/porkytheblack/glove/pull/256) [`5c3755d`](https://github.com/porkytheblack/glove/commit/5c3755dd789228dfd6acffd5701a6d265483ba92) Thanks [@porkytheblack](https://github.com/porkytheblack)! - What a model thinks is kept apart from what it says. `createChatHandler` marks reasoning that it sends as text with `reasoning: true`, for `openai`-style providers and `mimo`. `GloveVoice` neither speaks such text nor puts it in the transcript. When a reply breaks off and comes again, the transcript goes back to where that reply began.

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 3.7.2

### Patch Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`3e53b73`](https://github.com/porkytheblack/glove/commit/3e53b73105411b5bb8a8721d87e4c57a27892128) Thanks [@porkytheblack](https://github.com/porkytheblack)! - When a model request fails halfway and Glove sends it again, the voice pipeline drops the unfinished sentence and starts it over. Before, the half sentence and the new one ran together, and the `response` event had both. A sentence that was already spoken can be heard twice.

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 3.7.1

### Patch Changes

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0

## 3.7.0

### Minor Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`1f2dc14`](https://github.com/porkytheblack/glove/commit/1f2dc14da91d656c392f76e6529786d35fecab3a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Deferred tools wait for the speech: `GloveVoice` registers a deferred tool gate with the agent, so a tool folded with `deferred: true` (ending the call, handing off) runs after the reply has finished playing, not when the model stops generating it. A barge-in during that reply drops the call, and the conversation records that it did not run. Needs a glove-core with `addDeferredToolGate`; with an older one deferred tools run as the loop ends, as before.

- [#239](https://github.com/porkytheblack/glove/pull/239) [`d373dc3`](https://github.com/porkytheblack/glove/commit/d373dc3319c3b22c3500860b86e71f9aafdcc4e2) Thanks [@porkytheblack](https://github.com/porkytheblack)! - ElevenLabs Scribe v3 Live and Scribe v3.

  - **`ElevenLabsSTTAdapter` defaults to `scribe_v3_live`.** Set `model: "scribe_v2_realtime"` to keep the previous model.
  - **New realtime options:** `commitStrategy` (`"manual"`, `"vad"` or `"turn_prediction"`), `diarize`, `multilangMode`, `secondaryLanguages`, `keyterms`, `includeTimestamps`, `includeLanguageDetection`, `noVerbatim`, `filterBackgroundAudio`, `previousText`, `keepaliveIntervalMs` and `extraParams`. `language: null` lets Scribe detect the language.
  - **Scribe events on `adapter.scribe`:** `diarized` (speaker turns for each committed segment, with merges applied), `speakers_merged`, `turn_probability`, `committed` (with word timings and language when requested), `session_started` and `warning`. The adapter keeps the plain `STTAdapter` events, so `GloveVoice` is unchanged. `resolveSpeaker(id)` follows merges.
  - **All Scribe error messages are reported.** `quota_exceeded`, `auth_error`, `rate_limited`, `session_time_limit_exceeded` and the other error types now emit `error`; previously only `error` and `invalid_request` did. `commit_throttled` and `insufficient_audio_activity` emit `warning`.
  - **No duplicate commits under server-side commit strategies.** With `vad` or `turn_prediction`, `flushUtterance()` sends nothing when Scribe has already committed the audio.
  - **`transcribeWithElevenLabs` in `glove-voice/server`.** Batch transcription with Scribe v3 (`scribe_v3`) from a file, a URL or cloud storage, returning the text, the words and speaker turns.
  - **`turnMode: "stt"` lets the STT provider end turns.** With `ElevenLabsSTTAdapter({ commitStrategy: "turn_prediction" })`, Scribe v3 Live decides when the speaker is done. The local VAD still gates audio and handles barge-in but never commits. Audio keeps flowing through the pause so Scribe can judge it, and if Scribe hasn't committed `sttTurnTimeoutMs` (default 2500) after the VAD heard speech end, GloveVoice commits. `STTAdapter` gains an optional `detectsTurns`; `start()` throws in `"stt"` mode without it.
  - **Push-to-talk warning.** `GloveVoice` warns at `start()` when `turnMode` is `"manual"` and the adapter ends turns on its own (`detectsTurns: true`), since the provider would split a push-to-talk hold into several turns.
  - **`ProviderTurnDetector` and `turnProbability`.** Scribe v3 Live sends an end-of-turn probability with every partial, under every commit strategy. `ElevenLabsSTTAdapter.turnProbability` holds the latest one (`STTAdapter` gains an optional `turnProbability`). `ProviderTurnDetector` wraps another `TurnDetectorAdapter` and uses it at each VAD boundary: P ≥ 0.9 caps the hold at 400ms (a dictation hold is kept), P < 0.2 raises it to at least 1500ms. Engines that commit themselves keep `commitStrategy: "manual"` and still get Scribe's turn prediction.
  - **Speaker awareness.** With `diarize: true`, `GloveVoice` tells the agent who said what. One speaker gets plain text; from the second speaker on, each line the agent reads starts with `[Speaker A]` (or a name), and a request-time context note says who is in the room, each speaker's share of the talking and any merged labels. It waits up to 350ms for Scribe's settled labels, then falls back to draft labels and plain text. New: `voice.speakers`, `voice.dominantSpeaker(windowMs?)`, `voice.nameSpeaker()`, the `speakers` and `speaker_turns` events, the `speakers` config option (`false`, or `{ label, waitMs, names, format }`), `SpeakerTracker`, `createNameSpeakerTool`, and an optional `speakers` source (`SpeakerSource`) on `STTAdapter`.
  - **Multichannel batch transcripts** are merged in the order things were said. `text`, `words` and `turns` follow word timings across channels, speakers are named by channel when the channels reuse speaker ids, and `channels` holds each channel's own transcript.
  - **`RemoteTurnDetector`** keeps its timeout armed while the response body is read, so a stalled body falls back as documented. `looksLikeDictation(transcript)` is exported; `ProviderTurnDetector` uses it so a spelled-out code keeps its long hold whatever reason the inner detector reports.
  - **Reconnects.** When the STT session reconnects, speaker ids start over: the adapter drops earlier merges and `SpeakerSource` listeners get `reset()`. `GloveVoice` clears its speaker list and tells the agent that labels start over.
  - **`sttKeepAliveMs`.** While the speech gate is closed, `GloveVoice` can send one captured mic frame to STT at an interval so the provider's idle timeout (Scribe: 15s without audio) does not close the session. Default 8000 when the adapter labels speakers, otherwise off.
  - **`transcribeWithElevenLabs` refuses `extra: { webhook: true }`**, which would return before the transcript exists.
  - **Words left over after a provider commit.** When Scribe ends a turn itself and commits only the first part of what its last partial showed, the adapter keeps the rest as the current partial and emits it, so `turnMode: "stt"` still commits those words if Scribe sends nothing more.
  - **A failed `start()` leaves nothing behind.** `GloveVoice.start()` now runs the full teardown when STT or the microphone cannot be opened. Before, its listeners stayed on the STT adapter, so a retry with the same adapter sent every utterance to the agent twice.
  - **`ElevenLabsSTTAdapter` can be started again after `disconnect()`.** `connect()` begins a fresh session: it reconnects on a drop and reports a close as on first use, and words from the earlier session are gone. A socket closed by `disconnect()` no longer affects the next session. A `disconnect()` while `connect()` is still fetching its token stops that attempt: no socket is opened afterwards.
  - **`ProviderTurnDetector` cuts short replies short.** At a confident end of turn it keeps the inner hold only when the transcript ends on something spelled out (a letter, a digit, "0-0-7"). A short last word ("No.", "OK.") no longer counts as dictation there.
  - **Speaker labels that arrive after an STT reconnect are dropped**, so ids from the old session never label people in the new one.

### Patch Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Deferred tools: close the gaps a review found before the first release.

  - **glove-core**: a queue rebuilt from history after a restart leaves out calls that already have a recorded outcome, so one cannot run twice. A suspended turn that is abandoned after a restart still gets its "did not run" report. A queued call is refused if its tool was replaced (`replaceTools`) after it was acknowledged, since the check it passed was for the old tool.
  - **glove-voice**: if the reply's speech synthesis fails, the calls waiting on it are dropped instead of running after a goodbye nobody heard.
  - **glove-realtime**: queued calls wait for the response to end (not only its speech), are dropped when that response fails, are not queued until their acknowledgement is ready to send, keep the order the model made them in, and stop when a call ahead of them ends the session.
  - **glove-voice-s2s**: queued batches run one at a time, in order, and an interruption or `stop()` while one call runs drops the calls behind it.

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 3.6.12

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0

## 3.6.11

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0

## 3.6.10

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0

## 3.6.9

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0

## 3.6.8

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0

## 3.6.7

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0

## 3.6.6

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0

## 3.6.5

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0

## 3.6.4

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0

## 3.6.3

### Patch Changes

- Updated dependencies []:
  - glove-core@4.0.0

## 3.6.2

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1

## 3.6.1

### Patch Changes

- Updated dependencies [[`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-core@3.7.0

## 3.6.0

### Minor Changes

- [#42](https://github.com/porkytheblack/glove/pull/42) [`857fc41`](https://github.com/porkytheblack/glove/commit/857fc41b4139b569e6eebd794dc3ee38a5326360) Thanks [@porkytheblack](https://github.com/porkytheblack)! - React Native / Expo support for the Glove voice pipeline.

  **glove-voice** — platform seam + portability:

  - New `AudioIO` contract (`AudioCaptureAdapter` / `AudioPlayerAdapter`): `GloveVoiceConfig.audio` lets any platform supply mic capture and PCM playback while the rest of the pipeline (VAD, speech gating, STT/TTS adapters, barge-in, narrate) runs unchanged. Browser implementations remain the default — no consumer changes.
  - ElevenLabs STT/TTS adapters no longer use `btoa`/`atob` (absent in Hermes) — portable pure-JS base64 (`bytesToBase64` / `base64ToBytes`, exported) makes them work in React Native as-is.
  - `useGlovePTT`'s hotkey binding is now guarded for environments without `window`.

  **glove-voice-native** — new package (first release):

  - `NativeAudioCapture`: on-device mic capture via `react-native-audio-api`'s `AudioRecorder` — requests permissions, configures the iOS audio session for full-duplex voice chat (`playAndRecord` + `voiceChat` mode → OS echo cancellation), emits pipeline-format Int16 PCM chunks.
  - `NativeAudioPlayer`: gapless streaming PCM playback on `react-native-audio-api`'s Web Audio implementation.
  - `createNativeAudioIO()` / `withNativeAudio()`: one-liner to run `GloveVoice` / `useGloveVoice` in an Expo app.
  - `glove-voice-native/silero-vad`: `SileroVADNativeAdapter` — Silero VAD v5 on `onnxruntime-react-native` with the same confirmed-speech lifecycle as the browser adapter (`speech_real_start` / `vad_misfire` / `speech_prob`), so speech gating and noise-robust barge-in work identically on-device. Downloads + caches the model via `expo-file-system`, or accepts a bundled local path.
  - Works with Expo dev clients / prebuild (native modules — not Expo Go); mic permissions via `react-native-audio-api`'s config plugin.

- [#42](https://github.com/porkytheblack/glove/pull/42) [`ca951e2`](https://github.com/porkytheblack/glove/commit/ca951e265e7c1a8677e07e06d61f97702cf28e06) Thanks [@porkytheblack](https://github.com/porkytheblack)! - State-of-the-art noise handling: STT now only transcribes actual speech, not background noise.

  - **Speech-gated STT streaming (`SpeechGate`)**: in `"vad"` turn mode, mic audio is no longer streamed to the STT provider continuously. Audio is held in a rolling pre-roll buffer and only released to STT when the VAD confirms a speech segment — background noise (keyboards, traffic, music) never reaches the provider, eliminating hallucinated transcripts and cutting STT cost. On by default; opt out with `speechGating: false`.
  - **Confirmed-speech lifecycle**: `VADAdapterEvents` gains `speech_real_start` (speech survived the minimum-duration filter), `vad_misfire` (tentative speech retracted — treated as noise), and `speech_prob` (per-frame probability for meters/tuning). Adapters advertise the tentative→confirmed lifecycle via `supportsRealStart`.
  - **Silero VAD**: defaults moved to the model's recommended operating point (`positiveSpeechThreshold: 0.5`, `negativeSpeechThreshold: 0.35`, `minSpeechMs: 250`); emits the new events. **Behavior change**: misfires now emit `vad_misfire` instead of a synthetic `speech_end` — with gating on, the audio is discarded entirely; ungated pipelines still get an STT flush via GloveVoice's misfire handler.
  - **Noise-robust barge-in**: with a confirming VAD (Silero), barge-in triggers on `speech_real_start` instead of first-frame `speech_start` — a door slam no longer cuts the agent off mid-sentence.
  - **Adaptive energy VAD**: the built-in `VAD` is now time-based (`silenceMs` / `minSpeechMs` — the old chunk-count options were miscalibrated for AudioWorklet's 128-sample chunks) and tracks the ambient noise floor, raising its effective threshold above steady background noise. Legacy `silentFrames` / `speechFrames` still honored.
  - **Mic capture**: `getUserMedia` now also requests `voiceIsolation` (platform voice isolation where supported, ignored elsewhere), and `GloveVoiceConfig.micConstraints` / `AudioCapture`'s second constructor arg let you override any audio constraint (device pick, disable noiseSuppression, etc.).

- [#45](https://github.com/porkytheblack/glove/pull/45) [`1809a99`](https://github.com/porkytheblack/glove/commit/1809a99d7c9d9fb5d966bcc138f66461e51abfc5) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Turn detection: deciding when a speaker has actually finished, not just when they paused.

  A VAD boundary answers "did the audio stop", which is not the same question as "was that the end of the turn" — a speaker thinking mid-sentence produces the same silence as a speaker who is done. Fixed silence thresholds have to choose between cutting people off and feeling sluggish, and get it wrong in both directions.

  - **`TurnDetectorAdapter`** — a small contract taking the transcript so far (plus optional conversation context) and returning `{ holdMs, reason }`: how much _longer_ to wait past the VAD boundary before committing, and a short machine-readable label for metrics. `holdMs: 0` means commit now. A hold is cancelled if the speaker resumes.
  - **`HeuristicTurnDetector`** — zero-dependency default. Holds are keyed on how the transcript ends, because streaming providers auto-punctuate their partials: a `?` is a finished question, a trailing `.` is only weak evidence (lazy-paced fragments arrive period-terminated), and a conjunction or filler is strong evidence more is coming.
  - **`RemoteTurnDetector`** — defers to an HTTP endpoint you host, with a timeout and a fallback to the heuristic, so a slow or failed scorer degrades rather than stalling the turn.
  - **`LiveKitEouScorer`** (from `glove-voice/server`) — runs LiveKit's end-of-utterance model in-process via `@huggingface/transformers`, turning its probability into a hold with a shaping curve. Exported alongside `normalizeForEou` for the text preparation the model expects.

  Running the scorer in-process rather than behind HTTP is the point: endpointing sits directly in the path between someone finishing a sentence and hearing a reply, so a round trip per VAD boundary is paid on every single turn.

  Also on the ElevenLabs TTS adapter, for short replies that previously only synthesized at flush:

  - **`autoMode`** — generate as soon as a sentence completes rather than waiting for the default character schedule. Send whole sentences under this, not raw token fragments.
  - **`generationConfig.chunkLengthSchedule`** — override the buffering schedule instead (50–500 per value), which beats sentence-boundary triggering for short single-sentence replies.

  Both default off; existing behaviour is unchanged.

### Patch Changes

- [#45](https://github.com/porkytheblack/glove/pull/45) [`1809a99`](https://github.com/porkytheblack/glove/commit/1809a99d7c9d9fb5d966bcc138f66461e51abfc5) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Two ElevenLabs adapter fixes, both found on live calls and both silent until they weren't.

  - **A failed STT reconnect could take down the host process.** The auto-reconnect path called `connect()` without handling rejection, and `connect()` both rejects on a socket error and throws when the token mint fails. A transient 5xx from the token endpoint therefore surfaced as an unhandled rejection — which for a voice gateway means the room dies mid-call and the caller's microphone goes permanently dead. Failures now emit `error`, and `close` once the retry budget is spent, so a supervisor can act on them.

  - **`flushUtterance()` could be silently ignored, gluing two utterances together.** Scribe throttles any commit carrying less than 0.3s of uncommitted audio, and the rejection is invisible: the caller believes the buffer was cleared while the provider keeps accumulating, so the next utterance arrives with the previous one still attached. The flush now sends enough silence to clear that floor. It costs ~320ms of padding at an utterance boundary, where the speaker has already stopped talking.

- Updated dependencies [[`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad)]:
  - glove-core@3.6.0
