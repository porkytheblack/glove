---
"glove-react": patch
---

`useGlove` shows each reply once. When a model request fails halfway and Glove sends it again, the timeline drops what the failed attempt wrote and the tool calls it announced; before, the reply appeared twice. The text of a reply that the model declined is removed too, as nothing of it is kept in the conversation. To tell the person, add a subscriber for `model_response_incomplete` with `reason: "declined"`.

`stats` now counts the prompt cache tokens that a glove-next endpoint reports.
