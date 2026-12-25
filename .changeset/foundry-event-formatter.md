---
"glove-foundry": minor
---

`defineAgent` takes `eventFormatter`: how the agent's turns read events, both those that join a turn at a tool step and those that start one. The default is still Glove's `defaultEventFormatter`, which wraps events in `<events>` and labels them as information from others. Supply your own to show some events differently. For example, a person's message sent while a turn runs can join that turn as their own words instead of waiting for a new run. Decide which events those are by something only your own client sets, and hand every other event to `defaultEventFormatter`.
