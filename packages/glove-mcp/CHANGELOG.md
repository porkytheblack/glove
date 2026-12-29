# glove-mcp

## 2.0.1

### Patch Changes

- Updated dependencies [[`c3bc244`](https://github.com/porkytheblack/glove/commit/c3bc2441d9a19327193577585470969640518290)]:
  - glove-core@4.14.0

## 2.0.0

### Major Changes

- [#255](https://github.com/porkytheblack/glove/pull/255) [`18d1c8b`](https://github.com/porkytheblack/glove/commit/18d1c8ba42bea32f1ac1f69a99530610d777c7a4) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `runMcpOAuth` is gone, with its types `RunMcpOAuthOptions`, `RunMcpOAuthResult`, `PreRegisteredClient` and `McpOAuthVerify`. It wasn't safe with a server you don't trust:

  - It opened the sign-in page with a shell command that had the page's address in it. The address comes from the MCP server, so a server could put commands of its own there, and your computer ran them.
  - It read the `state` that came back from the sign-in, but never compared it with the one it had sent. Any page in your browser could end the sign-in with a code of its own, and leave you connected to somebody else's account.

  Stop using it in earlier versions too. The MCP SDK's `auth()` runs the same flow, and `McpOAuthProvider`, `buildClientMetadata`, `FsOAuthStore` and `MemoryOAuthStore` stay and work with it: `glove-mcp`'s README shows the two steps for a web app, and `examples/mcp-cli/lib/sign-in.ts` how a command-line tool waits for the answer. Tokens that are already in a store keep working.

### Minor Changes

- [#259](https://github.com/porkytheblack/glove/pull/259) [`55845a5`](https://github.com/porkytheblack/glove/commit/55845a5f1c1eaea68baa1a876a7fa5fd3871bf71) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Six things about connections to MCP servers:

  - `listTools()` reads every page of a server's tools. Only the first page was read before, so tools of servers with many were missing.
  - Closing a connection ends its session at the server. Servers kept a session for every connection until then.
  - A program that writes a lot to stderr no longer gets stuck. Nobody read what it wrote there, so it stood still as soon as the pipe was full. `connectMcp({ transport: { kind: "stdio", command, stderr } })` hands you the text, for example to say why a program didn't start.
  - `connectMcp({ url, fetch })` takes a `fetch` of your own. Every request to the server goes through it, so each can be signed with a token that was renewed meanwhile, or be refused.
  - The model hears everything that a tool's answer holds. When a server sent a text and a file with it, as GitHub's does, only the text reached the model. A picture or a sound that came alone reached it as its bytes in base64 and filled the context. Now embedded text files are read along, and of a picture, a sound or another file the model is told its kind and size. `renderData` still holds the whole content, now also when a tool failed: its `data` is `null` then, because the model reads the message already. `mcpToolResult(name, result)` does the same for calls that you make yourself.
  - `callTool(name, args, { signal })` tells the server when nobody waits for the answer any more. A bridged tool passes on the signal of the agent's turn.

### Patch Changes

- Updated dependencies [[`3c9db58`](https://github.com/porkytheblack/glove/commit/3c9db58396c77235fba6ad3f781f83bd8484c174), [`43066e9`](https://github.com/porkytheblack/glove/commit/43066e915af92f2f96b8ed8eb8a51abf21403926), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9), [`4404e3b`](https://github.com/porkytheblack/glove/commit/4404e3bb68e1cb1423d1f112a1fcffdf95d477b9)]:
  - glove-core@4.13.0

## 1.3.3

### Patch Changes

- [#253](https://github.com/porkytheblack/glove/pull/253) [`71fd508`](https://github.com/porkytheblack/glove/commit/71fd508e473b052dd6349e9fa0b93dab5de50503) Thanks [@porkytheblack](https://github.com/porkytheblack)! - `bridgeMcpTool` takes any `McpToolCaller` (a namespace and `callTool`) instead of a full `McpServerConnection`, so a stand-in that forwards calls to a connection held in another process can be bridged without a fake SDK client. Existing callers are unaffected.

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

- Updated dependencies [[`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`78b72a4`](https://github.com/porkytheblack/glove/commit/78b72a4c96c02536d40f728447fb206faa011316), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`82856cb`](https://github.com/porkytheblack/glove/commit/82856cb4d6529f47e3bfd16279daaea0d900e4c4), [`aff410c`](https://github.com/porkytheblack/glove/commit/aff410ce774ebe82393d651a21635dfca534de2b), [`f8b66f9`](https://github.com/porkytheblack/glove/commit/f8b66f9e351124e7a40f2f4c8590f1502e85fdd5), [`d5f9f4d`](https://github.com/porkytheblack/glove/commit/d5f9f4db5e6d76a17e4e78fc6fcfd584dd8ffc2f)]:
  - glove-core@4.12.0

## 1.3.2

### Patch Changes

- [#249](https://github.com/porkytheblack/glove/pull/249) [`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Tool calls have a uid that Glove works with, issued by an id source you choose, and a tool is told which call it is running for.

  Until now the only id on a tool call was the provider's. Some providers repeat theirs from turn to turn, some calls have none, and a tool was never given either. Anything stored outside the turn, such as an approval or a confirmation, could only be tied to its call by guessing, for example by comparing timestamps.

  - **glove-core**: every call gets `ToolCall.uid` when the model makes it. It is never sent to a provider and is saved with the call, so it is the same after a restart. The result carries it as `ToolResult.call_uid`, and the `tool_use`, `tool_use_start`, `tool_use_deferred`, `tool_use_result` and subagent events carry it too. A tool receives a `ToolCallContext` (`{ uid, id?, name }`) as the last argument of `do` / `Tool.run`, and so does a `requiresPermission` function. A permission request's input has `toolCallUid`. The uid is the same across retries of a `do` that throws, across a deferred permission's suspend and resume, and for a deferred tool run at the end of the turn. Calls and results are paired by uid, so a provider that reuses its ids no longer confuses a queued or waiting call with a later one. History saved by older versions has no uids and is still matched by provider id.
  - **glove-core, where the uid comes from**: Glove asks a `ToolCallIdAdapter` (`{ newToolCallUid(call) }`, sync or async) once per call and manages the rest. The source is `toolCallIds` on the Glove config when given; else the store, when it implements the new optional `StoreAdapter.newToolCallUid`; else `defaultToolCallIds`, a random `tc_…` value that needs no storage and works in a browser and in Node. The built agent exposes the resolved source as `agent.toolCallIds`. A slow source does not reorder streamed events, and a source that fails fails the request before any tool runs. New exports: `ToolCallIdAdapter`, `ToolCallSeed`, `ToolCallContext`, `defaultToolCallIds`, `resolveToolCallIds`, `issueToolCallUid`, `identifyToolCalls`, `toolCallContext`, `toolResultAnswers`.
  - **glove-react**: `toolCallIds` on `useGlove` and `GloveClient`, and a `newToolCallUid` action on `createRemoteStore` so a backend can issue the ids. `ToolConfig.do` and `defineTool`'s `do` are typed with the arguments after `display` that a core tool gets (`glove`, `signal`, `selection`, `call`), and tools with a `render` now receive them as well. A timeline tool entry has `uid`, and results are matched to entries by it.
  - **glove-foundry**: `toolCallIds` on `defineAgent` and `defineApplication`, a factory given the definition, agent, conversation and workspace ids; without either, a conversation store that implements `newToolCallUid` issues the ids. An approval carries `toolCallUid`, the same value the tool gets as `call.uid` when it runs, in the same process or after a restart. Subagents use their parent's source unless their own store issues ids. Workbench and REPL tool runs get a `call` from the same source, and request traces carry the uid.
  - **glove-realtime**: tools are told their call, the stored call, its result and the events share its uid, and a permission policy function receives it as `request.call`. Uids come from the agent's id source; if it fails the provider is still answered and the tool does not run.
  - **glove-voice-s2s**: `RealtimeAgent` passes each tool its call from the agent's id source, and a deferred call keeps it until it runs.
  - **glove-mcp**: the discovery subagent uses its parent's tool call id source unless its own store issues ids.

- Updated dependencies [[`54d4484`](https://github.com/porkytheblack/glove/commit/54d4484684308500765c6cb437f29c1a6ef24434)]:
  - glove-core@4.11.0

## 1.3.1

### Patch Changes

- Updated dependencies [[`485efed`](https://github.com/porkytheblack/glove/commit/485efedad7f2126da72bd6b5115cadb0e8a8ae6b), [`98b8e00`](https://github.com/porkytheblack/glove/commit/98b8e00ce658d7ce270380523cf7cdf6ebf07f9a)]:
  - glove-core@4.10.0

## 1.3.0

### Minor Changes

- [#240](https://github.com/porkytheblack/glove/pull/240) [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Mounters take `include` and `filter`, decided again before each model request. `include` is pointed at a single definition, `filter` at the whole set; with neither, everything is included.

  Tool mounters (`mountDatabase`, `mountImage`, `mountVideo`, `mountClassifier`, `mountMesh`, `mountMcp`, glove-memory's `use*` helpers, `useFacts`, `mountWorkingEnvironment`) apply them to the tools they fold: which are offered. `mountMcp` filters all its servers as one surface, including servers the discovery subagent activates later; `mountMcpToolSet` takes a `group`. glove-memory's `use*` helpers keep `tools` for what is folded at all. glove-react adds `include` on each tool (`defineTool` takes it too) and a `filterTools` option on `useGlove` and `GloveClient`.

  REPL mounts (`mountJs`, `mountPy`, `mountLisp`, and `mountBrowser` / `mountSandbox` on the script surface) apply them to the registered functions: what enters the REPL's scope for that request. Discovery (in the code and the discovery tools) lists only those functions, and calling any other is refused; the eval and discovery tools stay offered. A scoped mount primes progressive discovery (`discovery: "full"` throws). The sessions' `execute` takes the resolved `scope`, and glove-scratchpad's `createFnScope` builds one. With `surface: "tools"`, `mountBrowser` / `mountSandbox` choose which operation tools are offered.

### Patch Changes

- Updated dependencies [[`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810), [`695503d`](https://github.com/porkytheblack/glove/commit/695503dd4cb7758789540e203e6990a02edba810)]:
  - glove-core@4.9.0

## 1.2.7

### Patch Changes

- Updated dependencies [[`f72b9b4`](https://github.com/porkytheblack/glove/commit/f72b9b4ac749ca4f9098940a2c96c7878d1bdc60)]:
  - glove-core@4.8.0

## 1.2.6

### Patch Changes

- Updated dependencies [[`dbc7e0f`](https://github.com/porkytheblack/glove/commit/dbc7e0fcb44cd1ee57d389a83c92b00fd6d9be3c), [`d51fc4b`](https://github.com/porkytheblack/glove/commit/d51fc4ba6f775960ee09825b15b5b9ff81e36599), [`5b24bf7`](https://github.com/porkytheblack/glove/commit/5b24bf7b559684fb28c18c231e67014b167842a3)]:
  - glove-core@4.7.0

## 1.2.5

### Patch Changes

- Updated dependencies [[`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c), [`ca88985`](https://github.com/porkytheblack/glove/commit/ca8898526d5baeabe0469921658977451dab921c)]:
  - glove-core@4.6.0

## 1.2.4

### Patch Changes

- Updated dependencies [[`6f04d7e`](https://github.com/porkytheblack/glove/commit/6f04d7e1db19b30676254753c6a2a68c04d427cb)]:
  - glove-core@4.5.0

## 1.2.3

### Patch Changes

- Updated dependencies [[`d1d9508`](https://github.com/porkytheblack/glove/commit/d1d95086ce5738619e3eddaa66dfbd1abfe4d2e1), [`c6f6cb4`](https://github.com/porkytheblack/glove/commit/c6f6cb4bb1c81357ca16f9fa043890cc0a9ff325)]:
  - glove-core@4.4.0

## 1.2.2

### Patch Changes

- Updated dependencies [[`109e40d`](https://github.com/porkytheblack/glove/commit/109e40dddafe3bfe1ac2dd113ca325f440613ad8)]:
  - glove-core@4.3.0

## 1.2.1

### Patch Changes

- Updated dependencies [[`0fb8e0b`](https://github.com/porkytheblack/glove/commit/0fb8e0b8725cbf09e283c00438f2b35dc5faab5b)]:
  - glove-core@4.2.0

## 1.2.0

### Minor Changes

- [#176](https://github.com/porkytheblack/glove/pull/176) [`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Integrate Foundry's production application controls with the current core runtime-context and multimodal contracts. Add durable single-host Foundry data, authoritative conversation transcripts, adapter-owned HTTP authorization, expiring tool approvals, interrupt-and-restart steering, and bounded programmatic tool composition. Preserve message-aware assembly, schedules, sleep, native working environments, and voice host boundaries.

  Add first-class lazy goals, facts, forms and native context-provider fields with typed execution handles, conversation/instance scoping, opt-in shared preparation, and metadata-only inspector progress. Extend the SQLite bundle with durable native goal/form adapters and independently committed fact saves protected by process-death-safe SQLite locks. Add guided-intake documentation and restart/concurrency tests.

  Require Station 2.3.0 or newer for completed-worker drain and cancellation escalation fixes. Add a real-process regression for leaked handles and cancellation.

  Add a Clack-based interactive project initializer with target, starter and package-manager choices, a review before writing files, cancellation and optional dependency installation. Preserve non-interactive automation with explicit flags. Require Node 20.12+ for the initializer (Node 22.13+ recommended for SQLite memory). Resolve scaffold versions against the installed workspace instead of obsolete fallback majors. Expand the package and starter READMEs and the documentation site's setup wizard and CLI reference.

  Add opt-in `glove-memory/sqlite` durable entity, episodic, resource and pinned-context adapters for Node 22.13+ with isolated namespaces, transactional writes, cross-process reads and corruption checks. Existing browser-safe entry points remain unchanged.

  Add MCP stdio transport, tool allowlists, sanitized resources and prompts, bounded timeouts, lease-safe child recycling, live tool refresh and deactivation cleanup. Core tool-registry updates are atomic; Gemini compatibility retains provider thought signatures across tool turns. REPL workflow frames remain bounded and capability-selected.

### Patch Changes

- Updated dependencies [[`8c36feb`](https://github.com/porkytheblack/glove/commit/8c36feb1139966bcdac8525e79db1714c13c5b6b)]:
  - glove-core@4.1.0

## 1.1.3

### Patch Changes

- Updated dependencies []:
  - glove-core@4.0.0

## 1.1.2

### Patch Changes

- Updated dependencies [e6210d0]
  - glove-core@3.7.1

## 1.1.1

### Patch Changes

- Updated dependencies [[`3dad3ab`](https://github.com/porkytheblack/glove/commit/3dad3ab965ef4dff1973fa7339a60ae8f24b90e8), [`ee591da`](https://github.com/porkytheblack/glove/commit/ee591da42305661339913bca8f967a9f8c0fecbf)]:
  - glove-core@3.7.0

## 1.1.0

### Minor Changes

- [#44](https://github.com/porkytheblack/glove/pull/44) [`ae39b72`](https://github.com/porkytheblack/glove/commit/ae39b725b244e147999e71d416a74447ca1b2169) Thanks [@porkytheblack](https://github.com/porkytheblack)! - Exclude tools from an MCP server — one knob that bubbles through every mount path.

  A server often exposes tools you don't want the model to reach (dangerous writes, noisy duplicates, capabilities your app handles itself). There was no way to drop them from the main `mountMcp` path.

  - **`McpCatalogueEntry.excludeTools?: string[]`** — per-server exclusion by exact, un-namespaced tool name.
  - **`connectMcp`** gains `excludeTools?: string[]` and `filterTools?: (tool) => boolean`. The filter runs inside `listTools()`, so excluded tools are dropped at the connection — which means they never reach ANY consumer: the boot-time reload, the `discovermcp` subagent's `activate`, and any `glove-scratchpad` bridge (`mcpResources` / `fnsFromMcp`) built over the same connection all bridge exactly the filtered listing.
  - **`mountMcp`** (and the discovery subagent) gain `filterTools?: (tool, entry) => boolean` for catalogue-wide rules, applied on top of each entry's `excludeTools` — e.g. drop every destructive tool across all servers.
  - **`includeTool(tool, { excludeTools, filterTools })`** — the exported pure drop predicate `connectMcp` applies.

  Only the tool _listing_ is filtered; `conn.raw` and a direct `conn.callTool(name, …)` are left untouched as an advanced escape hatch.

  `glove-scratchpad`: no API change — the `mcpResources` / `fnsFromMcp` bridges already read `conn.listTools()`, so they inherit connection-level exclusion for free. Docs clarify that setting `excludeTools` on `connectMcp` is how you keep tools off the scratchpad surfaces (the existing `table` / `filter` skip predicates remain the finer per-bridge control).

### Patch Changes

- Updated dependencies [[`f600236`](https://github.com/porkytheblack/glove/commit/f600236010a168040b9eb9b6cb0ff1b8f9c7608a), [`bfbb73b`](https://github.com/porkytheblack/glove/commit/bfbb73bf3cc2ae4c9b2f3a714a920cfcb60232bb), [`ef623ec`](https://github.com/porkytheblack/glove/commit/ef623ec744118723a6b45f6166274316e86a9109), [`443e414`](https://github.com/porkytheblack/glove/commit/443e41424b47106228f8a1a8743871f146c484ad)]:
  - glove-core@3.6.0
