---
"glove-react": patch
---

`useGlove` shows the replies of a model that answers whole. With `createRemoteModel(name, { prompt })` and no `promptStream`, the timeline had neither the reply's text nor its tool calls until the page was loaded again.

The timeline no longer shows what Glove writes for the model: a compaction summary appeared as a reply while it was written, and after a reload it and the text of a skill appeared as messages from the person. `isCompacting` also goes back to `false` when a compaction fails.
