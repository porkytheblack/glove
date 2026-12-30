# glove-core

## 4.14.0

### Minor Changes

- [#262](https://github.com/porkytheblack/glove/pull/262) [`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `compactIfFull()` on a built Glove compacts the conversation if its context was at the limit at the latest model request. It is for models that run a whole turn in one request, which never reach the point between tool steps where Glove's loop compacts.

  `runToolCall` takes `inTurn`, for the same models: a `deferred` tool they call is checked and acknowledged at once, and runs when Glove ends the turn.

## 4.13.0

### Minor Changes

- [#259](https://github.com/porkytheblack/glove/pull/259) [`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A tool can ask for permission on every call. So far a person's answer was kept for a tool and its input, and it also answered the same call when the agent made it again. With `rememberPermission: false` an answer counts for the one call it was given for: a payment that was allowed once is asked about the next time, and a no doesn't refuse it for good. It holds in the agent's loop and on a `RealtimeSession`, and for a decision that arrives late: the call that takes it uses it up. For runtimes that run an agent's tools themselves, `glove-core` exports `takePermission` and `keepPermission`.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Host tool calls: `glove.runToolCall({ name, input }, options)` runs one of the agent's tools outside the loop, for a button that carries a call out. It passes every check a call of the model's does (access, guards, permission, input, redaction), is reported to the subscribers, and returns the result without saving it to history. `approved: true` says the person has just agreed to this exact call, which counts as an unset permission given once and never gets past a denied one. `retries: 0` runs a tool that throws only once, and `authority` says who asked for the call when that isn't who the agent's actor names.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - New `glove-core/json-file`: one JSON value kept in a file, for the file store of a package. `new JsonFile(path).update((current) => ({ next, result }))` reads, changes and replaces it in one step that no other process can come between; a crash leaves the old value or the new one, never half of each.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Reply readers: take part of what the agent writes out of its reply before anyone reads it. `glove.addReplyReader(reader)` puts a reader ahead of every subscriber, so a voice pipeline, a chat and a server that forwards `text_delta` all get the text without it, and a line that could still turn out to belong to it is held back. A reader gets only what the agent says to the person: never its reasoning (a `<think>` block a model writes itself included), a tool result, a subagent's words or a compaction summary. It reads on across a reply that was cut off at the output limit, hears when a request is sent again, can tell the agent what came of what it wrote, and can send the model back in the same turn to put it right.

  History keeps each reply as the agent wrote it, with what was taken out marked on the message (`reply_parts`). `replyText(message, replace?)` gives a message as people read it, and can put a link where something stood, which never runs into the words next to it. `replyPieces(message)` gives its text and those places in order, for whoever draws it. `processRequest` returns the readable text. The first reader is `glove-terminals`, whose events (`terminal_draft`, `terminal_dropped`, `terminal_opened`, `terminal_changed`) are part of the subscriber events.

  `text_delta` carries `reasoning: true` for reasoning that `OpenAICompatAdapter` and `MimoAdapter` are set to include in the text.

- [#256](https://github.com/porkytheblack/glove/pull/256) [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool call guards: `glove.addToolCallGuard(guard)` applies a rule to every tool call, whichever tool it is for. The guard sees the tool, the arguments as the model wrote them and who the call runs for, and can refuse it with a message for the model. It is asked after the actor's access and before the permission gate, so a person is never asked to approve a call that would be refused anyway. `tool_use_refused` reports it with reason `guard`. Runtimes that run the agent's tools themselves can ask with `glove.guardToolCall(call)`. When a program that the agent wrote makes the call, `call.program` is true.

## 4.12.0

### Minor Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Compaction now runs when the context is nearly full, as documented, not when the conversation has spent that many tokens. The observer added every request's whole prompt and reply to one counter, so a context of 60k tokens reached a 100k limit on its second request. A coding session on a 1M-token model compacted 18 times while its context never passed about 75k, losing working detail each time.

  - The observer now decides on the latest request's prompt and reply (`Observer.getContextTokens()`, `Observer.recordContext()`). `getCurrentTokenConsumption()` and the store's `getTokenCount()` still count what was spent, for billing.
  - `ModelPromptResult.prompt_tokens` is the whole prompt, cached or not. The Anthropic, Anthropic-compatible and Bedrock adapters set it, since their `tokens_in` leaves cached tokens out (`wholePrompt()` adds them back). Other adapters' `tokens_in` is already the whole prompt.
  - `StoreAdapter` gains optional `getContextTokens()` and `setContextTokens()`, so a new process (a Foundry run) knows how full the context is before its first request. `MemoryStore` implements both. A store without them keeps the reading in memory, and the first request of a run measures it.
  - A summary cut off at the output limit is continued, and an empty one (a reasoning model can spend its whole output limit thinking) is asked for again. When three attempts write nothing, the summary keeps the person's latest requests and the agent's last words, instead of "No summary was generated" in place of the whole conversation.

  A request can now come from the host: `processRequest(request, signal, { from: "host" })` stores it with `framework_context: "host"`. The model reads it as usual, but whatever looks for what the person asked passes over it: compaction, `latestTrigger`, and glove-classifier's approval reviewer. Its text runs no `/hook` or `/skill`. When compaction runs during such a request, the summary carries the person's request word for word, then the host's note.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The built-in providers default to models that still exist. `createAdapter({ provider })` without a `model` failed on several of them, because the model had been shut down.

  | Provider     | Default now                          | Also in its list                                                                  |
  | ------------ | ------------------------------------ | --------------------------------------------------------------------------------- |
  | `anthropic`  | `claude-sonnet-5-6`                  | `claude-opus-5-6`, `claude-haiku-5-5`                                             |
  | `openrouter` | `anthropic/claude-sonnet-5.6`        | `anthropic/claude-opus-5.6`, `google/gemini-3.6-flash`, `google/gemini-3.8-flash` |
  | `vercel`     | `anthropic/claude-sonnet-5.6`        |                                                                                   |
  | `bedrock`    | `global.anthropic.claude-sonnet-5-6` | `global.anthropic.claude-opus-5-6`, `global.anthropic.claude-haiku-5-5`           |
  | `gemini`     | `gemini-3.6-flash`, as before        | `gemini-3.8-flash`                                                                |

  Models their provider has shut down are gone from the lists: Claude 3, 3.5 and 4, Gemini 2.5 (Vercel still serves 2.5 Pro), and on Bedrock also Llama 3.2 and Command R+. A model you pass yourself is sent as before.

  `AnthropicAdapter` and the `anthropic` provider now allow 16,000 output tokens per reply by default instead of 8,192. Current Claude models always think before they answer, and thinking counts toward that limit. Pass `maxTokens` to set your own.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Everything Glove writes into a conversation itself is now in tags, so the model can tell it from what a person or a tool said:

  - A compaction summary is `<conversation-summary note="…">…</conversation-summary>`. The request being worked on, word for word, is `<request note="…">`, and a host's note is `<host-note note="…">`.
  - Resolved inbox items are `<inbox status="resolved" count="N">`, with one `<item tag="…" resolved_at="…">` each. Pending blocking items are `<inbox status="pending" blocking="N" note="…">`.
  - A skill's injection is `<skill name="…">…</skill>`, for text and for content parts.

  New exports, for hosts that write their own: `frameworkBlock(tag, body, attrs)` and `frameworkTag(tag, attrs)` (attribute values are escaped), `compactionSummaryText(summary)`, `resolvedInboxText(items)` and `pendingBlockingInboxText(items)`.

  A prompt or test that matched the old bracketed wording (`[Conversation summary from compaction]`, `[Inbox: 1 item(s) resolved]`, `[Skill: name]`) needs updating. glove-realtime's session summaries and inbox texts use the same builders.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A reply cut off at the output token limit, or an empty one, no longer ends the turn as if it were the answer, a request the model declined is not asked again, and a dropped connection no longer fails the run.

  **Incomplete replies.** When a reply stops at the output token limit (`maxTokens`) without tool calls, or has no text and no tool calls at all, Glove sends the model back instead of ending the turn: at most twice per request (`maxContinuations` on the Glove config; 0 ends the turn with such a reply, as before). It adds a note in the events envelope (`<events>` with `source="glove"`, `framework_context: "event"`) that says what happened: the reply was cut off, so continue from where it stopped and put long content in files through tools; or the reply was empty. A UI that hides events does not show the note as something the person typed. The cut-off part stays in history and the continuation follows it; the turn's result joins the parts, so a host that reads the final message gets the whole answer. A blank assistant message is never saved, also when the turn ends with one: Anthropic and Bedrock reject it in every later request. Conversations saved with one by an earlier version can go on, because those adapters now leave it out. When a reply is cut off inside a tool call, that call does not run, even when its input parsed (the Anthropic SDK parses partial JSON); it gets an error result that tells the model the call was cut off and to send large content in smaller parts, and the turn goes on. Unparsed input on such a call is saved as `{}` so incomplete JSON is never sent back to a provider. Subscribers get `model_response_incomplete` (`reason`, `continued`, the provider's `stop_reason`, and `call_uid` for a cut-off call).

  **Declined replies.** Current Claude models can decline with HTTP 200, `stop_reason: "refusal"` and no content; OpenAI-compatible APIs say `content_filter`, Bedrock `content_filtered` or `guardrail_intervened`, GLM `sensitive`. Such a reply ends the turn at once, since asking the same again usually gets the same answer. Subscribers get `model_response_incomplete` with `reason: "declined"`, and the turn's result carries the `stop_reason` (`isDeclinedStop` reads it). None of its tool calls run, even complete ones: each gets an error `tool_use_result`. Nothing of the reply is kept in history or returned, because what was written before the refusal is incomplete; the exception is the message a Bedrock guardrail puts in the reply's place. The parent of a declined subagent gets an error that says so. A declined compaction summary goes straight to the summary Glove writes itself.

  Every built-in adapter now reports `stop_reason` and `output_limit_reached` on its `ModelPromptResult`. When an adapter does not, Glove reads the `stop_reason` from its `model_response` / `model_response_complete` event, and `isOutputLimitStop` recognises `length`, `max_tokens`, `MAX_TOKENS` and `max_output_tokens`. The result also carries the `request_id` of its request.

  **Transient errors.** A model request that fails on a dropped connection or stream (`fetch failed`, `terminated`, `socket hang up`, ECONNRESET, ETIMEDOUT, EPIPE, …), HTTP 408, 429 or 5xx, or an error event that broke off a stream (`overloaded_error`, AWS throttling) is sent again, twice by default with a 1 s, then 2 s wait (`modelRetries: number | { retries, delayMs }` on the Glove config; 0 turns it off). Compaction's summary request is retried too. An abort and any other 4xx are never retried. The OpenAI, Anthropic and AWS SDKs already retry a request that fails before its response starts; the built-in adapters mark those errors (`markRetriedByTransport`) so Glove does not retry them a second time, and a stream that breaks midway is Glove's to retry. Each attempt is its own request with its own `request_id`. Before a retry, every subscriber gets `model_request_retry` with the failed attempt's `request_id`, the text it streamed (`discarded_text`) and the tool calls it announced (`discarded_tool_calls`): a UI that adds up `text_delta` drops what it collected for that request, so the retried reply does not appear twice. New exports: `isDeclinedStop`, `isTransientModelError`, `markRetriedByTransport`, `isRetriedByTransport`, `isOutputLimitStop`, `outputLimitReached`, `ModelRetryOptions`.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Agents can act among other people: every tool call says which instance made it and who asked, tools can tell their owner's records from everyone else's, and Foundry can send out a scoped child of an agent that reports to its parent instead of escalating.

  glove-core:

  - `actor` on the Glove config (a value or a per-call function) gives each call `call.actor`: the acting instance, the instances it was sent out from, who asked (`person`, `instance`, `report` or `system`, and whether the words came from outside the owner's trust boundary), the mesh thread and the access dials for this tool.
  - Access dials: `read` and `write`, each `none`, `mine` or `all`, write never wider than read (`accessGrant`, `narrowAccess`). Tools declare `access: "read" | "write"`; Glove refuses a call when `read` is `none`, or `write` is `none` on a write.
  - `redact(result, { input, call })` on a tool filters every result before the model sees it. If it throws, the result is withheld.
  - `recordOwners` on the Glove config keeps who created each record: every record a successful call lists in `result.records` with `action: "created"` is claimed for the acting instance before `redact` runs, and the first claim wins. `MemoryRecordOwnerStore` is the in-memory store; any `{ claim, owners }` works. Tools ask with `await recordOwnershipOf(call, refs, stamps?)` (`mine`, `others` or `undetermined`) and decide with `canRead` and `canWrite`, so they need not stamp records themselves; `recordStamp` and `recordOwnership` remain for records that carry a stamp. A failed claim leaves the record undetermined, which narrows access.
  - `throw new ToolCallRefused(message)` refuses a call outside a partial grant; it is not retried.
  - A `tool_use_refused` event reports every refusal, with a reason: `permission`, `access`, `unavailable` or `tool`. A hidden tool still reads as one that does not exist.
  - Results can list the `records` they touched. `toolCallLedgerSubscriber(ledger)` writes one `ToolCallLedgerEntry` per call to a `ToolCallLedger`; `MemoryToolCallLedger` is a development store.

  glove-foundry:

  - `runtime.spawnChild(parentId, { access, memory?, instructions? })` makes a child instance: the same definition and installations, grants fixed as data, tools with no grant hidden. A child asks no one: a permission-gated call with no saved decision is denied. `runtime.setChildAccess` changes grants from the next run.
  - Everything under a child is held to its grants: a child's own child, or a durable worker it owns, runs with its own grants and those of every ancestor that is a child, the narrowest winning. Ancestor grants are read at each run, so lowering a child's grants lowers everything under it from the next run. Memory is the intersection of every such memory list, such runs ask no one for approval, and `actor.parents` lists the whole chain, nearest first.
  - A child reports with `glove_foundry_report`, and its refused calls are reported too, into the parent's shared inbox (topic `report`, marked `outside`). `runtime.listReports(parentId)` lists them. A parent run with pending reports gets no standing grants: its owner is asked again.
  - `mesh.link(self, peer)` on a definition limits what a peer's message can make an instance do.
  - MCP connections take per-tool `redact` rules.
  - Records are claimed automatically: `defineApplication({ recordOwners })` (default `MemoryRecordOwnerStore`) holds the claims, scoped by workspace, and `FileRecordOwnerStore({ file })` keeps them on disk. Claims made in a run go through the controller, which checks they are in the running agent's own name.
  - The typed client and REST API cover child instances, reports and the ledger: `client.spawnChild` (`POST /api/agent-instances/:id/children`), `client.setChildAccess` (`PUT /api/agent-instances/:id/child-access`), `client.reports` (`GET /api/agent-instances/:id/reports?status=`) and `client.ledger` (`GET /api/ledger`), each also under `/v1`.
  - `defineApplication({ ledger })` keeps one row per tool call: `runtime.listLedger`, `client.ledger`, `GET /api/ledger` (and `/v1/ledger`), and "Tool calls" on an instance's page in the inspector. Reading the ledger waits for rows still being written, so a run's calls are there as soon as it has finished.

  glove-mcp: bridged tools are marked `read` when the server sets `readOnlyHint`, and `write` otherwise. A server can report the records a call touched as `structuredContent.records` (`[{ app?, id, action? }]`); the bridge passes well-formed ones on as `result.records`, so records an MCP tool creates are claimed like any other.

- [#253](https://github.com/porkytheblack/glove/pull/253) [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f) Thanks [@porkytheblack](https://github.com/porkytheblack)! - A `/name` directive can carry one namespace, `/plugin:name`, as Claude Code names a plugin's commands. A skill or hook registered as `plugin:name` binds to it; text like `/review:` or `/a:b:c` still stays as written.

### Patch Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4) Thanks [@porkytheblack](https://github.com/porkytheblack)! - The MiMo adapter now runs tool calls MiMo writes out as text instead of leaving them in the reply. When MiMo calls a tool in its own syntax (`<tool_call><function=…><parameter=…>`, or the JSON form) rather than through `tool_calls`, as it does for a tool that wasn't offered, nothing ran before, and the model went on to describe results it never got. Now each complete call becomes a real tool call, its values typed by the tool's schema. An offered tool runs, and an unknown one gets core's "No tool called … exists" error. The reply keeps only its text before the first call, and the stream never shows the written-out call. A call cut off before it closed is left as text and never run.

## 4.11.0

### Minor Changes

- [#249](https://github.com/porkytheblack/glove/pull/249) [`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool calls have a uid that Glove works with, issued by an id source you choose, and a tool is told which call it is running for.

  Until now the only id on a tool call was the provider's. Some providers repeat theirs from turn to turn, some calls have none, and a tool was never given either. Anything stored outside the turn, such as an approval or a confirmation, could only be tied to its call by guessing, for example by comparing timestamps.

  - **glove-core**: every call gets `ToolCall.uid` when the model makes it. It is never sent to a provider and is saved with the call, so it is the same after a restart. The result carries it as `ToolResult.call_uid`, and the `tool_use`, `tool_use_start`, `tool_use_deferred`, `tool_use_result` and subagent events carry it too. A tool receives a `ToolCallContext` (`{ uid, id?, name }`) as the last argument of `do` / `Tool.run`, and so does a `requiresPermission` function. A permission request's input has `toolCallUid`. The uid is the same across retries of a `do` that throws, across a deferred permission's suspend and resume, and for a deferred tool run at the end of the turn. Calls and results are paired by uid, so a provider that reuses its ids no longer confuses a queued or waiting call with a later one. History saved by older versions has no uids and is still matched by provider id.
  - **glove-core, where the uid comes from**: Glove asks a `ToolCallIdAdapter` (`{ newToolCallUid(call) }`, sync or async) once per call and manages the rest. The source is `toolCallIds` on the Glove config when given; else the store, when it implements the new optional `StoreAdapter.newToolCallUid`; else `defaultToolCallIds`, a random `tc_…` value that needs no storage and works in a browser and in Node. The built agent exposes the resolved source as `agent.toolCallIds`. A slow source does not reorder streamed events, and a source that fails fails the request before any tool runs. New exports: `ToolCallIdAdapter`, `ToolCallSeed`, `ToolCallContext`, `defaultToolCallIds`, `resolveToolCallIds`, `issueToolCallUid`, `identifyToolCalls`, `toolCallContext`, `toolResultAnswers`.
  - **glove-react**: `toolCallIds` on `useGlove` and `GloveClient`, and a `newToolCallUid` action on `createRemoteStore` so a backend can issue the ids. `ToolConfig.do` and `defineTool`'s `do` are typed with the arguments after `display` that a core tool gets (`glove`, `signal`, `selection`, `call`), and tools with a `render` now receive them as well. A timeline tool entry has `uid`, and results are matched to entries by it.
  - **glove-foundry**: `toolCallIds` on `defineAgent` and `defineApplication`, a factory given the definition, agent, conversation and workspace ids; without either, a conversation store that implements `newToolCallUid` issues the ids. An approval carries `toolCallUid`, the same value the tool gets as `call.uid` when it runs, in the same process or after a restart. Subagents use their parent's source unless their own store issues ids. Workbench and REPL tool runs get a `call` from the same source, and request traces carry the uid.
  - **glove-realtime**: tools are told their call, the stored call, its result and the events share its uid, and a permission policy function receives it as `request.call`. Uids come from the agent's id source; if it fails the provider is still answered and the tool does not run.
  - **glove-voice-s2s**: `RealtimeAgent` passes each tool its call from the agent's id source, and a deferred call keeps it until it runs.
  - **glove-mcp**: the discovery subagent uses its parent's tool call id source unless its own store issues ids.

## 4.10.0

### Minor Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Deferred tools: fold a tool with `deferred: true` and its `do` runs when the turn ends instead of when the model calls it — for actions that must come after the reply, such as ending a call. The call's permission and input are checked when the model makes it, and the model is answered with an acknowledgement (a `ToolResult` with `deferred: true`) so it can finish its reply. Queued calls run in order after the final response, before `turn_end` and before `processRequest` resolves. What each did is saved to history as a `framework_context: "deferred_tools"` message (`deferred_tool_results` for hosts, escaped text for the model), so the next turn knows. A turn that is aborted or fails drops its queued calls and records that they did not run; a turn suspended at a deferred permission keeps them for `resumeToolCalls`, across a restart too. New `tool_use_deferred` event; a deferred call's `tool_use_start` and `tool_use_result` arrive when it runs. `addDeferredToolGate(gate)` on the runnable holds queued calls until a host says the reply has been delivered (a stream flushed, speech played); an abort while a gate waits drops the calls and the turn keeps its reply. `Executor.executeToolStack` takes a `deferral` argument (`{ queue }` to collect deferred calls, `{ settling: true }` to run collected ones); callers that omit it run deferred tools at once, as before. `deferredToolAcknowledgement` and `deferredToolResultsMessage` are exported for runtimes that run tools themselves.

### Patch Changes

- [#243](https://github.com/porkytheblack/glove/pull/243) [`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Deferred tools: close the gaps a review found before the first release.

  - **glove-core**: a queue rebuilt from history after a restart leaves out calls that already have a recorded outcome, so one cannot run twice. A suspended turn that is abandoned after a restart still gets its "did not run" report. A queued call is refused if its tool was replaced (`replaceTools`) after it was acknowledged, since the check it passed was for the old tool.
  - **glove-voice**: if the reply's speech synthesis fails, the calls waiting on it are dropped instead of running after a goodbye nobody heard.
  - **glove-realtime**: queued calls wait for the response to end (not only its speech), are dropped when that response fails, are not queued until their acknowledgement is ready to send, keep the order the model made them in, and stop when a call ahead of them ends the session.
  - **glove-voice-s2s**: queued batches run one at a time, in order, and an interruption or `stop()` while one call runs drops the calls behind it.

## 4.9.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `model` and `compaction_config` take the value or a sync function that returns it. A model function is called before every model request (each turn, each step between tools, and compaction's summary request), and its adapter is given the system prompt first. `setModel` takes either form, and `glove.model` returns the function's current answer. A compaction config function is called each time a setting is read; `Observer` accepts one in place of the instructions and limits, and its setters still win. New exported types: `ModelSource`, `CompactionConfig`, `CompactionConfigSource`.

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Make `displayManager` optional in the Glove config: omitted, the agent gets a new `DisplayManager`. Rename the `Displaymanager` class to `DisplayManager`; the old name stays exported as a deprecated alias.

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Choose the tools each model request is offered. A folded tool's `include(tool, { messages, tools, signal })` decides whether it is offered, checked before every model call. A `group` (`ToolGroup`: `include` asked per tool, `filter` once over the set) selects a set of tools together — mounters build one from their options. `filterTools(filter)` on the builder narrows the whole surface last. A tool left out of a request is refused if the model calls it from that request's response. Each tool call also receives the selection context its request chose tools with, as `do`'s fifth argument (`Tool.run`'s fourth), so a tool can decide what it exposes per request. `glove.selectTools(tools, context)` runs the same selection over any list of tools, registered or not.

### Patch Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Gloves sharing one model adapter no longer send each other's system prompt. An adapter holds one prompt, and Glove used to set it only at construction and on `setSystemPrompt`, so a subagent built on its parent's adapter overwrote the parent's prompt, and concurrent runs on one adapter could swap prompts. Glove now gives the adapter its own prompt immediately before every request. Custom adapters must read the prompt synchronously when `prompt()` is called, before the first `await`, as the built-in adapters do.

## 4.8.0

### Minor Changes

- [#224](https://github.com/porkytheblack/glove/pull/224) [`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Subscribers see more of what an agent does, so an inspector can draw it without guessing:

  - `turn_start` and `turn_end` bracket every turn: a request, queued events waking the agent, or a resumed tool step (`trigger`). `turn_end` has the status (`success`, `error`, `aborted`, or `suspended` at a deferred permission) and the duration. A subagent's turns arrive inside its parent's.
  - `tool_use_start` fires when a tool actually starts running, after the calls ahead of it, its permission check and its input validation. `waited_ms` is how long the permission check and validation took, including waiting on a person. `tool_use` still fires when the model asks for the call.
  - `text_delta`, `tool_use`, `model_response` and `model_response_complete` carry the `request_id` of the model request they belong to, for every subscriber.
  - `subagent_invoked` and `subagent_completed` carry the `call_id` of the `glove_invoke_subagent` call that ran the subagent.
  - `inbox_injected` reports resolved inbox items being saved to history (`ids`, `tags`, and `phase`: before a request's message or at a tool-step boundary).
  - `event_received` has a `preview`: the start of the event's text, with media named.

## 4.7.0

### Minor Changes

- [#200](https://github.com/porkytheblack/glove/pull/200) [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Glove reports what each model call is sent. Every call to the model adapter now emits two subscriber events:

  - `model_request` carries `request_id`, `model`, `purpose` (`"turn"` or `"compaction"`), `system_prompt`, `messages` and `tools` (name, description and JSON Schema). These are exactly what the adapter receives, after tool-result summaries, with runtime context at the tail.
  - `model_request_end` carries the same `request_id`, `duration_ms`, `status` (`success`, `error` or `aborted`), `error`, the response `messages` and the token counts. A failed call still ends its request, and the model's own error is the one that is thrown.

  Both carry the whole conversation on every call. So they go only to subscribers that set `modelRequests: true`, and a subscriber that forwards every event to a socket or a log doesn't start sending prompts. The arrays are the request's own: read them, don't change them. `ModelRequestTool` is exported.

- [#222](https://github.com/porkytheblack/glove/pull/222) [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Durable, resumable approvals.

  **glove-core.** A permission prompt can be deferred. A display manager that will not decide now throws `ToolPermissionDeferred` from `pushAndWait`. The turn stops at that tool call: calls before it in the same step keep their results, and no result is recorded for it or the calls after it. The request rejects with `TurnSuspended` (`deferral`, `completed`, `pending`). `glove.resumeToolCalls(signal?)` carries the turn on later: it runs the calls left without a result, with the decision the host saved through `store.setPermission`, then continues the loop. It returns `undefined` when the latest tool step has nothing pending or the conversation moved on. `Agent.pendingToolCalls()` reports what a resume would run. The permission prompt's input now includes `toolCallId`. `isToolPermissionDeferred` and `isTurnSuspended` work across copies of glove-core.

  **glove-foundry.** Approvals are stored and outlive the run that asked.

  - The data adapter keeps them: `putApproval`, `getApproval` and `listApprovals` (optional). `FileFoundryDataAdapter` and `MemoryFoundryDataAdapter` implement them. With these and the event journal, approvals are durable.
  - The run waits `approvals.waitMs` (60 s by default) for a decision. If nobody decides, it suspends at that call: the run ends with `status: "suspended"` and `suspension: { kind: "approval", approvalId, toolName }`, and the conversation is free. The approval stays open for `approvals.expiresAfterMs` (7 days by default), through restarts.
  - A decision made after the run suspended goes to the conversation as a durable event. The run that takes it resumes the turn at the waiting call: approved, it runs and its real result is saved; denied, it is refused. If the conversation moved on, the decision arrives as an event and the agent may call the tool again with the same input, which then runs or is refused without asking. A decision delivered twice does not run the call twice.
  - Every approval has an address. `GET /api/approvals/:id` and `GET /v1/approvals/:id` return one; `client.approval(id)` reads it; the inspector shows it at `/approvals/:id`. `defineApplication({ approvals: { url } })` gives each approval a page in your app, kept as `approval.url`, so a message or an email can link straight to it.
  - Cancelling or steering the run that asked cancels its open approvals. After a restart, open approvals are marked suspended and decisions not yet handed back are delivered.
  - New fields on `FoundryApproval`: `toolCallId`, `url`, `suspendedAt`, `resumedAt`, `resumeRunId`, `settledInRun`. New events: `agent.foundry.approval.suspended`, `approval.resumed`.

  Behaviour change: with the bundled adapters, an approval nobody answers no longer expires after 5 minutes with the call refused. The run suspends after 60 s and the approval stays open for 7 days. Set `approvals: { waitMs, expiresAfterMs }` to change either. A custom adapter without the approval methods keeps the old behaviour.

### Patch Changes

- [#200](https://github.com/porkytheblack/glove/pull/200) [`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Compaction partway through a request keeps the request. The model sees nothing from before a compaction summary. So when compaction ran between a request's model calls, the request survived only as the summary's retelling of it, and a model could answer as if it had lost the thread. The summary now ends with the request, word for word. `Observer.runCompactionNow(current?)` and `tryCompaction(current?)` take it, and the agent loop passes the request it is working on. A compaction between requests is unchanged, and the request is still stored once, so a chat shows it once.

## 4.6.0

### Minor Changes

- [#218](https://github.com/porkytheblack/glove/pull/218) [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add owned durable subagents to defineAgent, with reusable definitions, explicit memory/tool/app inheritance, restricted app views, persistent two-way messaging, and delegation to durable workers. Add worker inspection, archive/resume/purge APIs, ownership-aware cleanup, and per-definition run time and concurrency limits.

  Route messages, task starts, and task updates through a shared durable event journal with explicit agent/conversation targeting, wake/defer/expiry policies, restart recovery and retained deduplication receipts. Deliver through native runtime events without mesh inboxes; add an awaited Glove processEvents turn for durable hosts.

  Preserve events cancelled before history persistence, and route deliveries and acknowledgment tracking through the final runnable returned by a custom build.

### Patch Changes

- [#218](https://github.com/porkytheblack/glove/pull/218) [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Normalize object-union tool schemas at OpenAI-compatible and OpenAI realtime provider boundaries. Preserve common root fields and constraints when merging branch properties into an object-shaped wire schema, including keys allowed by branch patternProperties, while retaining the original Zod discriminated-union validation in the executor. Custom realtime adapters keep the original schema; raw JSON Schema tools retain their existing pass-through validation behavior. This fixes OpenAI rejecting built-in Foundry tools such as schedule management.

## 4.5.0

### Minor Changes

- [#210](https://github.com/porkytheblack/glove/pull/210) [`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Runnable members for runtimes that drive an agent without `processRequest`, such as realtime sessions:

  - `prepareTurn(signal?)` is now public on `IGloveRunnable`. It runs the turn preparers (`addTurnPreparer`) on demand, so another runtime can run the same preparation (goal recovery, form preparation) at its own turn boundaries.
  - `notifySubscribers(type, data)` delivers an event to the subscribers added with `addSubscriber`. Activity from another runtime, such as tool calls, transcripts and usage, then reaches the same subscribers a text turn does.
  - `holdTurns({ signal?, onEvent? })` waits for the turns ahead and then holds the turn queue until `release()`. While it is held, requests and event wakes wait, and `emitEvent` queues events for the holder (`onEvent` hears each one) instead of waking the model. The returned `TurnHold` has `takeEvents(phase?)`, which returns the queued events as one formatted message, and `historyContext(signal?)`, which returns the `delivery: "history"` context a request would save, so the holding runtime can save it where it keeps the conversation. `release()` resolves once the queue is free.

## 4.4.0

### Minor Changes

- [#211](https://github.com/porkytheblack/glove/pull/211) [`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Context delivery modes, spontaneous events, and prompt-cache breakpoints that skip transient context.

  - `addContextProvider(provider, { delivery, key })`. `"iteration"` (the default, unchanged) re-reads a provider before every model call and appends it at the input tail. `"request"` reads it once per request and freezes it just before the request's message, so the input is identical on every tool step. `"history"` saves it to history before the request's message, only when its value differs from the one it saved last. Saved values are wrapped in `<context key="…">`, which is how the last one is found again with any store. A provider that goes empty saves a `status="cleared"` marker once, and a value hidden by compaction is saved again. Text only. `getRuntimeContext(signal?, delivery?)` can read one kind.
  - `emitEvent({ id, source, kind?, content, whenIdle?, expiresAt?, metadata? })` delivers what third parties report (another agent, a webhook, an app). While a turn runs, the event joins at the next tool-step boundary and is saved once after the tool results. While idle, the event policy wakes the agent (the event becomes the message of a turn of its own), defers it to just before the user's next message, or drops it. `notifyUserActivity()` tells the default policy the user is present, which makes it defer; deferred events wake the agent after `deferTimeoutMs` (60 s). Ids de-duplicate and `expiresAt` drops stale events. Events are rendered as escaped `<events><event …>` XML that labels them as external information. `new Glove({ events: { queue, policy, formatter, userActivityWindowMs, deferTimeoutMs } })` replaces any part; `MemoryEventQueue`, `defaultEventPolicy` and `defaultEventFormatter` are exported. Subscribers get `event_received`, `event_injected`, `event_dropped` and `event_wake_failed`.
  - Turns run one at a time. Concurrent `processRequest` calls and event wakes queue in order, and a queued request can be aborted while it waits. Calling `processRequest` on the same Glove from inside one of its own tools now waits on itself.
  - Inbox items resolved while the loop runs join at the next tool-step boundary instead of waiting for the next request.
  - `Message.transient` marks model-only input (runtime snapshots, the blocking-inbox reminder). `promptCacheAnchors(messages)` picks the blocks that should carry conversation cache breakpoints. The Anthropic, Anthropic-compatible and Bedrock adapters now place them on the last saved block, plus one before request-frozen context, never on a transient one; before, the breakpoint sat on the runtime snapshot, so no later request could reuse the conversation cache. OpenAI-compatible and OpenRouter adapters skip the latest-turn breakpoint when that turn is transient (`applyOpenAICacheControl` takes a `latestTurn` argument).
  - `addTurnPreparer(prepare)` runs work inside the turn queue before every request and every event wake (a throw fails that turn). Pre-turn work belongs here rather than in a `processRequest` wrapper, which wakes bypass.
  - `requiresPermission` predicates may be async: `(input) => boolean | Promise<boolean>` is awaited. Synchronous predicates work as before.
  - `AgentFrameworkHooks` is the new optional seventh argument of `Agent`.

### Patch Changes

- [#195](https://github.com/porkytheblack/glove/pull/195) [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Register `glove_post_to_inbox` when the store implements the inbox.

  The docs, the agent skills and the coffee example have long said that a store with `getInboxItems`, `addInboxItem`, `updateInboxItem` and `getResolvedInboxItems` gives the agent the `glove_post_to_inbox` tool, the way task methods give it `glove_update_tasks`. Glove never registered it: `createInboxTool` was exported but nothing called it, so the model could not post inbox items. A Glove whose store implements all four methods (`MemoryStore` does) now registers the tool on construction and rebinds it to the store passed to `build`, exactly as the task tool does. Agents whose stores lack any of the four are unchanged.

  Also corrects the Anthropic Haiku 3.5 id in the provider registry's model list (`claude-3-5-haiku-20241022`).

## 4.3.0

### Minor Changes

- [#186](https://github.com/porkytheblack/glove/pull/186) [`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add the Vercel AI Gateway as a built-in provider. `createAdapter({ provider: "vercel", model: "anthropic/claude-sonnet-4" })` and `createChatHandler({ provider: "vercel" })` route through `https://ai-gateway.vercel.sh/v1` using `AI_GATEWAY_API_KEY`. Inside a Vercel deployment they fall back to the `VERCEL_OIDC_TOKEN` that Vercel injects. With `cache` enabled, `cache_control` breakpoints are placed at the message level, the shape the gateway documents, so they reach Anthropic models upstream.

  `ProviderDef` gains an optional `fallbackEnvVars` list, and the new `resolveProviderApiKey(def)` helper reads `envVar` first, then each fallback in order.

## 4.2.0

### Minor Changes

- [#184](https://github.com/porkytheblack/glove/pull/184) [`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Add adapter-backed browser scripting and persistent sandbox mounts, with Station 3 as the first backend. These optional capabilities use the existing mount approach without adding browser, sandbox or Station dependencies to glove-core. Foundry adds generic mount cleanup registration and moves agent jobs into a separate managed Station daemon process. Foundry requires Node 22+; the capability mount entrypoint remains portable. The daemon remains local and managed by Foundry; external browser/sandbox workers retain their own lifecycles.

  Add retained browser scopes, a portable UTF-8 sandbox writeText operation, and a general-purpose Foundry Operator example with real browser/server verification and illustrated site documentation.

  Runtime context providers now accept portable native content parts as well as text. Browser mounts use this transient channel without accepting or replacing the agent model; media bytes and URLs are omitted from runtime-context telemetry.

  Add optional application-level stationDaemon configuration. The managed Station can host browser and sandbox provider adapters alongside agent jobs, with one resource factory per daemon, private connection delivery, and startup/shutdown cleanup. Operator now uses this single-instance path.

  Serialize scheduled activation transitions across daemon acknowledgements and asynchronous storage so pause, update and cancellation cannot be overwritten by stale dispatch or completion writes.

## 4.1.0

### Minor Changes

- [#176](https://github.com/porkytheblack/glove/pull/176) [`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Integrate Foundry's production application controls with the current core runtime-context and multimodal contracts. Add durable single-host Foundry data, authoritative conversation transcripts, adapter-owned HTTP authorization, expiring tool approvals, interrupt-and-restart steering, and bounded programmatic tool composition. Preserve message-aware assembly, schedules, sleep, native working environments, and voice host boundaries.

  Add first-class lazy goals, facts, forms and native context-provider fields with typed execution handles, conversation/instance scoping, opt-in shared preparation, and metadata-only inspector progress. Extend the SQLite bundle with durable native goal/form adapters and independently committed fact saves protected by process-death-safe SQLite locks. Add guided-intake documentation and restart/concurrency tests.

  Require Station 2.3.0 or newer for completed-worker drain and cancellation escalation fixes. Add a real-process regression for leaked handles and cancellation.

  Add a Clack-based interactive project initializer with target, starter and package-manager choices, a review before writing files, cancellation and optional dependency installation. Preserve non-interactive automation with explicit flags. Require Node 20.12+ for the initializer (Node 22.13+ recommended for SQLite memory). Resolve scaffold versions against the installed workspace instead of obsolete fallback majors. Expand the package and starter READMEs and the documentation site's setup wizard and CLI reference.

  Add opt-in `glove-memory/sqlite` durable entity, episodic, resource and pinned-context adapters for Node 22.13+ with isolated namespaces, transactional writes, cross-process reads and corruption checks. Existing browser-safe entry points remain unchanged.

  Add MCP stdio transport, tool allowlists, sanitized resources and prompts, bounded timeouts, lease-safe child recycling, live tool refresh and deactivation cleanup. Core tool-registry updates are atomic; Gemini compatibility retains provider thought signatures across tool turns. REPL workflow frames remain bounded and capability-selected.

## 4.0.0

### Major Changes

- **Breaking:** custom `IGloveRunnable` implementations must provide `addContextProvider` and `getRuntimeContext`; custom `IGloveBuilder` implementations must provide `addContextProvider`. Standard `Glove` implements these methods. Exhaustive subscriber-event handlers must account for the new `runtime_context` event.

- Keep changing memory state out of system prompts. Core now resolves live context providers at the model-input tail before each iteration and exposes their snapshots to tracing. Goals, forms, and pinned context use these transient snapshots without changing saved conversation history. Realtime voice injects changed snapshots silently at startup and after tools, with explicit refresh for external changes.

### Patch Changes

- Preserve real user-turn boundaries when runtime context, inbox reminders, skills, or compaction markers are present. Keep current-turn tool results full, append pending reminders after complete tool-result bundles, and preserve structured image/video content when adjacent user messages are merged by OpenAI-compatible, OpenRouter, and MiMo adapters.

## 3.7.1

### Patch Changes

- e6210d0: Automatically register glove_update_tasks for task-capable stores so downstream agents can use built-in task management. Rebind the tool when build supplies a store and document automatic and low-level usage.

## 3.7.0

### Minor Changes

- [#157](https://github.com/porkytheblack/glove/pull/157) [`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Introduce Glove Foundry, the Effect-native, file-routed framework for typed and observable agent applications.

  - Publish the first `glove-foundry` release with composable code definitions, persisted instances, context-aware lazy assembly, applications and transmissions, dynamic playbooks and schedules, conversations, agent working environments, multi-agent composition, and the Foundry inspection workbench.
  - Add Gemini native image generation and editing to `glove-image`.
  - Refresh the Gemini model catalogue in `glove-core`.
  - Move Gemini Live runtime text onto the realtime input protocol and update its default live model.
  - Deprecate the Glovebox package family in favor of Glove Foundry. Existing Glovebox deployments remain supported as a legacy compatibility surface, while new agent runtimes should use Foundry.

### Patch Changes

- [#166](https://github.com/porkytheblack/glove/pull/166) [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Support OpenRouter-native video content in model requests and preserve fitted image dimensions in OpenRouter image generation, enabling identity-aware video generation and review workflows.

## 3.6.0

### Minor Changes

- [#67](https://github.com/porkytheblack/glove/pull/67) [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Run a Glove agent on a realtime speech-to-speech model, with the tools you already wrote.

  **glove-core** exposes `IGloveRunnable.tools` — the registry, read-only, readable _without_ running the loop. That is the enabling change: some runtimes own the agent loop themselves and cannot hand it to Glove, so they need the schemas up front to configure a session and then execute each call back through the same `Tool.run`. Also serves anything else wanting the surface without the loop — exporting over MCP, generating docs, auditing permissions.

  **glove-voice-s2s** gains `RealtimeAgent`, which takes a built Glove and an `S2SAdapter` and wires them together: the agent's system prompt becomes the session instructions, its tools become the provider's function declarations (via the same `getToolJsonSchema` every model adapter uses), and each tool call is validated against the tool's own zod schema and executed through its real implementation. One definition, two runtimes.

  It is a wrapper rather than a `ModelAdapter`, deliberately. Every other model in glove-core is a function — messages in, messages out, Glove owns the loop. A realtime model owns that loop itself: it listens continuously, decides on its own when you stopped talking, emits tool calls mid-utterance, and keeps conversation state provider-side. Dressing that up as a `ModelAdapter` would be a lie about who is driving.

  The adapter contract is now transport-neutral. Adapters declare `mode`:

  - `device` — opens the microphone and plays the reply itself. Browser-only, least code at the call site. `OpenAIRealtimeAdapter` (WebRTC) is this, and now refuses `sendAudio` loudly rather than accepting PCM it would never transmit.
  - `transport` — moves PCM and nothing else. Runs in Node and the browser, and is the only mode a server-hosted room or phone bridge can use, because there is no microphone in the process.

  New `GeminiLiveAdapter` is transport-mode over a plain WebSocket. Note its asymmetric rates — 16 kHz in, 24 kHz out — both declared on the adapter so hosts resample instead of guessing; get it wrong and the agent sounds drunk in one direction and like a chipmunk in the other.

  Also a conformance suite (`runConformance`) every adapter must pass against a fake socket: event mapping, tool-call round trips, PCM handling, teardown. That is what makes "swap the provider" a claim rather than a hope, since the adapters share no code. It cannot verify that a provider _accepts_ the frames an adapter sends — only a live call proves that.

### Patch Changes

- [#96](https://github.com/porkytheblack/glove/pull/96) [`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Two dead-end errors now name the way out

  **An unknown tool name lists the real ones.** `No tool called ask_user exists.` was the whole message. A model that guessed a plausible name had nothing to correct towards, and the observed behaviour was three identical guesses before abandoning the capability. It now adds a near-match suggestion where the names overlap, and the list of tools that do exist.

  **A script's syntax error says where it is.** `syntax error: Unexpected identifier 'the'` sent the author searching a file for a common word. V8 puts the line, the source and a caret in the stack rather than the message; those three lines are now included, so an unterminated comment is visible instead of deduced.

- Report the exact model-token consumption for a compaction request on the
  `compaction_end` subscriber event, including provider-reported prompt-cache
  reads and writes. Consumers no longer need to infer compaction usage from the
  cumulative pre-compaction context counter, which can double-count earlier
  requests when used for billing.

- [#143](https://github.com/porkytheblack/glove/pull/143) [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb) Thanks [@claude](https://github.com/apps/claude)! - A session manager, the tree inside `defineTools` capabilities, and one pair of field names for tool events

  **`createSessionManager`** — the registry every host of this package was writing by hand, with the bug it ships with. `createWorkingEnvironment` is async, so `if (!map.has(id)) map.set(id, await create(id))` builds two environments for two requests that arrive together: one is orphaned with its worker thread alive and its `close()` never called, and the two requests act on different trees. Nothing throws. The manager memoizes the _promise_, so concurrent callers share one create; a create that rejects is not remembered, so a transient failure does not pin that id to an error for the life of the process.

  ```ts
  const sessions = createSessionManager({
    globalKey: "__deskSessions", // survives a dev server's module reload
    idleMs: 30 * 60_000,
    max: 50,
    create: (id) => buildSession(id),
    dispose: (s) => s.env.close(),
  });

  const session = await sessions.get(id);
  void sessions.reap(); // safe to call from every route, concurrently
  ```

  Eviction by idle window, absolute age, and capacity (least-recently-used first). `sessions.hold(id)` pins a session for the length of a turn — a turn can spend four minutes inside one `run_script`, and an idle sweep that fires in the middle closes the worker pool under the running script. `reap()` shares an in-flight sweep rather than starting a second, so a session can never be disposed twice.

  **`ToolFnContext.fs`** — `defineTools` capabilities now receive the guarded tree, matched to their call context. A capability that needs the tree ("answer a question about this image", "post this file") previously forced the host into a mutable `{ current?: env }` holder filled after `createWorkingEnvironment` resolved, because the module has to appear in `stdlib` before the environment exists. The write-time-validation refusal is unchanged and deliberately so: the reason was never the filesystem, it is the effect on the other side.

  **glove-core: `tool_use_result` also carries `id` and `name`.** A tool call arrives as `{ id, name }` and its result carried only `{ call_id, tool_name }`, so a UI keyed on `id` throughout recorded the calls, never matched the results, and showed every tool spinning forever — with nothing thrown anywhere. **Both spellings are emitted**; `id`/`name` are the pair to prefer because they match `tool_use`, and `call_id`/`tool_name` are neither removed nor deprecated — they are the field names of the persisted `ToolResult`, which is what a store replays from. The alias is added to the event payload only; the stored `ToolResult` shape is untouched. `duration_ms`, always emitted, is now declared on the event type too.

  **A hosting recipe** in the README covers the registry, eviction and the turn you must not evict, streaming a turn to a browser (the field-name trap, and why an error display should prefer `data` over `message`), collision-safe uploads with per-file errors, and handing deliverables over.

- [#131](https://github.com/porkytheblack/glove/pull/131) [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad) Thanks [@claude](https://github.com/apps/claude)! - A telemetry seam, and a way for adapters to let go of what they hold.

  - **`onVerb({ name, ok, durationMs, mutated })`** — per-verb timing, and a reliable answer to "did the tree change". `mutated` is measured rather than inferred from the verb's name: the hand-maintained list both examples kept drifts when a verb is added, ignores `toolsWithPrefix` entirely, and cannot tell a `run_script` that wrote a file from one that only read.
  - **`EnvTool.mutates`** carries the static answer, so a host never needs its own list.
  - **`env.counters`** — live `limitHits`, `spillovers` and `mutations` for a dashboard.
  - **`tool_use_result` carries `duration_ms`** (glove-core), so per-tool latency needs no wrapper around every folded tool.
  - **`StdlibAdapter.close()`**, awaited by `env.close()` after the worker pool is down. `env:motion` keeps a browser warm between renders; without this the only ways it came back were an idle timer or process exit, so a host closing fifty environments in a loop held fifty browsers. A `close` that throws is reported through `execution.onWarning` and does not fail the shutdown.

  Fixes a defect found while testing the counters: the spillover path refused its own write on a small `maxFileBytes`. It truncated to exactly the cap and then appended its marker, and counted both in characters against a cap measured in bytes (`…` alone is three). The model was told its output was too big to show _and_ too big to save — the one outcome spillover exists to prevent.
