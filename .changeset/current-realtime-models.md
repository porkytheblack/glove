---
"glove-voice-s2s": minor
"glove-realtime": minor
---

The default models are the successors of ones that shut down in 2027:

- `gpt-realtime` (20 January) → `gpt-realtime-2.1`
- `gpt-4o-mini-transcribe` (26 February) → `gpt-transcribe` on WebSocket sessions. Browser tokens keep the old one: OpenAI documents no successor for WebRTC yet.
- `gpt-live-1` (1 June) → `gpt-live-1.2`

`gpt-5.6-luna` → `gpt-6-luna` and `models/gemini-3.1-flash-live-preview` → `models/gemini-live-1` move to the current model. To stay on an earlier one, pass `model`, `backendModel` or `transcriptionModel`.

`glove-realtime` follows what `gemini-live-1` changed: ordinary tools are declared `BLOCKING`, and earlier assistant turns are seeded as context, since it refuses turns in the model's name.
