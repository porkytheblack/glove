# glove-react

React bindings for the [Glove](https://github.com/porkytheblack/glove) agent framework — hooks, components, and tools with colocated renderers.

## Install

```bash
npm install glove-react glove-next
```

Requires `react >= 18.0.0` as a peer dependency.

## Quick start

### 1. Server route (Next.js)

```typescript
// app/api/chat/route.ts
import { createChatHandler } from "glove-next";

export const POST = createChatHandler({
  provider: "anthropic",
  model: "claude-sonnet-5-6",
});
```

### 2. Define tools

```tsx
// lib/glove.tsx
import { GloveClient, defineTool } from "glove-react";
import type { ToolConfig } from "glove-react";
import { z } from "zod";

const inputSchema = z.object({
  question: z.string().describe("The question to display"),
  options: z.array(z.object({
    label: z.string().describe("Display text"),
    value: z.string().describe("Value returned when selected"),
  })),
});

const askPreferenceTool = defineTool({
  name: "ask_preference",
  description: "Present options for the user to choose from.",
  inputSchema,
  displayPropsSchema: inputSchema,     // optional, recommended for tools with UI
  resolveSchema: z.string(),
  displayStrategy: "hide-on-complete",
  async do(input, display) {
    const selected = await display.pushAndWait(input);
    return {
      status: "success" as const,
      data: `User selected: ${selected}`,
      renderData: { question: input.question, selected }, // client-only, not sent to AI
    };
  },
  render({ props, resolve }) {
    return (
      <div>
        <p>{props.question}</p>
        {props.options.map(opt => (
          <button key={opt.value} onClick={() => resolve(opt.value)}>
            {opt.label}
          </button>
        ))}
      </div>
    );
  },
  renderResult({ data }) {
    const { question, selected } = data as { question: string; selected: string };
    return <div><p>{question}</p><span>Selected: {selected}</span></div>;
  },
});

// Tools without display stay as raw ToolConfig
const getDateTool: ToolConfig = {
  name: "get_date",
  description: "Get today's date",
  inputSchema: z.object({}),
  async do() { return { status: "success", data: new Date().toLocaleDateString() }; },
};

export const gloveClient = new GloveClient({
  endpoint: "/api/chat",
  systemPrompt: "You are a helpful assistant.",
  tools: [askPreferenceTool, getDateTool],
  // Optional: resolve session ID asynchronously (e.g. from your backend)
  // getSessionId: () => fetch("/api/session").then(r => r.json()).then(d => d.sessionId),
});
```

### 3. Provider + UI

```tsx
// app/providers.tsx
"use client";
import { GloveProvider } from "glove-react";
import { gloveClient } from "@/lib/glove";

export function Providers({ children }: { children: React.ReactNode }) {
  return <GloveProvider client={gloveClient}>{children}</GloveProvider>;
}
```

```tsx
// app/page.tsx
"use client";
import { useGlove, Render } from "glove-react";

export default function Chat() {
  const glove = useGlove();

  return (
    <Render
      glove={glove}
      strategy="interleaved"
      renderMessage={({ entry }) => (
        <div><strong>{entry.kind === "user" ? "You" : "AI"}:</strong> {entry.text}</div>
      )}
      renderStreaming={({ text }) => <div style={{ opacity: 0.7 }}>{text}</div>}
    />
  );
}
```

## Key exports

### Components & hooks

- **`GloveProvider`** — Context provider wrapping your app
- **`useGlove(config?)`** — Main hook returning `timeline`, `streamingText`, `busy`, `slots`, `tasks`, `stats`, `sessionReady`, `sessionId`, `newConversation`, `switchConversation`, `sendMessage`, `abort`, `renderSlot`, `renderToolResult`, `resolveSlot`, `rejectSlot`. Accepts an optional `getSessionId` async function to resolve the session ID at runtime (overrides the client-level one if set).
- **`Render`** — Headless render component with automatic slot visibility, interleaving, and `renderResult` rendering. `renderTerminal={({ entry, index }) => …}` draws a terminal of [`glove-terminals`](../glove-terminals) where the agent wrote it. Without it, its link stands there.
- **`createTerminalView(parts)`** from `glove-react/terminals` — Say once what a card, a button or an input looks like, and get a component that draws any terminal with them: `<Terminal url={entry.url} draft={entry.draft} />`. `useTerminal({ url })` is the hook behind it. Needs `glove-terminals`. [All the parts](../glove-terminals/README.md#with-your-own-components)

The `timeline` has an entry of the kind `"terminal"` for each one: `draft` while the agent still writes it, then `id` and `url`. Code that takes every entry that isn't a tool for text needs a look at it.

### Tool helpers

- **`defineTool(config)`** — Type-safe tool builder with colocated `render` and `renderResult`. Provides typed display props and resolve values.
- **`ToolConfig`** — Raw tool interface for tools without display UI

### Client

- **`GloveClient`** — Configuration container. Pass `endpoint` (for server-side models via `glove-next`) or `createModel` (for client-side models). Optionally pass `getSessionId` to resolve the session ID asynchronously instead of providing one directly.

### Adapters

- **`MemoryStore`** — In-memory store for prototyping
- **`createRemoteStore`** — Delegates store operations to your API endpoints
- **`createRemoteModel`** — Custom model adapter with `prompt` and optional `promptStream`
- **`createEndpointModel`** — SSE-based model compatible with `glove-next` handlers
- **`parseSSEStream`** — Parse an SSE response stream into `RemoteStreamEvent` objects

### Voice bindings

Voice hooks and components are exported from `glove-react/voice`:

- **`useGloveVoice`** — Core voice hook (mode, transcript, start/stop/interrupt)
- **`useGlovePTT`** — Push-to-talk with click-vs-hold detection, hotkey, min-duration
- **`VoicePTTButton`** — Headless PTT button with render prop and ARIA attributes

Requires `glove-voice` as a peer dependency.

`useGloveVoice` accepts any `GloveVoiceConfig`, including the turn mode:

```tsx
import { createElevenLabsAdapters } from "glove-voice";
import { useGloveVoice } from "glove-react/voice";

// Hands-free; ElevenLabs Scribe v3 Live decides when the user's turn is over.
const { stt, createTTS } = createElevenLabsAdapters({
  getSTTToken, getTTSToken, voiceId,
  stt: { commitStrategy: "turn_prediction" },
});

const voice = useGloveVoice({
  runnable,
  voice: { stt, createTTS, vad, turnMode: "stt" },   // "vad" (default) | "manual" | "stt"
});
```

With `turnMode: "stt"` the VAD still gates audio and handles barge-in, and `start()` throws unless the adapter ends turns itself (`stt.detectsTurns`). For `useGlovePTT` (push-to-talk), keep the adapter on the default `commitStrategy: "manual"`.

With `stt: { diarize: true }`, the agent is told who said what once a second speaker is heard, and the hook returns the people in the room:

```tsx
voice.speakers;                          // [{ label, name?, share, talkMs, ... }]
voice.dominantSpeaker(60_000);           // most of the talking in the last minute
voice.nameSpeaker("Speaker A", "Sarah"); // their lines become "[Sarah] ..."
```

### Async session ID

When your session ID comes from a backend (auth tokens, server-assigned IDs, etc.), use `getSessionId` instead of a static `sessionId`:

```tsx
// At the client level — applies to all useGlove consumers
const client = new GloveClient({
  endpoint: "/api/chat",
  systemPrompt: "You are a helpful assistant.",
  getSessionId: async () => {
    const res = await fetch("/api/session");
    const { sessionId } = await res.json();
    return sessionId;
  },
});
```

```tsx
// Or at the hook level — overrides the client-level getSessionId
function Chat() {
  const glove = useGlove({
    getSessionId: async () => {
      const res = await fetch("/api/session");
      const { sessionId } = await res.json();
      return sessionId;
    },
  });

  // sessionReady is false while the async ID is resolving
  if (!glove.sessionReady) return <div>Loading session...</div>;

  // sessionId contains the resolved value
  console.log("Session:", glove.sessionId);

  return <Render glove={glove} />;
}
```

When `getSessionId` is configured, the store is `null` until the ID resolves. The hook guards the build, hydration, and `sendMessage` flows against the null store, so consumers only need to check `sessionReady` before rendering. When no `getSessionId` is provided, behavior is unchanged -- `sessionReady` is always `true` and the session ID is either the provided `sessionId` or an auto-generated UUID.

### Conversations — new, switch, persist

Session management is built into the hook, so a chat app with tabs needs no
`getSessionId` threading, remount `key=` tricks, or "session resolved" callbacks:

```tsx
function Chat() {
  const glove = useGlove({
    // optional: fires on initial resolution and every switch — sync tabs/URL here
    onSessionChange: (id) => history.replaceState(null, "", `?chat=${id}`),
    // optional: reloads resume the last conversation (pair with a persistent store)
    persistSession: true, // or { storageKey: `glove:session:${userId}` }
  });

  return (
    <>
      <button onClick={() => glove.newConversation()}>New chat</button>
      <button onClick={() => glove.switchConversation(someExistingId)}>Open</button>
      <Render glove={glove} />
    </>
  );
}
```

- **`newConversation(id?)`** mints a fresh session ID and rebuilds the store/agent
  in place (aborting any in-flight request and resetting the timeline). The ID
  comes from the explicit argument, then `GloveClient.createSessionId` (e.g.
  "create the session row on my backend and return its id"), then a generated
  `glove_<uuid>`. Returns the new ID.
- **`switchConversation(id)`** swaps to an existing session and rehydrates its
  timeline from the store.
- **The `sessionId` prop is reactive** — passing a different value to
  `useGlove({ sessionId })` is equivalent to calling `switchConversation`.
- **`generateSessionId()`** is exported for minting ids with the same
  `glove_<uuid>` shape elsewhere (e.g. server-side).

With an explicit `store` passed to the hook, the store owns the session and
`newConversation`/`switchConversation` throw — swap the store prop instead.

### Display strategies

| Strategy | Behavior |
|----------|----------|
| `"stay"` (default) | Slot always visible |
| `"hide-on-complete"` | Hidden when slot is resolved/rejected |
| `"hide-on-new"` | Hidden when a newer slot from the same tool appears |

## Documentation

- [React API Reference](https://glove.dterminal.net/docs/react)
- [Display Stack Guide](https://glove.dterminal.net/docs/display-stack)
- [Server-Side Agents](https://glove.dterminal.net/docs/server-side) — using glove-core directly without React
- [Getting Started](https://glove.dterminal.net/docs/getting-started)

## License

MIT
