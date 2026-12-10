# lether-acp

An Agent Client Protocol (ACP) adapter for the Lether coding agent (`packages/lether`), so an editor that speaks ACP can use Lether as its agent. It speaks newline-delimited JSON-RPC on stdin and stdout through the official ACP SDK. Nothing but protocol messages is written to stdout; logs go to stderr.

## Build and run

The package is private (version 0.0.1). It needs Node 22 or later, `git`, and `rg` (ripgrep) on `PATH`.

```bash
pnpm install
pnpm --filter "lether-acp..." build
```

Configure the editor to start one of:

```bash
node packages/lether-acp/dist/main.js            # bin: lether-acp
lether acp                                       # the same, through the lether command
```

with the model and the provider's API key in the environment the editor gives it:

```bash
LETHER_MODEL=<provider>/<model> <PROVIDER>_API_KEY=... lether-acp
```

Tests (offline, scripted models and an in-memory client):

```bash
pnpm --filter lether-acp typecheck
CI=true pnpm --filter lether-acp test
```

## Flags

| Flag | Meaning |
|---|---|
| `--max-turns <n>` | At most n model calls per prompt turn (1 to 1000). A turn that reaches it ends with stop reason `max_turn_requests`. |
| `--vision`, `--no-vision` | Whether the model takes images: with it, `read` shows the model the PNG, JPEG, GIF and WebP files it reads. It holds for whichever model the editor picks. Default: the settings' `vision`, else off. |
| `--max-output-tokens <n>` | Build the model adapters with this output-token cap (1 to 1000000) and tell Lether the same limit. A turn whose reply is cut off at it ends with stop reason `max_tokens`. |

An invalid flag exits with status 2.

## Environment

| Variable | Use |
|---|---|
| `LETHER_MODEL` | The lead model, as `provider/model`. Without it, the first provider whose API key is set is used with its default model. |
| `LETHER_MODELS` | More models the editor may switch to, comma separated, same form. |
| The provider's key variable | For example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`; read by glove-core. Never logged or stored. |
| `HOME` | Where settings, trust and saved sessions live (`~/.lether`). |

The project's settings files apply as they do for the `lether` command, except `maxOutputTokens`, which only the `lether` command reads; use `--max-output-tokens` here. Role models in settings (`models.explore` and the rest) are resolved against `LETHER_MODEL`, `LETHER_MODELS` and glove-core's providers.

## What it supports

- `initialize`: the SDK's protocol version; `loadSession`; prompts with text and embedded resources (no images or audio); client MCP servers over stdio and HTTP (no SSE).
- `session/new`, `session/load`, `session/resume`, `session/list` and `session/close`. `cwd` must be an absolute path to a directory; it becomes the session's project root. Sessions are saved as the `lether` command saves them, so `load` replays and `resume` continues one.
- `session/set_mode` and `session/set_config_option`: the mode (`default`, `accept-edits`, `plan`, `auto`) and the model, chosen from the catalogue (fixed when `models.lead` in the settings names one).
- `session/prompt`: the agent's text, its reasoning notes, tool calls with their results, and the task ledger as a plan, sent as `session/update` notifications. Stop reasons: `end_turn`, `cancelled`, `max_turn_requests` and `max_tokens`.
- `session/cancel` stops the running turn and cancels what it was waiting on.
- Permissions: a call the policy asks about becomes `session/request_permission` with Allow, Always allow (when a rule can be offered) and Reject. Always allow writes the rule to `.lether/settings.local.json`. A cancelled request, or an answer naming an option Lether did not offer, cancels that one request with a reason; the agent is told it was cancelled before anyone answered, and why.
- Questions from the agent use `elicitation/create` when the client offers forms; otherwise they appear in the reply, to be answered in the next prompt.
- Commands: skills, command files and MCP prompts are offered as available commands. For an untrusted project, `/trust` trusts it (the decision is stored in the home directory) and reopens the session.

## Limits

- No session limit: every `session/new` opens a session in this process.
- No root allowlist: any directory the client names is accepted as a project root.
- Lether works through its own workbench; the client's `fs/*` and `terminal/*` methods are not used.
- No images or audio in prompts.
- The full command logs in each session's state directory are not redacted.
