# lether

A coding agent built on Glove. This package is the first slice of the design in [`docs/lether-design-spec.md`](../../docs/lether-design-spec.md); that document's "Implementation status" section lists what is built and what is not.

```ts
import { createLether } from "lether";

const lether = createLether({
  root: "/path/to/checkout",
  model,                                   // any glove-core ModelAdapter
  mode: "accept-edits",                    // plan | default | accept-edits | auto
  rules: { allow: ["shell(pnpm run test)"], deny: ["shell(git push *)"] },
  approve: async ({ call, verdict }) => askThePerson(call, verdict.reason),
});

const result = await lether.run("sum(2, 3) returns -1. Fix it.");
result.text;      // the agent's reply
result.report;    // written by the host: Verified / Not verified / Open tasks
result.complete;  // false when the agent stopped with work the host can see is unfinished
```

What it does that a plain tool loop does not:

- **Task ledger.** The model changes tasks with operations against a revision. The host refuses to complete a task whose check has not passed on the files as they are now.
- **Evidence.** Every check result is recorded against the git tree oid it ran on. Any edit changes the oid, so old results stop counting without anything tracking them.
- **Completion gate.** When the model ends its turn with open tasks, stale completions, unverified changes or an unanswered question from a child, it is sent back, at most three times. The closing report is written from host records, not by the model.
- **Threads.** The `agent` tool starts child threads: a copy of the agent itself (optionally on another model or in a narrower mode), a read-only explorer, or a verifier. Threads message each other in XML envelopes whose headers the host writes.
- **Gateway.** Every tool call, including tools a project mounts, passes hooks, permission rules and an output bound.

```bash
pnpm --filter "lether..." build
```

```bash
pnpm --filter lether test
```
