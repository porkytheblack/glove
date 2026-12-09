---
"glove-core": patch
"glove-voice": patch
"glove-realtime": patch
"glove-voice-s2s": patch
---

Deferred tools: close the gaps a review found before the first release.

- **glove-core**: a queue rebuilt from history after a restart leaves out calls that already have a recorded outcome, so one cannot run twice. A suspended turn that is abandoned after a restart still gets its "did not run" report. A queued call is refused if its tool was replaced (`replaceTools`) after it was acknowledged, since the check it passed was for the old tool.
- **glove-voice**: if the reply's speech synthesis fails, the calls waiting on it are dropped instead of running after a goodbye nobody heard.
- **glove-realtime**: queued calls wait for the response to end (not only its speech), are dropped when that response fails, are not queued until their acknowledgement is ready to send, keep the order the model made them in, and stop when a call ahead of them ends the session.
- **glove-voice-s2s**: queued batches run one at a time, in order, and an interruption or `stop()` while one call runs drops the calls behind it.
