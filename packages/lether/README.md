# lether

Lether is a coding agent, built on glove-core, that works in a real git checkout and holds itself to what the host can check: a task ledger, check results recorded against the exact files they ran on, and a completion gate that sends the agent back while work is open or unverified. This package is the library; the `lether` command (`packages/lether-cli`), the `letherd` daemon (`packages/lether-daemon`) and the ACP adapter (`packages/lether-acp`) are built on it.

The design and an exact list of what is and is not built are in [`docs/lether-design-spec.md`](../../docs/lether-design-spec.md).

## Install and build

The package is private (version 0.0.1) and lives in this monorepo. It needs Node 22 or later (it uses `node:sqlite`), `git`, and `rg` (ripgrep) on `PATH` for `grep`, `glob` and file listing.

```bash
pnpm install
pnpm --filter "lether..." build
pnpm --filter lether typecheck
pnpm --filter lether test
```

The tests use scripted models and real temporary git repositories, and need no network or API key. Language servers are optional: when `typescript-language-server`, `pyright-langserver` or `pylsp`, `gopls` or `rust-analyzer` is on `PATH`, the `code` tool and edit diagnostics use it; TypeScript and JavaScript also work through an in-process language service.

## A first run

```ts
import { createLether } from "lether";

const lether = createLether({
  root,                                     // a git checkout
  model,                                    // any glove-core ModelAdapter
  mode: "accept-edits",                     // plan | default | accept-edits | auto
  rules: { allow: ["shell(node --test)"] }, // the project's test command may run
  checks: { test: "node --test" },          // optional: what "test" means here
  stateDir: tempState(),                    // optional: logs and the private git index
});
try {
  const result = await lether.run("sum(2, 3) returns -1. Fix it.");
  result.text;      // the agent's reply
  result.report;    // written by the host: Verified / Not verified / Open tasks …
  result.complete;  // false when the host can see the work is unfinished or unverified
} finally {
  await lether.dispose();
}
```

This example runs as written in `tests/followups-readme.test.ts`, with a scripted model in place of a real one: the agent reads `src/sum.js`, fixes it, runs `verify`, and the result is complete with "test" under Verified. `model` is any glove-core `ModelAdapter`, for example one from `createAdapter({ provider, model, cache: true })`. Without `approve`, nobody can answer a permission prompt, so a call that would ask is refused and the agent is told which rule would allow it.

`run` returns a `TurnResult`:

| Field | Meaning |
|---|---|
| `text` | The agent's last reply. |
| `report` | The host's closing section: Verified, Not verified, Checks weakened or changed, Open tasks, Waiting on the user. |
| `complete` | Whether the completion gate was satisfied. |
| `rounds` | How many times the gate sent the agent back. |
| `problems` | What the gate still found, when it was not satisfied. |
| `questions` | Questions the turn ended on, waiting for the user. |
| `stopped` | Set when a token or wall-time budget ended the turn. |
| `cutOff` | Set when the model's last reply was cut off at its output limit after the retries Lether allows. |
| `hostChecks` | Checks the host ran itself in this turn. |

A `Lether` also has `ready()`, `dispose()`, `glove()` (the root thread's Glove agent), `calls()` (the gateway's record of every call), `flags()` (checks weakened or changed), `checkpoints()`, `rewind(id, { dryRun })` (which first checkpoints the files as they are and returns that checkpoint as `undo`), `usage()` (per thread) and `reviewsSubmitted()`.

## Options

`createLether(options)` takes:

| Option | Default | Meaning |
|---|---|---|
| `root` | required | The checkout to work in. |
| `model` | required | A `ModelAdapter`, or a function of `{ thread, effort }` that returns one before each request. |
| `models` | none | Models a child thread can be started on, by name. |
| `roleModels` | none | `{ compact, plan }`: names in `models` for compaction and for a thread in plan mode. |
| `mode` | `"default"` | `plan`, `default`, `accept-edits` or `auto`. |
| `rules` | none | `{ allow, ask, deny }` lists of rules such as `shell(pnpm test)` or `edit(src/**)`. |
| `approve` | none | Answers a call the policy asks about. Absent: such calls are refused. |
| `ask` | none | Answers the `ask` tool. Absent: the agent is told nobody is there and should block the task on its question. |
| `hooks` | a new `HookBus` | Lifecycle hooks (see Extensions). |
| `checks` | from manifests | Check commands (`test`, `typecheck`, `lint`, `build`, …) that override what the manifests say. |
| `defaultAcceptance` | the `test` check | Acceptance for a task added with none. |
| `gate` | `{ strictness: "standard", maxRounds: 3 }` | `strict` wants every check and holds for weakened checks; `off` drops the check requirement. |
| `threads` | see below | Limits: `maxDepth` 1, `maxLive` 8, `maxExchange` 6, `maxBodyChars` 8000, `maxTotal` 64, `maxWorktrees` 4, `maxMessages` 500. |
| `childBudget` | none | `{ maxTokens, maxWallMs }` for a child whose parent names none. |
| `agents` | none | Thread kinds beyond `self`, `explore` and `verifier`. |
| `instructions` | none | Project instructions (the text of `AGENTS.md`, say) for every thread's system prompt. |
| `extensions` | none | `LetherExtension`s, applied in order. |
| `mount` | none | Add tools to a thread's Glove builder before it is built; they go behind the gateway. |
| `kindOf` | `"other"` | The call kind of a tool Lether did not define. |
| `maxTurns` | 120 | The most model calls one turn may make. |
| `outputLimit` | none | The output-token cap the model adapter was built with. Needed only for adapters that report no stop reason, so a reply that long with no tool call is taken as cut off. Raising the cap itself is the adapter's `maxTokens`. |
| `modelRetryWaitsMs` | `[1000, 4000, 15000]` | Waits before each further attempt at a model request whose transport failed (a stream cut part way, a reset connection, a 429 or a 5xx). Such a request has changed nothing, so it is sent again; one the model refused (a 400, a 401) or the caller aborted is not. Each further attempt is a `model-retry` notification. An empty list turns it off. |
| `readRoots` | none | Directories outside the project, absolute, that `read` and read-only shell commands may read without asking (system fonts, a toolchain's headers). Deny and ask rules still apply in them, and a link that leads out of one is not followed. Also `permissions.readRoots` in settings; a project's own wait for trust. |
| `vision` | `false` | The lead model takes images. `read` then shows a thread on it the PNG, JPEG, GIF and WebP files it reads (see below); without it, `read` describes them in text. |
| `visionModels` | none | Names in `models` whose models take images. A thread on any other named model, the `plan` role's included, is never sent an image. |
| `imageAllowance` | 24 | Images a thread is shown before anything changes. A write, an edit or a command refills it. It bounds what looking costs while nothing is being changed, not how often a thread may look at what it rebuilds. |
| `redact` | none | Applied to every tool result before hooks, the model or any store see it. |
| `redactEnvironment` | `true` | Mask values of credential-named environment variables in results, events and stored conversations. |
| `cacheAccounting` | `"auto"` | Whether the provider's `tokens_in` includes cached input: `separate`, `included` or `auto`. |
| `packages` | nearest manifest | Which package owns a path, for `verify` with no scope and the `package` line. |
| `stateDir` | `<os tmpdir>/lether/<hash of root>` | Logs, the private git index, worktrees of child threads. |
| `restore` | none | Continue a session saved with `Session.toJSON()`. |

`assemble(options)` builds a `Lether` from a project's configuration instead: settings files, instruction files, skills, command files, subagent files, plugins, hooks, MCP servers, project tools, the code index and language servers, trust and the SQLite store. It takes `root`, `model`, and optionally `home`, `env`, `resolveModel`, `flags` (command-line settings), `session` (`"new"`, `"latest"` or an id), `persist`, `approve`, `ask`, `maxTurns`, `outputLimit`, `vision` (default: the settings' `vision` key), `visionModels`, `redactEnvironment`, `trust` (`"prompt"`, `"trusted"` or `"untrusted"`), `onTrust`, `semantic`, `watch`, `extensions` and `stateDir`.

## Tools

| Tool | Who has it | Does |
|---|---|---|
| `read` | every thread | Read files or line ranges, several per call; ranges are labelled with their enclosing symbol. Images are described, and shown to a model that takes them (`vision`). |
| `glob`, `grep` | every thread | Find files; search contents with ripgrep, several patterns per call. |
| `edit`, `write` | every thread allowed to change files | Exact-match edits, several per call; create or overwrite. A file must be read first, and again if it changed. |
| `shell` | every thread allowed to run commands | Run a command in a shell that keeps its working directory and exports; long commands move to the background with a handle; services. |
| `tasks` | every thread | Change the ledger: `add`, `start`, `complete`, `block`, `cancel`, `note`, `reorder`, against a revision. |
| `verify` | every thread allowed to run commands | Run named checks and record the result as evidence for the current tree. |
| `message` | every thread; a child always keeps it | Send a message to another thread, or answer one. |
| `ask` | the root thread | Ask the user a question with options. |
| `agent` | threads below `threads.maxDepth` | Start, continue, wait for, stop or discard child threads. |
| `integrate` | threads below `threads.maxDepth` | Bring a worktree child's changes back into the parent's checkout. |
| `submit_review` | the verifier kind | Record a review with findings and severities. |
| `code` | with `assemble` | `map`, `outline`, `definition`, `references`, `hover`, `diagnostics`. |
| `execute_js` | with `assemble` | One small program over read-only `fs`, `git` and MCP functions; returns only its answer. No `import`, `require`, classes, `this`, `Buffer` or `Math.imul`; calls run one after another. |
| MCP tools, `mcp_servers` | with `assemble` | `server__tool` for each approved server; `mcp_servers` activates servers when the catalogue is too large to offer whole. |
| `glove_read_skill` | with `assemble` | Load an Agent Skill's body or one of its files. |
| project tools | with `assemble`, trusted projects | `.lether/tools/*.tool.ts`, `.tool.js` or `.tool.mjs`. |

**Images.** `read` tells an image from text by its first bytes, not its name: PNG, JPEG, GIF and WebP are images; a `.png` file of text is read as text, and other binary files are refused as binary. The result always describes the image (path, format, pixels, bytes). With `vision` off the result also says the model cannot be shown it and suggests measuring it with a script. With `vision` on, the image is downscaled when its long edge is over 1568 px or its encoding over 1.5 MB (through `@napi-rs/canvas`, an optional dependency; without it such an image is refused, with the reason and a request for a smaller one), the result says what was sent, and the image goes to the model as an image part of transient input after the tool results, because glove-core's adapters send tool results as text. One call shows at most 4 images. A thread keeps its 4 most recent attached, each for 8 model calls and never past the end of its turn. A thread is shown at most `imageAllowance` images (24 by default) before anything changes; a write, an edit or a command by any thread refills it, so a thread that rebuilds and looks again is never short, and one that only looks is stopped and told why. Reading an image that is unchanged and still shown sends nothing new and keeps it for a full stay; reading one that was rebuilt replaces the version shown. Image bytes are not stored with the conversation or the session and are not in the event stream: a resumed session has none attached, and the model reads the file again to see it.

Built-in thread kinds: `self` (a copy of the agent with its tools; a writer), `explore` (`read`, `glob`, `grep`, `message`, plan mode) and `verifier` (`read`, `glob`, `grep`, `shell`, `verify`, `message`, `submit_review`). Subagent files and the `agents` option add more.

## Permissions

Every call has a kind: `read`, `edit`, `shell`, `internal` (the session's own records: `tasks`, `message`, `agent`), `external` (MCP tools that write) or `other`. The policy checks deny rules, then protected paths, then ask rules, then plan mode, then allow rules, then the mode's default:

| Mode | Default for calls no rule matches |
|---|---|
| `plan` | Reads and internal calls only; other tools are not offered. |
| `default` | Reads, internal and `other` run; edits, commands and external calls ask. |
| `accept-edits` | Edits also run. |
| `auto` | Everything runs that no deny rule, ask rule or protected path stops. |

- A shell line is split into its commands, and each must be allowed. Substitution, `eval`, loops and a here-document given to a shell ask.
- A glob is expanded when the line is decided, from the directory the command runs in, and the command is decided for the files it matches: a match that is denied, leads out of the project or is not a plain file is not read without asking.
- After `cd dir &&`, the rest of the line is decided from `dir`. A `cd` out of the project, or one that may fail, leaves nothing after it decided as a project read.
- A here-document is the receiving command's input, not a file read: the command is decided as usual, and an exact rule must name the here-document form to cover it. A substitution in an unquoted body still asks.
- `> file` and `>> file` are decided as an edit of that file, with the edit tool's answer in every mode: a write outside the project, through a link out of it, or into Lether's or git's own files is not allowed unattended.
- Read-only commands (`ls`, `cat`, `grep`, `find`, `git status`, `git diff`, `git log` and similar, with trailing filters such as `| head`) are decided as reads of the files they open, so they need no shell rule, and `cat .env` is refused like `read .env`.
- Paths are decided as written and as they really lead, links followed. A `..` after a link goes up from where the link leads, as it does when the command runs.
- A redirect target of digits or `-` is a file of that name (`> 1` writes `1`); it is a descriptor only after `>&` or `<&`.
- Edits to `.lether/**`, `.claude/**`, `.github/workflows/**`, `.gitlab-ci.yml`, `.circleci/**` and `.git` always ask. Reading or changing `.env` and `.env.*`, and reading `*.pem`, `id_rsa` and `id_ed25519`, are denied by default. Deny and ask patterns ignore case.
- A refused call tells the model why ("Not run: …"), what to do instead where there is something, and not to retry it unchanged.

There is no OS-level sandbox: an allowed command runs with the user's rights.

## Threads and messages

The `agent` tool starts up to eight children at once. A child sees only its goal unless it is started with `context: "fork"`. Its settings can narrow (`mode`, `tools`) but never widen, and it can be given another `model`, `effort`, `maxTurns`, `maxTokens` or `maxSeconds`. A child with `isolation: "worktree"` works in its own git worktree of the parent's files, and the parent brings its work back with `integrate`. A worktree that holds work not brought back, or that cannot be inspected, is kept when the session ends. A child with `background: true` returns at once; its report arrives later. At most one child in a shared checkout may change files.

Threads talk with `message`. The host writes each envelope's header, so a thread cannot pose as another:

```xml
<thread-message id="m_2" from="th_2" name="fix-parser" relation="child" to="th_1" kind="question" expects="reply">
Do I own packages/db/src/schema.ts?
</thread-message>
```

A thread cannot pass the gate while a question addressed to it is unanswered, and a child that asked its parent something ends its turn as waiting. A child's final reply is its report.

## The ledger and the gate

The ledger is a list of tasks with acceptance criteria (`check`, `command`, `review` or `stated`). The model changes it with operations against a revision; a stale revision is refused with the current ledger. A task completes only when each criterion that can be checked has passing evidence on the tree as it is now. Evidence is keyed on the git tree oid, so any edit makes older results stale without anything tracking them, and a check that already passed on the same tree is not run again. Files in a directory that is a git repository of its own (not a submodule) count towards the oid. A check that passed with a `scope` satisfies the gate only for changed files under that scope; when files outside it changed, the gate asks for the check again and the host runs it at the root.

When the root thread ends its turn, the gate checks: no task left pending or in progress, no completed task whose evidence went stale, no unanswered question to the thread, and (at `standard` strictness, when files changed) passing `test` and `typecheck` results on the current tree. If only check results are missing, the host runs the checks itself. Otherwise the thread is sent back, at most `gate.maxRounds` times. The report is written from the host's records, and the gate also lists changes that weaken checks: deleted tests, new skips, fewer test cases, assertions changed with the code they test, and changed check commands.

## Events, surfaces and interactions

`openSurface(options)` is what every surface uses: `assemble` plus an event stream and an interaction broker.

```ts
import { openSurface } from "lether";

const surface = await openSurface({ root, home, model, persist: false });
try {
  surface.events.on((event) => {
    if (event.type === "tool.finished") console.error(event.tool, event.status);
  });
  surface.interactions.onRequest((request) => {
    if (request.kind === "approval") surface.interactions.respond(request.id, { decision: "allow" });
    else surface.interactions.respond(request.id, { answer: "Keep the public API." });
  });
  const result = await surface.lether.run("Change one to two in a.txt.");
} finally {
  await surface.close();
}
```

`tests/surface.test.ts` runs the same flow. `surface.events` has `on(listener)`, `history()`, `stream({ replay })` and `lastSeq`; every event has a `type`, a `seq` and a timestamp, and `reduce`/`reduceAll` fold events into a view of the session. Event types cover the session (`session.started`, `session.disposed`), turns (`turn.started`, `turn.finished`, `turn.failed`, `gate.round`), the model (`model.request`, `text.delta`, `message`, `model.usage`), tools (`tool.requested`, `tool.decision`, `tool.started`, `tool.finished`), people (`approval.requested`, `approval.resolved`, `question.asked`, `question.answered`), records (`ledger.changed`, `evidence.recorded`, `checkpoint.created`, `flag.raised`, `location.changed`), threads (`thread.spawned`, `thread.status`, `thread.message`, `thread.report`), worktrees (`worktree.opened`, `worktree.integrated`, `worktree.discarded`, `worktrees.kept`), compaction (`compaction.started`, `compaction.finished`), and `notification`, `external.change`, `hook.blocked` and `dropped` (when a slow consumer lost events). `encodeEvent` writes one as a JSON line.

`surface.interactions` holds approvals and questions until they are answered:

- `pending()` lists open requests. An approval carries the call's description, the reason it asks, and `alwaysAllow`, the rules that would allow it from now on.
- `respond(id, { decision: "allow" | "allow-always" | "deny", note? })` or `respond(id, { answer })`, with `{ by: "user" | "policy" }`.
- `cancel(id, reason)` withdraws one request; the model is told it was cancelled before anyone answered, and why.
- `cancelAll(reason)` and `close(reason)` answer everything still open.
- Broker options: `timeoutMs`, a `policy` that can answer first, `alwaysAllow` to persist rules, and `remember`.

## Extensions

A `LetherExtension` adds behaviour without changing the core:

```ts
import { z } from "zod";
import { createLether, type LetherExtension } from "lether";

const whoami: LetherExtension = {
  name: "whoami",
  tools: (_session, thread) => [{
    name: "whoami", description: "Say which thread this is.", kind: "read",
    inputSchema: z.object({}),
    run: async () => ({ ok: true, text: `you are ${thread.id}` }),
  }],
  instructions: () => "Prefer small commits.",
};

const lether = createLether({ root, model, extensions: [whoami] });
```

Hooks are `name`, `setup`, `tools`, `context` (text before each model call), `instructions` (system prompt), `agents`, `mount`, `kindOf`, `brief` (text added to a child's brief), `store`, `toolsVersion`, `beforeTurn`, `afterTurn`, `turnFailed` and `dispose`. Tools an extension adds pass the gateway like Lether's own. `tests/extension.test.ts` runs an extension like this one.

Lifecycle hooks are registered on a `HookBus` (`hooks.on(event, handler, { matcher })` or `hooks.onCommand(event, command)`), from settings in Claude Code's shape, or from `.lether/hooks/*.ts` modules. Events: `SessionStart`, `SessionEnd`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PostToolUse`, `PostToolUseFailure`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `ThreadMessage`, `Stop`, `FileChanged`, `CwdChanged`, `Notification`, `PreCompact` and `PostCompact`. A handler can deny, ask, allow, replace a tool's input, add context, or end the turn. A deny from any hook wins. `approve` and `block` are read as allow and deny, and so is `hookSpecificOutput.decision.behavior`; a decision that is none of these counts as that hook having failed. A command hook that times out is killed with the processes it started, and its output is kept to 1,000,000 characters. Calls a program makes inside `execute_js` raise `PreToolUse` and `PostToolUse` under the tool they stand for (`fs.read` as `read`, `git.*` as `shell`, an MCP function under its tool's name), and a deny refuses the call; there a hook's changed input is ignored and its allow does not lift an ask.

Hook modules and project tools are trusted with their folders: every loadable file under `.lether/hooks` and `.lether/tools` is part of what is trusted, and a module that imports a file from outside its folder is not loaded, with the reason in the trust question. Trust is recorded for what was shown; if the project changed while the question was open, it is asked again.

## Limits

- Threads, background children and MCP connections live in the process that runs Lether; nothing outlives it except the store and worktrees.
- An MCP server that stops is started again on the next call to it; one that will not start is marked failed. A call that was running when it stopped is not sent again, and a cancelled call is abandoned here but may still finish on the server.
- The workbench's full command logs are not redacted; results, events and stored conversations are.
- The code index serves the primary checkout, not a child's worktree.
- Read roots apply to `read` and to read-only shell commands; `glob`, `grep` and `code` look only inside the project.
- `prompt` and `http` hook handlers, an OS sandbox, container backends and web tools are not built.
