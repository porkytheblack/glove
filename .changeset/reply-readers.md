---
"glove-core": minor
---

Reply readers: take part of what the agent writes out of its reply before anyone reads it. `glove.addReplyReader(reader)` puts a reader ahead of every subscriber, so a voice pipeline, a chat and a server that forwards `text_delta` all get the text without it, and a line that could still turn out to belong to it is held back. A reader gets only what the agent says to the person: never its reasoning (a `<think>` block a model writes itself included), a tool result, a subagent's words or a compaction summary. It reads on across a reply that was cut off at the output limit, hears when a request is sent again, can tell the agent what came of what it wrote, and can send the model back in the same turn to put it right.

History keeps each reply as the agent wrote it, with what was taken out marked on the message (`reply_parts`). `replyText(message, replace?)` gives a message as people read it, and can put a link where something stood, which never runs into the words next to it. `replyPieces(message)` gives its text and those places in order, for whoever draws it. `processRequest` returns the readable text. The first reader is `glove-terminals`, whose events (`terminal_draft`, `terminal_dropped`, `terminal_opened`, `terminal_changed`) are part of the subscriber events.

`text_delta` carries `reasoning: true` for reasoning that `OpenAICompatAdapter` and `MimoAdapter` are set to include in the text.
