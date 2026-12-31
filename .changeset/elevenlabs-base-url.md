---
"glove-voice": minor
"glove-next": minor
---

The ElevenLabs adapters take a `baseUrl`, for a data-residency host or a proxy: on `createElevenLabsAdapters`, on each adapter, on `createElevenLabsSTTToken` / `createElevenLabsTTSToken`, and on `createVoiceTokenHandler` in `glove-next`.

Transcripts and replies no longer go to the console, neither from these adapters nor from `GloveVoice`. A server's log had every one of them in it. Error messages are still logged as they come.
