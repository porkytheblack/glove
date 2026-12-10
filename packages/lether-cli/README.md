# lether-cli

The `lether` command: a terminal UI and a headless mode for the Lether coding agent (`packages/lether`), working on the project in the current directory. It runs Lether in its own process; it does not use the `letherd` daemon.

## Build and run

The package is private (version 0.0.1). It needs Node 22 or later, `git`, and `rg` (ripgrep) on `PATH`.

```bash
pnpm install
pnpm --filter "lether-cli..." build
node packages/lether-cli/dist/main.js --help
```

The binary is `dist/main.js` (`bin: lether`). A model must be named, by flag, environment or settings; nothing is picked otherwise:

```bash
export LETHER_PROVIDER=<provider> LETHER_MODEL=<model>   # and the provider's API key variable
lether                                   # the terminal UI
lether "fix the failing test in src/sum" # the terminal UI, with a first prompt
lether -p "what does src/sum.js export?" # headless: one run, print the result, exit
echo "<prompt>" | lether -p              # the prompt from standard input
```

Tests (offline, scripted models):

```bash
pnpm --filter lether-cli typecheck
CI=true pnpm --filter lether-cli test
```

## Run options

| Flag | Meaning |
|---|---|
| `-p`, `--print` | Headless: one run, no prompts; progress goes to stderr. |
| `--output-format <f>` | `text` (default), `json` or `stream-json`. Headless only. |
| `--mode <m>` | `plan`, `default`, `accept-edits` or `auto`. |
| `--allow <rule>` | Allow calls matching a rule, such as `shell(npm test)`. Repeatable. |
| `--deny <rule>` | Deny calls matching a rule, such as `edit(src/**)`. Repeatable. |
| `--approve-kinds <k,…>` | Approve calls of these kinds without asking: `read`, `edit`, `shell`, `internal`, `external`, `other`. |
| `-c`, `--continue` | Continue the latest session of this project. |
| `-r`, `--resume <id>` | Continue a session by id (see `lether sessions`). |
| `--no-persist` | Do not save the session. |
| `--trust` | Trust this project's configuration for this run only. |
| `--cwd <dir>` | The project directory. Default: the current one. |
| `--provider <id>` | The model provider (or `LETHER_PROVIDER`). |
| `--model <name>` | The model, or `<provider>/<model>` (or `LETHER_MODEL`). |
| `--no-semantic` | No language servers or TypeScript service. |
| `--no-watch` | Do not watch the checkout for outside changes. |
| `--max-turns <n>` | At most n model calls per turn (1 to 1000). A turn that reaches it ends with a note saying so. |
| `--max-output-tokens <n>` | Build the model adapters with this output-token cap and tell Lether the same limit. A turn whose reply is cut off at it says so. The settings key `maxOutputTokens` does the same; the flag wins. |
| `--vision`, `--no-vision` | Whether the model takes images. With it, `read` shows the model the PNG, JPEG, GIF and WebP files it reads (screenshots, rendered pages); without it, `read` describes them in text. Default off: the command does not ask the provider what a model accepts. The settings key `vision` does the same; the flag wins. |
| `-q`, `--quiet` | No progress on stderr (text output). |
| `-h`, `--help` | Help; `lether help <command>` for a command. |
| `-v`, `--version` | Versions of lether and its parts. |
| `--json` | Machine-readable output, for subcommands only. |

## Headless runs

Nobody is present to approve anything, so a call the permission policy would ask about is denied at once. Stderr (or `denied` in `json`) names the rule that would allow it, and the agent is told nobody was present and which flag would allow it. Widen what may run with `--mode`, `--allow` or `--approve-kinds`. Reads inside the project need no rule, and neither do read-only commands (`ls`, `cat`, `grep`, `find`, `git status`, `git log`, with `2>&1` or a trailing `| head` or `| wc`). A question the agent asks gets no answer.

Output:

- `text`: the reply, then the host's verification report, on stdout.
- `json`: one object with `result`, `complete`, `rounds`, `problems`, `report`, `questions`, `sessionId`, usage per thread, `durationMs`, `calls` and `model`.
- `stream-json`: every session event as one JSON line, then one line of type `result`.

When the model's reply was cut off at its output limit, one line on stderr says so, in every output format, and names `--max-output-tokens`.

Exit status:

| Code | Meaning |
|---|---|
| 0 | The run finished and the completion gate was satisfied. |
| 1 | The gate was not satisfied (the work is not verified), or the turn failed. |
| 2 | Usage error or missing configuration (no model, an unknown option). |
| 130 | Interrupted (SIGINT); the run was stopped and the session saved. |
| 141 | Standard output was closed; the run was stopped and the session saved. |

## The terminal UI

It shows the transcript, pending approvals and questions, notices, the ledger and the thread roster. Keys:

| Key | Does |
|---|---|
| Enter | Send the prompt (queued while a turn runs). |
| Alt+Enter, Ctrl+J | New line (or end the line with `\` and press Enter). |
| Up, Down | Move between lines, then through earlier prompts. |
| Tab | Complete a `/command`. |
| Esc | Interrupt the running turn; when idle, clear the prompt. |
| Ctrl+C | Interrupt; press again, or when idle, to quit. |
| Ctrl+T, Ctrl+O | Show or hide the tasks or threads panel. |
| Ctrl+L | Clear the screen. |
| Ctrl+U, Ctrl+W | Delete to the start of the line, or the word before the cursor. |
| Approvals | `y` allow once, `a` always allow, `n` deny, `d` deny with a note, or arrows and Enter. |
| Questions | Type the answer and Enter; a number picks an option; Esc skips. |

Built-in commands: `/help`, `/mode [name]`, `/cost`, `/tasks`, `/threads`, `/focus [thread]`, `/result [n]`, `/doctor`, `/trust`, `/rewind [checkpoint]`, `/clear`, `/quit` (also `/exit`). Skills a user may invoke, command files and MCP prompts are commands too. "Always allow" writes the rule to `.lether/settings.local.json`. A reply cut off at the output limit shows a "Reply cut off" notice.

The UI refuses to start when `CI` or `CONTINUOUS_INTEGRATION` is set (to anything but `0` or `false`), because Ink would draw nothing until it exits; unset it or use `-p`.

## Subcommands

| Command | Does |
|---|---|
| `lether sessions [--all] [--limit <n>] [--json]` | Saved sessions of this project, newest first; `--all` includes every checkout of the repository. |
| `lether sessions show <id> [--json]` | One session: tasks, checkpoints, usage, conversation. |
| `lether trust [status] [--json]` | What this project wants to run, and whether it is trusted. |
| `lether trust grant` | Trust the project's configuration as it is now. |
| `lether trust revoke` | Forget the trust. |
| `lether doctor [--provider <id>] [--model <name>] [--no-semantic]` | Build the session as a run would, without prompting the model, and print what was loaded, from where, and what was not. Exits 1 when it found problems. |
| `lether plugin list [--json]` | Installed plugins. |
| `lether plugin install <dir\|git-url> [--ref <ref>] [--force] [--no-enable]` | Install a plugin from a directory or git URL. |
| `lether plugin install <name> --marketplace <marketplace.json> [--force] [--no-enable]` | Install a plugin from a marketplace file. |
| `lether plugin uninstall\|enable\|disable <name>` | Remove, enable or disable a plugin. |
| `lether plugin doctor [--json]` | What each plugin contributes and what was ignored. |
| `lether mcp list [--json]` | MCP servers, where each is defined, approval, cached tools. |
| `lether mcp status [<server>] [--timeout <ms>] [--json]` | Without a server, the list; with one, connect now and list its tools. |
| `lether mcp login <server> [--no-browser] [--port <n>]` | Sign in to an HTTP server with OAuth. |
| `lether mcp logout <server>` | Forget the server's stored tokens. |
| `lether rewind [--session <id>] [--list] [--json]` | Checkpoints of a session (default: the latest). |
| `lether rewind [--session <id>] --to <C#> [--dry-run]` | Put the files back as they were at a checkpoint. The conversation is not changed. |
| `lether acp [--max-turns <n>] [--max-output-tokens <n>] [--vision \| --no-vision]` | Serve the Agent Client Protocol on stdin and stdout (see `packages/lether-acp`). |
| `lether help [<command>]` | Help. |

## Configuration and environment

Settings are read from, nearest winning: the managed file named by `LETHER_MANAGED_SETTINGS`, `~/.claude/settings.json`, `~/.lether/settings.json`, the project's `.claude/settings.json` and `.lether/settings.json`, `.claude/settings.local.json` and `.lether/settings.local.json`, then the flags. Lether's keys are `permissions`, `mode`, `checks`, `models`, `maxOutputTokens`, `vision`, `prompt`, `gate`, `threads`, `hooks`, `mcpServers`, `env` and `enabledPlugins`. An untrusted project's hooks, MCP servers, `.lether/tools`, inline shell lines in skills and commands, allow rules, wider mode and `env` are withheld, and a note on stderr says what was.

The model: `--provider`/`--model`, else `LETHER_PROVIDER`/`LETHER_MODEL`, else `models.lead` in settings (`<provider>/<model>`). Other roles in `models` (`explore`, `plan`, `verifier`, `compact`) are `<provider>/<model>` or a short name mapped by `LETHER_MODEL_<NAME>`.

Environment variables read:

| Variable | Use |
|---|---|
| `LETHER_PROVIDER`, `LETHER_MODEL` | The lead model. |
| `LETHER_MODEL_<NAME>` | A short model name used in `models`, as `<provider>/<model>`. |
| `LETHER_MANAGED_SETTINGS` | Path of a managed settings file, the lowest level. |
| The provider's key variable | For example `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`; glove-core's provider table lists them. Never printed. |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | Bedrock. |
| `HOME` | Where `~/.lether` (sessions, trust, plugins, credentials) lives. |
| `NO_COLOR` | No colour in the terminal UI. |
| `CI`, `CONTINUOUS_INTEGRATION` | The terminal UI refuses to start. |

Saved sessions are in a SQLite database under `~/.lether/projects/<projectId>/`. Command logs, the private git index and worktrees of child threads are under `<os tmpdir>/lether/<hash of the root>`.

## Limits

- No markdown rendering in the terminal UI, and no `/compact` or `/review` command.
- No interactive trust prompt: an untrusted project's configuration is withheld until `lether trust grant` or `--trust`.
- Headless runs cannot ask anyone: every call that would ask is denied.
- `maxOutputTokens` in settings is read by this command only; `letherd` and `lether-acp` take a flag instead.
- The full command logs in the state directory are not redacted.
