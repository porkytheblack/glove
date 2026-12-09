---
"glove-voice": minor
---

Deferred tools wait for the speech: `GloveVoice` registers a deferred tool gate with the agent, so a tool folded with `deferred: true` (ending the call, handing off) runs after the reply has finished playing, not when the model stops generating it. A barge-in during that reply drops the call, and the conversation records that it did not run. Needs a glove-core with `addDeferredToolGate`; with an older one deferred tools run as the loop ends, as before.
