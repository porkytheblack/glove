---
"glove-foundry": patch
---

A run survives the computer going to sleep. Foundry's runner took a pause of more than about 15 seconds for a lease that had run out, and on waking it stopped every run in progress with "Station lease expired and all attempts were exhausted". Runs now go on where they were, and the time the process was held up doesn't count towards `runTimeoutMs`.
