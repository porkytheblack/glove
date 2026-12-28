---
"glove-foundry": patch
---

A waiting run that Foundry can't start any more is cancelled, and says why in the trace. It used to stay `pending` for ever, and so did whoever waited for it.
