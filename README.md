<p align="center">
  <img src="packages/site/public/og.jpg" alt="Glove" width="600" />
</p>

<h3 align="center">Build agents that do cool things.</h3>

<p align="center">
  Open-source TypeScript primitives for building agent harnesses:<br/>
  coding agents, personal assistants, support desks, voice agents and more.
</p>

<p align="center">
  <a href="https://glove.dterminal.net/docs">Docs</a> &middot;
  <a href="https://glove.dterminal.net/docs/primitives">Primitives map</a> &middot;
  <a href="https://glove.dterminal.net/foundry">Foundry</a> &middot;
  <a href="https://glove.dterminal.net">Website</a> &middot;
  <a href="#examples">Examples</a>
</p>

---

## What is Glove?

An agent is a model inside a harness. Every harness answers the same questions: how it acts (**loop**), what it can do (**tools**), what it sees (**context**), what it remembers (**state**), where it works (**workspace**), how people reach it (**surface**) and who it works with (**team**). Glove has a primitive for each, so you assemble a harness instead of rebuilding one.

| Layer | Product | Adds |
| --- | --- | --- |
| Harness | Glove (`glove-core` + capability packages) | Loop, tools, context, state, workspace, surface, team |
| System | [Glove Foundry](https://glove.dterminal.net/foundry/docs) | Instances per user, conversations, schedules and sleep, inbound channels, approvals, APIs, an inspector |
| Production | [Kuiper](https://kuiper.sh) | Deploy the Foundry folder with no Dockerfile: a disk for state, a model gateway, browsers, sandboxes, email and the agent's runs in a dashboard |

Before you build something for an agent, check the [primitives map](https://glove.dterminal.net/docs/primitives): job queues, approval flows, conversation tables, summarisers, webhook dispatchers and "ask the user and wait" protocols all exist already. [First principles](https://glove.dterminal.net/docs/first-principles) explains the parts; [Build it up](https://glove.dterminal.net/docs/build/loop) adds them one step at a time; the [harness blueprints](https://glove.dterminal.net/docs/harnesses) assemble whole harnesses.

Traditional apps encode user flows in UI — pages, routes, navigation hierarchies. Glove replaces that wiring with an agent. You define capabilities as **tools**. The agent orchestrates when to call them based on what users ask for.

```
User: "Find me running shoes under $100"
  → Agent calls search_products tool → pushes product grid to display
User: "Add the Nike ones to my cart and check out"
  → Agent calls add_to_cart → calls checkout → pushes payment form → waits for user
```

Works with OpenAI, Anthropic, Google Gemini, OpenRouter, and more. Bridge external tool servers (Notion, Linear, Gmail, ...) via [MCP](#mcp-integration), or add real-time voice with [glove-voice](#voice).

## Glove Foundry

Glove Foundry is the file-routed, Effect-native application framework for complete agent systems. Definitions live in TypeScript; persisted instances select applications, playbooks, schedules, conversations, workspaces, and context at runtime. Every major surface can assemble lazily from the current message, and the built-in workbench correlates runs, model passes, tools, transmissions, handoffs, and artifacts.

```bash
npx glove-foundry init my-agent-system
cd my-agent-system
pnpm install
pnpm dev
```

Read the [Foundry handbook](https://glove.dterminal.net/foundry/docs) or run the [`foundry-agent`](examples/foundry-agent) reference application.

## Packages

| Package | Description | npm |
|---------|-------------|-----|
| [`glove-core`](packages/glove) | Core agent framework — builder, tools, model adapters, stores | [![npm](https://img.shields.io/npm/v/glove-core)](https://www.npmjs.com/package/glove-core) |
| [`glove-react`](packages/react) | React hooks, `<Render>` component, `defineTool`, client bindings | [![npm](https://img.shields.io/npm/v/glove-react)](https://www.npmjs.com/package/glove-react) |
| [`glove-next`](packages/next) | Next.js API route handlers (SSE streaming) | [![npm](https://img.shields.io/npm/v/glove-next)](https://www.npmjs.com/package/glove-next) |
| [`glove-voice`](packages/glove-voice) | Voice pipeline — STT/TTS/VAD adapters, ElevenLabs integration, speech-gated noise robustness | [![npm](https://img.shields.io/npm/v/glove-voice)](https://www.npmjs.com/package/glove-voice) |
| [`glove-voice-native`](packages/glove-voice-native) | React Native / Expo audio backends — on-device mic capture, PCM playback, Silero VAD (onnxruntime-react-native) | [![npm](https://img.shields.io/npm/v/glove-voice-native)](https://www.npmjs.com/package/glove-voice-native) |
| [`glove-voice-s2s`](packages/glove-voice-s2s) | Speech-to-speech — run a Glove agent on realtime S2S models (OpenAI Realtime / Gemini Live / GPT-Live): `RealtimeAgent`, config-carrying `s2sDrivenModel`, provider-specific turn-taking and continuous audio | — |
| [`glove-realtime`](packages/glove-realtime) | Realtime multimodal agents (OpenAI Realtime / Gemini Live / GPT-Live / ElevenLabs Realtime): adapters own tool registration, context injection and compaction; `RealtimeSession` runs the agent's tools, store, permissions, context and subscribers on the live session, with reconnect and resumption | — |
| [`glove-voice-avatar`](packages/glove-voice-avatar) | Live avatars — a face over the S2S stack: `AvatarAdapter` contract + conformance suite, Tavus echo and Anam audio-passthrough adapters, `attachAvatar` bridge | — |
| [`glove-voice-livekit`](packages/glove-voice-livekit) | LiveKit as an adapter — `LiveKitTransport` room leg for realtime agents, plus Tavus/Anam avatars that join your LiveKit room via the avatar datastream protocol | — |
| [`glove-mcp`](packages/glove-mcp) | Model Context Protocol integration — bridge MCP servers' tools, on-demand discovery, sign-in through the MCP SDK | [![npm](https://img.shields.io/npm/v/glove-mcp)](https://www.npmjs.com/package/glove-mcp) |
| [`glove-claude-agent`](packages/glove-claude-agent) | Run a Glove agent on the Claude Agent SDK — Claude Code runs the loop, Glove runs the tools, permissions and history (unofficial) | — |
| [`glove-image`](packages/glove-image) | Agentic image generation — prompt pipelines with enhancer inbetweens, durable characters and scenes, reference images, editing, deterministic assembly, vision review, per-call cost tracking; BYO image-model adapter | [![npm](https://img.shields.io/npm/v/glove-image)](https://www.npmjs.com/package/glove-image) |
| [`glove-video`](packages/glove-video) | Agentic video production — OpenRouter and custom adapters, temporal prompt pipelines, actual-video review/revision/delivery gates, durable continuity libraries, generation/extension/transformation, resumable multi-shot flows, progress and cost tracking | — |
| [`glove-memory`](packages/glove-memory) | Memory layer — entity / episodic / resources / context primitives, schema-first, BYO storage | [![npm](https://img.shields.io/npm/v/glove-memory)](https://www.npmjs.com/package/glove-memory) |
| [`glove-facts`](packages/glove-facts) | Shared evidence, revisioned facts and model preparation for goals and forms | [![npm](https://img.shields.io/npm/v/glove-facts)](https://www.npmjs.com/package/glove-facts) |
| [`glove-classifier`](packages/glove-classifier) | Structured-decision (classifier) models: TypeSafe's Jev or any classifier behind one adapter, with typed noul/choice/score answers, an LLM fallback, confidence-gated cascades and agent tools | [![npm](https://img.shields.io/npm/v/glove-classifier)](https://www.npmjs.com/package/glove-classifier) |
| [`glove-mesh`](packages/glove-mesh) | Inter-agent mesh networking — direct/broadcast/ack messaging on top of the inbox primitive, BYO transport | [![npm](https://img.shields.io/npm/v/glove-mesh)](https://www.npmjs.com/package/glove-mesh) |
| [`glove-terminals`](packages/glove-terminals) | Answers people can tap: an agent describes a screen as plain data, in its reply or with a tool, and people open it from a link. Choices, forms, lists of records, templates, buttons that call a tool with the tap as permission; an answer counts once, however late it comes. Web page, handler and file store included | — |
| [`glove-caches`](packages/glove-caches) | Tables an agent designs for itself, for records that last: checked fields, writes that happen whole or not at all, saved SQL queries, design changes in steps, and an event for every change | — |
| [`glove-vault`](packages/glove-vault) | Secrets an agent uses without seeing them: it writes a reference, the person allows the use, and a separate process puts the value in for the site or tool it was saved for. Sealed storage, device keys, standing permission, a log | — |
| [`glove-foundry`](packages/glove-foundry) | Effect-native agent application framework — filename-owned, agent-colocated headless composition; separate runtime identities and multi-conversation state; message-aware lazy Glove assembly; application-owned transmissions and instance-owned playbooks/installations; installable tools, applications, and MCP plus definition-owned lazy memory and inboxes; native mesh; shared workspace/inbox/tasks/environment primitives; schedules, ingress connections, core orchestration tools, ESLint guardrails, and a correlated observability workbench | — |
| [`glove-scratchpad`](packages/glove-scratchpad) | A database emulator for LLM tool use — expose an agent's capabilities as a relational database it queries with one `execute_sql` tool. Resources become tables, `WHERE` pushes arguments down, `information_schema` is discovery, transactions stage outbound effects, and every statement is parsed before any tool runs; default backend is `glove-sql` | [![npm](https://img.shields.io/npm/v/glove-scratchpad)](https://www.npmjs.com/package/glove-scratchpad) |
| [`glove-sql`](packages/glove-sql) | Zero-dependency, pure-JS Postgres-subset SQL engine — runtime-built tables, joins/CTEs/set-ops/subqueries/window functions, serialises to bytes; the default backend for `glove-scratchpad` | [![npm](https://img.shields.io/npm/v/glove-sql)](https://www.npmjs.com/package/glove-sql) |
| [`glove-vfs`](packages/glove-vfs) | One virtual filesystem for a whole agent — a zero-dependency `Vfs` contract plus backends (in-memory, host-directory copy-on-write, object storage), a mount table that composes them into a single tree, path-scoped access policies, an optional metadata/provenance/search layer, and a conformance suite. Working environments, `glove-memory` resource stores and the sandboxed REPLs all plug into the same tree instead of each keeping a private one, so a file the agent made is a note it can file and a script can read | [![npm](https://img.shields.io/npm/v/glove-vfs)](https://www.npmjs.com/package/glove-vfs) |
| [`glove-execution`](packages/glove-execution) | Optional browser scripting and persistent sandbox mounts, provider-neutral adapter contracts, Station 3 backends, scoped resource ownership and native screenshot observations | — |
| [`glove-working-environment`](packages/glove-working-environment) | A persistent, sandboxed working environment for LLM agents — a virtual filesystem where state accumulates across tool calls: write and persist scripts, run them, inspect intermediates, iterate. Scripts see only injected capabilities (`env:fs`, `env:std`, stdlib adapters) — no ambient network, host fs or process access; external capabilities require explicit host adapters. Zero-dep core | [![npm](https://img.shields.io/npm/v/glove-working-environment)](https://www.npmjs.com/package/glove-working-environment) |
| [`glove-env-documents`](packages/glove-env-documents) | Document stdlib adapter for `glove-working-environment` — `env:documents`: compose PDFs and DOCX from one document spec, describe/merge/split/stamp, extract text (PDF text needs the optional `pdfjs-dist` peer). Extraction reports `kind`, so a scanned PDF or a .docx that is really a pasted picture says so instead of coming back empty, and `docx.extractImages` gets the pixels out for OCR. Exports `docx`'s own `Document`/`Packer`/`Paragraph` for anything the spec cannot express | [![npm](https://img.shields.io/npm/v/glove-env-documents)](https://www.npmjs.com/package/glove-env-documents) |
| [`glove-env-spreadsheets`](packages/glove-env-spreadsheets) | Spreadsheet stdlib adapter for `glove-working-environment` — `env:spreadsheets`: describe a workbook, read sheets as plain-JSON records (formulas, rich text and dates flattened), write/append, bridge to and from CSV. Exports exceljs's own `Workbook` for styling, number formats and formulas | [![npm](https://img.shields.io/npm/v/glove-env-spreadsheets)](https://www.npmjs.com/package/glove-env-spreadsheets) |
| [`glove-env-images`](packages/glove-env-images) | Image stdlib adapter for `glove-working-environment` — `env:images`: describe an image without decoding it into context, resize/convert/crop/rotate/composite, contact sheets | [![npm](https://img.shields.io/npm/v/glove-env-images)](https://www.npmjs.com/package/glove-env-images) |
| [`glove-env-slides`](packages/glove-env-slides) | Slide stdlib adapter for `glove-working-environment` — `env:slides`: build PowerPoint decks from a spec and read them back (outline, slide text, speaker notes) through an independent OOXML reader. Exports pptxgenjs's own `PptxGenJS` for custom layouts | [![npm](https://img.shields.io/npm/v/glove-env-slides)](https://www.npmjs.com/package/glove-env-slides) |
| [`glove-env-zip`](packages/glove-env-zip) | Archive stdlib adapter for `glove-working-environment` — `env:archives`: zip/tar/tar.gz in and out, with traversal- and bomb-safe extraction. No dependencies | [![npm](https://img.shields.io/npm/v/glove-env-zip)](https://www.npmjs.com/package/glove-env-zip) |
| [`glove-env-media`](packages/glove-env-media) | Media stdlib adapter for `glove-working-environment` — `env:media`: video and audio via ffmpeg — describe, thumbnail, frames, clip, concat, transcode, slideshow | [![npm](https://img.shields.io/npm/v/glove-env-media)](https://www.npmjs.com/package/glove-env-media) |
| [`glove-env-render`](packages/glove-env-render) | Rendering stdlib adapter for `glove-working-environment` — `env:render`: rasterize a PDF, deck or Word file to page PNGs so the agent can *look* at what it produced. PDFs and images need nothing installed; a `.pptx` falls back to a layout schematic drawn from its own OOXML geometry; the legacy `.doc`/`.xls`/`.ppt`/`.rtf` go through the same LibreOffice path, which is how those attachments become readable at all | [![npm](https://img.shields.io/npm/v/glove-env-render)](https://www.npmjs.com/package/glove-env-render) |
| [`glove-env-motion`](packages/glove-env-motion) | Motion stdlib adapter for `glove-working-environment` — `env:motion`: the agent writes a React component and gets an mp4, an animated GIF, PNG frames or a still. Time is replaced rather than measured, so two runs of the same scene are byte-identical; React Native Reanimated scenes render unchanged | [![npm](https://img.shields.io/npm/v/glove-env-motion)](https://www.npmjs.com/package/glove-env-motion) |
| [`glove-env-base`](packages/glove-env-base) | Knowledge-base stdlib adapter for `glove-working-environment` — `env:base`: pages, blocks and collections from inside a script. Pages read as markdown, rows as flat records (every property type flattened, pagination exhausted, filters the backend cannot apply finished in memory), files pulled into the tree as ordinary paths. Bring a provider — two methods required, the rest are capabilities base reports rather than crashes into; ships a conformance checker and an optional HTTP toolkit for writing one. No dependencies | [![npm](https://img.shields.io/npm/v/glove-env-base)](https://www.npmjs.com/package/glove-env-base) |
| [`glove-env-fetch`](packages/glove-env-fetch) | `env:fetch`: HTTP requests, downloads and uploads using VFS files, with host-controlled domain/origin policy and credential aliases | [![npm](https://img.shields.io/npm/v/glove-env-fetch)](https://www.npmjs.com/package/glove-env-fetch) |
| [`glove-env-secret`](packages/glove-env-secret) | `env:secret`: host-backed keystore with scoped keys, references, optional plaintext access and pluggable storage outside VFS snapshots | [![npm](https://img.shields.io/npm/v/glove-env-secret)](https://www.npmjs.com/package/glove-env-secret) |
| [`glove-lisp`](packages/glove-lisp) | A Lisp REPL for LLM tool use — the same resource catalog as `glove-scratchpad`, exposed as functions in a tiny sandboxed Clojure-flavored Lisp behind one `execute_lisp` tool. Branch (decide-and-act) in one call, `def` keeps intermediates out of context, effects are exactly-once by construction (exploration) | [![npm](https://img.shields.io/npm/v/glove-lisp)](https://www.npmjs.com/package/glove-lisp) |
| [`glove-continuum-signal`](packages/glove-continuum-signal) | Subprocess-based runtime for triggered (async) and concurrent (warm) agents — discovery, supervision, observability, IPC | [![npm](https://img.shields.io/npm/v/glove-continuum-signal)](https://www.npmjs.com/package/glove-continuum-signal) |

## Quick Start

### Server-side (Node.js / CLI)

```bash
npm install glove-core
```

```typescript
import { Glove } from "glove-core/glove";
import { SqliteStore } from "glove-core";
import { createAdapter } from "glove-core/models/providers";
import { z } from "zod";

// 1. Pick a model
const model = createAdapter({
  provider: "anthropic",    // or "openai", "openrouter", "gemini", etc.
  model: "claude-sonnet-5-6",
  stream: true,
});

// 2. Create the agent
const app = new Glove({
  store: new SqliteStore({ dbPath: "./glove.db", sessionId: "my-session" }),
  // Or use a simple in-memory store — see glove-core docs
  model,
  systemPrompt: "You are a helpful assistant.",
  compaction_config: {
    compaction_instructions: "Summarize the conversation so far.",
  },
});

// 3. Register tools
app.fold({
  name: "get_weather",
  description: "Get current weather for a city",
  inputSchema: z.object({ city: z.string() }),
  async do(input) {
    const res = await fetch(`https://wttr.in/${input.city}?format=j1`);
    return await res.json();
  },
});

// 4. Run
const agent = app.build();
const response = await agent.processRequest("What's the weather in Tokyo?");
```

### Full-stack (React + Next.js)

```bash
npm install glove-react glove-next
```

**Server** — `app/api/chat/route.ts`:

```typescript
import { createChatHandler } from "glove-next";

export const POST = createChatHandler({
  provider: "anthropic",
  model: "claude-sonnet-5-6",
});
```

**Client** — `app/providers.tsx`:

```typescript
"use client";
import { GloveProvider, GloveClient } from "glove-react";

const client = new GloveClient({
  endpoint: "/api/chat",
  systemPrompt: "You are a helpful assistant.",
  // Optional: fetch session ID from your backend instead of passing one directly
  // getSessionId: () => fetch("/api/session").then(r => r.json()).then(d => d.sessionId),
});

export function Providers({ children }: { children: React.ReactNode }) {
  return <GloveProvider client={client}>{children}</GloveProvider>;
}
```

**Client** — `app/chat.tsx`:

```typescript
"use client";
import { useGlove } from "glove-react";

export function Chat() {
  const { timeline, busy, sendMessage, sessionReady } = useGlove();

  if (!sessionReady) return <div>Loading session...</div>;

  return (
    <div>
      {timeline.map((entry, i) => (
        <div key={i}>
          <strong>{entry.kind === "user" ? "You" : "Agent"}:</strong>{" "}
          {entry.kind === "tool" ? `[${entry.name}]` : entry.text}
        </div>
      ))}
      <input
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            sendMessage(e.currentTarget.value);
            e.currentTarget.value = "";
          }
        }}
        disabled={busy}
      />
    </div>
  );
}
```

## Core Concepts

### Tools

Tools are capabilities your app exposes to the agent. Each tool has a name, description, Zod schema, and an async handler:

```typescript
app.fold({
  name: "search_products",
  description: "Search the product catalog",
  inputSchema: z.object({ query: z.string() }),
  async do(input, display) {
    const results = await catalog.search(input.query);

    // pushAndForget — show UI without blocking the tool
    await display.pushAndForget({
      renderer: "product_grid",
      input: results,
    });

    return results;
  },
});
```

Tools can also **pause and wait** for user input:

```typescript
app.fold({
  name: "checkout",
  description: "Start checkout process",
  inputSchema: z.object({ cartId: z.string() }),
  async do(input, display) {
    const cart = await carts.get(input.cartId);

    // pushAndWait — tool execution pauses until user submits
    const payment = await display.pushAndWait({
      renderer: "payment_form",
      input: cart,
    });

    return await orders.create(cart, payment);
  },
});
```

### Model Providers

Glove supports multiple providers through a unified adapter interface:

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
| `mimo` | `MIMO_API_KEY` (+ optional `MIMO_BASE_URL`) | `mimo-v2.5` |
| `ollama` | _(none)_ | _(user-specified)_ |
| `lmstudio` | _(none)_ | _(user-specified)_ |
| `bedrock` | `AWS_ACCESS_KEY_ID` | `global.anthropic.claude-sonnet-5-6` |

```typescript
import { createAdapter } from "glove-core/models/providers";

const model = createAdapter({
  provider: "openai",
  model: "gpt-4.1",
  stream: true,
});
```

#### Local Models

Ollama and LM Studio run locally with no API key. Pass your model name directly:

```typescript
const model = createAdapter({
  provider: "ollama",
  model: "llama3",
  baseURL: "http://localhost:9999/v1", // optional, defaults to :11434
});
```

Or use the adapter classes directly:

```typescript
import { AnthropicAdapter } from "glove-core/models/anthropic";
import { OpenAICompatAdapter } from "glove-core/models/openai-compat";
```

#### Reasoning Models

The OpenAI-compat adapter captures provider-emitted reasoning traces
(`reasoning_content` / `reasoning`) from DeepSeek-R1 / V4, Qwen3-Thinking,
GLM-4.5 / 4.6, Kimi K2, MiniMax M2.5, OpenRouter, and any other OpenAI-shape
endpoint that follows the convention. Set `reasoning: true` for sensible
defaults, or pass an object for fine-grained control:

```typescript
// Capture reasoning into Message.reasoning_content; echo it back on tool turns
// (required by DeepSeek V4 and MiMo for multi-turn tool flows).
createAdapter({ provider: "openai", reasoning: true });

// Hint thinking depth — works with GPT-5 / o-series, GLM, MiniMax, Kimi, etc.
createAdapter({ provider: "openai", reasoning: { effort: "high" } });

// OpenRouter-style unified reasoning object.
createAdapter({
  provider: "openrouter",
  reasoning: { reasoningObject: { effort: "high", max_tokens: 2000 } },
});

// Provider-specific extras (e.g. Qwen3 dashscope's `enable_thinking`).
createAdapter({
  provider: "openai",
  baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  reasoning: { extraBody: { enable_thinking: true, thinking_budget: 1024 } },
});

// Surface reasoning in the visible message text (wrapped in <think>…</think>).
createAdapter({ provider: "openai", reasoning: { includeInText: true } });
```

The MiMo provider has its own dedicated adapter — keep using
`{ provider: "mimo", reasoningEffort, includeReasoningInText }` for it.

#### Prompt Caching

Enable provider prompt caching with the `cache` option. Pass `true` for sensible
defaults or an object to tune the lifetime:

```typescript
// Anthropic: cache_control breakpoints on the tools + system prefix and the
// latest turn, so each follow-up request reuses the prior context.
createAdapter({ provider: "anthropic", cache: true });

// Tune the cache lifetime (Anthropic / OpenRouter honour the TTL).
createAdapter({ provider: "anthropic", cache: { ttl: "1h" } });

// Same switch on the Next.js handler.
createChatHandler({ provider: "anthropic", cache: true });
```

What the switch does per provider:

| Provider | Behaviour when `cache` is enabled |
|----------|-----------------------------------|
| `anthropic` | `cache_control` ephemeral breakpoints on the stable prefix (tools + system) and the latest turn; `ttl` (`"5m"` / `"1h"`) honoured |
| `bedrock` | `cachePoint` checkpoints after tools, after system, and on the latest turn (cache-capable models only); `ttl` maps onto Bedrock's `CacheTTL` |
| `openrouter` | `cache_control` breakpoints forwarded to the upstream Anthropic / Gemini model |
| `openai`, `gemini`, `minimax`, `kimi`, `glm`, `mimo`, `ollama`, `lmstudio` | Cache automatically — no request-side effect |

Every adapter also reports provider cache usage on
`ModelPromptResult.cache_creation_input_tokens` /
`cache_read_input_tokens` (and on the `model_response` /
`model_response_complete` subscriber events) regardless of the `cache` setting —
inspect `cache_read_input_tokens` to confirm cache hits.

**Cache usage for billing.** The counts flow through the token-accounting path
so downstream clients can bill on them: the per-turn `token_consumption`
subscriber event carries `cache_creation_input_tokens` / `cache_read_input_tokens`
(`TokenConsumptionCounter`), `MemoryStore.getTokenConsumption()` returns the
cumulative session total, and in React `useGlove().stats` exposes the running
cache totals. For Next.js, `createChatHandler` reports provider cache usage on
the SSE `done` event so the client-side agent loop threads it into `stats`.

### Stores

Stores handle conversation persistence. Implement the `StoreAdapter` interface for any backend:

- **MemoryStore** (from `glove-react`) — in-memory, great for prototyping
- **SqliteStore** (from `glove-core`) — persistent, good for server-side agents
- **createRemoteStore** (from `glove-react`) — delegates to your own API endpoints
- **Custom StoreAdapter** — implement the `StoreAdapter` interface for any backend (Redis, Postgres, etc.)

### Subscribers

Observe agent events in real time:

```typescript
import type { SubscriberAdapter } from "glove-core";

const subscriber: SubscriberAdapter = {
  async record(event_type, data) {
    switch (event_type) {
      case "text_delta":      // streaming text chunk
        process.stdout.write(data.text);
        break;
      case "tool_use":        // tool invocation started
        console.log(`Calling: ${data.name}`);
        break;
      case "tool_use_result": // tool finished
        console.log(`Result: ${data.result.status}`);
        break;
    }
  },
};

app.addSubscriber(subscriber);
```

### Voice

Add real-time voice interaction with `glove-voice`:

```typescript
import { createElevenLabsAdapters } from "glove-voice";
import { useGloveVoice } from "glove-react/voice";

// Set up adapters with server-side token auth
const { stt, createTTS } = createElevenLabsAdapters({
  getSTTToken: () => fetch("/api/voice/stt-token").then(r => r.json()).then(d => d.token),
  getTTSToken: () => fetch("/api/voice/tts-token").then(r => r.json()).then(d => d.token),
  voiceId: "JBFqnCBsd6RMkjVDRZzb",
});

// In your React component
const { runnable } = useGlove({ tools, sessionId });
const voice = useGloveVoice({ runnable, voice: { stt, createTTS } });
// voice.mode: "idle" | "listening" | "thinking" | "speaking"
```

Three turn modes: **VAD** (hands-free with barge-in), **Manual** (push-to-talk) and **STT** (the speech-to-text provider decides when the speaker is done, e.g. ElevenLabs Scribe v3 Live turn prediction). Token-based auth keeps API keys server-side.

**Noise robustness** — in VAD and STT modes, mic audio is speech-gated: it only reaches the STT provider once the VAD confirms speech (with a pre-roll buffer), so noise between utterances is not sent for transcription. With Silero, short noise bursts are discarded and barge-in only fires on confirmed speech. On by default.

**React Native / Expo** — the pipeline is platform-neutral; only mic capture and playback are platform edges. `glove-voice-native` supplies them for iOS/Android (backed by `react-native-audio-api` and `onnxruntime-react-native`):

```typescript
import { withNativeAudio } from "glove-voice-native";
import { SileroVADNativeAdapter } from "glove-voice-native/silero-vad";

const vad = new SileroVADNativeAdapter();
await vad.init();
const voice = useGloveVoice({ runnable, voice: withNativeAudio({ stt, createTTS, vad }) });
```

**Speech-to-speech, avatars, and LiveKit** — beyond the cascade pipeline, a Glove agent can run directly on realtime S2S models (gpt-realtime / Gemini Live / GPT-Live) with [`glove-voice-s2s`](packages/glove-voice-s2s)'s `RealtimeAgent`; wear a live face with [`glove-voice-avatar`](packages/glove-voice-avatar) (Tavus echo, Anam audio-passthrough — `attachAvatar(rt, avatar)`); and ride LiveKit as the room transport with [`glove-voice-livekit`](packages/glove-voice-livekit), where avatars join your LiveKit room as participants. The whole progression is preserved as runnable examples: `examples/layered-voice` → `server-voice` → `s2s-rooms` → `avatar-rooms` → `livekit-rooms`. GPT-Live uses `provider: "openai-live"` with server PCM and Responses delegation; hosts must adapt continuous captions, input pacing, playback and avatar boundaries. See the [GPT-Live guide](packages/glove-voice-s2s/README.md#gpt-live) before switching an existing example.

### MCP Integration

Bridge tools from any [Model Context Protocol](https://modelcontextprotocol.io) server into a Glove agent with `glove-mcp`. The model can discover and activate MCP servers from a static catalogue mid-conversation via the `discovermcp` subagent.

```typescript
import { mountMcp } from "glove-mcp";
import type { McpAdapter, McpCatalogueEntry } from "glove-mcp";

const ENTRIES: McpCatalogueEntry[] = [
  {
    id: "notion",
    name: "Notion",
    description: "Search, read, and edit pages in a Notion workspace.",
    url: "https://mcp.notion.com/mcp",
    tags: ["docs", "notes", "wiki"],
  },
];

await mountMcp(runnable, {
  adapter: myAdapter,        // implements McpAdapter — getActive / activate / deactivate / getAccessToken
  entries: ENTRIES,
  clientInfo: { name: "my-app", version: "1.0.0" },
});
```

The framework's only auth seam is `McpAdapter.getAccessToken(id)` — return a bearer token however you obtained it. For the MCP authorization spec OAuth flow, `glove-mcp/oauth` has a provider for the MCP SDK's `auth()` and reference `OAuthStore` implementations.

See the [glove-mcp README](packages/glove-mcp/README.md) and [`examples/mcp-cli`](examples/mcp-cli) for the full picture.

## Architecture

Glove is built on five adapter interfaces. Swap any layer without changing application logic.

```
┌─────────────────────────────────────────┐
│  Agent        — the agentic loop        │
│  PromptMachine — model wrapper          │
│  Executor     — tool runner (Zod+Effect)│
│  Observer     — session tracking        │
│  GloveVoice   — voice pipeline          │
└─────────────────────────────────────────┘
       ▼              ▼            ▼
  ModelAdapter    StoreAdapter   VoiceAdapters
  (any LLM)      (any DB)       (STT/TTS/VAD)
```

## Documentation

Start here:

- [First principles](https://glove.dterminal.net/docs/first-principles) — the parts every harness is made of
- [Primitives map](https://glove.dterminal.net/docs/primitives) — everything that already exists, and what it replaces
- [Build it up](https://glove.dterminal.net/docs/build/loop) — one agent, eight steps, from a single tool to a deployed Foundry system
- [Harness blueprints](https://glove.dterminal.net/docs/harnesses) — coding, personal, support, voice, research and multi-agent harnesses
- [Multiplayer instances](https://glove.dterminal.net/foundry/docs/multiplayer) — an agent acting among other people: scoped child instances, reports, redaction and a tool call ledger
- [Deploy on Kuiper](https://glove.dterminal.net/foundry/docs/kuiper) — a Foundry folder in production with no Dockerfile
- [Installation](https://glove.dterminal.net/docs/installation) — packages, providers, environment variables
- [Quickstart](https://glove.dterminal.net/docs/getting-started) — a working agent in 15 minutes, full-stack or server-only
- [Core Concepts](https://glove.dterminal.net/docs/concepts) — the agent loop, tools, adapters, compaction
- [All Packages](https://glove.dterminal.net/docs/packages) — every package, what it solves, and the snippet that uses it

Reference:

- [Core API](https://glove.dterminal.net/docs/core) · [React](https://glove.dterminal.net/docs/react) · [Next.js](https://glove.dterminal.net/docs/next)
- [Terminals](https://glove.dterminal.net/docs/terminals) · [Caches](https://glove.dterminal.net/docs/caches) · [Display Stack](https://glove.dterminal.net/docs/display-stack) · [Server-Side Agents](https://glove.dterminal.net/docs/server-side) · [Memory](https://glove.dterminal.net/docs/memory)
- [Working Environment](https://glove.dterminal.net/docs/working-environment) · [Code Execution](https://glove.dterminal.net/docs/code-execution) · [Egress Control](https://glove.dterminal.net/docs/egress)
- [Voice](https://glove.dterminal.net/docs/voice) · [Realtime Voice & Avatars](https://glove.dterminal.net/docs/realtime-voice) · [MCP](https://glove.dterminal.net/docs/mcp)

For language models:

- [llms.txt](https://glove.dterminal.net/llms.txt) — the mental model, the primitives map and the docs index, machine-readable
- [llms-full.txt](https://glove.dterminal.net/llms-full.txt) — the whole framework condensed into one file a coding model can work from
- [Agent Skills](https://glove.dterminal.net/docs/agent-skill) — `glove`, `glove-foundry` and `kuiper` skills: `npx skills add porkytheblack/glove -a claude-code`

## Examples

The repo includes runnable example agents for the core framework and its application runtimes:

### Foundry Agent

A fully typed, file-routed agent application with an Effect architecture verifier, Station topology, correlated traces, a deterministic local model, and an automatic OpenRouter path when `OPENROUTER_API_KEY` is set.

[Browser and sandbox guide](https://glove.dterminal.net/docs/execution) ·
[Design story](https://glove.dterminal.net/blog/agents-with-browsers-and-sandboxes) ·
[Build guide](packages/glove-foundry/docs/building-with-foundry.md) ·
[Architecture](packages/glove-foundry/docs/architecture.md) ·
[Evaluation checklist](packages/glove-foundry/docs/evaluation-checklist.md) ·
[Reference project](examples/foundry-agent/README.md)

```bash
pnpm --filter glove-foundry-example verify       # offline, deterministic
pnpm --filter glove-foundry-example verify:architecture
pnpm --filter glove-foundry-example verify:live  # OpenRouter
pnpm --filter glove-foundry-example dev          # runtime + DevTools
```

### Foundry Gemini Live Drag Racers

A complete speech-to-speech Foundry product example with three file-routed, message-aware agents, persistent instances and conversations, native Glove tools exposed through Gemini Live, authenticated per-call rooms, correlated observability, and original generated racer portraits.

```bash
cd examples/foundry-drag-racers
cp .env.example .env             # add GEMINI_API_KEY
pnpm verify                      # offline architecture/assets check
pnpm dev                         # Foundry + web app at localhost:3002
pnpm verify:live                 # key/model/WebSocket smoke check
```

### Layered Assistant

A personal assistant built as layers of Foundry agents: a fast interactor with personal memory that takes chat or voice calls, and a coder and a researcher it delegates to. Each person's assistant is an instance in their own workspace. Workers ask the interactor when they are missing something; results come back to the conversation, or are spoken mid-call.

```bash
pnpm --filter glove-foundry-layered-assistant verify   # the whole exchange, offline
pnpm --filter glove-foundry-layered-assistant dev      # add ANTHROPIC_API_KEY first
```

### Rebuilds: Bot Crew, Proactive Partner, Standing Agents, Personal Agent

Four always-on agent products rebuilt from Foundry primitives, each with an illustrated build on the site and the Kuiper commands in its README. In each one the definition says what an agent can be and every agent is data, so adding or renaming one needs no deploy. All four connect apps the same way: a Foundry app per provider, installed with the person's account. They are independent examples, not affiliated with xAI, Anthropic, OpenAI or Meta.

- **Bot Crew** (like xAI's Grok Bot): one bot definition; every bot, its name, job and group chats are data. A new bot names itself when told its job. The bots are siblings, each started by its own requests: a message, an @-mention in a group chat with no host, a sibling's handoff over the mesh, or its routine on a schedule or new mail. They work in the apps the person connects (Gmail and Linear as Foundry apps with their accounts, read in code), share a computer and a skill library, and ask before sending. [Build](https://glove.dterminal.net/foundry/docs/rebuilds/grok-bot)
- **Proactive Partner** (like Anthropic's Claude Duet): one partner per person in one thread, working in their Gmail and Calendar, a morning brief and check-ins scheduled from their preferences, approvals before it sends, pays, signs or deletes, a guard on everything outbound, and its own computer as a durable subagent. [Build](https://glove.dterminal.net/foundry/docs/rebuilds/claude-duet)
- **Standing Agents** (like OpenAI's dots): one dot definition; a dot you name, working from a connected mailbox, holding your ongoing responsibilities and Custom Rules (allow, ask, block) as data; read-only research with no way to act or message; an auto-review before every action; its own computer; the app, Slack and calls; specialist dots as instances with their own account. [Build](https://glove.dterminal.net/foundry/docs/rebuilds/openai-dots)
- **Personal Agent** (like Meta's Muse): one agent per person, in the app and on WhatsApp, that does the work across the apps they connect at the access they choose; its own browser on Kuiper, where every request passes a separate Sentinel it can't talk round; sign-ins the person does in a live view; one-time cards typed in by host code, and approvals; long work it checks back on; forgetting; and a log of what it did and plans. [Build](https://glove.dterminal.net/foundry/docs/rebuilds/meta-muse)

```bash
pnpm --filter glove-foundry-bot-crew verify            # each runs offline
pnpm --filter glove-foundry-proactive-partner verify
pnpm --filter glove-foundry-standing-agents verify
pnpm --filter glove-foundry-personal-agent verify
```

### Braind Storm

An agentic brand workforce with one public lead, four Glove Mesh peers, context-lazy skill packs, shared working environments, path-based document handoffs, Gemini-backed Glove Image generation and visual review, and a responsive “weather room” UI.

```bash
export GEMINI_API_KEY=your_key
pnpm --filter glove-foundry-braind-storm verify
pnpm --filter glove-foundry-braind-storm dev      # Foundry + web app at localhost:3003
pnpm --filter glove-foundry-braind-storm verify:live
```

### Weather Agent

A simple terminal agent with weather lookup and activity suggestions using Ink.

```bash
pnpm weather:agent
```

### Coding Agent

A full-featured coding assistant with file operations, bash, git tools, and a React web UI.

```bash
# Terminal mode
pnpm coding:agent

# Server + web UI
pnpm coding:server
pnpm coding:client
```

### Next.js Trip Planner

A trip planning agent using `defineTool`, `<Render>`, `renderResult`, and display strategies.

```bash
cd examples/nextjs-agent && pnpm dev
```

### Coffee Shop

An e-commerce coffee ordering experience with product catalog, cart, checkout, and **voice interaction** — built with `defineTool`, `<Render>`, display strategies, and `glove-voice`.

```bash
cd examples/coffee && pnpm dev
```

### Coffee Shop on Foundry

The same shop as a Glove Foundry app: the barista is a Foundry agent, each customer a conversation, the bag lives in the shop's workspace and checkout is an approval. The browser runs `GloveVoice` with ElevenLabs Scribe v3 Live and drives the Foundry agent with it: Scribe ends the turns (`turnMode: "stt"`), tells the people at the counter apart, and transcribes recorded orders. A panel shows what Scribe sends as it sends it.

```bash
pnpm --filter glove-foundry-coffee verify   # a typed and a spoken visit, offline
cd examples/foundry-coffee && pnpm dev      # shop on :3010, Foundry inspector on :4310
```

### Lola

A voice-first movie companion with TMDB-powered tools, SileroVAD, and a cinematic amber/charcoal UI.

```bash
cd examples/lola && pnpm dev
```

### MCP CLI

A multi-MCP server-side agent — connects to hosted MCP servers (Notion, Linear, Gmail) with the `discovermcp` subagent. Includes reference OAuth-flow CLIs that exercise `glove-mcp/oauth`.

```bash
pnpm mcp:notion-mcp-auth   # one-time OAuth dance
pnpm mcp:cli                # multi-MCP agent with discovery
```

### Document Desk

An agent with a **working environment** instead of a menu of document actions. Drop in a PDF, workbook, deck or image and ask for something — it writes code against your files rather than picking from a fixed tool list. The left pane is the conversation, the right pane is the code the agent is writing as it writes it, and a modal opens the filesystem you are both working in. All five format adapters mounted at once.

```bash
cd examples/document-desk && pnpm dev
```

### Analyst Desk

The eval harness behind [`glove-working-environment`](packages/glove-working-environment) — five document/data scenarios with programmatic checks and a strong-model judge, run against real models over OpenRouter. `pnpm selfcheck` runs the reference solutions with no API calls.

```bash
cd examples/analyst-desk
pnpm selfcheck   # free — proves every scenario is solvable
pnpm start       # the real thing, needs OPENROUTER_API_KEY
```

## Claude Code Skill

This repo includes an [Agent Skill](https://agentskills.io) that gives Claude Code (and other compatible agents) deep knowledge of the Glove framework — architecture, API reference, patterns from the examples, and common gotchas.

### Install with npx skills

```bash
npx skills add porkytheblack/glove -a claude-code
```

Or install globally (available in all projects):

```bash
npx skills add porkytheblack/glove -a claude-code -g
```

The skill includes dynamic goals (`glove-memory/goals`), shared evidence (`glove-facts`), and form preparation through a supplied Glove agent. Updating npm packages does not update installed skill copies; re-run the skill installation to refresh them.

Once installed, Claude Code automatically uses the skill when you work with Glove code. You can also invoke it directly with `/glove`.

### Manual install

Copy the `.claude/skills/glove/` directory into your project's `.claude/skills/` folder.

## Development

```bash
# Install dependencies
pnpm install

# Build all packages
pnpm build

# Typecheck
pnpm typecheck
```

## Releasing

Versioning is automated with [Changesets](https://github.com/changesets/changesets) — you never hand-edit a `version`. Publishing to npm is done manually by a maintainer.

1. In your PR, describe the release intent:

   ```bash
   pnpm changeset
   ```

   Pick the affected packages and a bump (patch / minor / major), write a one-line summary, and commit the generated `.changeset/*.md` file alongside your change.

2. On merge to `main`, CI opens (or updates) a **"Version Packages"** PR that applies the bumps and writes each package's `CHANGELOG.md`. Review and merge it — the new versions land on `main`. Dependents of a bumped package are re-versioned for you.

3. **A maintainer publishes manually** from the repository root on a clean `main`, logged in to npm with 2FA:

   ```bash
   npx release
   ```

   `release` is a repository-local executable, not the similarly named public npm package. It runs the registry preflight, rebuilds every publishable package, and `changeset publish`es everything whose version isn't yet on npm (`workspace:*` deps are resolved to concrete versions automatically). `pnpm release` remains an equivalent maintainer command. CI does not publish — npm is deprecating the 2FA-bypassing tokens that automated publishing would require.

No changeset? Then the change ships nothing — pure refactors, docs, and tests don't need a release. Versioning runs in `.github/workflows/release.yml`.

## Grants

Glove Voice is supported by ElevenLabs.

<a href="https://elevenlabs.io/startup-grants"><img src="https://eleven-public-cdn.elevenlabs.io/payloadcms/cy7rxce8uki-IIElevenLabsGrants%201.webp" alt="ElevenLabs Startup Grant" style="width:250px"></a>

## License

MIT
