# lether-daemon

`letherd` is a local daemon that hosts Lether sessions (`packages/lether`) behind a token-guarded HTTP API on loopback. With `--foundry` it also serves Glove Foundry's API for the same sessions. Each session runs in the daemon's process, on a project root the daemon was started with.

## Build and run

The package is private (version 0.0.1). It needs Node 22 or later, `git`, and `rg` (ripgrep) on `PATH`.

```bash
pnpm install
pnpm --filter "lether-daemon..." build
export LETHER_PROVIDER=<provider>                  # and that provider's API key variable
node packages/lether-daemon/dist/main.js --root /path/to/project
```

The binary is `dist/main.js` (`bin: letherd`). On start it prints one JSON line with `url`, `pid`, `file` (the daemon file) and, with `--foundry`, `foundry`. It writes `~/.lether/daemon.json` (mode 0600) with its port and a random token, and takes `~/.lether/daemon.lock`, so a second daemon for the same home refuses to start. SIGINT and SIGTERM close every session and remove both files.

Tests (offline, scripted models):

```bash
pnpm --filter lether-daemon typecheck
CI=true pnpm --filter lether-daemon test
```

## Flags

| Flag | Default | Meaning |
|---|---|---|
| `--root <dir>` | none | A project root sessions may open. Repeatable. With none, every session is refused. |
| `--provider <name>` | `LETHER_PROVIDER` | The model provider for glove-core's `createAdapter`. Required. |
| `--model <id>` | `LETHER_MODEL`, else the provider's default | The model. |
| `--model-alias <name=provider:model>` | none | A named model a session may ask for. Repeatable. |
| `--vision`, `--no-vision` | the settings' `vision`, else off | The default model takes images: `read` shows a session on it the PNG, JPEG, GIF and WebP files it reads. |
| `--vision-model <name>` | none | A `--model-alias` whose model takes images (repeatable). A session or child thread on any other alias is never sent an image. |
| `--max-output-tokens <n>` | the provider's cap | Build every model adapter with this output-token cap and tell Lether the same limit, so a reply cut off at it is recognised even when the provider reports no stop reason. |
| `--port <n>` | 0 (any free port) | The API port. |
| `--host <addr>` | `127.0.0.1` | The address to listen on. |
| `--allow-non-loopback` | off | Allow `--host` to be a non-loopback address. |
| `--allowed-origin <origin>` | none | A browser origin allowed to call the API. Repeatable. |
| `--home <dir>` | your home directory | Where `.lether` (daemon file, settings, trust, sessions) lives. |
| `--max-sessions <n>` | 16 | Open sessions at once. |
| `--idle-minutes <n>` | 30 | Close sessions idle this long; 0 turns it off. |
| `--interaction-timeout <s>` | wait | Deny approvals nobody answers in this many seconds. |
| `--unattended-timeout <s>` | 60 | Cancel approvals and questions after this many seconds with no client attached (no event stream, no poll of `/pending`); 0 waits. |
| `--no-persist` | off | Do not save sessions. |
| `--foundry` | off | Also serve Glove Foundry's API for Lether sessions. |
| `--foundry-port <n>` | 0 | The Foundry bridge's port. |
| `-h`, `--help` | | Usage. |

## API

Every request passes, in order: a Host header check (only the daemon's own address), an Origin check (a request from a web page is refused unless its origin was allowed), and `Authorization: Bearer <token>` with the token from `daemon.json`. Bodies are JSON, bounded, and validated; errors name what was wrong without echoing values.

| Route | Does |
|---|---|
| `GET /health` | `{ ok, version, startedAt }`. |
| `POST /sessions` | Open a session: `{ root, model?, mode?, trust?, resume?, label?, maxTurns? }`. `model` is `default` or a `--model-alias` name; `trust` is `stored` (default: the saved decision, never asks), `trusted` or `untrusted`; `resume` continues a saved Lether session. |
| `GET /sessions[?label=]` | List open sessions. |
| `GET /sessions/:id` | One session: root, model, mode, trust, status, turns, queued and pending counts. |
| `DELETE /sessions/:id` | Close it. |
| `POST /sessions/:id/prompt` | `{ prompt, queue?, wait? }`. Starts a turn (202 with its number), queues it behind a running one with `queue`, or with `wait` answers with the outcome when it ends. |
| `GET /sessions/:id/turns/:n[?wait=1]` | A turn's outcome: `status` (`completed`, `failed`, `interrupted`), `text`, `complete`, `rounds`, `problems`, `questions`, `stopped`, `cutOff` (set when the model's reply was cut off at its output limit), `error`, times. |
| `POST /sessions/:id/interrupt` | Stop the running turn. |
| `GET /sessions/:id/pending` | Approvals and questions waiting for an answer. |
| `POST /sessions/:id/interactions/:request` | Answer one: `{ decision: "allow" \| "allow-always" \| "deny", note? }` or `{ answer? }`. |
| `POST /sessions/:id/interactions/:request/cancel` | Withdraw one with `{ reason? }`; the agent is told it was cancelled before anyone answered, and why. |
| `GET /sessions/:id/events` | The session's events, as server-sent events (`format=sse` or `Accept: text/event-stream`) or NDJSON (`format=ndjson`). Resume with `?after=<seq>` or `Last-Event-ID`. A keep-alive comment every 15 s. |

`LetherdClient` and `connect()` (exported from this package) read `daemon.json` and wrap these routes, including `cancel(sessionId, requestId, reason?)`.

## Foundry bridge

`--foundry` starts a `FoundryRuntime` and `FoundryServer` on a second loopback port. An instance of the `lether` definition is Lether on one checkout (`context.root`, and optionally `mode`, `trust`, `model`); a conversation is a daemon session, found by the label `foundry:<conversationId>` and continued from its saved Lether session after a restart; a run is one turn; a Lether approval is a Foundry approval. An approval nobody decides in Foundry before its wait ends is cancelled with that reason, not answered as a denial. Foundry's data is kept in `FileFoundryDataAdapter` at `~/.lether/state/foundry.json`. Roots still go through the daemon's allowlist. The bridge checks the daemon's token through `requestAuthorization`; it does not check Host or Origin headers.

## Environment

| Variable | Use |
|---|---|
| `LETHER_PROVIDER`, `LETHER_MODEL` | The default model, when the flags do not name one. |
| The provider's key variable | For example `ANTHROPIC_API_KEY` or `OPENROUTER_API_KEY`; read by glove-core's `createAdapter`. Never logged or returned. |
| `HOME` | The default `--home`. |

`LETHER_DAEMON_HOME` and `LETHER_FOUNDRY_APPROVAL_WAIT_MS` are set by the daemon itself for the Foundry bridge's runs; they are not settings.

The project's own settings files (`.lether/settings.json` and the rest) apply to each session as they do for the `lether` command, except `maxOutputTokens`, which only the `lether` command reads; use `--max-output-tokens` here. The `vision` key applies to a session on the default model when neither `--vision` nor `--no-vision` is given.

## Limits

- One machine, one user: loopback by default, a token file in the home directory, no Unix socket.
- Sessions, threads and MCP connections live in the daemon's process; a saved session can be resumed after a restart, a running turn cannot.
- The Foundry bridge port checks the token only, not Host or Origin, and stores Foundry's data in a JSON file.
- The full command logs in each session's state directory are not redacted.
