---
"glove-foundry": patch
---

A run that waits for a person or another agent now suspends before its time limit instead of being killed mid-wait. Before, an approval wait (`approvals.waitMs`), a worker's question (`answerWaitMs`) or a blocking mesh send could outlast the run's `runTimeoutMs` (Station's 5-minute default when unset). The run then failed with "Timed out" while it waited. The run's process now ends each such wait shortly before its deadline (its start plus Station's timeout, less up to 30 s) and suspends there, and the answer resumes it at the call as usual.
