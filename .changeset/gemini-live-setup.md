---
"glove-voice-s2s": minor
---

The Gemini Live adapter connects and transcribes as the others do.

- `connect()` resolves when Gemini has confirmed the setup, so what is sent at once arrives (`openDelayMs` is no longer needed for it). A refused key or setup rejects it with Gemini's reason; `connectTimeoutMs` (15 s) bounds the wait. A fake socket in your tests must now answer the setup with `{ setupComplete: {} }`.
- `user_transcript` fragments are partial, with one final for the whole utterance. Each fragment was marked final before, so `user_said` came once per fragment.
- An interruption now ends the agent's speech (`agent_speech_stopped`).
- Tools are declared `BLOCKING` on models that would otherwise talk on while one runs.
