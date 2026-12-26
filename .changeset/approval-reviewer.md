---
"glove-classifier": minor
---

New `glove-classifier/approvals`: an approval reviewer that answers permission-gated tool calls for the person and escalates the ones they should see.

`approvalReviewer({ classifier, decider?, escalateAlways?, maxRisk?, escalateKinds?, confidence?, timeoutMs? })` decides in three stages. First, the host's floors (`escalateAlways`) send a call straight to the person without asking any model. Next, a classifier rates the call's risk and whether it plainly serves what the person asked; a clearly low-risk, asked-for call continues and a clearly high-risk, unasked one escalates. Last, a decider reads the conversation and settles everything in between.

`maxRisk` is the highest chance of high risk at which a call may still run without the person. `escalateKinds` names kinds of call the person always decides, each described in words the classifier judges a call by; the first look asks about each kind in the same model call, and the review reports the kind that escalated a call (`kind`) and the chance of each (`kinds`).

The decider reads a `conversationDigest()`: the person's own messages, which are the only authority, and the agent's replies and tool calls with their outcomes. It never reads tool output, where injected instructions live. A model error, a timeout or an answer below `confidence` (default 0.8) escalates. `reviewedTool()` and `reviewedTools()` put a reviewer in front of a tool's `requiresPermission`. Pass the store, and a call the person already decided (a resumed approval) keeps their decision instead of being reviewed again. A call is reviewed only in a turn that runs on the person's own words. When `call.actor` says the turn runs on words from outside their trust boundary, on a child instance's report, on another agent's message or an event, or that it started on its own (a schedule, a wake, a spawn, a background task), the call asks as it would without a reviewer. An agent can set a schedule and write its message itself, so the reviewer never takes one for the person's words, in later turns either.
