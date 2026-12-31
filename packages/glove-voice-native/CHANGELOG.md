# glove-voice-native

## 0.3.18

### Patch Changes

- Updated dependencies [[`0b6cb8f`](https://github.com/porkytheblack/glove/commit/0b6cb8fdf3693f758816da859b08aaa510468565), [`0b6cb8f`](https://github.com/porkytheblack/glove/commit/0b6cb8fdf3693f758816da859b08aaa510468565)]:
  - glove-voice@3.8.0

## 0.3.17

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.7.4

## 0.3.16

### Patch Changes

- Updated dependencies [[`5c3755d`](https://github.com/porkytheblack/glove/commit/5c3755dd789228dfd6acffd5701a6d265483ba92)]:
  - glove-voice@3.7.3

## 0.3.15

### Patch Changes

- Updated dependencies [[`3e53b73`](https://github.com/porkytheblack/glove/commit/3e53b73105411b5bb8a8721d87e4c57a27892128)]:
  - glove-voice@3.7.2

## 0.3.14

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.7.1

## 0.3.13

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`1f2dc14`](https://github.com/porkytheblack/glove/commit/1f2dc14da91d656c392f76e6529786d35fecab3a), [`d373dc3`](https://github.com/porkytheblack/glove/commit/d373dc3319c3b22c3500860b86e71f9aafdcc4e2)]:
  - glove-voice@3.7.0

## 0.3.12

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.12

## 0.3.11

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.11

## 0.3.10

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.10

## 0.3.9

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.9

## 0.3.8

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.8

## 0.3.7

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.7

## 0.3.6

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.6

## 0.3.5

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.5

## 0.3.4

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.4

## 0.3.3

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.3

## 0.3.2

### Patch Changes

- glove-voice@3.6.2

## 0.3.1

### Patch Changes

- Updated dependencies []:
  - glove-voice@3.6.1

## 0.3.0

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

### Patch Changes

- Updated dependencies [[`1809a99`](https://github.com/porkytheblack/glove/commit/1809a99d7c9d9fb5d966bcc138f66461e51abfc5), [`857fc41`](https://github.com/porkytheblack/glove/commit/857fc41b4139b569e6eebd794dc3ee38a5326360), [`ca951e2`](https://github.com/porkytheblack/glove/commit/ca951e265e7c1a8677e07e06d61f97702cf28e06), [`1809a99`](https://github.com/porkytheblack/glove/commit/1809a99d7c9d9fb5d966bcc138f66461e51abfc5)]:
  - glove-voice@3.6.0
