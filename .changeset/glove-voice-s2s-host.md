---
"glove-voice-s2s": minor
"glove-foundry": minor
---

`voiceCall` now works with GPT-Live. After the first barge-in the caller heard nothing more, news waited for a pause that was never reported, and the transcript had none of the person's words. `RealtimeAgent` has a new `host` option that does what a provider leaves to whoever hosts it, and nothing the provider does itself:

- it says when the agent is heard, from a playback clock;
- it lets the agent speak again after an interruption, once the reply that was cut off is over;
- it makes whole utterances of a continuous transcript, so `user_said` and `agent_said` come;
- it sends silence while no audio comes, so GPT-Live and Gemini Live don't take a muted caller for a dead line.

It is on in `voiceCall` and off in `RealtimeAgent`. If you wrapped an adapter to do any of this, or your room calls `notifyPlaybackState()` and `resumeOutput()` itself, pass `realtime: { host: false }` to `voiceCall`: both at once tell everything twice.

Sound that an interrupted adapter drops now arrives as `audio_muted`.
