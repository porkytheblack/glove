---
"glove-voice-s2s": minor
---

`RealtimeAgent` honours `deferred` tools, so a speech-to-speech agent can end its own call after saying goodbye. A call to a deferred tool is validated and answered at once with an acknowledgement; the tool runs when the speech that follows stops, or after `deferredToolReplyMs` (default 5000) if the model says nothing. A caller who interrupts keeps the call: the queued tool is dropped and the model is told, silently, that it did not run. `onToolCall` and `tool_started` / `tool_finished` fire when the tool runs. A deferred tool may call `rt.stop()` itself.
