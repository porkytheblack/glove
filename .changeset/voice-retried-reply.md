---
"glove-voice": patch
---

When a model request fails halfway and Glove sends it again, the voice pipeline drops the unfinished sentence and starts it over. Before, the half sentence and the new one ran together, and the `response` event had both. A sentence that was already spoken can be heard twice.
