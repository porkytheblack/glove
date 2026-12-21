# Leather

A coding agent for the terminal, built on [Glove Foundry](https://glove.dterminal.net/foundry/docs). Run `leather` in a project and it reads, edits and runs commands in your working tree, asking before anything you haven't allowed.

Leather is early. It runs on Linux (and should on macOS), works in place on your files, and keeps every session on disk.

## Use it

```sh
leather                      # a session in the project you are in
leather -c                   # continue the latest session
leather run "fix the failing test"            # one message, then exit
leather run --plan "how would you add retries to the client?"
leather sessions             # this project's sessions
leather serve                # Foundry's HTTP API and inspector for this project
```

In a session, `/plan` and `/build` switch mode, `/new` starts a fresh session, `/sessions` and `/resume <id>` move between them. Ctrl-C stops the current turn: the run is cancelled and any command it started is killed with its whole process group. Lines you type while Leather works are kept for the next prompt.

- **Build mode** reads, edits and runs commands.
- **Plan mode** gets only the tools that read (`read_file`, `list`, `grep`, the explorer and the task list). Nothing that writes is offered to the model at all.

`leather run` exits 0 when the turn completes. Without a terminal it denies anything that needs approval, unless you pass `--yes`.

From this repository, until it is published:

```sh
pnpm install
pnpm --filter glove-core --filter glove-foundry build
node packages/leather/bin/leather.mjs          # or: pnpm --filter leather leather
```

## Models

Leather uses the first key it finds: `ANTHROPIC_API_KEY` (claude-sonnet-5-5), `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`. To choose, set `LEATHER_MODEL` or `"model"` in `leather.json` as `provider/model`, with any provider glove-core supports: `anthropic/claude-sonnet-5-5`, `openrouter/anthropic/claude-sonnet-4`, `ollama/qwen3-coder`. Prompt caching is on; the system prompt is kept stable across a session so it caches.

## Configure

`leather.json` at the project root, laid over `~/.config/leather/config.json`:

```json
{
  "model": "anthropic/claude-sonnet-5-5",
  "checks": { "test": "pnpm test", "types": "pnpm typecheck" },
  "instructions": ["docs/CONTRIBUTING.md"],
  "permission": {
    "edit": "allow",
    "bash": { "*": "ask", "pnpm test*": "allow", "git push*": "ask", "rm -rf *": "deny" }
  }
}
```

- **`checks`**: named commands that verify work. The agent runs them with `run_checks`, without asking, and is told to before it says it is done.
- **`instructions`**: extra files read with `AGENTS.md`, `CLAUDE.md` and `.github/copilot-instructions.md`, which Leather always reads.
- **`permission.edit`**: `allow` (default), `ask` or `deny` for `write_file` and `edit_file`. Leather works in your tree, so git is your undo.
- **`permission.bash`**: one decision, or glob patterns to decisions, where the most specific match wins. By default, commands that only read (`ls`, `cat`, `rg`, `git status`/`diff`/`log`, …) run and everything else asks. Anything with a redirect, a substitution, or a command outside the read-only list counts as a write. `deny` refuses without running and tells the model not to route around it.

Skills a project ships for agents, in `.leather/skills/` or `.claude/skills/` (`<name>/SKILL.md`), are listed to the model and read on demand.

## What it is made of

Leather is a Foundry application with one agent definition, `agents/leather/agent.ts`, embedded in the CLI's process. It maps onto Foundry like this:

| Leather | Foundry |
| --- | --- |
| a project | an **instance** of the `leather` definition; its context holds the root |
| a session | a **conversation** on that instance, with a durable transcript (`src/file-store.ts`) |
| a message | a **run**: a fresh process that assembles the agent from the project's current files and `leather.json`, so config edits apply on the next message |
| asking before a command | Foundry **approvals**: stored, resumable; the run waits up to 30 minutes and a later answer resumes it at the call that asked |
| Ctrl-C | run **cancellation** |
| `leather serve` | Foundry's **HTTP API, OpenAI-compatible endpoints and inspector**, behind `LEATHER_SERVER_TOKEN` when bound beyond loopback |

From Glove it uses tool permission gates, the task list (`glove_update_tasks`), compaction at 150k tokens with coding-specific instructions, a read-only `explorer` subagent, content skills, and per-request runtime context (git status), all per run.

The tools are `read_file`, `list` (honours `.gitignore`), `grep` (ripgrep, else `git grep`, else `grep`), `write_file`, `edit_file` (exact, unique replacement), `bash` (own process group, timeout, output capped head and tail) and `run_checks`. Every path resolves inside the project root, through symlinks too. Commands get your environment, minus the model provider keys Leather itself holds.

State lives outside your project, in `$LEATHER_HOME` (default `~/.local/share/leather`): one directory per project with Foundry's data, transcripts and a lock. That gives one runtime per data store, as Foundry requires. A second `leather` in the same project is refused while the first runs.

```
bin/leather.mjs          the command (loads TypeScript through tsx, as Foundry's runs do)
src/cli.ts               commands, the interactive loop, approval prompts
src/engine.ts            starts Foundry in-process for one project, ensures its instance, the lock
src/session.ts           one turn: send, stream events, answer approvals, cancel
src/config.ts            leather.json, permission rules, the read-only command check
src/workspace.ts         the project root and the path guard
src/shell.ts             running commands
agents/leather/          the definition: prompt, tools, explorer, git status
foundry.application.ts   the data adapter, approvals, server auth
```

## Tests

```sh
pnpm --filter leather test        # unit tests, then end to end
```

The end-to-end test runs a real Foundry runtime, real run processes and real tools on a git project. Scripted models stand in for a provider (`LEATHER_DEMO=1`). It covers:

- finding the root from a subdirectory
- the one-process lock
- a bug fixed with reads, edits and an approved command
- transcripts kept
- plan mode offering no write tools
- a denied command refused without asking
- Ctrl-C killing a running command
- sessions surviving a restart

## Compared with opencode, today

Leather has what Foundry gives it:
- durable sessions and approvals that survive a closed terminal
- an inspector showing every run, model request and tool call
- an OpenAI-compatible API over the same sessions

The basic loop matches opencode's:
- build and plan modes
- allow/ask/deny permissions with patterns
- AGENTS.md
- a subagent
- a task list

Not built yet, roughly in order:
- a full-screen TUI with a diff view (today it's a line-based terminal UI)
- undo per turn (snapshots of the tree before each run)
- LSP diagnostics after edits
- MCP servers from config (Foundry's `defineMcp` is the way in)
- web fetch
- image input
- custom agents and commands
- provider login flows
- GitHub mode (an issue or PR comment as a session, through a Foundry transmission)

Approvals are per tool call, with "always for this tool" for the session; per-pattern "always" is still to come.
