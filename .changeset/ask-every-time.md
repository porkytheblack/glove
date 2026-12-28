---
"glove-core": minor
"glove-react": minor
"glove-realtime": minor
---

A tool can ask for permission on every call. So far a person's answer was kept for a tool and its input, and it also answered the same call when the agent made it again. With `rememberPermission: false` an answer counts for the one call it was given for: a payment that was allowed once is asked about the next time, and a no doesn't refuse it for good. It holds in the agent's loop and on a `RealtimeSession`, and for a decision that arrives late: the call that takes it uses it up. For runtimes that run an agent's tools themselves, `glove-core` exports `takePermission` and `keepPermission`.
