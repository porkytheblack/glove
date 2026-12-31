---
"glove-voice": patch
---

`SentenceBuffer` and `splitSentences` no longer break "3.50", "glove.dev", "e.g. this" or "Dr. Smith" in two. A sentence ends at a stop with a space after it; the last one still comes from `flush()`.
