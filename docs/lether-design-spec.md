# Lether: a coding agent built with Glove Foundry

Design spec, draft 2, with a correction pass against the code. The status section below says what is built and what is not; sections 1 to 19 are the design, with notes marked **As built** where the code differs from it. Claims about Glove and Foundry were checked against this repository's source and carry file references; claims about third-party formats cite the published docs and must be re-checked when they change.

Lether (a leather glove, minus a letter) is a coding agent that works in a real git checkout. The design makes it a Glove Foundry project plus one long-lived helper process. What is built is a library that runs in the caller's process, and three surfaces over it: a terminal UI and headless CLI, a local daemon with a Foundry bridge, and an Agent Client Protocol adapter.

## Implementation status

Lether is built as a library on `glove-core`, not as the Foundry project of sections 1 and 4. `createLether({ model, root, … })` returns an agent whose `run(request)` drives a root thread in the caller's process, against a checkout on the local disk, and holds it to the completion gate. `assemble()` builds one from a project's settings, instruction files, skills, plugins, hooks and MCP servers, and `openSurface()` adds the event stream and the interaction broker that every surface uses. Foundry appears in one place only: `letherd --foundry` serves Foundry's API and maps its instances, conversations, runs and approvals onto daemon sessions (section 17). There are no Foundry agent definitions for workers, no Station jobs and no fresh process per run.

Every package is private at version 0.0.1. The tests drive Lether with scripted models and real temporary git repositories, offline. No test calls a live model; the surfaces and the benchmark's live runner do.

| Part | Package | Built | Not built |
|---|---|---|---|
| Core | `packages/lether` | Host workbench (paths confined to the root and checked after following links, a shell whose working directory and exports carry over per thread, background commands, bounded output with the full text in a log, tree oids through a private git index, checkpoints and rewind, a shadow repository outside git, git worktrees for child threads, a file watcher); a glove-execution `SandboxBackend` and a glove-vfs `Vfs` over it. Tools `read`, `write`, `edit`, `glob`, `grep`, `shell`, `tasks`, `verify`, `message`, `ask`, `agent`, `integrate`, `submit_review`, `code`, `execute_js`, MCP tools and `mcp_servers`, `glove_read_skill`, project tools from `.lether/tools/`. Images in `read` for a model declared to take them (`vision`). The gateway, permission policy, ledger, evidence, completion gate with host-run checks, false-green flags, threads (self, explore, verifier and file-defined kinds; fork; continue; background; worktree isolation; messages; limits), hooks (all 18 events; `command` and `module` handlers), settings and trust, the SQLite store with session resume, structural index, repo map, project card, language servers and an in-process TypeScript service, MCP configuration with OAuth sign-in, Agent Skills, slash commands, subagent files and plugins, the event stream and interaction broker | See the list below |
| Terminal UI and headless CLI | `packages/lether-cli` (`lether`) | Ink TUI with approvals, questions, the ledger, the thread roster and checkpoints; headless `-p` with `text`, `json` and `stream-json` output; `sessions`, `trust`, `doctor`, `plugin`, `mcp`, `rewind` and `acp` commands | Markdown rendering, `/compact`, `/review`, an interactive trust prompt |
| Daemon | `packages/lether-daemon` (`letherd`) | Loopback HTTP API with a bearer token, Host and Origin checks; sessions, prompts, pending interactions, server-sent events; a lock so one daemon runs per home; idle and unattended timeouts; a Foundry bridge on a second port | Unix sockets, a SQLite Foundry data adapter, use beyond one machine |
| Editor adapter | `packages/lether-acp` (`lether-acp`, also `lether acp`) | ACP over stdio: sessions (new, load, resume, list, close), modes and a model option, prompts with embedded resources, permission requests, client MCP servers, stop reasons `end_turn`, `cancelled`, `max_turn_requests` and `max_tokens` | Images and audio in prompts, the client's file system and terminal methods, a session limit, a root allowlist |
| Benchmark | `benches/lether-bench` | Five code tasks (`bugfix-median`, `refactor-rename`, `feature-workspace`, `question-references`, `false-green-skip`), two capture-the-flag tasks (`ctf-vault`, `ctf-deep`), two studio tasks that build a deliverable from fetched sources (`studio-report`, a PDF; `studio-site`, a static site) with checks of the result, a gallery and an optional model judge, variants `baseline`, `full` and `everything`, scripted reference solvers, a live-model runner and a recorder of each attempt | This spec gives no benchmark numbers. The studio tasks' sources and skills are fetched at run time and not kept in the repository |

Not built, checked against the code at this revision:

- **The Foundry project of section 4.** No `lether` definition with worker definitions, no fresh process per run, no durable children run as Foundry delegations. Threads live in the process that runs Lether; a background thread does not outlive it.
- **Workbench backends other than the host.** No container backend and no Kuiper sandbox. There is no OS-level sandbox for the shell.
- **A shared MCP hub.** Each session connects its own MCP servers and closes them when it ends. Tool lists are cached on disk, so tools are offered before a server starts.
- **OAuth token refresh.** `lether mcp login` stores tokens; when a server stops accepting them, the tool result says `auth_expired` and names the login command.
- **Hosted and team storage.** No Postgres store, no SQLite Foundry data adapter, no Kuiper deployment, no GitHub app.
- **A code index per worktree.** The structural index and language servers serve the primary checkout. A child in its own worktree gets answers about the primary checkout's files.
- **A fingerprint for plugin contents.** Trust covers the plugins a project enables, by name. A plugin the user installed is trusted by installing it, and a change to its files does not ask again.
- **`prompt` and `http` hook handlers.**
- **Redaction of full logs.** Tool results, events and stored conversations are redacted. The full command output kept in the workbench's log files is not.
- **A cancel signal for merges.** The merge question `integrate` asks cannot be withdrawn by a signal; it waits for its answer or the broker's timeout.
- **A lock on the local settings file with no window.** "Always allow" writes `.lether/settings.local.json` under a lock file, and a stale lock is taken over. One window remains: a third writer that creates the lock in the instant a stale one is being taken over (`src/config/local.ts`). An editor that writes the file without the lock is not coordinated with at all.
- **Edit distance in unknown-tool hints.** glove-core's "Did you mean" for an unknown tool name matches substrings only (`packages/glove/src/core.ts`).
- **Default children that only read.** A `self` child holds writing tools. Two writers in one `agent` call are refused unless each has `isolation: "worktree"`.
- **A complete JavaScript runtime in `execute_js`.** Programs have no `import`, `require`, classes, `this`, `Buffer` or `Math.imul`, and the functions a program calls run one after another.
- **A Foundry bridge with Host and Origin checks.** The bridge's port checks the daemon's token only.
- **Web tools.** There is no web fetch or search tool.
- **Documents in `read`.** A PDF is still a binary file to `read`. glove-core's OpenAI-compatible and OpenRouter adapters turn a `document` part into a text placeholder (`packages/glove/src/models/openai-compat.ts:356`, `packages/glove/src/models/openrouter.ts:155`), so only the Anthropic adapter would carry one.
- **Knowing on its own whether a model takes images.** `vision` is declared by the host: a flag or the `vision` settings key. Only the benchmark reads a model's input modalities, from OpenRouter's model list.

Building it settled these points the design had left open or wrong:

1. **`verify` is governed by shell rules.** It runs the project's own commands, so a rule such as `shell(pnpm run test)` is what allows it. Otherwise a thread that may edit `package.json` but not run commands could run anything through `verify`.
2. **A fourth call kind, `internal`.** `tasks`, `message` and `agent` change only the session's records and are allowed in every mode, plan included. Without it a read-only explorer could not ask its parent a question. Calls are classified as `read`, `edit`, `shell`, `internal`, `external` or `other`.
3. **A thread's store keeps no tasks.** Glove registers `glove_update_tasks` and `glove_post_to_inbox` on any agent whose store keeps tasks or an inbox (`packages/glove/src/glove.ts:947-966`), which put a second task tool in front of the model. `ThreadStore` and `LetherStore` keep messages and counters only.
4. **Commands run without `NODE_TEST_CONTEXT`.** When that variable is inherited, `node --test` exits 0 whatever its tests did, which would have recorded a failing suite as passing evidence.
5. **A check that changes files does not count.** Its evidence is recorded against the tree it started on, so it is stale at once and the check must run again.
6. **A child always keeps `message`.** Whatever tool list a parent gives a child, the child can still write to its parent. It reports through its final reply; there is no separate report tool.
7. **The host runs missing checks itself.** When the only thing between a turn and the gate is a check result that is missing or stale on the current tree, the host runs the check. If it passes, the gate is satisfied; if it fails, the thread is sent back with the failure.
8. **A reply cut off at the output limit is not an answer.** It is sent back (at most twice) with an instruction to do long work through tools, and a turn that ends that way reports `cutOff`.
9. **An image reaches the model beside the tool result, not in it.** Every glove-core adapter sends a tool result as text (`formatToolResultContent` in `packages/glove/src/models/anthropic.ts:127`, `openai-compat.ts:298`, `openrouter.ts:104`, `mimo.ts:84`, `bedrock.ts:132`). `read` therefore returns a description of the image, and the image itself goes out as an image part of an iteration-delivered context message: transient input after the tool results on each model call, never saved to the conversation.

To try it:

```bash
pnpm --filter "lether..." build
```

```bash
pnpm --filter lether test
```

## 1. Summary

Lether is one Foundry agent definition (`lether`) with two worker definitions (`implementer`, `verifier`). Each checkout a person works in is an agent instance, each session is a conversation, and each message is a run. Around that sit five pieces Lether has to add, because Glove does not have them today:

1. **Workbench.** A long-lived process per machine that owns everything a run cannot: shell sessions, the real filesystem, git worktrees and checkpoints, the code index, language servers and MCP server processes. Foundry starts every run in a fresh child process, so nothing in a run's memory survives to the next message.
2. **Tool gateway.** One wrapper around every tool call that runs hooks, permission rules, output bounding and evidence recording. glove-core has no pre-tool or post-tool hook.
3. **Task ledger.** A versioned task list with acceptance criteria, shown to the model before every model call. The built-in task tool shows tasks only in its own tool result and loses them at compaction.
4. **Evidence.** Every check run (typecheck, lint, tests, build) is recorded against the content hash of the working tree. A task can only be completed, and a claim can only be reported as verified, with evidence whose hash matches the tree as it is now.
5. **Completion gate.** Code that runs when the model tries to end its turn and sends it back to work if tasks are open or evidence is stale. glove-core ends the loop unconditionally when a response has no tool calls.

Everything else maps onto primitives that exist: Foundry instances, conversations, stored approvals, steering, durable subagents and the inspector; glove-core context providers, subagents, content skills and compaction; glove-mcp; glove-execution's sandbox contract; glove-memory; glove-classifier.

**As built:** the five pieces exist, in one process rather than split between a run and a daemon. The workbench is an object in the session, not a separate process; the gateway wraps every tool the session builds; the ledger, evidence and gate are as described. There are no `implementer` or `verifier` Foundry definitions: a verifier is a thread kind, and parallel writers are child threads in git worktrees. glove-memory and glove-classifier are not used.

## 2. Goals and non-goals

Goals, numbered as in the brief:

| # | Requirement | Section |
| --- | --- | --- |
| 1 | Understand codebases | [7](#7-understanding-a-codebase) |
| 2 | Plug into existing skills and plugins | [12](#12-skills-commands-plugins-and-instruction-files) |
| 3 | Use MCP servers | [13](#13-mcp) |
| 4 | Trigger and coordinate subagents | [11](#11-subagents-and-coordination) |
| 5 | Keep consistent task lists and follow through | [9](#9-task-ledger-and-follow-through) |
| 6 | Verify its own work | [10](#10-verification) |
| 7 | Know where it is in a codebase | [8](#8-knowing-where-it-is) |
| 8 | Efficient | [16](#16-efficiency) |
| 9 | Modifiable with custom hooks and more | [14](#14-hooks-and-customization) |
| 10 | Built with Glove Foundry | [4](#4-architecture) |

Non-goals for the first release:

- An IDE extension. Lether exposes the Foundry HTTP API and the Agent Client Protocol (`lether-acp`); editors integrate through those.
- A hosted service. The same definitions are meant to deploy on Kuiper (section 17), but the first release is local.
- A new instruction-file or skill format. Lether reads `AGENTS.md`, `CLAUDE.md`, Agent Skills and Claude Code plugins as they are. Its own additions live in `.lether/` and are optional.
- OS-level sandboxing of the shell. The first release relies on permission rules and path confinement. The optional container backend is not built.
- Embedding search. Lexical, structural and language-server search come first (section 7).

## 3. Design principles

- **Find the primitive first.** Each subsystem below names the Glove or Foundry primitive it uses and adds code only where there is a stated gap. Section 18 lists every gap with the upstream change that would remove Lether's workaround.
- **The agent is data.** One `lether` definition. A project's settings, enabled plugins, MCP servers, custom subagents and permission rules are instance and workspace data, read by resolvers on every run. Enabling a plugin is a write, never a deploy.
- **State lives outside the run.** A run holds nothing that the next run needs. Anything long-lived is in the Workbench or a store.
- **Claims need evidence.** The model does not decide that tests passed. The host records that they did, for a specific tree.
- **A stable prefix, a live tail.** The system prompt and tool list stay byte-identical across a session so the prompt cache holds. Location, tasks and diagnostics arrive through context providers at the tail and are never saved to history.
- **Small direct tool list.** About a dozen tools are always present. Everything else (MCP tools, plugin capabilities, bulk reads) is reached through code, skills or subagents.

## 4. Architecture

### 4.1 Processes

```text
 terminal UI        headless CLI        editor (ACP, later)      other software
      │                  │                      │                       │
      └──────────────────┴────────── HTTP on loopback + token ──────────┘
                                         │
                       ┌─────────────────▼──────────────────┐
                       │ letherd  (one per user per machine) │
                       │  FoundryRuntime + FoundryServer     │  instances, conversations, run queue,
                       │  inspector at /                     │  approvals, schedules, event journal
                       └───────┬───────────────────┬────────┘
               forks one       │                   │ station jobs: one child process per run
        ┌──────────────────────▼─────┐      ┌──────▼──────────────────────────────────────┐
        │ managed daemon + Workbench │◀─────│ run: assemble Glove from definition+instance │
        │  shell sessions, PTYs      │ RPC  │  tool gateway → tools → Workbench            │
        │  files, checkouts, git     │      │  ledger, evidence, completion gate           │
        │  code index, LSP pool      │      └──────────────────────────────────────────────┘
        │  MCP hub, file watcher     │
        └────────────────────────────┘
```

**As built:** the clients do not go through Foundry. `letherd` serves its own HTTP API and hosts each session in its own process memory; the TUI and headless CLI run Lether in their own process and do not use the daemon; the ACP adapter does the same over stdio. There is no managed daemon, no Station job per run and no RPC. With `--foundry`, `letherd` also starts a `FoundryRuntime` and `FoundryServer` on a second loopback port, and a Foundry run drives a daemon session through the daemon's API (section 17). The daemon writes `~/.lether/daemon.json` at mode 0600 with its port and token, and a lock file (`daemon.lock`) makes a second daemon for the same home refuse to start rather than attach.

The design: `letherd` is `FoundryRuntime.discover(...)`, `runtime.start()` and `new FoundryServer(runtime, { host, port })`, the same three calls the Foundry CLI makes (`packages/glove-foundry/src/cli.ts:145-209`). It listens on `127.0.0.1` with `port: 0` and writes the chosen port and a random token to `~/.lether/daemon.json` with mode 0600. Clients read that file. Every request carries the token and `requestAuthorization` checks it, loopback or not: a coding agent with a shell must not be reachable by any local web page or process that guesses a port. Foundry requires one runtime per data store (every runtime arms the schedules it finds), so a lock file makes a second `letherd` attach to the first.

### 4.2 The Foundry model, applied

| Foundry | Lether | Notes |
| --- | --- | --- |
| Workspace | A project: one repository identity | Keyed by the git common directory. Lead and workers share workspace entries (project card, check profile). |
| Definition | `lether`, `lether/workers/implementer`, `lether/workers/verifier` | Split only by what an agent may do. Custom subagents are data, not definitions. |
| Instance | Lether on one checkout | `context: { root, checkout, mode, plugins, trust }`. Created on first `lether` in a directory. |
| Conversation | A session | `conversation.context: { cwd, focus }`. `lether --continue` and `--resume` pick one. |
| Run | A turn | Fresh process. Reads instance and conversation, resolves every field, runs, exits. |
| Approval | A permission prompt | Stored record. The TUI resolves it; so can a link or the inspector. A late decision resumes the run at the waiting call. |
| Steering | Redirecting a running turn | `handle.steer(message)`: cancel, wait for `unAbortable` tools, restart in the same conversation. |
| Durable subagent | A parallel implementer or the verifier | Own conversations, own worktree, own run budget. |
| Schedule, sleep | "Watch CI", "check back in 20 minutes" | `glove_foundry_schedule`, `glove_foundry_sleep`. Never `setTimeout`. |

### 4.3 Project layout

```text
packages/lether/
  bin/lether.ts                      CLI entry: attach or start letherd, then TUI or headless
  foundry/
    foundry.application.ts           data adapter, approvals, requestAuthorization, stationDaemon({ resources: workbench })
    foundry.config.ts                execution.maxConcurrent, server
    agents/lether/
      agent.ts                       imports + one defineAgent, fields are one-line resolvers
      prompt.ts                      stable system prompt
      tools.ts                       direct tools (section 6)
      gateway.ts                     tool gateway, installed in build()
      run.ts                         completion gate around ctx.defaultRun()
      context.ts                     location, ledger and diagnostics providers
      subagents.ts                   built-in and discovered in-run subagents
      workers/implementer/agent.ts   durable slot: writes in its own worktree
      workers/verifier/agent.ts      durable slot: read-only plus checks
  src/
    workbench/                       SandboxBackend, Vfs backend, git, index, LSP pool, MCP hub
    ledger/  evidence/  hooks/  permissions/  compat/  store/
  tui/                               Ink client over createFoundryClient
```

**As built:** the layout is a library and three packages. `packages/lether/src` holds the core (`lether.ts`, `session.ts`, `gateway.ts`, `permissions.ts`, `ledger.ts`, `evidence.ts`, `gate.ts`, `threads.ts`, `tools.ts`, `workbench.ts`) and directories for `workbench/`, `threads/`, `code/`, `lsp/`, `mcp/`, `repl/`, `compat/`, `config/`, `store/`, `events/` and `assemble/`. `packages/lether-cli` is the `lether` command and the Ink TUI, `packages/lether-daemon` is `letherd` and its Foundry bridge (with the one Foundry agent definition, `src/foundry/agents/lether`), and `packages/lether-acp` is the ACP adapter. There is no `foundry/` project and no worker definitions.

`agent.ts` stays assembly-only, as Foundry asks. Worker definitions are imported because the parent owns them (`durableSubagents`), which is the one case where importing another `agent.ts` is correct.

### 4.4 What a fresh process per run means

Foundry forks one managed daemon and Station runs each agent job as a subprocess (`packages/glove-foundry/src/execution-backend.ts:57-65`). Three consequences shape the design:

- A language server, a shell with its environment, a dev server or a stdio MCP server started inside a run dies with it. They belong to the Workbench, which is created once by `stationDaemon({ resources })` in the managed process, the same door `examples/foundry-operator` uses for its container sandbox.
- A run's startup cost is paid on every turn. The definition must import little, and nothing that loads a parser or a language server.
- The default run timeout is 5 minutes when `runTimeoutMs` is unset (stated in `packages/glove-foundry/docs/durable-subagents.md`; the value lives in station-signal, which this spec could not inspect). Coding turns routinely run longer. Lether sets `runTimeoutMs` on every definition (2 hours for the lead, 4 for workers) and `execution.maxConcurrent` above the default of 5.

**As built:** none of this applies, because no run is a fresh process. A session lives as long as the process that opened it; language servers, shell state and MCP connections last for the session and end with it.

Foundry's run queue and live runs are in the runtime's memory and are not resumed after a restart. Lether treats that as normal: the ledger and transcript are durable, and a turn preparer marks any task left `in_progress` by a dead run as interrupted so the next turn resumes it knowingly.

### 4.5 Persistence

Foundry has four separate boundaries and Lether fills each one:

| Boundary | First release | Later |
| --- | --- | --- |
| Runtime data (`FoundryDataAdapter`) | `FileFoundryDataAdapter` at `~/.lether/state/foundry.json`. This is the simple default, acceptable for one user on one host and not the long-term answer. | A SQLite adapter on `node:sqlite`; the PostgreSQL reference for teams. |
| Transcripts (`store`) | `LetherStore`, a `StoreAdapter` on SQLite: messages, permissions, inbox, the ledger, and `getTasks`/`addTasks` as a projection of the ledger so existing clients keep working. | Same interface over Postgres. |
| Structured memory | `createSqliteMemoryAdapters` from `glove-memory/sqlite`, one namespace per project. | Shared team memory. |
| Working files | The checkout itself, on disk. Checkpoints are git objects (section 5.3). | Remote sandboxes. |

`LetherStore.getTokenCount()` must report context pressure, not cumulative usage. Core compacts when `getTokenCount()` reaches the limit and the default store sums `tokens_in + tokens_out` across every request since the last reset, which for an agent making 50 tool steps would compact every few steps. `examples/foundry-operator/lib/store.ts:37-48` shows the override to copy.

Project state that is not Foundry's (index, evidence, logs, spilled outputs) lives under `~/.lether/projects/<projectId>/`, outside the repository. `.lether/` inside the repository holds only what a team commits: settings, skills, subagents, hooks and tools.

**As built:** the project database is SQLite under `~/.lether/projects/<projectId>/`. It holds each thread's conversation (`LetherStore`) and the session snapshot (ledger, evidence, threads, files read), written as the session runs so another process can continue it with `--continue` or `--resume`. `LetherStore.getTokenCount()` reports context pressure, as required above. The workbench's own state (full command logs, the private git index, worktrees of child threads) is in a separate state directory, by default `<os tmpdir>/lether/<hash of the root>`, which a caller can move with `stateDir`. Apart from the agent's own edits, what Lether writes into the repository is `.lether/settings.local.json` (for "always allow" rules), checkpoint refs under `refs/lether/checkpoints/` and worktree branches named `lether/<session>/<name>`. glove-memory is not used, and the Foundry data adapter exists only in the daemon's bridge (`~/.lether/state/foundry.json`).

## 5. Workbench

The Workbench is the only component that touches the machine. Runs reach it over RPC and never call `child_process` or `fs` on project files themselves.

### 5.1 One contract, three backends

Shell, files, terminals and services are exposed through glove-execution's `SandboxBackend` (`packages/glove-execution/src/sandbox.ts:30-34`), whose methods already cover what a coding agent needs: `exec`/`command`/`cancel`, `readFile`/`writeFile`/`listFiles`/`removeFile`, terminals with a PTY, and `startService`. Lether passes its backend to `createSandboxAdapter`, which adds grants, capacity and bounded results.

**A sandbox is a checkout.** `create` makes or adopts a working directory (the primary checkout, or a git worktree); a run's `sandboxIds` grant lists the checkouts it may touch. An implementer is granted only its worktree, which is how two writers never share a tree.

| Backend | Where commands run | Use |
| --- | --- | --- |
| `hostWorkbench` (Lether's own) | The user's machine, in the real checkout | Default local mode |
| `ContainerSandboxAdapter` from `station-sandbox/container` | Docker, checkout bind-mounted | Untrusted repositories, CI |
| `kuiperSandbox` from `glove-execution/kuiper` | A Kuiper sandbox that outlives the run | Cloud mode |

No adapter in this repository runs commands on the host in an existing directory (`HostSandboxAdapter` creates its own workspaces under a root), so `hostWorkbench` is new code. It is the first spike in section 19.

**As built:** only the host backend exists (`HostWorkbench`, `src/workbench.ts`). It runs in the process that runs Lether, and the tools call it directly. `src/workbench/sandbox.ts` exposes it as a glove-execution `SandboxBackend` (a sandbox is a checkout: `primary`, or a worktree made by `create`) with Lether's permission rules applied on that path too. Nothing in Lether drives it through `createSandboxAdapter` yet. The container and Kuiper backends are not built.

### 5.2 Files

`hostDirectory` in glove-vfs is copy-on-write or read-only; a write stays in an in-memory overlay until `commit()` (`packages/glove-vfs/src/backends/hostdir.ts`). A test runner started by the shell would not see the agent's edits, so Lether cannot use it for the working tree.

Instead the Workbench implements the nine-method `Vfs` contract as `workbenchFs(checkout)` with writes that pass through to disk, checked against `runVfsConformance`. Because it is a `Vfs`:

- `withAccess(fs, policy)` fences subtrees in one place. The default policy denies reads of `.env*`, key files and `.git/` internals, and denies writes outside the checkout.
- `fsFns(fs)` gives the REPL its file functions (section 16).
- Symlink escapes are refused at the backend, as `hostDirectory` does.

**As built:** `src/workbench/vfs.ts` is that `Vfs`, with the default fence described above (`.env.example` and similar stay readable). The tools do not go through it: `read`, `write` and `edit` call the workbench, which confines paths to the root and refuses links that lead out. Permission decisions use the physical path, with every link followed, a dangling one included (`src/physical.ts`), so a link inside the project cannot carry a read or edit past a rule for its target. `execute_js` gets its file functions from Lether's own registry (`src/repl/fs.ts`), not from `fsFns`.

### 5.3 Checkouts, checkpoints and tree hashes

All three use git plumbing with a private index file, so the user's index, stash and branches are never touched:

```bash
GIT_INDEX_FILE=<private> git add -A && git write-tree     # → tree oid of the working tree as it is now
```

- **Tree oid** is the content hash of the working tree, honouring `.gitignore`. Evidence is keyed on it (section 10).
- **Checkpoint**: before the first mutating tool call of a turn, the Workbench commits that tree to `refs/lether/checkpoints/<conversation>/<run>`. `/rewind` restores a checkpoint; the TUI shows the diff first. Rewinding files does not rewind the conversation unless asked.
- **Worktree**: `git worktree add` under `~/.lether/projects/<projectId>/worktrees/<delegationId>` on branch `lether/<session>/<task>`.

Outside a git repository, Lether offers to run `git init` and otherwise works without checkpoints, worktrees or evidence reuse, and says so in the location block.

**As built:** tree oids and the private index are as described. Checkpoints form one commit chain per session under `refs/lether/checkpoints/<session>`, one commit before the first change of each turn; `Lether.rewind`, `lether rewind --to <C#>` and the TUI's `/rewind` (which asks for confirmation) put the files back and leave the conversation as it is. Worktrees are made for child threads started with `isolation: "worktree"`, under the workbench's state directory (`<stateDir>/worktrees/<name>`) on branch `lether/<session>/<name>`. Outside a git repository Lether does not offer `git init`: it keeps a bare shadow repository in its state directory, so tree oids, checkpoints and evidence still work. Worktrees still need a real repository; asking for one outside git is refused with that reason.

### 5.4 Shell

One `shell` tool, backed by persistent sessions in the Workbench:

- The session keeps its working directory and exported environment between calls and between runs. The directory is reported back after every call and stored on the conversation.
- Long commands go to the background (`background: true` or automatically after a time limit) and return a handle; `shell` with `{ handle }` reads new output or kills it. Dev servers use `startService`.
- Output is bounded: the tool result carries the head, the tail and the exit code; the full log is written under the project's `logs/` and its path is returned.
- `shell` never throws. The Executor retries a thrown error up to 3 times (`packages/glove/src/core.ts:1462-1466`), which must never happen to a non-idempotent command. Every failure is returned as `{ status: "error", … }`.

**As built:** one shell session per thread keeps its working directory and exports between calls. A command still running after `timeoutMs` (default 120 s) moves to the background and returns a handle (`bg_N`); `background: true` does that at once, `{ handle }` reads new output and `{ handle, kill: true }` stops the command and its process group. Services are `{ service, command }`. Full output is kept in a log file in the state directory, and the result carries its head, tail and path. Commands run without `NODE_TEST_CONTEXT`. Values of credential-named environment variables are masked in results (section 15).

## 6. Tools and the tool gateway

### 6.1 Direct tools

| Tool | Does | Notes |
| --- | --- | --- |
| `read` | Read files or line ranges, several per call | Result carries each file's content hash and the enclosing symbol of the range |
| `edit` | Exact-match replace, several edits per call | Refused unless the file was read this session and its hash still matches |
| `write` | Create or overwrite a file | Same read-first rule for existing files |
| `glob`, `grep` | Find files; search content with ripgrep | Arguments passed as an argv array, never through a shell string |
| `code` | Symbol and language-server queries (section 7) | `outline`, `definition`, `references`, `hover`, `diagnostics`, `map` |
| `shell` | Run a command (section 5.4) | |
| `tasks` | Operate on the ledger (section 9) | Replaces `glove_update_tasks`, which `filterTools` hides |
| `verify` | Run checks and record evidence (section 10) | |
| `agent` | Start or continue child threads, several per call (section 11) | Replaces serial use of `glove_invoke_subagent` |
| `message` | Send a message to another thread, or answer one (section 11.4) | Addressed by thread id; delivered in an XML envelope the host writes |
| `ask` | Ask the user a question with options | `pushAndWait` in the TUI; an approval-style record in headless mode |
| `execute_js` | One program over read-only functions (section 16) | `defineRepl` with `programmaticTools` |
| `glove_read_skill`, `glove_invoke_skill` | Load a skill (section 12) | Core tools, with Lether's `SkillReader` |

Foundry built-ins are narrowed with `builtins`: scheduling, sleep, delegation and messaging stay; `glove_foundry_tasks` is blocked so there is exactly one task system; `glove_foundry_spawn`, `glove_foundry_workspace` and `glove_foundry_shared_inbox` are blocked for the model and used only by host code.

Each tool supplies `generateToolSummary`, so with `enableToolResultSummary` an old `read` collapses to "read src/a.ts:1-200" and an old `shell` to "ran npm test, exit 0, 312 lines".

**As built:** every thread has `read`, `glob`, `grep`, `edit`, `write`, `shell`, `tasks`, `verify` and `message`, filtered by its kind's tool list and mode. The root also has `ask`. Reviewer kinds (the verifier) have `submit_review`. Threads below `threads.maxDepth` have `agent` and `integrate` (which brings a worktree child's changes back). Extensions add `code` (section 7), `execute_js` (section 16), MCP tools named `server__tool` with resource tools and, when the catalogue is large, `mcp_servers` (section 13), `glove_read_skill` (section 12; there is no `glove_invoke_skill`) and project tools from `.lether/tools/*.tool.ts`, `.tool.js` or `.tool.mjs`. There are no web or language-server tools beyond `code`. There are no Foundry built-ins, because the session is not a Foundry run. Old results are summarised with `enableToolResultSummary` and a summary per tool.

`read` tells an image from text by its first bytes, not its name: PNG, JPEG, GIF and WebP are images, a `.png` file of text is text, and other binary files are refused as binary. With `vision` off (the default) the result describes the image (path, format, size in pixels and bytes) and says the model cannot be shown it. With `vision` on, an image whose long edge is over 1568 px or whose encoding is over 1.5 MB is downscaled with `@napi-rs/canvas`, an optional dependency; without it such an image is refused with the reason and a request for a smaller one. The result says what was sent, and the image goes to the model as an image part of a transient context message after the tool results (glove-core sends tool results as text only). One call shows at most 4 images. A thread is shown at most `imageAllowance` images (24 by default) before anything changes, and a write, an edit or a command by any thread refills it. The first version of this limit was 12 images per turn; on the bench's document tasks, where a run is one long turn, models were refused 578 of 590, 88 of 112 and 32 of 56 image reads, and kept asking. Reading an image that is unchanged and still shown sends nothing new and renews its stay; a rebuilt file replaces the version shown. A thread keeps its 4 most recent images attached, each for 8 model calls, and none past the end of the turn; after that only the description in the tool result remains, and the model reads the file again to see it. Image bytes are held in memory only: they are not in the stored conversation, the session snapshot or the event stream, so a resumed session starts with none attached, and compaction, which summarises stored history, never sees them. `vision` describes the lead model; `visionModels` names the models in `models` that take images, and a thread on any other named model, the `plan` role's model in plan mode included, is not sent an image. The `read` description mentions images only to a thread whose model takes them.

### 6.2 The gateway

glove-core has no hook that runs before or after a tool call; the only per-call check is `requiresPermission`. `examples/foundry-bot-crew/lib/tool-policy.ts` shows the available pattern: rebuild a tool with a wrapped `do` and swap it in with `replaceTools`. Lether does that once, for every tool, in `build`, the last assembly step (layers run before MCP and app tools are folded and would miss them; `build` sees all of them, the REPL tool included).

Each call passes through, in order:

1. **Normalise.** Resolve paths against the checkout and attach the call's identity (run, task in progress, agent).
2. **`PreToolUse` hooks.** May deny, ask, allow, replace the input or add context (section 14).
3. **Permission policy.** Rules and mode decide allow, ask or deny (section 15). Deny returns an error result without running. Ask is reported through the tool's `requiresPermission` function, so Foundry's stored approval takes over and nothing new is needed for the prompt itself.
4. **Run.** Catch everything; never throw.
5. **Shape the result.** Bound the output, spill the rest to a file, attach location and diagnostics (section 10.1).
6. **Record.** Mutations update the focus set and invalidate evidence; check runs write evidence; file reads register hashes.
7. **`PostToolUse` hooks.** May add context or flag the result.

The gateway is also what makes behaviour uniform across Lether's tools, MCP tools, app tools and Foundry built-ins: one place for rules, hooks and logging.

**As built:** the gateway (`src/gateway.ts`) wraps every tool a thread is built with, extension tools included, and runs in this order: `PreToolUse` hooks, the permission policy, a person's approval when the policy asks (through the `approve` callback, not Foundry), a checkpoint before the turn's first change, the tool (a throw becomes an error result), redaction and the output bound, a record of what the call changed (focus, evidence, false-green flags), then `PostToolUse` hooks. A refused call returns `Not run: <reason>`, a hint for what to do instead (for example "run verify … instead" for a check through `shell`), and, when the exact call was refused before, a note that it will be refused again if sent unchanged (naming the part of a shell line that was refused). A declined approval adds "Do not retry it unchanged", with different advice when a policy, timeout or cancellation answered rather than a person.

## 7. Understanding a codebase

Understanding is layered so the cheap layers answer most questions and the expensive ones start only when needed.

| Layer | What it knows | Built from | Cost |
| --- | --- | --- | --- |
| 0. Project card | Languages, package manager, workspaces and packages, entry points, how to build, test, lint and typecheck | Manifests (`package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `Makefile`), CI config, instruction files | Computed once per manifest hash, about 300 tokens in the system prompt |
| 1. Lexical | Exact text and file names | ripgrep | Per query |
| 2. Structural | Definitions, imports, name-based references, file outlines | tree-sitter parses into SQLite, incremental by file hash and shared across branches by blob oid | Background indexing in the Workbench |
| 3. Semantic | Types, resolved definitions and references, diagnostics, rename | Language servers, started lazily per language and kept warm | Seconds to start, then fast |
| 4. History | Why code is the way it is | `git log`, `git blame`, `git log -S` through `shell` | Per query |
| 5. Learned | Conventions, gotchas and decisions found in earlier sessions | glove-memory resources and episodic stores, pinned context | A few hundred tokens pinned; the rest on recall |

**Repo map.** `code map` returns a ranked outline of a directory within a token budget: files and their top symbols, ranked by centrality in the import and reference graph and boosted by the session's focus set. It is how the agent gets oriented in an unfamiliar area without reading files, and what a subagent brief carries instead of pasted source.

**Exploration stays out of the lead's context.** Broad questions ("where is auth enforced?") go to an `explore` subagent on a small model; it returns conclusions with `path:line` references and the file contents never enter the lead's transcript.

**Learned knowledge has provenance.** The agent writes a memory only for things that would change future behaviour ("integration tests need `docker compose up db` first"), each with the session and commit it came from. A memory about code is re-checked against the tree before it is used.

**As built:** layers 0 to 4 exist. The project card (`src/code/project-card.ts`) is in every thread's system prompt. The structural index parses TypeScript, TSX, JavaScript, Python, Go and Rust with tree-sitter into SQLite in the workbench's state directory, fills in the background and refreshes by content hash on query; it serves the primary checkout only. The `code` tool offers `map`, `outline`, `definition`, `references`, `hover` and `diagnostics`. Semantic answers come from an in-process TypeScript language service, and from `typescript-language-server`, `pyright-langserver` or `pylsp`, `gopls` and `rust-analyzer` when they are installed (a server found inside the project runs only when the project is trusted); `--no-semantic` turns them off. A child's brief carries a repo map of the area its goal names. Layer 5 (learned memory) is not built.

**Why no embeddings yet.** For code, exact and structural search plus an agent that can iterate beats a vector index on precision, has no indexing cost or staleness, and needs no service. glove-vfs already has an opt-in search capability (`withMeta` with an `embedder`), so adding it later is a configuration change, to be justified by the benchmarks in section 16.4.

## 8. Knowing where it is

Location is state, so it is delivered as state: a context provider with the default `iteration` delivery renders a short block before every model call. It is never saved to history, survives compaction because it is not history, and is rebuilt from the Workbench and the conversation record.

```text
<location>
project   acme/payments  (pnpm workspace, 14 packages)
checkout  primary  branch feat/refunds  HEAD 3f2a91c  dirty: 4 modified, 1 untracked
cwd       packages/api/src/refunds
package   @acme/api  (packages/api)   test: pnpm --filter @acme/api test   typecheck: pnpm --filter @acme/api typecheck
rules     AGENTS.md, packages/api/AGENTS.md
focus     packages/api/src/refunds/service.ts (edited)  packages/api/src/refunds/service.test.ts (edited)  packages/db/src/schema.ts (read)
task      T3 in_progress: Reject refunds above the captured amount
</location>
```

Rules that keep it true:

- **One source for the working directory.** The shell session's directory after each call is the conversation's `cwd`. Every path in a tool result is relative to the project root, so the model never has to reconcile two notions of "here".
- **Package boundary.** The nearest manifest above `cwd` and above each focused file names the package and its commands. In a monorepo this is what points `verify` at the right package instead of the whole repository.
- **Nested instructions load when entered.** The first time the agent reads or edits under a directory with its own `AGENTS.md` or `CLAUDE.md`, a `history`-delivery provider keyed on that path saves the file's text once. The block's `rules` line lists what is in force.
- **Breadcrumbs.** `read`, `grep` and `code` results name the enclosing symbol of each range (`service.ts:120-164 in RefundService.create`).
- **Handed to subagents.** A subagent sees none of the parent's context, so every brief starts with the location block.
- **External changes are events.** The Workbench's file watcher reports a branch switch or edits made outside Lether with `emitEvent`, which joins the running turn at the next tool step. The agent is told the ground moved; it does not find out from a failed edit.

**As built:** the block is rendered before every model call and is never saved to history. Its lines are `root`, `cwd`, `package` (with that package's checks), `working` (the scope `verify` uses when given none, when it differs from the package), `git` (branch, head, modified and untracked counts, or "not a repository"), `mode`, `checks`, `focus` (the last six files read or changed) and `task`. The ledger (`<tasks>`) and, when other threads exist, the roster (`<threads>`) follow it. There is no `project` or `rules` line. Nested `AGENTS.md` and `CLAUDE.md` files load the first time the agent works under their directory (`src/config/instructions.ts`). `read` and `grep` label ranges with their enclosing symbol when the code index is on. The watcher, `--no-watch` to turn it off, reports outside changes to running threads as events.

## 9. Task ledger and follow-through

### 9.1 Why not the built-in task tool

`glove_update_tasks` (`packages/glove/src/tools/task-tool.ts`) replaces the whole list on every call, matches ids by exact content, has three statuses, and returns tasks only in its own result. Nothing re-shows the list, and compaction does not carry it. Over a long turn the list drifts out of view, and rewording a task silently makes it a new one.

### 9.2 The ledger

```ts
interface LedgerTask {
  id: string;                       // T1, T2 … assigned once, never reused
  title: string;
  detail?: string;
  status: "pending" | "in_progress" | "blocked" | "completed" | "cancelled";
  owner: string;                    // a thread id; the root thread's by default
  dependsOn: string[];
  accept: Acceptance[];             // what must be true to complete it
  evidence: string[];               // evidence ids that satisfied `accept`
  reason?: string;                  // required for blocked and cancelled
}

type Acceptance =
  | { kind: "check"; check: string; scope?: string }     // a named check from the project's check profile
  | { kind: "command"; command: string }                 // must exit 0
  | { kind: "review" }                                   // a verifier pass with no blocking findings
  | { kind: "stated"; statement: string };               // cannot be checked by machine; reported as unverified
```

The `tasks` tool takes operations, not a list: `add`, `start`, `complete`, `block`, `cancel`, `note`, `reorder`. Each carries the ledger revision it was based on, and a stale revision is rejected with the current ledger, as the goal runner in glove-memory does with `ifVersion`.

Rules the host enforces, whatever the model sends:

- One task `in_progress` per owner.
- `complete` succeeds only when every `check`, `command` and `review` acceptance has fresh evidence (section 10.2). Otherwise the result names what is missing.
- A task is never deleted. It is cancelled with a reason, and the history keeps every revision.
- `blocked` needs a reason and, when the user can unblock it, a question for them.
- A task that changes code gets a default acceptance from the check profile for the packages it touches, unless the model sets one.

The ledger is rendered at the tail before every model call (compact: id, status, title, missing acceptance). That is what keeps it consistent across compaction, session resume and steering. The TUI shows the same data from the store.

**Plans are ledgers.** In plan mode the agent explores read-only and proposes tasks with acceptance criteria and an approach note. Approving the plan writes the ledger; execution starts from it.

**As built:** the ledger, its operations and the rules above are as described (`src/ledger.ts`). Each `tasks` call carries the revision it was based on, and its operations apply together or not at all. Tasks are rendered in `<tasks>` before every model call. A task added with no acceptance gets the profile's `test` check by default (`defaultAcceptance` changes that). The ledger is part of the session snapshot, so it survives a resumed session. Plan mode is a permission mode (section 15); there is no separate step that turns an approved plan into a ledger.

**Alternative considered: `glove-memory/goals`.** Goals already have versioned commits, history, deferrals and a `validateChange` gate. They were not used for the ledger because a goal program's items are a fixed definition revised deliberately, while a coding task list changes every few minutes, and goal items have no acceptance field. Lether copies the rules and keeps the data model small. Goals remain the right tool for standing obligations a team wants on every session (for example "changelog updated"), mounted through the definition's `goals` field.

### 9.3 Follow-through: the completion gate

When the model answers without tool calls, core returns (`packages/glove/src/core.ts:2142-2144`). Lether puts the gate in the definition's `run`:

```ts
run: async (agent, ctx) => {
  let output = await ctx.defaultRun();              // a suspended turn (pending approval) throws through, untouched
  for (let round = 0; round < MAX_GATE_ROUNDS; round++) {
    const verdict = await completionGate(ctx);       // ledger, evidence, Stop hooks
    if (verdict.done) break;
    await agent.emitEvent({ id: verdict.id, source: "lether:gate", content: verdict.message, whenIdle: "defer" });
    output = await agent.processEvents(ctx.signal);  // an event turn in the same run, no fake user message
  }
  return output;
}
```

The gate fails, and the message says exactly why, when:

- a task is `pending` or `in_progress` and the reply neither asks the user something nor blocks the task;
- a task was completed and its evidence has since gone stale;
- files changed in this turn and no check has run on the current tree;
- a `Stop` hook returned a blocking decision.

It is bounded (3 rounds by default). If the gate still fails, the turn ends and the final message is prefixed by a host-written status: which tasks are open and what is unverified. The agent can stop without finishing; it cannot stop without that being visible.

**As built:** the gate is a loop in `Lether.run` around each turn of a thread (`src/lether.ts`, `src/gate.ts`), not a Foundry `run`. The thread is sent back with an event, at most `gate.maxRounds` times (default 3). Strictness is a setting: `standard` (default) wants the `test` and `typecheck` checks to pass on the current tree when the root thread changed files; `strict` wants every check in the profile and also holds the gate once for a weakened check until the thread undoes it or gives a reason on a `Reason:` line; `off` drops the check requirement but keeps the task rules. When all that is missing is check evidence, the host runs the checks itself. A `Stop` hook (`SubagentStop` for a child) can ask for more work. A reply cut off at the output limit, or an empty reply, is sent back before the gate is judged. The result's `report` is written from host records with the sections Verified, Not verified, Checks weakened or changed, Open tasks and Waiting on the user; `complete` is false when the gate was not satisfied.

Work that outlives a turn uses Foundry's time primitives. Waiting on CI is `glove_foundry_sleep`; "keep this PR green" is `glove_foundry_schedule`. The ledger carries the task across the wake-up. Not built: a Lether session has no sleep or schedule.

## 10. Verification

### 10.1 Knowing what it wrote

Verification starts at the edit, not at the end:

- **Read before write.** `edit` and `write` check the file's current hash against the hash recorded when this session last read it. An edit to an unread or since-changed file is refused with an instruction to read it. This prevents edits against an imagined version of the file.
- **Edits answer back.** The result of an edit includes the applied diff and the change in diagnostics for the touched files from the language server: errors introduced and errors resolved. An unresolved import or a call to a function that does not exist comes back in the same tool result that wrote it.
- **Impact of signature changes.** When an edit changes an exported symbol's signature, the result lists its reference sites from the index ("`createRefund` has 7 callers in 4 files") so the agent updates them before a test has to say so.
- **Diagnostics at the tail.** A context provider lists current errors in focused files until they are fixed.

### 10.2 Checks and evidence

The **check profile** is discovered with the project card and stored per package: the commands for `typecheck`, `lint`, `test`, `build`, and how to run a single test file. A team can pin or extend it in `.lether/settings.json`. `verify` runs named checks, scoped to the packages that own the changed files, and parses the result into failing tests and first error lines; the full log goes to a file.

Every run writes an evidence record:

```ts
interface Evidence {
  id: string;
  check: string;            // "test", "typecheck", or a command
  scope: string;            // package path or "."
  tree: string;             // tree oid of the working tree when it ran (section 5.3)
  exit: number;
  summary: string;          // "128 passed, 0 failed"
  log: string;              // path to the full output
  at: string;  durationMs: number;
}
```

Evidence is **fresh** when its `tree` equals the tree oid now. Any write to the tree changes the oid and makes older evidence stale without anyone tracking it. Three things follow:

- The ledger and the gate ask one question: is there passing evidence for this check on this tree?
- Evidence is a cache. Asking for a check that already passed on the same tree returns the record instead of running it again.
- Evidence travels. If an implementer's worktree is merged by fast-forward, the lead's tree oid equals the worker's and the worker's evidence already covers it. After a real merge the oid differs and the checks run again, which is correct.

Evidence from a plain `shell` call counts too: the gateway recognises check-profile commands and records them, so the agent is not forced through `verify`.

### 10.3 Independent review

Checks cannot tell whether the change does what was asked. For that the lead delegates to the `verifier`: a separate definition with a different system prompt, read-only tools plus `verify`, and no access to the author's reasoning. Its brief is the task statement, the acceptance criteria and the diff. Its job is to refute: find the input that breaks it, the caller that was missed, the test that asserts nothing. It reports findings with severity through a schema-validated `submit_review` tool, and a review with no blocking findings is the evidence for a `review` acceptance.

Review is risk-based, because it costs a second model pass: on by default for changes above a size threshold or touching paths a team marks sensitive, off for small edits, and always available as `/review`.

### 10.4 Rules against false green

- For a bug fix the default plan is: write a failing test, record the failing evidence, fix, record the passing evidence. The final report shows both.
- A change that deletes tests, adds `.skip`/`xfail`, loosens an assertion or edits the check profile is flagged by the gateway and listed in the final report under its own heading. It is allowed; it is never silent.
- The final message has a fixed closing section written from host data, not by the model: **Verified** (check, scope, result), **Not verified** (and why), **Open tasks**.

**As built:** 10.1 is built: `edit` and `write` refuse a file that was not read or has changed since, an edit's result carries the diagnostics it introduced and resolved (when a semantic provider covers the file, within a 2 s budget), a change to an exported symbol lists its name-based callers, and `<diagnostics>` lists errors still open in focused files. 10.2 is built: the check profile comes from manifests and `checks` in settings, evidence is keyed on the tree oid, a passing check on the same tree is a cache hit, and a check-profile command run through `shell` is recorded as evidence too. A pass with a scope satisfies the gate only when every changed file lies under a passing scope for that check on this tree (the root and the thread's default scope cover everything); otherwise the host runs the check at the root. A directory that is a repository of its own, which git records as one link, has its files folded into the oid, four levels deep, so a write there makes evidence stale like any other; submodules are left as git records them. 10.3: the `verifier` thread kind (read, glob, grep, shell, verify, message, submit_review) records a review through `submit_review`, and a review with no blocking findings satisfies a `review` acceptance. Review is not started automatically by change size or sensitive paths, and there is no `/review` command. 10.4: the gateway flags a deleted test file, a new skip or only marker, fewer test cases, assertions changed in the turn that changed the code they test, and a changed check command; they appear under "Checks weakened or changed". Writing a failing test first is guidance in the system prompt, not a rule the host enforces.

## 11. Subagents and coordination

### 11.1 Threads, parents and children

A **thread** is one agent's line of work: its own transcript, its own context window, its own settings and an id. All work in Lether happens on a thread, and every form of help in this section is a thread started by another thread.

- **Root thread.** The user's session. Elsewhere in this spec "the lead" means the agent on the root thread.
- **Parent and child.** A thread that starts another is its parent; the thread it starts is its child. A child has one parent and reports only to it. The user talks to the root and watches the children in the TUI.
- **Continue, not only start.** A parent can send a further message to a child by id, and the child answers with its context intact.
- **A child never holds more than its parent.** Permission mode, tools and sandbox grants can only narrow on the way down.

```ts
interface LetherThread {
  id: string;                        // th_1, th_2 … unique within the root's session
  name: string;                      // short label other threads see, e.g. "parser-fix"
  parent?: string;                   // absent on the root
  depth: number;                     // 0 for the root
  agent: string;                     // "self", "explore", "plan", "verifier" or a custom agent
  context: "fresh" | "fork";         // what it started with
  where: "in-run" | "durable";
  overrides: {
    model?: string;  effort?: "low" | "medium" | "high";
    mode?: string;   tools?: string[];
    maxTurns?: number;  maxTokens?: number;
  };
  checkout: string;                  // the parent's checkout, or its own worktree
  status: "running" | "waiting" | "done" | "failed" | "cancelled";
  goal: string;
}
```

Thread records live in `LetherStore`. The ledger's `owner`, the location block, hook payloads and the TUI all name threads by this id.

Foundry's mesh already has a `FoundryMeshThread` (`packages/glove-foundry/src/mesh.ts:92`), which is a message exchange between two agents' conversations. In this spec "thread" always means a Lether thread, and the type is `LetherThread` to keep the two apart. Foundry's durable-subagent docs already use parent and child in the sense used here.

**As built:** `LetherThread` (`src/threads.ts`) has the id, name, parent, depth, agent, context, overrides, status and goal above. Built-in kinds are `self`, `explore` (read, glob, grep, message; plan mode) and `verifier`; more come from `agents` in the options and from subagent files (section 12). There is no `plan` kind: plan is a mode, with its own model role. In place of `where: "in-run" | "durable"`, a child has `isolation` (`shared`, the default, or `worktree`) and may run in the `background`, optionally `detach`ed so the parent can end its turn. Every child runs in the same process as its parent. Overrides are `model`, `effort` (passed to a model function, which decides what to do with it), `mode`, `tools`, `maxTurns`, `maxTokens` (a budget of input plus output tokens) and `maxSeconds`. Thread records are part of the session snapshot.

### 11.2 Where a thread runs

A child runs in one of two places. The third row is not a child: it is the same thread, resumed later.

| Kind | Primitive | Lives | Use |
| --- | --- | --- | --- |
| In-run child | Foundry `defineSubagent` (a core subagent with projected tools) | Inside one tool call | Exploration, planning, focused review, anything read-only that returns a conclusion |
| Durable child | `durableSubagents` slot | Its own instance, conversations and runs | Writing code in parallel, long tasks, independent verification |
| Same thread, later | `glove_foundry_sleep`, `glove_foundry_schedule` | A later run of the same conversation | Waiting on CI, periodic checks |

Named agents built in: `explore` (small model, read-only tools, returns findings with references) and `plan` (strong model, read-only, returns a proposed ledger). Custom ones are discovered from `.lether/agents/*.md`, `.claude/agents/*.md` and enabled plugins, and built by the `subagents` resolver. `self` is not a named agent: it is the parent's own assembly, described next.

### 11.3 Spawning itself

A named agent brings its own prompt and tool set. `agent: "self"` starts a child that is Lether again: the same system prompt, instruction files, skills, tools and gateway, on the same Workbench. The parent changes only what the goal needs.

```ts
agent({ runs: [
  // a second attempt at a hard bug: everything the parent knows, a stronger model
  { agent: "self", context: "fork", model: "strong", effort: "high",
    prompt: "The cache fix failed twice. Find the real cause and report it with evidence." },
  // a mechanical change: a cheap model, its own worktree, a hard budget
  { agent: "self", context: "fresh", model: "small", where: "durable", maxTurns: 40,
    prompt: "<brief>" },
  // continue an existing child
  { thread: "th_4", prompt: "The schema moved to packages/db. Redo step 2." },
] })
```

| Setting | Values | Rule |
| --- | --- | --- |
| `agent` | `self` or a named agent | `self` copies the parent's assembly; a named agent brings its own prompt and tools |
| `context` | `fresh`, `fork` | `fresh`: the child sees only the brief. `fork`: it starts with a copy of the parent's transcript up to the call. Default `fresh` |
| `model` | A tier from settings (`small`, `default`, `strong`) or an allowed model id | The parent's model when omitted |
| `effort` | `low`, `medium`, `high` | Applied where the model adapter has a reasoning setting |
| `mode`, `tools` | A permission mode; a subset of the parent's tools | Narrowing only |
| `maxTurns`, `maxTokens` | Numbers | Required for `self`, with defaults in settings. Spent from the parent's budget |
| `where` | `in-run`, `durable` | `in-run` returns inside the parent's tool call. `durable` gets its own worktree and runs, and outlives the parent's turn |

Every setting except `context: "fork"` also applies to named agents. When spawning itself pays:

| Goal | Child |
| --- | --- |
| A second attempt at a problem the parent is stuck on | `self`, `fork`, stronger model, high effort |
| The same mechanical change across many packages | One `self` per package: `fresh`, small model, `durable` |
| Compare two approaches without filling the parent's context | Two `self` forks; the parent reads both reports and keeps one |
| A long, noisy job such as reading logs | `self`, `fresh`, the parent's model; only the report returns |

How each form is built:

- **In-run child.** Lether's `agent` tool builds the child itself, in the shape of a core subagent factory, which receives the parent's store and controls (`packages/glove/src/extensions.ts:122-131`). For `self` it calls the modules that assembled the parent (`prompt.ts`, `tools.ts`, `gateway.ts`) with the overrides applied. Its transcript is a store from `createSubAgentStore(name, true)`, which is what lets the parent continue it.
- **Fork.** `LetherStore` copies the parent's messages into the child's store, stopping before the parent's pending tool-call message, and the brief arrives as the child's next user message. A fork on the parent's model with the same tools reuses the provider's cached prefix. A fork on another model pays for the whole transcript once.
- **Durable child.** A delegation to the `implementer` slot, which is assembled from the same modules as the root. A Foundry delegation carries only a task string (`packages/glove-foundry/src/delegation.ts:58`), so the overrides live in the thread record and the worker's `model` and `tools` resolvers read it by `ctx.delegation.id`.

Limits the host enforces:

- **Depth.** `threads.maxDepth` is 1 by default: a child is not offered the `agent` tool. Raising it is a settings change.
- **Count and budget.** `threads.maxLive` caps live children per root. A child's turns and tokens are spent from its parent's budget, so a tree of threads cannot cost more than the root was allowed.
- **Writers.** In-run children share the parent's checkout, so at most one child in an `agent` call may hold writing tools. The others are read-only or `durable`.
- **Ledger and gate.** A child owns the tasks its parent assigned and can add sub-tasks under them. The completion gate runs per thread, on the tasks that thread owns, and the child's `submit_report` goes to its parent.
- **Hooks.** `SubagentStart` and `SubagentStop` carry the thread id, parent id, depth and overrides, so a hook can refuse, for example, a strong-model child.

**As built:** the `agent` tool takes `runs` (up to 8, started or continued together), `wait`, `stop` and `discard` (for background threads and their worktrees). Each child is built by Lether from the same assembly as its parent, with the overrides applied; a fork copies the parent's conversation up to the call. Defaults (`DEFAULT_THREAD_LIMITS`): `maxDepth` 1, `maxLive` 8, `maxExchange` 6, `maxBodyChars` 8000, `maxTotal` 64 threads per session, `maxWorktrees` 4 and `maxMessages` 500. A child's turns and tokens count against the budget its parent gave it (`childBudget` sets the default). In a shared checkout at most one child of an `agent` call may hold writing tools, and a `self` child does unless its tools or mode say otherwise, so two `self` children in one call are refused unless each has `isolation: "worktree"`. A worktree child's changes come back through `integrate`, which merges them into the parent's checkout and may ask the user about the merge; `discard` deletes them, and worktrees still open when the session ends are kept and reported. There is no `submit_report`: a child's final reply is its report, and the host adds what it observed (changed files, evidence) to it. A child always keeps `message`, whatever tool list it was given.

### 11.4 Messages between threads

Threads talk to each other with one tool, `message`, and every message reaches its reader in one XML envelope that names the sender, the recipient and the message it answers. The brief that starts a child and the report that ends it are the first and last messages of the same exchange.

```ts
message({ to: "th_1", kind: "question", expects: "reply", body: "…" })   // to: a thread id, "parent" or "children"
message({ to: "th_3", re: "m_17", kind: "answer", body: "…" })           // re: the message this answers
```

What the readers see, over one back-and-forth:

```xml
<thread-message id="m_17" from="th_3" name="parser-fix" relation="child" to="th_1" kind="question" expects="reply">
The fix needs a column added in packages/db/src/schema.ts. Do I own that file, or does th_4?
</thread-message>

<thread-message id="m_18" from="th_1" name="root" relation="parent" to="th_3" re="m_17" kind="answer">
th_4 owns it. Ask th_4 for the column and keep your change behind the existing type.
</thread-message>

<thread-message id="m_19" from="th_3" name="parser-fix" relation="sibling" to="th_4" kind="question" expects="reply">
I need refunds.captured_amount as a nullable integer. Can you add it in your migration?
</thread-message>
```

| Attribute | Written by | Meaning |
| --- | --- | --- |
| `id` | Host | Message id, unique within the root's session. Also the idempotency key for delivery |
| `from`, `name` | Host | The sender's thread id and its short name |
| `relation` | Host | What the sender is to the reader: `parent`, `child` or `sibling` |
| `to` | Sender | A thread id, `parent` or `children` |
| `re` | Sender | The id of the message this one answers. A chain of `re` is one back-and-forth |
| `kind` | Sender | `brief`, `note`, `question`, `answer`, `report` or `cancel` |
| `expects` | Sender | `reply` while the sender is waiting; absent otherwise |

Each thread knows who it can address from a roster that a context provider renders before every model call, next to the location block:

```text
<threads>
you      th_3  parser-fix    self     model strong  depth 1
parent   th_1  root          self                   running
sibling  th_4  db-migration  self     model small   running   owns packages/db
sibling  th_5  explore-auth  explore                done
open     m_19 to th_4, waiting for a reply
</threads>
```

Rules:

- **Names.** A thread gets a short name when it is started (`name` in the `agent` call, otherwise derived from its goal). Ids address; names make the roster and the transcript readable.
- **The host writes the header.** The sender supplies only `to`, `re`, `kind`, `expects` and the body. `id`, `from`, `name` and `relation` come from the thread record, so a thread cannot pose as another. The body is XML-escaped, so it cannot close the tag or forge a second message; core's default event formatter escapes the same way (`packages/glove/src/events.ts:110-131`).
- **Who can be addressed.** Any thread in the same root session: parent, children and siblings. Nothing crosses to another root.
- **A message is not the user.** The system prompt states that thread messages come from other agents. A child follows its parent's brief and later messages within what it was granted. A sibling's message is information or a request, never an order. No message changes permissions, tools or budget; only the `agent` call that started a thread sets those.
- **Delivery.** A message is a core event: `emitEvent({ id, source: "thread:th_3", kind, content, whenIdle })`, rendered into the envelope by Lether's `EventFormatter` (the `events.formatter` option, `packages/glove/src/glove.ts:381`). A running thread reads it at its next tool step. A `question`, `answer` or `cancel` wakes an idle durable thread; a `note` waits for its next turn. The event id is the message id, so a repeated delivery is dropped.
- **In-run children.** A parent is inside the `agent` call while its in-run children work, so a child's question to its parent comes back as that child's result with status `waiting`. The parent's answer, sent with `re`, continues the child. Siblings in the same call message each other directly.
- **Durable children.** Messages cross processes through Foundry. Foundry's model-facing message tool accepts only the actual parent and declared children (`packages/glove-foundry/docs/durable-subagents.md`), so Lether's host code delivers sibling messages itself, addressed to the recipient's conversation.
- **Open questions are tracked.** A message with `expects="reply"` stays open until a message with a matching `re` arrives. Open questions show in the roster. A thread cannot pass the completion gate while a question addressed to it is unanswered, and a child with an open question to its parent ends its turn as `waiting`.
- **Bounds.** A body is capped at 2k tokens by default; longer material goes in a file and the message carries the path. `threads.maxExchange` (default 6) limits consecutive messages between two threads with no ledger change; past it the host stops the exchange and tells the parent.
- **Record.** Every message is stored in `LetherStore` with sender, recipient, `re`, kind and delivery time, and the TUI shows each exchange as a conversation. `message` is a tool, so permission rules and `PreToolUse` hooks apply to it.

**As built:** the envelope, its attributes and the rules above are as described, with these differences. A body is capped by `threads.maxBodyChars` (8000 characters), not tokens. Messages are delivered as core events in the same process, grouped in a `<thread-messages>` block; a background child's final report arrives in `<thread-reports>`. Messages are kept in the session snapshot, and each one raises the `ThreadMessage` hook event and a `thread.message` stream event. The TUI's thread roster and `/focus` show a thread's transcript, not each exchange as a separate conversation. There is no Foundry path, because there are no durable children.

### 11.5 Running several at once

The Executor runs the tool calls of one model response one after another (`packages/glove/src/core.ts:1281`), so three `glove_invoke_subagent` calls in a response run serially. Until core can run read-only calls concurrently (section 18), Lether's `agent` tool takes a list:

```ts
agent({ runs: [{ agent: "explore", prompt: "…" }, { agent: "explore", prompt: "…" }] })
```

It builds the children and awaits them together under a concurrency cap, and emits `subagent_invoked` and `subagent_completed` for each so the TUI and inspector show them as they do core subagents.

Write work is parallel through delegation instead. `glove_foundry_delegate({ to: "implementer", task })` returns at once; each delegation is its own conversation on the worker instance, so several run at the same time as separate processes, limited by `maxConcurrentRuns` and `execution.maxConcurrent`. The lead keeps working or talking to the user; results arrive in its conversation as `<delegation status="completed">` messages, into the running turn at the next tool step or as a new run.

### 11.6 The handoff contract

A subagent starts with nothing but its prompt, so the lead writes a brief with a fixed shape, and workers answer through a schema-validated `submit_report` tool instead of free text:

| Brief | Report |
| --- | --- |
| Goal and why it matters | What was done |
| Location block and relevant repo map | Changes, as `path:line` |
| Constraints and what is out of scope | Evidence ids |
| Files it owns | What was not done, and why |
| Acceptance criteria | Questions and risks |
| Budget: turns and tokens | |

A child with a question sends its parent a `question` message (section 11.4); the parent answers with `re` or asks the user. For durable children the message travels on Foundry's `glove_foundry_ask` and `glove_foundry_reply` path.

**As built:** the brief is the `goal` the parent gives, plus what extensions add to it: a repo map of the directory the goal names, when the code extension is on (`src/threads/brief.ts`, `src/code/extension.ts`). Like any thread, the child sees its own location block before every model call. A verifier started with `task` gets a brief the host writes from that task and its diff. There is no `submit_report` tool and no report schema: the child's last reply is the report.

### 11.7 Keeping parallel writers apart

- **One worktree per delegation.** The worker creates it on first run from the commit named in its brief (idempotent on the delegation id) and is granted only that sandbox.
- **Ownership in the ledger.** A delegated task's `owner` is the child's thread id. The lead does not edit files a live delegation owns; the gateway refuses the edit and says who owns it.
- **The lead integrates.** On a completed report the lead merges the worker's branch into its checkout, resolves conflicts itself, and runs the checks on the integrated tree. Worker evidence carries over only when the tree oid matches.
- **Workers inherit little.** `inherit: { context: true }` copies the instance context once. Workers get the project's instruction files and skills through their own resolvers, the same Workbench, and no memory of the user's conversation.
- **Cleanup.** The slot's `cleanup` removes worktrees and branches that were merged or abandoned.

**As built:** parallel writers are background or foreground children with `isolation: "worktree"`, at most `threads.maxWorktrees` (4) at once. A worktree is made from the parent's files as they are, uncommitted changes included. The parent brings a child's work back with `integrate`, then runs the checks on the integrated tree; evidence from the worktree carries over only when the tree oid matches. Ownership of files is not enforced by the gateway. `discard` removes a worktree without integrating it, and worktrees left at the end of a session are kept and listed. A worktree whose state cannot be read (a stale lock on its index, say) counts as holding work: it is kept, and it holds the parent's gate (before a review found it, such a worktree was taken for empty and removed with its branch).

## 12. Skills, commands, plugins and instruction files

Lether reads the formats people already have. The table is the contract; the format details are in the linked docs and are re-checked when this layer is built.

| Existing thing | Where Lether looks | Becomes |
| --- | --- | --- |
| Agent Skills ([spec](https://agentskills.io/specification)) | `.agents/skills/`, `.claude/skills/`, `.lether/skills/` in the project; the same under `~`; enabled plugins | An entry in Lether's `SkillReader`, listed in `glove_read_skill`'s description and loaded on demand |
| Slash commands (`.claude/commands/*.md`, user-invocable skills) | Same roots | `defineSkill` with `/name` wired for the user, arguments substituted |
| Subagent files (`.claude/agents/*.md`, [docs](https://code.claude.com/docs/en/sub-agents.md)) | Project, user, plugins | An in-run subagent from the `subagents` resolver |
| Hooks in settings or `hooks/hooks.json` ([docs](https://code.claude.com/docs/en/hooks.md)) | Project, user, plugins | Handlers on Lether's hook bus (section 14) |
| `.mcp.json` ([docs](https://code.claude.com/docs/en/mcp.md)) | Project, user, plugins | MCP catalogue entries (section 13) |
| Claude Code plugins (`.claude-plugin/plugin.json`, [reference](https://code.claude.com/docs/en/plugins/manifest-reference.md)) | Installed to `~/.lether/plugins/`, from a path, git URL or marketplace file | All of the above, namespaced `plugin:name` |
| `AGENTS.md` ([agents.md](https://agents.md/)), `CLAUDE.md` | Project root and ancestors at start; subdirectories when entered | Instruction text (section 8) |
| Permission rules in settings ([docs](https://code.claude.com/docs/en/permissions.md)) | `.claude/settings.json`, `.lether/settings.json` and their local and user variants | Rules in Lether's permission policy (section 15) |

### 12.1 Skills

Core's filesystem loader reads only `name`, `description`, `priority` and `hidden`, treats sibling `.md` files as sections, and ignores subdirectories (`packages/glove/src/content-skills-fs.ts`). That drops `references/`, `scripts/` and `assets/`, and the frontmatter is not real YAML. Core's `useReadSkill` accepts any `SkillReader`, so Lether implements the reader and keeps the rest:

- Full YAML frontmatter. `name` and `description` build the listing, within `listingBudgetTokens`.
- Progressive disclosure as the spec describes: the listing at start, the body on `glove_read_skill({ name })`, a bundled file on `glove_read_skill({ name, section: "references/api.md" })`.
- Scripts are never loaded into context. The skill's directory path is given, and the agent runs them through `shell`, under the same permission rules as any command.
- Claude Code's extra keys are honoured where there is an equivalent and ignored with a debug note otherwise: `allowed-tools` narrows tools through `filterTools` while the skill is active, `disable-model-invocation` sets `hidden`, `context: fork` runs the skill as an in-run subagent, `paths` limits when it is listed.
- Inline shell injection in a skill body runs through the gateway like any other command, and only for trusted sources.

Nearest scope wins on a name clash (project over user over plugin), with a warning.

### 12.2 Plugins are data

A plugin contributes skills, commands, subagents, hooks and MCP servers. None of those are Foundry definitions, so enabling a plugin never changes code: it adds an entry to the instance's `context.plugins`, and the definition's resolvers (`skills`, `subagents`, `tools`, the hook bus, the MCP catalogue) read the enabled set on the next run. `lether plugin add`, `enable` and `disable` are writes through the Foundry client.

Plugin parts Lether has no surface for (output styles, themes, status lines) are skipped and reported by `lether plugin doctor`, which prints what each installed plugin contributes and what was ignored.

### 12.3 Instruction files

- At session start Lether loads instruction files from the project root and its ancestors up to the home directory, outermost first, and concatenates them into the system prompt. They are part of the stable prefix.
- `AGENTS.md` and `CLAUDE.md` are both read. When a directory has both and one only points at the other, the duplicate is dropped.
- `@path` imports are followed to a fixed depth, inside the project only.
- Subdirectory files load when the agent first works there (section 8).
- Lether does not add a `LETHER.md`. Notes specific to Lether go in `AGENTS.md`.

**As built:** the table above is built, with these limits. Skills, command files and subagent files are read from `.agents/`, `.claude/` and `.lether/` in the project and under the home directory, and from enabled plugins; within a scope `.lether` wins over `.claude` over `.agents`. Skills reach the model through core's `glove_read_skill` with Lether's reader; `disable-model-invocation` hides a skill from the listing, `paths` lists it only once a focused file matches, and `context: fork` tells the model to run it in a forked child; `allowed-tools` is ignored, because a skill cannot widen or pre-approve tools. Command files and user-invocable skills become slash commands that a surface expands with `expandCommand`; their inline shell lines run only for a trusted source, through the gateway. MCP prompts become commands too. Plugins are installed to `~/.lether/plugins/<name>/` by `lether plugin install` from a directory, a git URL or a marketplace file; which are enabled is kept in `~/.lether/plugins/state.json`, and a project's `enabledPlugins` can enable or disable one for itself. `lether plugin doctor` reports what each plugin contributed and what was ignored. Instruction files are concatenated from the root and its ancestors, with `@path` imports followed and duplicates that only point at each other dropped; nested files load when the agent first works under their directory. There is no `.lether/layers` or `.lether/subscribers`.

## 13. MCP

glove-mcp already connects over stdio and Streamable HTTP, bridges tools as `server__tool`, and exposes resources and prompts as utility tools (`packages/glove-mcp/src/connect.ts`, `utilities.ts`). It has no legacy SSE transport and nothing reads `.mcp.json`. Lether adds the configuration, lifecycle and context-size handling.

**Configuration.** `.mcp.json` in the project, `~/.lether/mcp.json` for the user, and plugin-provided servers are merged into a catalogue, with `${VAR}` expansion in commands, arguments, URLs and headers. Each entry becomes a `McpCatalogueEntry`. Servers defined by a repository or a plugin start only after the user has approved that exact configuration (section 15).

**Credentials.** The `mcpAdapter` on the definition supplies stdio environment through `getStdioEnvironment` and HTTP credentials through `getAuthHeaders`. OAuth servers use `runMcpOAuth` and `FsOAuthStore` from `glove-mcp/oauth`, triggered by `lether mcp login <server>`; tokens stay in `~/.lether/credentials/` at mode 0600 and never appear in a prompt, a tool input or a log. An `auth_expired` result becomes a TUI notice with the login command.

**Lifecycle.** A stdio server started inside a run would be spawned and torn down on every turn, and many take seconds to start. Two steps:

1. First release: the tool list of each server is cached on disk keyed by its configuration hash, so tools are offered without connecting, and the connection opens on the first call in a run.
2. Then: the Workbench's MCP hub keeps stdio servers alive and re-exposes each on loopback Streamable HTTP. Runs connect to the hub with glove-mcp unchanged, and server state survives between turns.

**Context size.** Ten servers can mean hundreds of tool schemas. Lether keeps them out of the prefix:

- Read-only MCP tools are projected into `execute_js` as functions (`fnsFromMcp`, grouped by server), so listing issues and filtering them is one program and only its last value returns.
- Tools that write stay direct, so each call passes the permission gate; code cannot call a permission-gated tool.
- Past a threshold of total schema size, servers are not mounted until asked for: the `discovermcp` subagent that `mountMcp` registers activates one when a task needs it.

**Policy.** Per-tool allow, ask or hide follows the same rule syntax as everything else (`mcp__github__create_issue`, mapped to the bridged name). Without a rule, tools the server marks read-only are allowed and the rest ask.

**Prompts and resources.** A server's prompts appear as `/server:prompt` commands. Resources are read through the utility tools and can be attached by the user as `@server:uri`.

**As built:** the catalogue merges `.mcp.json` in the project, `~/.lether/mcp.json`, `mcpServers` in settings and enabled plugins, over stdio and Streamable HTTP (no SSE); `${VAR}` references are checked when it is read and substituted only when a connection opens. Servers defined by the repository or a plugin it enables run only when the project is trusted. Each session connects to a server on its first call and closes it at the end; tool lists are cached on disk by configuration hash so tools are offered before anything starts. The MCP hub is not built. Past `deferAbove` (40000 characters of names, descriptions and schemas) no server's tools are offered until the model activates the server with `mcp_servers`. Tools a server marks read-only are of kind `read` and also appear as functions in `execute_js`; the rest are of kind `external` and ask unless a rule allows them. `hidden` patterns keep tools from being offered. `lether mcp login` runs the OAuth flow and stores tokens in `~/.lether/credentials/` (directory 0700, files 0600), keyed by server name and URL; tokens are not refreshed, and a rejected token gives `auth_expired` with the login command. Prompts are offered as commands; resources are read through tools, and there is no `@server:uri` attachment.

## 14. Hooks and customization

### 14.1 The hook bus

Lether defines lifecycle events with the same names and payload shapes as Claude Code hooks where they overlap, so existing hook configuration runs unchanged. Each event is raised from a specific place:

| Event | Raised by | A handler can |
| --- | --- | --- |
| `SessionStart`, `SessionEnd` | First run of a conversation or a resume; client exit | Add context |
| `UserPromptSubmit` | `run`, before `defaultRun()` | Block the prompt, add context |
| `PreToolUse` | Gateway step 2 | Deny, ask, allow, replace input, add context |
| `PermissionRequest` | Gateway, when policy says ask | Decide on the user's behalf |
| `PostToolUse`, `PostToolUseFailure` | Gateway step 7 | Add context, flag the result |
| `SubagentStart`, `SubagentStop` | `agent` tool and delegation events | Add context; block stop with a reason |
| `TaskCreated`, `TaskCompleted` | Ledger | Veto a completion with a reason |
| `PreCompact`, `PostCompact` | Subscriber on `compaction_start` and `compaction_end` | Add compaction instructions; observe |
| `Stop` | Completion gate | Block with a reason (the agent continues) |
| `FileChanged`, `CwdChanged` | Workbench watcher and shell | Observe, add context |
| `Notification` | Pending approval, idle, finished | Observe |

Matchers and permission-style conditions accept Claude Code tool names through an alias table (`Bash` is `shell`, `Read`, `Edit`, `Write`, `Glob`, `Grep`, `Agent` is `agent`, `mcp__server__tool` is `server__tool`).

Handler types:

- **`command`**: a process that receives the event as JSON on stdin and answers with an exit code and optional JSON, following the published contract (exit 0 passes, exit 2 blocks with stderr as the reason, JSON output can carry a decision). It runs in the Workbench with a timeout.
- **`module`**: a TypeScript function in `.lether/hooks/*.ts` with typed payloads and results. This is the native form, and the fast one: no process per call.
- **`prompt`**: a typed question answered by a small model through `llmClassifier` from glove-classifier, for judgement calls such as "does this command touch production?".
- **`http`**: POST the event to a URL. Later.

Handlers for one event run in a defined order (managed, user, project, plugin), in parallel where they only observe. The most restrictive decision wins. A handler that fails or times out does not block unless it is marked to.

**As built:** the bus (`src/hooks.ts`) raises 18 events: the 17 above (counting each pair separately) plus `ThreadMessage`, raised for each message between threads. `Notification` is raised for an approval request, a question to the user, the end of a turn and worktrees kept at the end of a session. `command` handlers come from the `hooks` key of settings files and from plugins' `hooks/hooks.json`, in Claude Code's shape, and run with a timeout. `module` handlers are `.lether/hooks/*.ts` (or `.mts`, `.js`, `.mjs`) files, in the project or under the home directory, that export handlers per event (`defineHooks`). Handlers can also be registered on the `HookBus` in code. `prompt` and `http` handlers are not built; settings that name them are skipped and reported. The alias table maps Claude Code's tool names (`Bash`, `Read`, `Edit`, `Write`, `Glob`, `Grep`, `Task` for `agent`) onto Lether's. Repository-defined hooks run only when the project is trusted. A review changed four things here. A decision a hook returns is normalised (`approve` is allow, `block` is deny, `hookSpecificOutput.decision.behavior` is read) and any other value counts as that hook failing, so it can no longer cancel a later deny. A command hook runs in its own process group, which a timeout or abort kills whole, and its output is capped. Calls made inside an `execute_js` program raise `PreToolUse` and `PostToolUse` under the tool they stand for, which the milestone check in section 19 asked for and the first build did not do. A rewind checkpoints the files as they are before putting the old ones back, so it can be undone.

### 14.2 Other extension points

| To change | Do this | Backed by |
| --- | --- | --- |
| Which model does what | `models` in settings: `lead`, `explore`, `plan`, `verifier`, `compact` | `model` resolvers; a function for per-request choice |
| The prompt | Instruction files; `prompt.append` in settings | `systemPrompt` resolver |
| Tools | `.lether/tools/*.tool.ts` exporting a plain Glove tool; or an MCP server | `tools` resolver; every tool passes the gateway |
| Subagents, skills, commands | Markdown files (section 12) | `subagents` and `skills` resolvers |
| Permissions and modes | Rules in settings | Section 15 |
| Checks | `checks` in settings | Check profile |
| Deeper behaviour | `.lether/layers/*.layer.ts`, `.lether/subscribers/*.subscriber.ts` | Foundry `defineLayer` and `defineSubscriber`, mounted by the definition |
| Everything | Fork the Foundry project: it is ordinary `defineAgent` code | Foundry |

Settings merge in this order, later winning except that a deny always holds: managed policy, `~/.lether/settings.json`, `.lether/settings.json`, `.lether/settings.local.json`, command-line flags. Lists such as permission rules concatenate. `.claude/settings.json` files are read at the matching level for the keys Lether understands.

Project-local TypeScript (tools, hooks, layers) is code that runs with the user's rights. It loads only after the trust prompt in section 15, and `lether doctor` lists everything loaded and from where.

**As built:** the rows for models, the prompt (`prompt.append`), tools (`.lether/tools/*.tool.ts`, `.tool.js` or `.tool.mjs`, or an MCP server), subagents, skills and commands, permissions and checks are built. Model roles are `lead`, `explore`, `plan`, `verifier` and `compact`; there is no `classify` role, because nothing in Lether asks a model to classify. A role's value is a name the surface resolves (`provider/model`, or a short name the surface maps). The rows for `.lether/layers` and `.lether/subscribers` and for forking a Foundry project are not built; a program that embeds Lether adds behaviour with a `LetherExtension` instead. Settings files are merged in this order, nearer winning, deny always holding and lists concatenating: managed policy (`LETHER_MANAGED_SETTINGS`), `~/.claude/settings.json`, `~/.lether/settings.json`, the project's `.claude/settings.json` and `.lether/settings.json`, then `.claude/settings.local.json` and `.lether/settings.local.json`, then command-line flags. Keys are `permissions`, `mode`, `checks`, `models`, `maxOutputTokens`, `vision`, `prompt`, `gate`, `threads`, `hooks`, `mcpServers`, `env` and `enabledPlugins`. `maxOutputTokens` is read by the `lether` command only; the daemon and the ACP adapter take a flag instead. `vision` is read by `assemble`, so it applies on every surface unless a flag or option says otherwise. From the project and local levels, allow rules, a wider mode and `env` apply only when the project is trusted; their deny and ask rules always apply.

## 15. Permissions and safety

**Policy.** A rule is `Tool` or `Tool(specifier)` in an `allow`, `ask` or `deny` list: `shell(pnpm test *)`, `read(.env)`, `edit(src/**)`, `github__create_issue`. Deny is checked first, then ask, then allow. The gateway evaluates the rule set against each call; for `shell` it parses the command so that `a && b` needs both parts allowed and a rule for `git status` does not allow `git status; rm -rf .`.

**Modes**, per session and switchable:

| Mode | Behaviour |
| --- | --- |
| `default` | Reads are free inside the project. Edits and commands ask unless a rule allows them. |
| `accept-edits` | Edits inside the checkout are allowed; commands still follow rules. |
| `plan` | Read-only tools only. Writing tools are removed with `filterTools`, so the model is not offered them. |
| `auto` | Everything inside the checkout is allowed; deny rules and the protected list still apply. For containers and CI. |

**Approvals** are Foundry's stored approvals. The gateway turns an "ask" into `requiresPermission`, Foundry writes the record, and the TUI shows it from the event stream and answers with `resolveApproval`. With a durable data adapter the run waits `approvals.waitMs`, then suspends, and a decision made an hour later resumes the turn at that call. "Always allow" in the prompt writes a rule to the local settings file. In headless mode an "ask" with no rule is a denial, and the output says which rule would have allowed it.

**Trust.** The first time Lether opens a project, and whenever the relevant files change, it shows what the repository wants to run (hooks, MCP servers, plugins, project-local TypeScript, skill shell injection) and asks once. Until then those are inert and the agent works with built-in capabilities only.

**Untrusted content.** File contents, command output, web pages, MCP results and subagent reports are data. The system prompt says so, and the structure backs it: tool results cannot change permission rules, settings or hooks, and edits to `.lether/`, `.claude/`, `.git/hooks/` and CI configuration always ask, in every mode.

**Secrets.** Default deny rules cover reading `.env*` and common key files. Credentials are resolved by adapters in the Workbench and never pass through the model. The gateway redacts strings that match known secret formats from tool results before they are stored, since Foundry's inspector stores tool results as they are.

**Network.** `letherd` binds loopback and requires its token on every request. Foundry refuses a non-loopback host without `requestAuthorization`; Lether sets it always.

**As built** (`src/permissions.ts`, `src/shellread.ts`, `src/physical.ts`, `src/gateway.ts`, `src/config/trust.ts`, `src/workbench/secrets.ts`):

- **Rules and order.** Rules are `Tool` or `Tool(specifier)` in `allow`, `ask` and `deny`. Deny is checked first, then the protected list, then ask, then plan mode's refusal of anything but reads and internal calls, then allow, then the mode's default. Path patterns in deny and ask rules and the protected list match without regard to case, so `read(.env)` also holds for `.ENV`; allow rules match case exactly. Every call has a kind: `read`, `edit`, `shell`, `internal`, `external` or `other`; the modes decide by kind, and `kindOf` classifies tools Lether did not define.
- **Shell lines.** A line is split into its commands and each must be allowed. A line with command substitution, `eval`, a loop, or a here-document given to a shell asks, because it cannot be checked against the rules.
- **What a line really touches.** A glob is expanded when the line is decided, from the directory the command runs in, and the command is decided for the files it matches; a match that is denied, leads out of the project or is not a plain file is not read without asking. After `cd dir &&` the rest of the line is decided from `dir`, and a `cd` out of the project, or one that may fail, leaves nothing after it decided as a project read (before this, `cd / && cat etc/passwd` passed under a `shell(cd *)` rule). A here-document is the receiving command's input and not a file read; a substitution in an unquoted body still asks. `> file` and `>> file` are decided as an edit of that file, with the edit tool's answer in every mode. Left as they were: a plain `$VAR` in `echo` asks, `printf` is an ordinary command, and the check and the run are two moments, so a file swapped between them is not caught.
- **Read roots.** `readRoots` (or `permissions.readRoots` in settings, a project's own waiting for trust) names directories outside the project that `read` and read-only shell commands may read without asking: system fonts, a toolchain's headers. Deny and ask rules still apply in them, and a path counts as inside one only when where it leads is. `glob`, `grep` and `code` stay inside the project.
- **Read-only commands are reads.** Inspection commands (`ls`, `cat`, `head`, `grep`, `find`, `wc`, `git status`, `git diff`, `git log` and similar, with an allowlist of flags, and output filters such as `| tail -40` at the end of a pipeline) are decided as reads of the files they would open, by the rules `read` obeys, so `cat .env` gets the verdict `read .env` gets and a read-only command needs no shell rule. A flag or form not on the list makes it an ordinary command again. A program name that might not be the system's own (found on PATH inside the project, through a relative PATH entry, or shadowed by an exported function) is not treated as an inspection, and neither is git when it could run something the repository names (a repository planted below the root, exec-capable configuration keys, configuration included from the working tree, submodules).
- **Physical paths.** Decisions use the path a file really leads to, with every link followed, dangling ones included, as well as the path as written. A shell path is walked a segment at a time, each link followed before a `..` after it, as the kernel does (before a review found it, `cat a/link/../x` was decided as a read of `a/x` and read the file above the link's target). A redirect target of digits or `-` is a descriptor only after `>&` or `<&`; `> 1` is a write to a file named `1`. A link inside the project cannot carry an edit or read past a rule for its target.
- **Protected paths.** Edits to `.lether/**`, `.claude/**`, `.github/workflows/**`, `.gitlab-ci.yml`, `.circleci/**`, and `.git` files and directories at any depth always ask, in every mode, `auto` included.
- **Default denies.** Reading, editing or writing `.env` and `.env.*`, and reading `*.pem`, `id_rsa` and `id_ed25519`, are denied unless the caller turns the defaults off. The workbench's `Vfs` fence also keeps git internals and key files out.
- **Modes.** As in the table above. `default` allows reads, internal calls and tools of kind `other` (no rule applies to them) and asks for edits, commands and external calls; `accept-edits` also allows edits; `auto` allows everything that no deny rule, ask rule or protected path stops. In `plan` mode only reads and internal calls run, and other tools are not offered.
- **Refusals carry reasons.** A refused call returns `Not run:` with the reason (the rule, the protected path, or that nobody was there to approve), a hint for what to do instead where the tool has one, and a note when the same call was refused before. A declined approval tells the model not to retry the call unchanged.
- **Approvals.** "Ask" calls the session's `approve` callback. Surfaces pass the interaction broker's, which holds the request until someone answers through `respond`, a policy answers, a timeout passes or it is cancelled with a reason. "Always allow" offers rules that would allow the call and writes the chosen one to `.lether/settings.local.json`. With no approver (headless), "ask" is a denial, and the result names the rule or flag that would have allowed it.
- **Trust.** Everything a repository's configuration would run or widen (hook commands, hook modules, MCP servers, project tools, enabled plugins, allow rules, a wider mode, `env`) is listed and hashed into one fingerprint; decisions are kept in `~/.lether/trust.json`. Until that fingerprint is trusted, those items are inert, and any change makes the project untrusted again. Language servers inside the project (`node_modules/.bin`, PATH entries under the root) are used only for a trusted project. The `lether` command does not prompt: it says what was withheld and points to `lether trust grant` or `--trust` (one run). The ACP adapter offers `/trust`; the daemon takes `trust` when a session is created. A user-installed plugin is trusted by installing it. Code is trusted by folder: every loadable file under `.lether/hooks` and `.lether/tools` is in the fingerprint, and a module that imports a file from outside its folder is not loaded (before a review found it, only the top-level files were hashed, so a changed import ran without a new question). Trust is recorded for the fingerprint that was shown; a project that changed while the question was open is asked about again.
- **Secrets.** Tool results pass through `redactSecrets` (patterns anchored on vendor prefixes, key blocks, authorization headers and credentials in URLs) and, by default (`redactEnvironment`), a mask for the values of credential-named environment variables from the host, the settings' `env` and the shell's exports. This covers what the model reads, events and stored conversations. The full logs the workbench keeps on disk are not redacted.
- **Not built.** An OS-level sandbox for commands, and network rules for what commands may reach. An allowed command runs with the user's rights and does whatever it does, including through scripts it runs.

## 16. Efficiency

Efficiency is measured as cost and time per completed, verified task. The design choices, by where they save:

### 16.1 Context

- **Cache-stable prefix.** System prompt, instruction files, project card and the direct tool list are identical for a whole session, and the adapter is created with `cache: true`. Anything that changes goes through a context provider. Enabling a plugin mid-session is announced as a cache break.
- **Bounded results.** No tool returns more than a fixed budget. The rest is in a file the agent can read by range.
- **Old results shrink.** `enableToolResultSummary` with a `generateToolSummary` on every tool.
- **Compaction that knows the work.** `compactionInstructions` ask for decisions made, approaches rejected and why, files changed, and anything the user said about how they want the work done. The ledger, location, diagnostics and evidence are not in the summary because they are live state and reappear on their own.
- **Lazy everything.** Skill bodies, nested instructions, MCP schemas and language servers are loaded when first needed.

### 16.2 Round trips

Core executes tool calls serially, so the saving is in making fewer calls, each doing more:

- **Batch-shaped tools.** `read` takes several files and ranges, `edit` several edits, `grep` several patterns.
- **Reads in code.** `execute_js` over `fs.*`, `code.*`, `git.*` and read-only MCP functions lets one program search, filter, outline and read slices, with `Promise.all` inside, and return only the answer. Tools that write are excluded from the REPL so every write stays gated.
- **Exploration delegated.** An `explore` subagent spends small-model tokens and returns a paragraph.

### 16.3 Models and reuse

- **Tiered models.** Small for `explore`, compaction, hook prompts and classification; default for the lead; strong with high reasoning effort for `plan` and `verifier`. Each is a settings key, and the `model` field resolves to a function where the choice changes within a run.
- **Evidence as a cache.** A check that already passed on this tree does not run again (section 10.2).
- **Warm Workbench.** The index, language servers, MCP servers and shell sessions outlive runs, so a turn does not pay for them again.
- **Budgets.** Turns, tokens and wall time per subagent and per delegation, in the brief and enforced by `maxTurns` and `runTimeoutMs`. `/cost` reports spend per task from the `token_consumption` events, cached tokens included.

### 16.4 Measured, not assumed

`benches/lether-bench` runs a fixed set of tasks against real repositories (bug fix with a failing test, multi-file refactor, feature across packages, question answering with references) and reports, per task: solved and verified, input and output tokens, cache-read share, model calls, wall time, and number of completion-gate rounds. Each efficiency feature above must show its effect on that suite before it is on by default, and the suite gates the release.

Initial targets, to be revised after the first baseline: cache-read share above 70% of input tokens in sessions longer than 10 turns; no tool result above 8k tokens; median gate rounds per task below 1.

### 16.5 As built

- **Prefix and cache.** The system prompt (Lether's prompt, instruction files, the project card, extension instructions) and the tool list stay fixed for a thread unless an extension's tools change (`toolsVersion`), for example when an MCP server is activated. Location, ledger, roster and diagnostics come through context providers at the tail. Lether builds no model adapter; the three surfaces build theirs with glove-core's `createAdapter` and `cache: true`. `cacheAccounting` says how a provider counts cached input, for usage and budgets.
- **Bounded results and summaries.** Every result is bounded, with the full text of a command in a log file. Old results are summarised (`enableToolResultSummary`). Compaction uses instructions that leave out the ledger and location, a `PreCompact` hook can add to them, and the `compact` model role picks the model it runs on.
- **Turn limit.** `maxTurns` caps the model calls of one turn (default 120; a child can be given its own). A turn that reaches it ends with glove-core's "Reached the maximum number of turns" reply, which ACP reports as stop reason `max_turn_requests`. `stopped` is for token and wall-time budgets.
- **Output limit.** `outputLimit` tells Lether the output-token cap its adapter was built with. A reply with no tool call is taken as cut off when the adapter reports a stop reason of `max_tokens`, `length` or `max_output_tokens`, or, when it reports none, when it used `outputLimit` output tokens or more. Such a reply is sent back at most twice with an instruction to do long work through tools; if it happens again, the turn ends and `TurnResult.cutOff` says why. The surfaces take `--max-output-tokens`, which sets the adapter's `maxTokens` and passes the same number as `outputLimit`, and report a cut-off turn: one stderr line in headless mode, a notice in the TUI, `cutOff` in the daemon's turn outcome, and stop reason `max_tokens` over ACP.
- **Transport failures.** A model request that dies in transit (a stream cut part way, a reset connection, a 429 or a 5xx) has changed nothing, so it is sent again after a wait: by default after 1 s, 4 s and 15 s (`modelRetryWaitsMs`; an empty list turns it off), each attempt announced as a `model-retry` notification. A request the model refused (a 400, a 401) or the caller aborted is not sent again. A shared adapter is given the request's system prompt again before each attempt. Text a failed attempt had streamed is streamed again by the one that succeeds; a tool call it had announced is held back and never passed on. Found by the document tasks of the bench, where six of the first ten runs ended on a cut stream.
- **Fewer round trips.** `read`, `edit`, `grep` and `tasks` take several items per call, and the system prompt asks the model to batch. `execute_js` runs one program over read-only functions (`fs`, `git` and read-only MCP tools) and returns only its answer; each function checks the thread's rules for what it touches. A program has no `import`, `require`, classes, `this`, `Buffer` or `Math.imul`, and the functions it calls run one after another, not in parallel. MCP servers past `deferAbove` are offered through `mcp_servers` instead of their schemas.
- **Evidence and the gate.** A check that passed on the current tree is not run again. When all the gate lacks is check evidence, the host runs the checks instead of a model round.
- **Models and budgets.** Roles (`explore`, `plan`, `verifier`, `compact`) can name cheaper or stronger models. A child's `maxTurns`, `maxTokens` and `maxSeconds` are enforced, and `childBudget` sets defaults. The TUI's `/cost` and the headless `json` output show token use per thread.
- **Redaction.** `redactEnvironment` is on by default: values of credential-named environment variables are masked in results, events and stored conversations (section 15). It costs a scan of each result; turn it off only where nothing secret is in the environment.
- **The benchmark.** `benches/lether-bench` has five code tasks (`bugfix-median`, `refactor-rename`, `feature-workspace`, `question-references`, `false-green-skip`) and two capture-the-flag tasks (`ctf-vault`, `ctf-deep`), run in variants `baseline`, `full` and `everything`, with scripted reference solvers and a live-model runner. A tier of document and site tasks is in progress. The suite does not gate a release, and this spec records no results from it.

## 17. Surfaces

**As built:**

Every surface is built on `openSurface()` from `packages/lether`: `assemble()` plus the event stream (`eventsExtension`) and the interaction broker (`createInteractions`). A surface reads events to show what is happening, answers pending approvals and questions through the broker, and calls `lether.run`. The design's surfaces over `createFoundryClient` were not built that way; this is what exists.

- **`lether`** (`packages/lether-cli`): the terminal UI, an Ink app that runs Lether in its own process. It shows the transcript, the ledger (Ctrl+T), the thread roster (Ctrl+O), pending approvals with their always-allow choices, questions, and notices such as a reply cut off at the output limit. Built-in commands are `/help`, `/mode`, `/cost`, `/tasks`, `/threads`, `/focus`, `/result`, `/doctor`, `/trust`, `/rewind`, `/clear` and `/quit`; skills, command files and MCP prompts are commands too. There is no markdown rendering, `/compact` or `/review`. It refuses to start when `CI` or `CONTINUOUS_INTEGRATION` is set, because Ink draws nothing there.
- **`lether -p "<prompt>"`**: headless. Nobody can approve, so a call that would ask is denied and stderr names the rule that would allow it. Output is `text` (the reply, then the host's report), `json` (one object) or `stream-json` (every event as a JSON line, then a result line). Exit status is 0 when the gate was satisfied, 1 when it was not or the turn failed, 2 for a usage or configuration error, 130 when interrupted and 141 when stdout closed. Subcommands: `sessions`, `trust`, `doctor`, `plugin`, `mcp`, `rewind` and `acp`.
- **`letherd`** (`packages/lether-daemon`): a local daemon with its own HTTP and JSON API, not Foundry's. It listens on loopback, checks the Host header, any Origin against an allowlist (empty by default) and a bearer token from `~/.lether/daemon.json` (mode 0600) on every request, and serves only the project roots it was started with. Routes cover sessions, prompts (optionally waiting for the outcome, which includes `cutOff`), interrupting a turn, pending interactions, answering or cancelling one, and a server-sent event stream that can resume from a sequence number. Sessions close after an idle time, and approvals and questions are cancelled when no client has been attached for a while.
- **Foundry bridge**: `letherd --foundry` serves Glove Foundry's API, client and inspector on a second loopback port. An instance of the `lether` definition is Lether on one checkout, a conversation is a daemon session, a run is one turn, and a Lether approval is a Foundry approval; an approval nobody decides in time is cancelled with a reason, not denied. Foundry's data is in `FileFoundryDataAdapter` at `~/.lether/state/foundry.json`. The bridge's port checks the daemon's token but not the Host or Origin headers. Foundry's OpenAI-compatible endpoints and inspector come with it; Lether adds nothing to them.
- **Editors**: `lether-acp` (also `lether acp`) speaks the Agent Client Protocol over stdio, through the official SDK. It supports `session/new`, `load`, `resume`, `list`, `close`, `set_mode`, `set_config_option` (mode and model) and `prompt`, sends tool calls, plans and permission requests to the editor, accepts the client's MCP servers (stdio and HTTP), and offers `/trust` for an untrusted project. Prompts are text and embedded resources; images and audio are refused. Lether uses its own workbench, not the client's file system or terminal methods. Stop reasons are `end_turn`, `cancelled`, `max_turn_requests` and `max_tokens`.
- **Cloud**: not built. Nothing runs on Kuiper, and there is no GitHub app.

The design, for reference:

- **`lether`**: the terminal UI, an Ink app over `createFoundryClient` and the `/api/events` stream. Shows the transcript, the ledger, running subagents and delegations, pending approvals and the location line. Slash commands are skills and hooks; a few are built in (`/rewind`, `/review`, `/cost`, `/mode`, `/compact`).
- **`lether -p "<prompt>"`**: headless. Prints the final message, or a stream of JSON events with `--output-format stream-json`. Exits non-zero when the completion gate fails, so CI can rely on it.
- **Inspector**: Foundry's, at the daemon's URL. Every run opens like browser DevTools: each model request with its prompt, context and tools, each tool call with input, result and approval. `lether inspect` opens the current session there.
- **API**: Foundry's REST, run API and OpenAI-compatible endpoints come for free. An instance id is a model name to any OpenAI-compatible client.
- **Editors (later)**: an adapter for the [Agent Client Protocol](https://agentclientprotocol.com/), translating its session and permission calls to Foundry conversations, runs and approvals.
- **Cloud (later)**: the same definitions on Kuiper with `kuiperSandbox` as the Workbench backend and a database data adapter. GitHub arrives as a Foundry app: webhooks as inbound transmissions, a playbook subscription that provisions one conversation per pull request or issue, comments and reviews as approved outbound transmissions.

## 18. What Glove lacks today

Each row is a gap found in the source, what Lether does about it now, and the upstream change that would remove the workaround. The last column is a proposal, to be raised as separate issues.

| Gap | Evidence | Lether's workaround | Proposed upstream change |
| --- | --- | --- | --- |
| No pre-tool or post-tool hook | `packages/glove/src/core.ts:1281-1528` | Gateway wraps every tool with `replaceTools` in `build` | Executor middleware: `glove.addToolInterceptor({ before, after })` |
| Nothing can veto the end of a turn | `core.ts:2142-2144` | Gate loop in `run` using `emitEvent` and `processEvents` | `glove.addTurnEndGate(gate)` returning continue-with-message |
| Tool calls in one response run serially | `core.ts:1281` | `agent` tool takes a list; reads batched or in code | Concurrent execution for tools marked read-only |
| Task list is not re-shown and not kept at compaction | `tools/task-tool.ts`, `core.ts:1712-1735` | Own ledger with a context provider | Optional built-in provider for store tasks |
| Skill loader ignores real frontmatter and bundled directories | `content-skills-fs.ts` | Own `SkillReader` | Agent Skills-conformant loader in core |
| Default store counts cumulative tokens for compaction | `core.ts:1661`, `utils.ts` | `LetherStore.getTokenCount()` reports context pressure | Make context pressure the default |
| Tool-result summaries apply only before the last user message | `core.ts:935-971` | Accept it; rely on compaction in long turns | Summarise by age within a turn, in batches |
| `hostDirectory` has no pass-through mode | `glove-vfs/src/backends/hostdir.ts` | `workbenchFs` | A `passthrough` mode |
| No sandbox backend for an existing host directory | `glove-execution` (Station's host adapter makes its own workspaces) | `hostWorkbench` | Ship it in glove-execution |
| Anthropic adapter has no reasoning option | `models/anthropic.ts:20-41` | Use an OpenAI-compatible route where reasoning effort matters | Add `thinking` to the adapter |
| Model function is not told the request's purpose | `core.ts:893-896` | Closure state set by the gateway | Pass `{ purpose }` to the function |
| `FoundryServer` cannot listen on a Unix socket | `glove-foundry/src/server.ts:528-529` | Loopback TCP plus token | Accept a socket path |
| No SQLite `FoundryDataAdapter` | adapters in `glove-foundry/src` | File adapter, stated as temporary | Ship one |
| Nothing reads `.mcp.json` | repo-wide search | Compat loader | Could live in glove-mcp |
| `maxConsecutiveErrors` is declared and never read | `glove.ts:368` | None needed | Implement or remove |
| Subagent settings are fixed when the subagent is defined; the invoke tool takes only a name and a prompt | `extensions.ts:340-341`, `glove-foundry/src/definition.ts:706-733` | Lether's `agent` tool builds each child itself and applies per-call overrides | Per-call model, tools and budget on core subagents, plus a fork option |

**As built:** the workarounds in the third column were made in Lether's own code rather than in a Foundry definition: the gateway wraps each tool as Lether builds the thread's agent, the gate is a loop in `Lether.run` that sends the thread back with `emitEvent`, and the remaining rows (ledger provider, skill reader, context-pressure store, `workbenchFs`, the host workbench, the `.mcp.json` loader, per-call child overrides) are in `packages/lether`. The rows on `FoundryServer` sockets and a SQLite Foundry data adapter matter only to the daemon's bridge, which uses loopback TCP and the file adapter. Of the proposed upstream changes checked in this pass (tool interceptors, the turn-end gate, a pass-through `hostDirectory`, `maxConsecutiveErrors`, a reasoning option on the Anthropic adapter), none has been made. One more gap found while building: glove-core's "Did you mean" hint for an unknown tool name matches substrings only (`packages/glove/src/core.ts`), so a misspelt tool name often gets no suggestion.

Two smaller findings from the same reading, unrelated to Lether's design: `examples/coding-agent/tools.ts:280-282` builds a shell string from a search pattern, and `glove_foundry_tasks` returns `error:` instead of `message:` on a missing task (`core-tools.ts:881`).

## 19. Milestones

Each milestone ends with a check that can be run. No dates.

**M0. Spikes.** Prove the four assumptions the design rests on:

1. A `SandboxBackend` hosted by `stationDaemon({ resources })` runs commands in an existing checkout and is reachable from a run. Check: a run executes `git status` in a real repository and a second run sees the same shell working directory.
2. Wrapping every tool in `build` also covers calls made from inside `execute_js`. Check: a `PreToolUse` deny blocks a tool whether it is called directly or from a program.
3. The gate loop works: after `defaultRun()`, `emitEvent` then `processEvents` continues in the same run and a suspended approval still propagates. Check: a scripted model that stops early is sent back exactly once.
4. A stored approval round-trips from a client, including after the run has suspended. Check: approve 2 minutes late and the edit lands.

The thread model adds three checks to M0. A parent continues an in-run child in a later run, and the child still has its transcript. A forked transcript is accepted by the model adapter and the child answers from the parent's context. A durable child runs on the model named in its thread record, not the worker definition's default.

**M1. One agent, real repository.** `letherd`, TUI and headless CLI; Workbench with shell, files and checkpoints; direct tools and gateway; permission rules and modes; `LetherStore`; instruction files; location block; ledger and gate (without evidence). Check: fix a seeded bug in this repository end to end, rewind it, resume the session after killing the daemon.

**M2. Understanding and verification.** Project card and check profile; structural index and repo map; language-server diagnostics on edit; `verify`, evidence and tree hashes; the gate uses evidence; host-written final section. Check: the agent cannot complete a task while a test fails, and editing a file after a green run makes the gate fail again.

**M3. Ecosystem.** Skills reader, commands, hook bus with `command` and `module` handlers, MCP configuration and login, plugins, settings compatibility, trust prompt. Check: an unmodified public Claude Code plugin with a skill, a hook and an MCP server works; `lether plugin doctor` accounts for every part of it.

**M4. Team.** `agent` tool with thread records, concurrent in-run children, self-spawning with overrides and forked context, and messages between threads; `implementer` in worktrees; `verifier` and `review` acceptance; integration by the lead. Check: three implementers change three packages in parallel, the lead merges them, and the final report shows evidence on the merged tree.

**M5. Efficiency.** `execute_js` over read functions; MCP hub; model tiers; the benchmark suite and its targets. Check: the suite runs in CI and each default-on feature has a measured effect recorded in the repository.

**M6. Reach.** ACP adapter; Kuiper deployment with GitHub transmissions; SQLite and Postgres data adapters.

**As built:** the milestones were not followed in order, and their checks were not run as written. The M0 spikes about Station, stored approvals that resume a suspended run and durable children do not apply to the library that was built. M1 is built without the Foundry daemon: the TUI and headless CLI run Lether in process, with checkpoints, rewind and resume from the SQLite store. M2 is built. M3 is built except the `prompt` and `http` hook handlers and a fingerprint for user-installed plugins; the tests use plugin fixtures, and this pass did not try a published plugin. M4 is built with in-process children in worktrees instead of `implementer` delegations. M5 is built except the MCP hub; CI runs the benchmark's own tests with scripted solvers, but no model run is part of CI and the suite does not gate a release. M6: the ACP adapter is built; Kuiper, GitHub and the data adapters are not.

## 20. Open questions and risks

Decisions that need the owner. All four are still open. The code made a provisional choice for each, which the owner can reverse: Lether lives in `packages/lether` and is private; the workarounds came first and no upstream change was made; the gate's default strictness is `standard` (test and typecheck must pass on the current tree, task rules hold) with `strict` and `off` as settings; instruction files are concatenated from the root down.

1. **Where Lether lives.** This spec assumes `packages/lether` in this monorepo, for `workspace:*` dependencies and to dogfood on Glove itself. A separate repository would decouple releases. Related: whether the npm name `lether` is available.
2. **Upstream first or workaround first.** Several rows in section 18 (tool interceptors, the turn-end gate, concurrent read-only tools) are small core changes that would also help every other Glove coding harness. Doing them first makes M1 cleaner and couples it to a core release.
3. **How strict the gate is by default.** As specified it blocks completion on missing evidence. Some users will want advisory mode. The setting exists; the default is a product decision.
4. **`AGENTS.md` resolution.** agents.md says the nearest file wins; Claude Code concatenates from the root down. This spec concatenates. Either is defensible.

Risks:

- **Station internals were not inspected.** `station-signal` and `station-sandbox` are not vendored here, so the run-timeout default and the resource-hosting path are taken from Foundry's docs and the operator example. M0 exists to settle this. (The library that was built does not depend on Station; this risk returns only with the Foundry project.)
- **Per-run startup latency.** A fresh process per turn adds a fixed delay to every message. If it is noticeable in the TUI, the mitigations are a leaner definition import graph and, upstream, a warm run-process pool. (Not a risk for what is built: no turn starts a process.)
- **Compatibility is a moving target.** The plugin, hook and skill formats change; several details in the sources read for this spec were version-dependent. The compat layer needs fixture tests built from real public plugins, and `doctor` output that says what was ignored.
- **A long-lived process with a shell.** The Workbench is the security boundary. It needs its own review: path confinement, command parsing for rules, token handling, and what a malicious repository can cause before the trust prompt. As built, the workbench runs inside whichever process hosts the session (the CLI, the daemon or the ACP adapter), so each of those is the boundary.
- **The gate can annoy.** A gate that sends the model back for work the user did not want is worse than none. The bound, the block-with-reason path and clear status text are the safeguards; the benchmark tracks gate rounds for this reason.

## 21. References

In this repository:

- Lether as built: `packages/lether` (and its README), `packages/lether-cli`, `packages/lether-daemon`, `packages/lether-acp`, `benches/lether-bench`

- Skills: `.claude/skills/glove/SKILL.md`, `.claude/skills/glove-foundry/SKILL.md`, and their `references/`
- Foundry: `packages/glove-foundry/docs/durable-subagents.md`, `execution.md`, `building-with-foundry.md`; `src/agent-runtime.ts` (assembly order, `defaultRun`), `src/definition.ts`, `src/builtins.ts`
- Core: `packages/glove/src/core.ts` (Executor, compaction), `src/glove.ts`, `src/extensions.ts`, `src/content-skills.ts`
- Workspace: `packages/glove-execution/src/sandbox.ts`, `packages/glove-vfs/src/backends/hostdir.ts`, `packages/glove-mcp/src/connect.ts`
- Prior art here: `examples/coding-agent` (host tools, no confinement), `examples/foundry-operator` (container sandbox, context-pressure store), `examples/foundry-bot-crew` (`aroundTool`, skills as data), `examples/foundry-layered-assistant` (delegates)

External formats:

- Agent Skills: https://agentskills.io/specification
- AGENTS.md: https://agents.md/
- Claude Code skills, plugins, hooks, subagents, MCP, permissions, memory: https://code.claude.com/docs
- Model Context Protocol: https://modelcontextprotocol.io/specification
- Agent Client Protocol: https://agentclientprotocol.com/
