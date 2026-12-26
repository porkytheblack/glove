---
"glove-foundry": patch
---

An agent that knew the id of an agent in another workspace could start work for it, with `glove_foundry_spawn`, `glove_foundry_background` or `glove_foundry_schedule`, and could put work into a conversation that belongs to another agent. Both are refused now: agents start work in their own workspace only, and in a conversation of the agent that the work is for.
