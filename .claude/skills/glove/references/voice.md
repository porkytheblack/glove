# Voice: pipelines, realtime speech, avatars and LiveKit

> Read when an agent talks: glove-voice (VAD → STT → agent → TTS), push-to-talk, React Native, glove-voice-s2s realtime models, GPT-Live, avatars and LiveKit rooms.
>
> Part of the `glove` skill. Start from [SKILL.md](../SKILL.md) for the mental model and the primitives map.

## Voice Integration (`glove-voice`)

### Package Overview

| Package | Purpose | Install |
|---------|---------|---------|
| `glove-voice` | Voice pipeline: `GloveVoice`, adapters (STT/TTS/VAD), `AudioCapture`, `AudioPlayer`, `SpeechGate`, `AudioIO` platform seam | `pnpm add glove-voice` |
| `glove-voice-native` | React Native / Expo audio backends: `NativeAudioCapture`, `NativeAudioPlayer`, `createNativeAudioIO`, `SileroVADNativeAdapter` (subpath `/silero-vad`). Native modules: `react-native-audio-api` (required peer), `onnxruntime-react-native` + `expo-file-system` (optional, for neural VAD). Dev client / prebuild only — not Expo Go. | `pnpm add glove-voice-native` |
| `glove-react/voice` | React hooks: `useGloveVoice`, `useGlovePTT`, `VoicePTTButton` (DOM-free — usable in React Native too) | Included in `glove-react` |
| `glove-next` | Token handlers: `createVoiceTokenHandler` (already in `glove-next`, no separate import) | Included in `glove-next` |
| `glove-voice-s2s` | Speech-to-speech: `RealtimeAgent`, `s2sDrivenModel`, `createS2SAdapter`, typed turn-taking knobs (see "Speech-to-Speech, Avatars & LiveKit" below) | workspace |
| `glove-voice-avatar` | Live avatars over the S2S stack: `AvatarAdapter`, `TavusEchoAdapter`, `AnamPassthroughAdapter`, `attachAvatar` | workspace |
| `glove-voice-livekit` | LiveKit transport + LiveKit avatars: `LiveKitTransport`, `attachRealtime`, `TavusLiveKitAvatar`, `AnamLiveKitAvatar`, token minting | workspace |

### Architecture

```
Mic → VAD → STTAdapter → glove.processRequest() → TTSAdapter → Speaker
```

`GloveVoice` wraps a Glove instance with a full-duplex voice pipeline. Glove remains the intelligence layer — all tools, display stack, and context management work normally. STT and TTS are swappable adapters. Text tokens stream through a `SentenceBuffer` into TTS in real-time.

### Choosing a voice architecture

Guide: https://glove.dterminal.net/docs/voice-architectures. Four shapes:

- **Single-agent pipeline** (`GloveVoice` / `useGloveVoice`): one agent behind STT → model → TTS. Least code; every `text_delta` is spoken; a slow tool is dead air.
- **Single-agent realtime** (`RealtimeAgent` + `s2sDrivenModel`): a speech-to-speech model hears, speaks and calls tools. Lowest latency; tools run without an Executor (`requiresPermission` is not enforced, `pushAndWait` throws).
- **Layered, realtime front**: an S2S front agent keeps talking and delegates work to a text worker over `glove-mesh` (`blocking: true` send), and the worker's reply is spoken with `rt.inject("<worker-result>…</worker-result>", { respond: true })`.
- **Layered, pipeline front**: STT → a fast text front model → TTS, delegating to a heavy worker. The front speaks an acknowledgement in the same turn as the delegation; a later relay turn speaks the result.

For a pipeline front, the recommended pattern is `<speech>` tags: prompt the front agent that only text inside `<speech>…</speech>` is heard, parse its stream yourself, and send only in-tag text to TTS, so audio starts on the first spoken token and notes stay silent. This is an application pattern, not a `glove-voice` option (it depends on prompting the agent): `GloveVoice` has no pre-TTS filter, so feed TTS from a subscriber. Reference parser: `examples/layered-voice/app/lib/server/speech-parser.ts`. Choose a front model for time to first spoken token and instruction following, not capability; routing alone moved one model from 979 ms to 160 ms TTFT.

**Endpointing (who ends the user's turn)** for pipeline fronts:

| Approach | Who ends the turn | Use with |
|---|---|---|
| `turnMode: "vad"` (default) | local VAD after a fixed silence window | `GloveVoice`; simplest |
| `turnMode: "stt"` + `commitStrategy: "turn_prediction"` | Scribe v3 Live (audio + text), commits at P ≥ 0.9; fallback commit after `sttTurnTimeoutMs` | `GloveVoice` |
| Turn detector at each VAD boundary (heuristic, LiveKit EOU text model, or provider probability) | your own commit engine | layered-voice, server-voice (see "Turn detectors" below) |
| Provider semantic / server VAD | the realtime model | `glove-voice-s2s`, `glove-realtime` |

**Speaker identity**: with one mixed microphone, Scribe v3 Live `diarize: true` labels speakers, and `GloveVoice` tells the agent who said what. One speaker → plain text. From the second speaker on, each line the agent reads starts with `[Speaker A]` (or a name set with `voice.nameSpeaker`), plus a per-turn context note with who is here and their share of the talking. `voice.speakers`, `voice.dominantSpeaker(windowMs?)`, the `speakers` / `speaker_turns` events and `useGloveVoice().speakers` expose it; the `transcript` event stays plain. It waits up to 350ms for settled labels (`speakers: { waitMs }`), then falls back to draft labels and plain text. `speakers: false` turns it off; `{ label: "always" | "never" }` changes when lines are labelled. `createNameSpeakerTool` lets the agent record names. Custom engines that dispatch from the partial (layered-voice, server-voice) keep a UI speaker chip instead. In rooms, use per-participant identity (LiveKit tracks) instead of diarization.

### Quick Start (Next.js + ElevenLabs)

**Step 1: Token routes** — server-side handlers that exchange your API key for short-lived tokens

```typescript
// app/api/voice/stt-token/route.ts
import { createVoiceTokenHandler } from "glove-next";
export const GET = createVoiceTokenHandler({ provider: "elevenlabs", type: "stt" });
```

```typescript
// app/api/voice/tts-token/route.ts
import { createVoiceTokenHandler } from "glove-next";
export const GET = createVoiceTokenHandler({ provider: "elevenlabs", type: "tts" });
```

Set `ELEVENLABS_API_KEY` in `.env.local`.

**Step 2: Client voice config**

```typescript
// app/lib/voice.ts
import { createElevenLabsAdapters } from "glove-voice";

async function fetchToken(path: string): Promise<string> {
  const res = await fetch(path);
  const data = await res.json();
  return data.token;
}

export const { stt, createTTS } = createElevenLabsAdapters({
  getSTTToken: () => fetchToken("/api/voice/stt-token"),
  getTTSToken: () => fetchToken("/api/voice/tts-token"),
  voiceId: "JBFqnCBsd6RMkjVDRZzb",
});
```

**Step 3: SileroVAD** — dynamic import for SSR safety

```typescript
export async function createSileroVAD() {
  const { SileroVADAdapter } = await import("glove-voice/silero-vad");
  const vad = new SileroVADAdapter({
    positiveSpeechThreshold: 0.5,
    negativeSpeechThreshold: 0.35,
    wasm: { type: "cdn" },
  });
  await vad.init();
  return vad;
}
```

**Step 4: React hook**

```tsx
const { runnable } = useGlove({ tools, sessionId });
const voice = useGloveVoice({ runnable, voice: { stt, createTTS, vad } });
// voice.mode, voice.isActive, voice.isMuted, voice.error, voice.transcript
// voice.start(), voice.stop(), voice.interrupt(), voice.commitTurn()
// voice.mute(), voice.unmute()              — gate mic audio to STT/VAD
// voice.narrate("text")                     — speak text via TTS without model (returns Promise)
```

### `startMuted` Config Option

In manual (push-to-talk) mode, the pipeline now starts muted by default — no need to call `mute()` immediately after `start()`. This eliminates the race condition where audio leaks in the gap.

```typescript
// Manual mode auto-mutes — just works
await voice.start(); // already muted in manual mode

// Explicit override
const voice = useGloveVoice({
  runnable,
  voice: { stt, createTTS, turnMode: "manual", startMuted: false }, // opt out
});
```

### `enabled` State on `useGloveVoice`

The hook now exposes `voice.enabled` — tracks user intent (true after `start()`, false after `stop()` or pipeline death). Replaces the manual `useState` + sync `useEffect` pattern:

```tsx
// Before — consumer tracks + syncs
const [voiceEnabled, setVoiceEnabled] = useState(false);
useEffect(() => {
  if (voiceEnabled && !voice.isActive) setVoiceEnabled(false);
}, [voiceEnabled, voice.isActive]);

// After — hook tracks it
voice.enabled  // auto-resets on pipeline death
```

### `useGlovePTT` Hook (Push-to-Talk)

High-level hook that encapsulates the entire PTT lifecycle. Reduces ~80 lines of boilerplate to ~5 lines:

```tsx
import { useGlovePTT } from "glove-react/voice";

const glove = useGlove({ endpoint: "/api/chat", tools });
const ptt = useGlovePTT({
  runnable: glove.runnable,
  voice: { stt, createTTS },    // turnMode forced to "manual"
  hotkey: "Space",               // default, auto-guards INPUT/TEXTAREA
  holdThreshold: 300,            // click-vs-hold discrimination (ms)
  minRecordingMs: 350,           // min audio before committing
});

// ptt.enabled      — is the pipeline active
// ptt.recording    — is the user currently holding
// ptt.processing   — is STT finalizing
// ptt.mode         — voice mode (idle/listening/thinking/speaking)
// ptt.transcript   — partial transcript while recording
// ptt.error        — last error
// ptt.toggle()     — enable/disable the pipeline
// ptt.interrupt()  — barge-in
// ptt.bind         — { onPointerDown, onPointerUp, onPointerLeave }

<button {...ptt.bind}><MicIcon /></button>
```

### `<VoicePTTButton>` Component

Headless (unstyled) component with render prop for the mic button:

```tsx
import { VoicePTTButton } from "glove-react/voice";

<VoicePTTButton ptt={ptt}>
  {({ enabled, recording, mode }) => (
    <button className={recording ? "active" : ""}>
      <MicIcon />
      {enabled && <StatusDot />}
    </button>
  )}
</VoicePTTButton>
```

Includes click-vs-hold discrimination, pointer leave safety, and aria attributes.

### `<Render>` Voice Support

`<Render>` accepts an optional `voice` prop to auto-render transcript and voice status:

```tsx
<Render
  glove={glove}
  voice={ptt}                    // or useGloveVoice() return
  renderTranscript={...}         // optional custom renderer
  renderVoiceStatus={...}        // optional custom renderer
  renderInput={() => null}
/>
```

### Turn Modes

| Mode | Behavior | Use for |
|------|----------|---------|
| `"vad"` (default) | Auto speech detection + barge-in | Hands-free, voice-first apps |
| `"manual"` | Push-to-talk, explicit `commitTurn()` | Noisy environments, precise control |
| `"stt"` | The STT provider ends turns; local VAD only gates audio + barge-in. Fallback commit `sttTurnTimeoutMs` (2500) after VAD speech end. `start()` throws unless `stt.detectsTurns` | Scribe v3 Live turn prediction: `ElevenLabsSTTAdapter({ commitStrategy: "turn_prediction" })` |

With `"vad"` the local VAD commits after its silence window and overrides any provider turn detection. With `"manual"` (push-to-talk) keep the adapter on `commitStrategy: "manual"`, or Scribe will split a hold into several turns (GloveVoice warns).

```tsx
// Hands-free, Scribe v3 Live ends the turn
const { stt, createTTS } = createElevenLabsAdapters({
  getSTTToken, getTTSToken, voiceId,
  stt: { commitStrategy: "turn_prediction" },   // stt.detectsTurns === true
});
const voice = useGloveVoice({ runnable, voice: { stt, createTTS, vad, turnMode: "stt" } });
```

In `"stt"` mode audio keeps flowing after VAD speech end so the provider can judge the pause; the speech gate closes when the provider commits.

### Scribe v3 Live (ElevenLabs STT)

`ElevenLabsSTTAdapter` (and `createElevenLabsAdapters`) default to `model: "scribe_v3_live"`; `"scribe_v2_realtime"` still works (no `diarize`, no `turn_prediction`). The token type is the same (`createVoiceTokenHandler({ provider: "elevenlabs", type: "stt" })`). Full option list in [api-reference.md](api-reference.md#elevenlabs-adapters).

- `commitStrategy`: `"manual"` (default; you call `flushUtterance()` / GloveVoice commits) | `"vad"` (chosen automatically when `vadSilenceThreshold > 0`) | `"turn_prediction"`. `stt.detectsTurns` is true for `"vad"` and `"turn_prediction"`.
- `diarize`, `multilangMode` + `secondaryLanguages`, `keyterms`, `language: null` (auto-detect; default `"en"`), `includeTimestamps`, `includeLanguageDetection`, `noVerbatim`, `filterBackgroundAudio` (not with `diarize`), `previousText` (< 50 chars), `keepaliveIntervalMs`, `extraParams`.
- Scribe-only events are on `stt.scribe` (the adapter keeps the plain `STTAdapter` events): `diarized` (`{ segmentIndex, text, words, turns: [{ speakerId, text, start, end }] }`, IDs already follow merges), `speakers_merged`, `turn_probability`, `committed`, `session_started`, `warning` (`commit_throttled`, `insufficient_audio_activity`). Other Scribe errors emit `error`. `stt.resolveSpeaker(id)` follows merges.
- `stt.turnProbability`: end-of-turn probability for the current partial; `null` before the first partial of an utterance, after a commit, and on v2. Scribe sends it under every commit strategy, including `"manual"`, so `ProviderTurnDetector` can use it while you keep commits.
- Batch (recordings): `transcribeWithElevenLabs` from `glove-voice/server` (server only, sends the API key) runs `scribe_v3` and returns `{ text, languageCode, languageProbability, words, turns, transcriptionId, raw }`; supports `diarize`, `numSpeakers`, `keyterms`, `tagAudioEvents`, `timestampsGranularity`, `sourceUrl` / `cloudStorageUrl`, `extra`.

### Turn detectors (semantic endpointing for your own commit engine)

`GloveVoice` does not use these. They are for engines that own the commit (layered-voice, server-voice): at each VAD end-of-speech boundary call `decide(transcript, context?) → { holdMs, reason }`, wait `holdMs` more, cancel if the speaker resumes, then commit.

- `HeuristicTurnDetector` (zero deps): dictation 2000 ms, question 0, statement 600, unfinished 900.
- `RemoteTurnDetector({ url })`: POSTs `{ transcript, context }` to an endpoint that returns `{ probability }` — back it with `LiveKitEouScorer` (`glove-voice/server`, LiveKit's open-weights end-of-utterance model via `@huggingface/transformers`). Maps P to a hold between `minHoldMs` 400 and `maxHoldMs` 2800; heuristic fallback on error or after `timeoutMs` 350.
- `ProviderTurnDetector({ source, inner? })`: adjusts an inner detector (default heuristic) with the STT provider's own probability (`source` is anything with `turnProbability`, e.g. `ElevenLabsSTTAdapter`). P ≥ 0.9 → hold at most 400 ms (a dictation hold is kept); P < 0.2 → hold at least 1500 ms; otherwise the inner decision. Commits stay with you, so it works with `commitStrategy: "manual"`.

```ts
const stt = new ElevenLabsSTTAdapter({ getToken });   // commitStrategy "manual"
const detector = new ProviderTurnDetector({ source: stt, inner: new RemoteTurnDetector({ url: "/api/turn" }) });
```

Pick `turnMode: "stt"` when you use `GloveVoice`; pick `ProviderTurnDetector` when you run your own commit engine.

### Noise Robustness (speech gating)

In `"vad"` and `"stt"` modes, mic audio is **speech-gated by default** (`speechGating: true`): audio is held in a rolling pre-roll buffer (`speechGatePrerollMs`, default 800ms) and only released to the STT provider once the VAD confirms a speech segment — noise between utterances is not sent to STT, so it can't be transcribed or hallucinated into words (noise during speech, and in `"stt"` mode the pause after it, still is). With `SileroVADAdapter` (which declares `supportsRealStart: true`):

- The gate opens on `speech_real_start` (speech survived `minSpeechMs`, default 250ms) — short noise bursts are reported as `vad_misfire` and their audio is **discarded entirely**.
- Barge-in also triggers on `speech_real_start`, so a door slam doesn't interrupt agent speech.
- All VAD adapters emit `speech_prob` per frame (model probability, or an energy proxy for the built-in `VAD`) — use for level meters / threshold tuning.

The built-in energy `VAD` is time-based (`silenceMs`, `minSpeechMs` — chunk-size independent) with an **adaptive noise floor** (`adaptive: true` by default) that raises the effective threshold above steady background noise. `AudioCapture` requests `voiceIsolation` alongside the standard constraints; override any of them via `GloveVoiceConfig.micConstraints`. Set `speechGating: false` to restore continuous STT streaming.

### React Native / Expo (`glove-voice-native`)

The pipeline is platform-neutral; only mic capture and speaker playback are platform edges, injected via `GloveVoiceConfig.audio` (an `AudioIO` — defaults to the browser implementations). On React Native / Expo:

```ts
import { createNativeAudioIO, withNativeAudio } from "glove-voice-native";
import { SileroVADNativeAdapter } from "glove-voice-native/silero-vad";

const vad = new SileroVADNativeAdapter();   // Silero v5 on onnxruntime-react-native
await vad.init();                            // downloads + caches model (expo-file-system)

const voice = useGloveVoice({
  runnable,
  voice: withNativeAudio({ stt, createTTS, vad }),  // or { ..., audio: createNativeAudioIO() }
});
```

- Backed by `react-native-audio-api` (Software Mansion): `AudioRecorder` for capture, Web Audio implementation for playback. Its Expo config plugin handles mic permissions (`iosMicrophonePermission`, `androidPermissions: ["android.permission.RECORD_AUDIO", ...]`).
- `NativeAudioCapture` configures the iOS session as `playAndRecord` + `voiceChat` mode → OS echo cancellation (the native equivalent of the browser's `echoCancellation` constraint).
- The ElevenLabs STT/TTS adapters run unchanged on RN (WebSocket + pure-JS base64 — no `btoa`/`atob`).
- Native modules → requires an Expo dev client / `expo prebuild`, NOT Expo Go.
- The energy VAD from `glove-voice` is the zero-native-dep fallback when `onnxruntime-react-native` isn't wanted.

### Narration + Mic Control

- **`voice.narrate(text)`** — Speak arbitrary text through TTS without the model. Resolves when audio finishes. Auto-mutes mic during narration. Abortable via `interrupt()`. Safe to call from `pushAndWait` tool handlers.
- **`voice.mute()` / `voice.unmute()`** — Gate mic audio forwarding to STT/VAD. `audio_chunk` events still fire when muted (for visualization).
- **`audio_chunk` event** — Raw `Int16Array` PCM from the mic, emitted even when muted. Use for waveform/level visualization.
- **Compaction silence** — Voice automatically ignores `text_delta` during context compaction so the summary is never narrated.

### Voice-First Tool Design

- **Use `pushAndForget` instead of `pushAndWait`** — blocking tools that wait for clicks are unusable in voice mode
- **Return descriptive text in `data`** — the LLM reads it to formulate spoken responses
- **Add a voice-specific system prompt** — instruct the agent to narrate results concisely
- **Use `narrate()` for slot narration** — read display content aloud from within tool handlers
- **End the conversation with a `deferred` tool** — `end_call` / `hand_off` with `deferred: true` run after the goodbye has been spoken, in `GloveVoice`, `RealtimeAgent` and `RealtimeSession` alike. A barge-in during the goodbye cancels the call. Do not sleep inside the tool to wait for speech. See [api-reference.md](api-reference.md#deferred-tools)

### Supported Voice Providers

| Provider | Token Handler Config | Env Variable |
|----------|---------------------|--------------|
| ElevenLabs | `{ provider: "elevenlabs", type: "stt" \| "tts" }` | `ELEVENLABS_API_KEY` |
| Deepgram | `{ provider: "deepgram" }` | `DEEPGRAM_API_KEY` |
| Cartesia | `{ provider: "cartesia" }` | `CARTESIA_API_KEY` |

## Speech-to-Speech, Avatars & LiveKit

The cascade pipeline above (`glove-voice`) is one of two voice paths. The other runs the agent DIRECTLY on a realtime speech-to-speech model — no STT/TTS, the model is the voice:

```typescript
import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";

const agent = new Glove({
  store,
  // The model slot CARRIES the realtime config — the agent definition is the
  // single source of truth; RealtimeAgent derives the provider session from it.
  model: s2sDrivenModel({
    label: "s2s-front",
    provider: "openai",              // or "gemini"
    apiKey: process.env.OPENAI_API_KEY!,
    // model/voice optional — defaults: gpt-realtime-2.1 + marin / models/gemini-live-1 + Puck
    turnDetection: { type: "server_vad", silence_duration_ms: 450, prefix_padding_ms: 300 }, // snappy barge-in
  }),
  systemPrompt: "...",
  serverMode: true,
}).fold({ /* tools work normally */ });

const rt = new RealtimeAgent({ agent });   // derives the adapter from the model slot
await rt.start();
rt.sendAudio(pcm);                          // caller mic in (Int16Array at rt.adapter.inputFormat.sampleRate)
rt.adapter.on("audio", (pcm, fmt) => {});   // agent speech out (24 kHz)
rt.adapter.on("interrupted", () => {});     // barge-in — flush your playback
rt.inject("<text>", { respond: true });     // typed lines / worker results into the live session
```

**Letting the model end the call**: fold `end_call` with `deferred: true`. `RealtimeAgent` answers the call with an acknowledgement, the model says goodbye, and the tool runs when that speech stops (or after `deferredToolReplyMs`, default 5000, if it says nothing). `interrupted` drops it and tells the model silently. The tool may call `rt.stop()` itself. On a server-side socket "speech stopped" means the provider finished sending audio: wait for your transport's buffer inside `do` if it has one.

The proven layering (examples/s2s-rooms onward): the S2S model is a THIN front agent; heavy lookups delegate to a capable worker over `glove-mesh`, and each call is a station signal run.

**Avatars** are a rendering layer over that stack — PCM in, a talking face on a WebRTC surface. `AvatarAdapter` implementations: `TavusEchoAdapter` (Tavus echo PAL + Daily room; `sendInteraction` courier required — Tavus interactions are Daily-data-channel-only), `AnamPassthroughAdapter` (Anam passthrough persona; browser SDK owns the audio input so a `sendCommand` courier is required; Anam's plan cap force-ends sessions every few minutes below Growth tier — hosts renew with `disconnect()`+`connect()` and re-attach the client). One call wires it: `const detach = await attachAvatar(rt, avatar)` (audio → sendAudio, speech-stop → endUtterance, interrupted → interrupt).

**LiveKit** (`glove-voice-livekit`) replaces the hand-rolled audio duct with WebRTC both ways: `LiveKitTransport` + `attachRealtime(rt, transport)` for the voice leg (browser shrinks to `Room.connect` + `setMicrophoneEnabled`; barge-in is server-side `clear()`), and `TavusLiveKitAvatar`/`AnamLiveKitAvatar` for faces — the provider's worker joins YOUR room as a participant (mint its token with `mintAvatarToken`, identity `TAVUS_AVATAR_IDENTITY`/`ANAM_AVATAR_IDENTITY`, `onBehalfOf` the agent) and is fed over the `lk.audio_stream` byte stream; with an avatar attached set `publishAgentAudio: false` (the worker publishes the voice on the agent's behalf — don't double it).

**Several people in one room**: `transport.on("audio", (pcm, rate, identity))` reports who is speaking, but `attachRealtime` feeds every remote participant's audio into the one model input and drops the identity, so the model hears speakers unlabelled. The room examples label only the UI transcript, and only typed lines reach the model framed with the speaker. To give the agent per-speaker labels, use the participant identity per track (for example a cascade with one STT per participant), not Scribe diarization, which is for one mixed microphone.

### GPT-Live (`glove-voice-s2s` >=0.4.0)

Use `s2sDrivenModel({ provider: "openai-live", model: "gpt-live-1.2", backendModel: "gpt-6-luna", voice: "marin" })` in the same agent model slot, or pass `createS2SAdapter({ provider: "openai-live" })` to `RealtimeAgent`. Set `OPENAI_API_KEY` on the server. Selecting `gpt-live-1.2` on the `openai` adapter uses the wrong protocol.

The Live voice model delegates tool selection to a Responses backend; existing Glove tools execute through `RealtimeAgent`. Set `instructions` for the voice persona and optionally `backendInstructions` for reasoning/tool policy; the backend otherwise uses the agent prompt. In Foundry, use `run: voiceCall(...)` from `glove-foundry/voice` and put the agent on the mesh (`mesh: true`) so durable work goes to other agents and their replies are spoken at the next pause. In this mode the voice path still bypasses the Glove Executor's permission/display handling.

**Client delegation: the agent's own model thinks.** Add `delegation: "client"` and `textModel: createAdapter(...)` to that `s2sDrivenModel`. Each request GPT-Live hands over then runs an ordinary turn of the agent's loop (prompt, tools, guards, approvals, memory, store, subscribers), and the reply is told to the caller.

- The request is an id with no text: the model reads it in the store. So `host` and `transcript` (saving both sides) are on in this mode, and in Foundry `transcript: false` is refused. Add your own lines with `rt.save(messages)`, never through the store: they wait while a turn runs.
- One turn at a time; requests that come in meanwhile share the next. Interrupting doesn't stop the work, and neither does `rt.stop()`: `await rt.settled()`, or `rt.cancelDelegations()`. `voiceCall` does the first at hang-up and the second when the run is cancelled.
- A tool that waits for an approval or `pushAndWait` holds the turn. Put it in `excludeTools` unless somebody on the call can answer (`voiceCall` keeps `requiresPermission` tools off by itself).
- The voice model never sees the tools. It is told what it can hand over from the first line of each tool description, plus subagents, Foundry delegates and skills by name with their descriptions, so make those say what they are for. Glove's bookkeeping tools are left out. `delegationInstructions` replaces the whole text.
- Goals, forms, facts and memory work as in a text turn, but only learn what the caller said when it is handed over. With any of them mounted the voice model is told to hand over each answer.

- Feed continuous, paced mono PCM, including silence, at the selected 16 or 24 kHz. This adapter is server-only; browsers need a server relay or LiveKit, not the Realtime token helper.
- Live leaves jobs to its host. Pass `host: true` to `RealtimeAgent` (`voiceCall` does by default) and it reports the agent's speech from a playback clock, lets it speak again after an interruption, groups fragments into `user_said`/`agent_said`, and sends silence while no audio comes. Set `realtime: { host: false }` on `voiceCall` if your room or a wrapped adapter already does these: both at once tell everything twice.
- Without `host`: supply actual playback state through `notifyPlaybackState?.(speaking)`, consume `rt.on("transcript", fragment => ...)` with `{ role, delta, startMs, endMs }` (Live never emits final turns), and fill silence yourself. `attachAvatar` or `attachRealtime` alone does none of it.
- Manual `interrupt()` flushes and mutes output until `resumeOutput?.()`; without `host` or your own call to it the caller hears nothing more. Do not add Realtime `response.cancel`, audio commits, or VAD-based cancellation.
- Await `rt.stop()` to receive final cumulative `usage` (`{ seconds, final }`); timeout/transport loss rejects finalization. Context refresh appends are bounded and non-atomic, not replacements for prior voice instructions. Keep them concise.

Read [the S2S API reference](api-reference.md#glove-voice-s2s) and the [package guide](https://github.com/porkytheblack/glove/blob/main/packages/glove-voice-s2s/README.md#gpt-live) for configuration and host responsibilities. Protocol tests do not establish live account access or audible behavior; use a live session when validating those.

Full API in api-reference.md ("glove-voice-s2s", "glove-voice-avatar", "glove-voice-livekit"); runnable progression in `examples/layered-voice` → `server-voice` → `s2s-rooms` → `avatar-rooms` → `livekit-rooms` (each preserved, ports side-by-side). These examples retain their existing providers and are not GPT-Live-ready without the host changes above.

## Realtime multimodal sessions (`glove-realtime`)

Start new realtime agents here, including voice-only agents with goals and
spontaneous events. `glove-voice-s2s` is the independent compatibility runtime
for existing avatar/LiveKit/Foundry voiceCall integrations, not an audio layer
under this package. Same-named provider adapters are not interchangeable.

Runnable sales discovery example: `packages/glove-realtime/examples/live-goals`.
It initiates a call, asks for missing customer needs, uses product tools, records
progress with `glove_goal_update`, handles a spontaneous price update and records
an agreed next step. `useGoalRunner(..., { delivery: "history" })` saves changed
goal snapshots at user boundaries; tool results convey in-turn progress.
The real-provider smoke test covers typed replies and voice output, including
goal persistence across a fresh provider session. Microphone input is a manual
check. In-memory adapters do not survive a process restart.

GPT-Live `await session.say(text)` queues a Responses backend user message and
mirrors it as silent voice context; it waits for outstanding tool results before
backend continuation. `notifyUserSpeech` supplies host input boundaries, and
`notifyPlayback` must describe audible playback, not continuous silent PCM.
Listen to `transcript` for timestamped `{ role, text, startMs, endMs }` fragments
and await `stop()` for final usage. Context delivery is not a guarantee of speech.

`RealtimeAgent` runs tools directly through `Tool.run`. There are no permission prompts, nothing is written to the store and no subscriber events fire. That suits a thin voice front. Use `glove-realtime` when the call should behave like the rest of the agent, or when it needs camera/screen input or text output. The adapter owns the provider's half: tool registration, synthetic prompts, compaction and modalities. `RealtimeSession` owns Glove's half.

```typescript
import { RealtimeSession, realtimeModel } from "glove-realtime";

const agent = new Glove({
  model: realtimeModel({ provider: "gemini", voice: "Puck" }),   // "openai" | "openai-live" | "gemini" | "elevenlabs"
  store, displayManager, systemPrompt, compaction_config,
}).fold(lookupOrder).fold(refund).build();

const session = new RealtimeSession({
  agent,
  permissions: "display",                 // | "deny" | "allow" | ({ tool, input }) => boolean; default "deny" in serverMode
  excludeTools: ["render_chart"],
  nonBlockingTools: ["research"],         // Gemini: conversation continues while it runs
  compaction: { contextLimit: 24_000 },   // Glove decides when; the adapter decides how
});
session.on("audio", (pcm, format) => play(pcm, format.sampleRate));
session.on("interrupted", flushPlayback);
agent.addSubscriber(uiSubscriber);        // same SubscriberEvents as a text turn, from the call too
await session.start();                    // or start({ resumeHandle })

session.sendAudio(pcm);                   // session.adapter.inputFormat (Gemini 16 kHz, OpenAI 24 kHz)
session.sendVideoFrame(jpeg);             // Gemini; OpenAI takes stills via sendImage
await session.say("typed text");
session.inject({ kind: "user", text: "worker result to relay" });
```

How primitives translate:
- Tools run through the Executor (validation, summaries, subagent events, `tool_use_result`). `maxToolRetries` defaults to 0. Tools folded mid-call, and system-prompt changes a tool makes, reach the provider before the result does.
- `requiresPermission` is enforced: the store's decision first, then the `permissions` policy.
- `deferred` tools are acknowledged when called and run once the model's reply to the acknowledgement is over (no response in flight, nothing spoken, no other tool running). Speaking over that reply, or `session.stop()`, drops them. The outcome is saved to the store and injected silently. A deferred tool may call `session.stop()` itself.
- The store gets turns, tool call/result pairs and `is_compaction` summaries. Fresh provider sessions are seeded from it.
- Runtime context follows each provider's `delivery`. `"iteration"` context goes in on open, after tools and at each user turn; `"request"` context is read on open and at each user turn only. Both form one snapshot, and on OpenAI a snapshot replaces the previous one. `"history"` context is saved to the store when it changes and told to the call once. Image parts go in as media. The inbox is injected on the same schedule.
- Events (`agent.emitEvent`, Foundry delegation updates) join the call: the session holds the agent's turn queue (`holdTurns`), so they never wake the placeholder text model. They go in silently at the next user turn or tool result, or are spoken about at the next pause, and are saved to the store once. `events: false` leaves them to the agent's event policy. Speaking calls `notifyUserActivity()`. While the call holds the queue, `processRequest` on the same agent waits for it to end.
- Goals and forms work with no wiring. They register their per-turn preparation with `addTurnPreparer`, and the session runs `agent.prepareTurn()` before opening and at each user turn. `beforeTurn` adds per-turn work that isn't registered on the agent.
- Subscribers on the agent (`agent.addSubscriber`) see the call's events through `notifySubscribers`. `session.addSubscriber` adds one that only hears this session.
- Not translated: `/hook` and `/skill` directives in `say()` text.

Providers: `openai` (audio/text/image in, audio or text out, compacts in place and summarises itself), `gemini` (audio/text/image/video in, resumption handles and `goAway`, reconnects to change tools, `NON_BLOCKING` tools), `openai-live` (audio only, provider-managed context, server only), `elevenlabs` (ElevenLabs Realtime, `eleven_realtime_v1_mini` / `eleven_realtime_v1_max`: OpenAI's Realtime protocol, audio/text in, audio out at 24 kHz; `ELEVENLABS_API_KEY` mints a client secret per session, or pass `getClientSecret` in a browser; a session ends after `maxDurationSeconds`, default 600, and reconnects from the store; raise `toolResponseTimeoutSecs` above ElevenLabs' 20s for tools that wait on a person; item deletion, in-place compaction and truncation stay off unless `conversationEditing: true`; no image input or text output). `createRealtimeAdapter` reads `REALTIME_PROVIDER`, `REALTIME_MODEL`, `REALTIME_VOICE` and the provider key. Avatars, LiveKit and Foundry `voiceCall` are built on `glove-voice-s2s` and still use `RealtimeAgent`. API in [api-reference.md](api-reference.md#glove-realtime).

For GPT-Live on `RealtimeSession`, feed host input boundaries through `await session.notifyUserSpeech(true/false)` to run turn preparers and refresh request/history context. Use local VAD or application boundaries, never transcript packet gaps. Keep sending paced PCM including silence. Report actual playback with `notifyPlayback`, preserve overlapping timed `transcript` events, and use `resumeOutput()` after a manual interruption when ready. `say()` also prepares and refreshes context. `start()` waits for the agent turn queue; concurrent `stop()` calls wait for the same finalization, and final usage failures reject after cleanup.
