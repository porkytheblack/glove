---
"glove-realtime": minor
---

`RealtimeSession` honours `deferred` tools. A call to one is checked and acknowledged when the model makes it, and runs once the model's reply to the acknowledgement is over: no response in flight or expected, nothing being spoken, no other tool running. If the person speaks over that reply, or the session is stopped first, the call is dropped. Either way the outcome is saved to the store as the same `deferred_tools` message a text turn writes, and given to the live model silently. `tool_finished` for a deferred call fires when it runs or is dropped, not when it is acknowledged. A deferred tool may call `session.stop()` itself.
