---
"glove-next": patch
"glove-voice": patch
---

What a model thinks is kept apart from what it says. `createChatHandler` marks reasoning that it sends as text with `reasoning: true`, for `openai`-style providers and `mimo`. `GloveVoice` neither speaks such text nor puts it in the transcript. When a reply breaks off and comes again, the transcript goes back to where that reply began.
