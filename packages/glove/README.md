# glove-core

Core runtime engine for the [Glove](https://github.com/porkytheblack/glove) agent framework — the agent loop, tool execution, display manager, model adapters, and stores.

## Install

```bash
npm install glove-core
```

## Usage

### Server-side agent

```typescript
import { Glove } from "glove-core/glove";
import { DisplayManager } from "glove-core/display-manager";
import { SqliteStore } from "glove-core";
import { createAdapter } from "glove-core/models/providers";
import { z } from "zod";

const model = createAdapter({
  provider: "anthropic",
  model: "claude-sonnet-5-6",
  stream: true, // default
});

const app = new Glove({
  store: new SqliteStore({ dbPath: "./glove.db", sessionId: "my-session" }),
  model,
  displayManager: new DisplayManager(),
  systemPrompt: "You are a helpful assistant.",
  compaction_config: {
    compaction_instructions: "Summarize the conversation so far.",
  },
})
  .fold({
    name: "get_weather",
    description: "Get current weather for a city",
    inputSchema: z.object({ city: z.string().describe("City name") }),
    async do(input) {
      const res = await fetch(`https://wttr.in/${input.city}?format=j1`);
      return await res.json();
    },
  })
  .build();

await app.processRequest("What's the weather in Tokyo?");
```

### In-memory store

For scripts, prototyping, or when you don't need persistence:

```typescript
import type { StoreAdapter, Message, TokenConsumptionCounter } from "glove-core";

class MemoryStore implements StoreAdapter {
  identifier: string;
  private messages: Message[] = [];
  private tokenCount = 0;
  private turnCount = 0;

  constructor(id: string) { this.identifier = id; }

  async getMessages() { return this.messages; }
  async appendMessages(msgs: Message[]) { this.messages.push(...msgs); }
  async getTokenCount() { return this.tokenCount; }
  async addTokens(args: TokenConsumptionCounter) { this.tokenCount += args.tokens_in + args.tokens_out; }
  async getTurnCount() { return this.turnCount; }
  async incrementTurn() { this.turnCount++; }
  async resetCounters() { this.tokenCount = 0; this.turnCount = 0; }
}

const agent = new Glove({
  store: new MemoryStore("my-session"),
  model,
  displayManager: new DisplayManager(),
  systemPrompt: "You are a helpful assistant.",
  compaction_config: { compaction_instructions: "Summarize the conversation." },
}).build();
```

### Provider factory

```typescript
import { createAdapter, getAvailableProviders } from "glove-core/models/providers";

const model = createAdapter({
  provider: "openai",      // openai | anthropic | openrouter | gemini | minimax | kimi | glm
  model: "gpt-4.1",       // optional — uses provider default
  apiKey: "sk-...",        // optional — defaults to env var
  maxTokens: 4096,
  stream: true,            // default: true
});
```

| Provider | Env Variable | Default Model |
|----------|-------------|---------------|
| `openai` | `OPENAI_API_KEY` | `gpt-4.1` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-sonnet-5-6` |
| `openrouter` | `OPENROUTER_API_KEY` | `anthropic/claude-sonnet-5.6` |
| `vercel` | `AI_GATEWAY_API_KEY` (or `VERCEL_OIDC_TOKEN`) | `anthropic/claude-sonnet-5.6` |
| `gemini` | `GEMINI_API_KEY` | `gemini-3.6-flash` |
| `minimax` | `MINIMAX_API_KEY` | `MiniMax-M2.5` |
| `kimi` | `MOONSHOT_API_KEY` | `kimi-k2.5` |
| `glm` | `ZHIPUAI_API_KEY` | `glm-4-plus` |
| `mimo` | `MIMO_API_KEY` | `mimo-v2.5` |
| `ollama` | _(none)_ | _(user-specified)_ |
| `lmstudio` | _(none)_ | _(user-specified)_ |
| `bedrock` | `AWS_ACCESS_KEY_ID` | `global.anthropic.claude-sonnet-5-6` |

### Browser-safe imports

The main `glove-core` barrel includes native dependencies (better-sqlite3). For browser code, use subpath imports:

| Import | Content | Browser-safe |
|--------|---------|-------------|
| `glove-core` | Everything (barrel) | No |
| `glove-core/core` | Core types, Agent, PromptMachine, Executor, Observer | Yes |
| `glove-core/glove` | Glove builder class | Yes |
| `glove-core/display-manager` | DisplayManager | Yes |
| `glove-core/tools/task-tool` | Task tool factory | Yes |
| `glove-core/models/anthropic` | AnthropicAdapter | No |
| `glove-core/models/openai-compat` | OpenAICompatAdapter | No |
| `glove-core/models/providers` | Provider factory | No |

OpenAI-compatible adapters persist opaque `provider_options` on messages and
tool calls and return them only to the provider that produced them. This makes
Gemini 3 multi-step function calling work automatically: encrypted thought
signatures survive durable conversation storage without being interpreted or
sent to fallback providers.

## Key exports

- **`Glove`** — Builder class. Chain `.fold()` to register tools, `.addSubscriber()` for events, `.build()` to get a runnable agent.
- **`DisplayManager`** — Slot-based UI state manager. `pushAndWait` blocks tool execution; `pushAndForget` doesn't. Its successors are `glove-terminals` and `glove-caches`; permission questions still go through it.
- **`SqliteStore`** — SQLite-backed conversation store.
- **`createAdapter`** — Unified provider factory for all supported LLMs.
- **`AnthropicAdapter`** / **`OpenAICompatAdapter`** — Direct model adapter classes.
- **`createTaskTool`** — Auto-registered task management tool when the store supports tasks.
- **`AbortError`** — Error class thrown when a request is cancelled via AbortSignal.

## Built-in tasks

`Glove` automatically exposes `glove_update_tasks` to the model and through
`glove.tools`. The default `MemoryStore` supports it out of the box; custom
stores must implement both `getTasks()` and `addTasks(tasks)` (which replaces
the full task list). Stores without both methods do not expose the tool.
The tool also binds to a store supplied through `.build(store)`.

Agents call it with `{ todos: [{ content: "Run tests", activeForm: "Running tests",
status: "in_progress" }] }`, sending the full updated list each time. Status is
`pending`, `in_progress`, or `completed`; an empty list clears the tasks.
Applications can read the saved list with `await glove.store.getTasks?.()`.

For integrations that use `Context` and `Executor` directly, import
`createTaskTool` from `glove-core` or `glove-core/tools/task-tool` and register
`createTaskTool(context)` with the executor. Regular `Glove` agents need no
manual registration.

## Adapter interfaces

The core defines four pluggable adapter interfaces:

- **`ModelAdapter`** — LLM provider (`prompt`, `setSystemPrompt`)
- **`StoreAdapter`** — Persistence layer (`getMessages`, `appendMessages`, `getTokenCount`, `resetCounters`, etc.). Full message history is preserved across compaction — `resetCounters()` resets token and turn counts without deleting messages. Compaction runs when the context nears its limit: the latest request's prompt and reply, kept by stores that implement the optional `getContextTokens` / `setContextTokens`.
- **`DisplayManagerAdapter`** — UI slot management (`pushAndWait`, `pushAndForget`, `subscribe`)
- **`SubscriberAdapter`** — Typed event observer. The `record` method is generic over a `SubscriberEvent` discriminated union (`turn_start`, `turn_end`, `text_delta`, `tool_use`, `tool_use_start`, `tool_use_result`, `model_response`, `model_response_complete`, `compaction_start`, `compaction_end`, and more). Streamed events carry the `request_id` of the model request they came from. A subscriber that sets `modelRequests: true` also gets `model_request` (the system prompt, messages and tools a model call is sent) and `model_request_end` (its outcome, response and tokens), for tracing what a model saw at each step. A model request that fails on a transient error (a dropped connection or stream, HTTP 408, 429 or 5xx) is sent again, twice by default (`modelRetries`); before each retry every subscriber gets `model_request_retry`, naming the failed attempt's `request_id` and the text and tool calls it streamed, which a UI that adds up `text_delta` drops. A reply that stops at the output token limit, or is empty, is sent back to the model with a framework note (at most twice per request, `maxContinuations`), and subscribers get `model_response_incomplete`. When the model or a safety filter declines a request, the turn ends at once with that event (`reason: "declined"`).

## Between the model and your tools

- **Reply readers** — `glove.addReplyReader(reader)` takes a part of what the agent writes out of its reply before anyone hears of it: no `text_delta` has it, so no voice speaks it and no chat draws it. The saved message keeps the text as written, with `reply_parts` for what was read, and `replyText(message, put)` gives what people read. Text the model only thinks (`text_delta` with `reasoning: true`) is no part of a reply. See [reply readers](https://glove.dterminal.net/docs/core#reply-readers).
- **Tool call guards** — `glove.addToolCallGuard(guard)` is asked before every tool call, whichever tool it is for, and can refuse it with a message for the model. It comes after access and before permission. A guard that throws refuses. See [tool call guards](https://glove.dterminal.net/docs/core#tool-call-guards).
- **Calls the host makes** — `glove.runToolCall({ name, input }, { approved, authority, retries, signal })` runs one of the agent's tools for a button or a job of yours, through every check a call of the model's goes through. The result comes back to you and isn't saved in the conversation. See [host tool calls](https://glove.dterminal.net/docs/core#host-tool-calls).

`glove-terminals` and `glove-vault` are built on these three. The builder has the first two as well. On a built agent the types make all three optional, because a wrapper around an agent may not pass them on: `agent.runToolCall?.(…)`.

## Documentation

- [Getting Started](https://glove.dterminal.net/docs/getting-started)
- [Server-Side Agents](https://glove.dterminal.net/docs/server-side)
- [Core API Reference](https://glove.dterminal.net/docs/core)
- [Full Documentation](https://glove.dterminal.net)

## License

MIT

## Live runtime context

Register changing external state with `glove.addContextProvider(async signal => renderCurrentState(signal))`. The method returns an unregister function and works before or after `build()`. Before each model iteration (including after tools), Glove appends nonempty provider output as transient user-role messages after saved history. Providers compose in registration order; failures stop the model call. System instructions and stored conversation messages remain unchanged, preserving the stable prefix for provider caching.

Providers may return text or native `ContentPart[]` (for example, an image observation from an optional mount). Content parts use the same portable representation as user messages; core does not acquire media or depend on a browser/backend. Empty strings and arrays are omitted.

`await glove.getRuntimeContext(signal?)` resolves the same snapshots for external runtimes. Subscribers receive a `runtime_context` event containing detached `messages`; media parts become text placeholders so raw bytes and signed URLs do not enter telemetry. Runnable wrappers must forward both APIs. Registration remains local to the runnable; adapters own durable state. This API requires glove-core 4.0 or newer.

### Migrating to core 4

See the [copyable runtime migration guide](MIGRATION-4.md) for wrappers, custom loops, tracing, and realtime voice.

Standard `Glove` users keep the same mounting calls and upgrade core together with glove-memory 2. Custom runnable implementations must implement `addContextProvider` and `getRuntimeContext`; custom builders must implement `addContextProvider`. Transparent wrappers forward these methods to the underlying Glove instance. Custom execution loops resolve and append runtime context before each model iteration. Exhaustive subscriber-event handlers must accept `runtime_context`.

No model/storage adapter or saved-data migration is required. Code that previously read dynamic goals/forms/context from `getSystemPrompt()` must use `getRuntimeContext()` instead. Voice users upgrading to glove-voice-s2s 0.3 must await `refreshSession()` and handle its errors.

### Awaited event turns

`emitEvent` delivers spontaneous events into the running loop or applies the idle policy. A durable host that owns wake scheduling can configure `events: { policy: () => "defer", deferTimeoutMs: Infinity }`, enqueue events with `emitEvent`, and call `await glove.processEvents(signal)` to run the queued events without a synthetic user request. It shares the normal turn queue, preparation, runtime context and event formatter; it returns the model result (or `undefined` for an empty queue) and propagates failures. Runnable wrappers must forward `processEvents` alongside `emitEvent` and the context APIs.

Core's default event queue remains in memory. A durable host must persist acceptance, track consumption, and acknowledge successful work separately. Foundry provides that controller-owned journal, explicit targeting and restart recovery through `runtime.emitEvent`/`client.emitEvent` and durable worker messaging.

### Framework context and turn boundaries

Runtime snapshots carry `Message.framework_context: "runtime"`; synthetic inbox entries use `"inbox"`. This optional provenance field does not change provider roles. Tool-result summarization ignores these entries and existing skill/compaction markers when locating the last real user turn. Pending inbox reminders follow complete tool-result bundles. Preserve the marker in custom message processing and preserve structured media when merging adjacent user content.
