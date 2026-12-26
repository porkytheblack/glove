---
"glove-realtime": minor
"glove-voice-s2s": minor
---

Tool call guards (`glove.addToolCallGuard`) hold on a live call as well. A `RealtimeSession` and a `RealtimeAgent` ask them about every call before it runs, and the model gets the message of the one that refuses. On a `RealtimeSession` it comes before anybody is asked for permission, and `tool_use_refused` reports it with reason `guard`.
