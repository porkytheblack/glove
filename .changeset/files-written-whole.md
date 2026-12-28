---
"glove-foundry": patch
---

A run and the runtime pass approvals and calls to each other in files. Such a file could be read
while it was still being written, and then the run or the list of approvals failed with a JSON
error. A file now appears whole or not at all.
