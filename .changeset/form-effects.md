---
"glove-memory": minor
---

What a form does with its answers survives a crash. The hooks that a commit sets off (`onFill`, `onSkip`, a step's or the form's `onComplete`, a checkpoint's `run`) are written down together with the answers, and `useFormRunner` finishes interrupted ones before the next turn, under the same `idempotencyKey`. Until now that was so only for skipped fields and for forms with `preparation`, so a process that died between keeping the last answer and running `onComplete` lost it. Without `useFormRunner`, call `runner.recover()`. When a hook that was finished late fails, the agent is told in that turn. A form that waits at a blocking checkpoint still waits for `resolveCheckpoint`. A form adapter of your own has to keep `pendingHooks`, as `FormAdapter` describes.

`onComplete(run, { rerunOnChange: true })` also runs the hook when an answer changes while the form stays complete, so that a record it wrote follows the answers. A failure isn't shown as open any more once the same hook has gone well.
