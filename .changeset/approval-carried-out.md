---
"glove-foundry": patch
---

An approval decision that was already carried out is no longer told to the agent again. A run that resumed an approved call and then failed (it ran out of time, say) left the decision pending. The conversation's next turn then heard "call it again with the same input", and could run the call a second time. A decision now reaches the agent only while its call has no result. This was already true when the decision started a run; it now also applies when the decision joins a turn the person's message started.
