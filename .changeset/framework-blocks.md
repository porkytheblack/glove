---
"glove-core": minor
"glove-realtime": patch
---

Everything Glove writes into a conversation itself is now in tags, so the model can tell it from what a person or a tool said:

- A compaction summary is `<conversation-summary note="…">…</conversation-summary>`. The request being worked on, word for word, is `<request note="…">`, and a host's note is `<host-note note="…">`.
- Resolved inbox items are `<inbox status="resolved" count="N">`, with one `<item tag="…" resolved_at="…">` each. Pending blocking items are `<inbox status="pending" blocking="N" note="…">`.
- A skill's injection is `<skill name="…">…</skill>`, for text and for content parts.

New exports, for hosts that write their own: `frameworkBlock(tag, body, attrs)` and `frameworkTag(tag, attrs)` (attribute values are escaped), `compactionSummaryText(summary)`, `resolvedInboxText(items)` and `pendingBlockingInboxText(items)`.

A prompt or test that matched the old bracketed wording (`[Conversation summary from compaction]`, `[Inbox: 1 item(s) resolved]`, `[Skill: name]`) needs updating. glove-realtime's session summaries and inbox texts use the same builders.
