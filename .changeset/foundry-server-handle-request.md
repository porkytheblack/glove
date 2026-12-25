---
"glove-foundry": minor
---

`FoundryServer.handleRequest(request, response)` serves one request, so a host can mount Foundry's API inside its own HTTP server instead of calling `listen()`; `close()` now ends the event streams such a host opened even though Foundry never listened. `POST /api/events` takes bodies up to `messageBodyBytes`, like messages, since an event can carry a person's message with its attachments.
