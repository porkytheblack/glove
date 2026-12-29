# glove-claude-agent

Run a [Glove](https://github.com/porkytheblack/glove) agent on the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview). Claude Code runs the agent loop. Glove runs the tools, asks for permissions and keeps the history.

This is an unofficial package. It is not made or endorsed by Anthropic.

```sh
pnpm add glove-claude-agent glove-core @anthropic-ai/claude-agent-sdk
```

```ts
import { Glove, MemoryStore } from "glove-core";
import { ClaudeAgentAdapter } from "glove-claude-agent";

const model = new ClaudeAgentAdapter({ model: "sonnet" });

const agent = new Glove({
  model,
  store: new MemoryStore("chat-1"),
  systemPrompt: "You help with the weather.",
  serverMode: true,
  compaction_config: { compaction_instructions: "Summarise the conversation." },
})
  .fold(getWeather)
  .build();

model.attach(agent); // before the first request

await agent.processRequest("Is it raining in Nairobi?");
```

Use one adapter per conversation, and a separate one for each subagent that runs on Claude.

## Signing in

The adapter has no sign-in of its own, and never reads, stores or passes on credentials. The Claude Code process uses whatever it finds: `ANTHROPIC_API_KEY`, a cloud provider's settings, or the login already on the machine. `env` replaces its whole environment.

**If other people will use what you build, use an API key or a cloud provider.** The Agent SDK's terms say that, unless Anthropic has approved it, third-party developers may not offer claude.ai login or its rate limits in their products, agents built on the SDK included. Read the [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview) and [Claude Code's legal page](https://code.claude.com/docs/en/legal-and-compliance) before you ship. The SDK is Anthropic's, under its own terms rather than this package's MIT licence, which is why you install it yourself.

## How a turn works

An ordinary Glove model answers one request at a time, and Glove's loop runs the tools in between. Here one request is a whole turn:

1. Glove calls the adapter with the conversation.
2. Claude Code runs the loop. It takes custom tools over MCP, so the adapter offers yours on an MCP server object inside your process. There is no port and nothing to deploy.
3. Each call goes through Glove's executor: validation, permission, guards, redaction and events. The call and its result are saved to your store.
4. The final reply comes back with no tool calls left in it, so Glove's loop ends.

Claude sees your tools as `mcp__glove__<name>`. Your events and history keep the plain name. Claude Code's own tools (`Bash`, `Edit`, …) are off, because they would bypass Glove, and so are the machine's Claude Code settings and `CLAUDE.md`.

## History

Your store is the record: messages, tool calls with their results, the text between calls, replies, summaries. The Claude session is a cache of it. While the two match, a turn sends only what is new. When they don't, the next turn starts a new session from your store: after an edit, a compaction, a cancelled or failed turn, a deferred tool, or when the session's file is gone.

A rebuilt session gets earlier tool calls as text, and its first request misses the prompt cache.

To carry sessions across processes, keep them with the conversation:

```ts
new ClaudeAgentAdapter({
  session: {
    get: () => db.getSession(conversationId),
    set: (session) => db.setSession(conversationId, session),
  },
});
```

Claude Code keeps the session itself in its config directory on that machine, under the working directory. Losing it is safe.

## What differs from other models

- **Context providers.** `request` and `iteration` context is normally sent and forgotten. A Claude session keeps what it is sent, so old values stay until the next compaction. Prefer `history` delivery, or a tool, for anything large.
- **Steps.** Glove sees one step per turn. Tool filters and the inbox are read at the start of a turn, and events that arrive during one wait for the next. Limit a turn with the adapter's `maxTurns` (default 50).
- **Compaction.** It runs before a turn, not during one. Claude Code may compact its own session if a single turn gets very long.
- **Deferred tools** run after the reply, as usual, but their permission is asked for then, and deferred tool gates are not consulted.
- **Retries.** Claude Code retries its own requests. Glove does not send a failed turn again, since that would repeat its tool calls.

Permissions that suspend a turn (`ToolPermissionDeferred`, `resumeToolCalls`) work.

## Options

| Option | |
|---|---|
| `model` | A Claude model or alias. The SDK's default when left out |
| `cwd` | Working directory of the Claude Code process |
| `maxTurns` | Most model calls in one turn. Default 50 |
| `env` | The process's whole environment. `process.env` when left out |
| `session` | Where the conversation's session is kept. In memory when left out |
| `sdk` | `effort`, `thinking`, `fallbackModel`, `pathToClaudeCodeExecutable`, `spawnClaudeCodeProcess`, `stderr` |

## Tests

`pnpm test` runs the real Claude Code binary against a local stand-in for the Messages API. It needs no key and calls nothing outside.
