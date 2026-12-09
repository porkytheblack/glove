---
"glove-realtime": minor
---

ElevenLabs Realtime as a provider.

- **`provider: "elevenlabs"`** in `realtimeModel` and `createRealtimeAdapter` runs an agent on ElevenLabs' Realtime API with `eleven_realtime_v1_mini` (the default) or `eleven_realtime_v1_max`. `REALTIME_PROVIDER=elevenlabs` selects it from the environment, and `ELEVENLABS_API_KEY` alone selects it when no OpenAI or Gemini key is set.
- **`ElevenLabsRealtimeAdapter`** extends `OpenAIRealtimeAdapter`: ElevenLabs speaks OpenAI's Realtime protocol. The API key mints a client secret for each session and only the secret goes over the socket. In a browser, pass `getClientSecret(session)`.
- **Options:** `model`, `voice`, `language`, `turnDetection`, `pacing`, `temperature`, `maxDurationSeconds`, `maxResponseOutputTokens`, `toolResponseTimeoutSecs`, `truncation`, `conversationEditing`, `clientSecretTtlSeconds`, `url`, `apiUrl`.
- **Capabilities** cover what ElevenLabs documents: audio and text in, audio out at 24 kHz, live tool and instruction updates, turn transcripts. Keyed injections append, compaction is left to the provider and images are refused, unless `conversationEditing: true` turns OpenAI-style item editing on.
- **`check:elevenlabs`** runs a short session against the real API and reports what it accepted. The adapter has not been run against the live API yet.
- `OpenAIRealtimeAdapter` is unchanged in behaviour. Its connection, session payload and interruption steps are now overridable by a subclass.
