# glove-voice-s2s

Speech-to-speech (realtime voice model) adapters for the Glove agent
framework — the architecture step past the cascaded pipeline.

For **new realtime agents**, start with [`glove-realtime`](../glove-realtime),
including voice-only agents that need Glove goals, runtime context, events and
permission-gated tools. This package remains the compatibility path for the
existing avatar, LiveKit and Foundry voice integrations. It is an independent
runtime, not a required layer beneath `glove-realtime`; similarly named provider
adapters from the two packages are not interchangeable.

## Why

`glove-voice`'s cascade (VAD → STT → LLM → TTS) bottoms out around
**1.3–1.6s** voice-to-voice: every stage adds serial latency, and
end-of-turn comes from a VAD, transcript heuristics, an EOU model or the
STT provider's turn prediction (Scribe v3 Live with `turnMode: "stt"`),
never from the model that answers. A speech-to-speech model collapses the cascade — audio in, one
model, audio out — with turn-taking decided by the model *listening*.
Production S2S APIs run **500–800ms** voice-to-voice.

### Running the whole agent on the call: `glove-realtime`

This package is the voice path that avatars, LiveKit rooms and Foundry's
`voiceCall` build on. `RealtimeAgent` runs tools directly, with no permission
prompts, store writes or subscriber events. When a call should behave like
the rest of the agent, use [`glove-realtime`](../glove-realtime). There the
adapter owns tool registration, context injection and compaction, and
`RealtimeSession` enforces `requiresPermission` and writes the call to the
store. It also injects runtime context and goals, and handles reconnects,
resumption and compaction. It adds camera/screen input and text output too.

## What survives from the layered-agents architecture

| layered concept | S2S equivalent |
| --- | --- |
| thin fast front agent | the realtime model itself (persona + addressing + voice in one) |
| delegation over the mesh | a function **tool** the model calls; the heavy text worker runs unchanged |
| §5 proactive relay wakeup | `injectText(result, { respond: true })` / tool result + response trigger |
| barge-in + heard-prefix repair | provider-native interruption handling |
| client endpointing (VAD, holds, EOU scoring) | **deleted** — provider semantic VAD |

## The pieces

| piece | what it is |
| --- | --- |
| `S2SAdapter` | the provider contract: one live session — audio in/out, tool calls as events, a text side-channel (`types.ts`) |
| `OpenAIRealtimeAdapter` | **device**-mode adapter (WebRTC, browser-only): owns the mic and plays the reply itself |
| `OpenAIRealtimeSocketAdapter` | **transport**-mode OpenAI adapter (plain WebSocket, Node + browser): 24 kHz PCM both ways — gpt-realtime in a server room |
| `OpenAILiveAdapter` | **server transport** for GPT-Live: continuous PCM with Responses delegation mapped to the same Glove tools |
| `GeminiLiveAdapter` | **transport**-mode adapter (plain WebSocket, Node + browser): moves PCM only — the mode a server-hosted room needs |
| `RealtimeAgent` | run a built Glove on an S2S model: its prompt + tools configure the session, tool calls execute through the same `Tool.run` |
| `createS2SAdapter` | provider/model/credential factory, same shape as glove-core's `createAdapter` — args first, `S2S_*` env second |
| `s2sDrivenModel` | the Glove model slot for S2S-driven agents — as a plain placeholder, or carrying the FULL realtime config so `RealtimeAgent` derives the session from the agent itself |
| `runConformance` | the behavioural suite every adapter must pass against a fake socket |
| `createOpenAIRealtimeToken` (`/server`) | mint an ephemeral client secret server-side |

### Audio modes

Every adapter declares `mode: "device" | "transport"` so a host can refuse a
mismatch loudly at startup instead of discovering silence on the first call:

- **device** — the adapter opens the microphone and plays the reply itself.
  Least code at the call site; browser-only.
- **transport** — the adapter moves PCM and nothing else: the host feeds
  `sendAudio()` and receives `audio` events. The only mode a server room or
  phone bridge can use — there is no microphone in the process. Watch the
  declared formats: Gemini takes 16 kHz in and emits 24 kHz out.

### `createS2SAdapter` — the factory

The same configuration shape as glove-core's `createAdapter`:

```ts
import { createS2SAdapter } from "glove-voice-s2s";

// server-side: everything from env (S2S_PROVIDER, S2S_MODEL, OPENAI_API_KEY / GEMINI_API_KEY)
const adapter = createS2SAdapter();

// or explicit — args always win over env
const adapter = createS2SAdapter({ provider: "openai", model: "gpt-realtime-2.1" });

// browser: pass getToken (an ephemeral secret) — env keys never belong client-side
const adapter = createS2SAdapter({ provider: "openai-webrtc", getToken: fetchEphemeral });
```

| env | meaning |
| --- | --- |
| `S2S_PROVIDER` | `openai` (WS transport) \| `openai-live` (server WS) \| `openai-webrtc` (browser device) \| `gemini`. Unset: whichever key exists, OpenAI first |
| `S2S_MODEL` | model id; unset = provider default (`gpt-realtime-2.1` / `gpt-live-1.2` / `models/gemini-live-1`) |
| `OPENAI_API_KEY` / `GEMINI_API_KEY` | the credential when no `getToken`/`apiKey` is passed (server-side only) |
| `S2S_TURN_DETECTION` | OpenAI: `semantic_vad` (default) \| `server_vad` (snappier barge-in) |
| `S2S_BACKEND_MODEL` | GPT-Live's Responses backend; default `gpt-6-luna` |

`gpt-realtime` shuts down on 20 January 2027 and `gpt-live-1` on 1 June 2027;
the defaults above are their successors. Browser tokens
(`createOpenAIRealtimeToken`) still transcribe with `gpt-4o-mini-transcribe`,
which shuts down on 26 February 2027: OpenAI documents its successor for
WebSocket sessions only, so set `transcriptionModel` there once it names one
for WebRTC.

A missing credential fails at **construction** with the env-var name, not at
`connect()` with a 401. Constructing adapters directly still works — the
factory is sugar over the same classes.

### GPT-Live

Select `openai-live` through the same factory or `s2sDrivenModel`. The
adapter connects to `/v1/live/sessions` and waits for `session.started`.

Live only talks: something else does the thinking for it. By default that is a
Responses model at OpenAI (`delegation: "responses"`), described here. It
selects the agent's existing tools; `RealtimeAgent` validates and executes them
as usual. MCP tools, mesh delegation, and working-environment tools use the
existing execution path. This does not run Glove's text-model loop or Foundry's
run lifecycle; the existing `RealtimeAgent` permission/display limitations below
still apply. With `delegation: "client"` the agent's own loop does it instead:
see [The agent does the thinking](#the-agent-does-the-thinking).

```ts
import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";

// Use this in the existing Glove agent definition's model slot:
const model = s2sDrivenModel({
  provider: "openai-live",
  model: "gpt-live-1.2",
  backendModel: "gpt-6-luna", // independent of the voice model
  voice: "marin",
  sampleRate: 24000,          // or 16000, in both directions
  instructions: "You are Nova. Speak briefly and naturally. Delegate tool lookups to the backend before answering. Never invent results.",
});
// Build your agent with this model and its existing tools/system prompt.
// const agent = new Glove({ ...existingOptions, model }).build();
// const rt = new RealtimeAgent({ agent });
```

`OPENAI_API_KEY` supplies server authentication. This adapter uses a lazily
loaded `ws` connection with authorization headers. Browser applications can
relay audio through their server or `glove-voice-livekit`; this is not a
replacement for the browser-only `openai-webrtc` adapter or its token helper.
`socketFactory(url, headers)` supports a custom server transport and tests.

The Glove system prompt configures the backend by default. `instructions`
sets a separate short voice prompt; `backendInstructions` can override the
backend prompt. If no voice override is supplied, the agent prompt also
configures the voice. Review prompts that instruct the frontend to call named
tools directly: Live delegates that decision to its backend. Tool updates from
`refreshSession()` update `delegation.responses.tools`. Parallel tool calls
are off by default; when enabled, the adapter waits for every result before
continuing the backend once.

Live leaves a few jobs to its host that other providers do themselves: saying
when the agent is heard, letting it speak again after an interruption, making
whole utterances of the transcript, and keeping the input stream going. Pass
`host: true` and `RealtimeAgent` does them; `voiceCall` in `glove-foundry` does
by default. See [The host's part](#the-hosts-part). Without it they are yours,
as described below.

Live's continuous stream has explicit differences from turn-based providers:

- **Audio:** send continuous, ordered PCM at realtime speed, including silence.
  `inputFormat` and `audio(pcm, format)` keep the usual contract. No VAD,
  input commits, or voice `response.create` commands are needed.
- **Captions:** `rt.on("transcript", fragment => ...)` receives `{ role,
  delta, startMs, endMs }`. Preserve fragments and allow overlapping speakers.
  The adapter also emits partial `user_transcript` and `agent_transcript_delta`,
  but never invents final turns. Hosts using only `user_said`/`agent_said`
  need `host: true`, or to consume fragments instead. `capabilities.transcripts` is `continuous`.
- **Playback:** `capabilities.speechLifecycle` is `host`. There is no provider
  audio-done event. Feed actual playback state into
  `rt.adapter.notifyPlaybackState?.(speaking)` for speaking indicators. Existing
  avatar bridges need an application-owned segmentation/utterance boundary;
  receiving no packet is not a semantic turn ending. PCM compatibility alone
  does not make the existing avatar examples ready for Live.
- **Interruptions:** natural overlapping speech stays provider-controlled.
  Manual `interrupt()` clears the host queue through `interrupted`, drops
  subsequent output, and sends a stop-speaking instruction. What it drops
  arrives as `audio_muted`, not to be played. The host calls `resumeOutput?.()`
  explicitly when ready to play again: until then the caller hears nothing.
  Tool work continues.
- **Context:** `inject(text, { respond: false })` uses thinking appends;
  `respond: true` uses commentary appends, which Live may paraphrase. Context
  is split at Unicode boundaries into at most 500 UTF-8 bytes per append,
  conservatively staying within the 500-token limit. Keep spoken summaries
  short: a sequence of appends is not an atomic context replacement or a
  guarantee the model has heard the full update. Voice changes require a new
  session; instruction refreshes append rather than replace startup rules.
- **Shutdown and usage:** await `rt.stop()`. The adapter waits for
  `session.closed` before closing the socket. A timeout or transport loss
  rejects with finalization unconfirmed. `usage` events contain cumulative
  `{ seconds, final }`; do not sum the snapshots. Voice duration and the model
  that does the thinking incur separate provider charges.

#### The agent does the thinking

With `delegation: "client"`, GPT-Live hands each request that needs a tool or
some thought over to your app, and goes on talking. `RealtimeAgent` runs a turn
of the agent's own loop on it and gives the reply back, which GPT-Live tells the
caller in its own words. Give the model slot a text model to do it with:

```ts
import { createAdapter } from "glove-core/models/providers";
import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";

const model = s2sDrivenModel({
  provider: "openai-live",
  delegation: "client",
  textModel: createAdapter({ provider: "anthropic" }), // any model adapter
  instructions: "You are Nova. Speak briefly and naturally.",
});
// const agent = new Glove({ ...existingOptions, model }).build();
const rt = new RealtimeAgent({ agent });
rt.on("delegation_started", (ids) => {});
rt.on("delegation_finished", ({ ids, reply, error }) => {});
```

These are ordinary turns, as from `processRequest`: the agent's prompt, tools,
memory, subscribers, tool call guards, approvals and `display.pushAndWait`, all
saved to its store. The text model also serves the agent's text turns.

- **The conversation is the request.** GPT-Live sends an id and no text, so the
  model reads what was said in the store. That is why `host` and `transcript`
  (saving both sides) are on in this mode. A turn starts once the caller's words
  have stopped coming for 400 ms, at the latest after 3 seconds. Save your own
  lines with `rt.save(messages)`, not through the store: while a turn runs they
  wait for its end, so nothing lands between a tool call and its result.
- **One turn at a time.** Requests that come in meanwhile, such as a
  correction, share the next turn. An interruption stops the talking and not
  the work. After `rt.stop()` a running turn is still finished: wait for it with
  `rt.settled()`, or give up on it with `rt.cancelDelegations()`.
- **What it hands over.** The voice model never sees the tools. It is told in
  words what the agent can do: the first line of each tool's description, and
  its subagents, Foundry delegates and skills by name. Glove's own bookkeeping
  tools are left out. When a turn changes the tools, it is told before the
  answer. `delegationInstructions` on the model slot replaces all of this.
- **Goals, forms, facts and memory** work as in a text turn, and the voice model
  gets their current state with the runtime context. They only learn what the
  caller said when it is handed over, so with any of them mounted the voice model
  is told to hand over each answer.
- **Tools that wait.** A tool that needs an approval or `pushAndWait` holds
  the turn until somebody answers, so list it in `excludeTools` unless somebody
  on the call can. Those are kept from delegated turns, not from text turns. A
  `deferred` tool runs once the reply has been told, and not if the caller
  interrupts it.
- **When a turn fails** the caller is told that something went wrong, without
  the details, which come as `error`.
- **Prompts.** `delegationPrompt` on `RealtimeAgent` replaces what the model is
  told with each request (`DELEGATED_REQUEST`). `acknowledgementDelayMs` sets how
  long GPT-Live waits before it says that it is looking into something.
- Turns that events start (`glove.emitEvent`) now run on the text model as well.
  They are saved, and not spoken: tell the caller with `rt.inject()`.

The mode is fixed for a session. `backendModel`, `backendInstructions` and
`parallelToolCalls` belong to the other one. Without `RealtimeAgent`, listen for
the adapter's `delegation` event and answer with `answerDelegation(id, text)`.

#### What is tested

Protocol fixtures cover startup, tools, both kinds of delegation, failure
handling, captions, PCM, interruption, and finalization. A live session is still needed to validate
account access and audible behavior. Protocol references:
[Live WebSockets](https://developers.openai.com/api/docs/guides/voice-websockets?api=live),
[delegation](https://developers.openai.com/api/docs/guides/live-delegation),
[session lifecycle](https://developers.openai.com/api/docs/guides/live-conversations).

### The host's part

`new RealtimeAgent({ agent, host: true })` runs an `S2SHost` beside the adapter.
It does nothing an adapter does itself, so it is safe with every provider:

| job | when | how |
| --- | --- | --- |
| is the agent heard | `speechLifecycle: "host"` | a playback clock: each `audio` chunk takes as long to play as it is, silence doesn't count, and `pauseMs` (700) without sound ends the speech. Calls `notifyPlaybackState()`, so `agent_speech_started`/`agent_speech_stopped` come |
| speaking again after `interrupted` | the adapter has `resumeOutput()` | once what was cut off has been quiet for `resumeAfterMs` (400), at the latest after `resumeWithinMs` (5000) |
| whole utterances | `transcripts: "continuous"` | fragments of one side join until it is quiet for `utteranceGapMs` (1000) or the other side answers; then a final `user_transcript` or `agent_transcript_done`, so `user_said`/`agent_said` |
| a stream without holes | `audioInput: "continuous"` (GPT-Live, Gemini Live) | silence at realtime speed once no audio came for `silenceAfterMs` (500; `false` turns it off). Gemini closes a session that gets no audio for 120 seconds |

Pass an object to tune it: `host: { pauseMs: 500 }`. It is off by default in
`RealtimeAgent`: leave it off when your host reports its real playback with
`notifyPlaybackState()` and calls `resumeOutput()`, or everything is told twice.
With `delegation: "client"` it is on, because requests are read from whole
utterances. If you pass `host: false` there, your host has to supply final
`user_transcript` and `agent_transcript_done` events.

The clock runs on what was sent, not on what a speaker played. A host that
buffers far ahead of the listener knows better and should report it itself.

### Gemini Live

`connect()` resolves when Gemini has confirmed the setup, not when the socket
opens, so a greeting sent at once arrives. A refused key or setup rejects it
with the reason Gemini gave, and `connectTimeoutMs` (15000) bounds the wait. A
fake socket in your tests must therefore answer the setup with
`{ setupComplete: {} }`.

The person's words come as partial `user_transcript` events and one final with
the whole utterance. `gemini-live-1` talks on while a tool runs unless told to
wait; the adapter tells it to, since that is what `RealtimeAgent` expects.

### Turn-taking knobs

Both providers expose their full turn-taking surface as TYPED config —
`OpenAITurnDetection` (`OpenAISemanticVad` / `OpenAIServerVad` / `null` for
push-to-talk) and `GeminiRealtimeInputConfig` — so a typo'd field or an
invalid enum fails at compile time instead of being silently ignored by the
provider:

**OpenAI — `turnDetection`** (session `turn_detection`):

```ts
createS2SAdapter({ provider: "openai", turnDetection: {
  type: "semantic_vad",        // model judges WHETHER you were done
  eagerness: "low",            // low | medium | high | auto — how quickly it takes the floor
  // interrupt_response: false // agent finishes its sentence; barge-in off provider-side
}})
// or threshold-driven:
createS2SAdapter({ provider: "openai", turnDetection: {
  type: "server_vad",
  threshold: 0.6,              // how loud counts as speech
  silence_duration_ms: 700,    // trailing silence before end-of-turn
  prefix_padding_ms: 300,      // audio kept from before speech started
  idle_timeout_ms: 10_000,     // fires a timeout event when the caller goes quiet
}})
// or turn_detection: null → manual/push-to-talk (commit + response.create yourself)
```

**Gemini — `realtimeInput`** (setup `realtimeInputConfig`):

```ts
createS2SAdapter({ provider: "gemini", realtimeInput: {
  automaticActivityDetection: {
    startOfSpeechSensitivity: "START_SENSITIVITY_LOW",  // fewer false triggers
    endOfSpeechSensitivity: "END_SENSITIVITY_LOW",      // waits longer before ending your turn
    prefixPaddingMs: 300,
    silenceDurationMs: 700,
    // disabled: true  → manual activityStart/activityEnd (push-to-talk)
  },
  activityHandling: "NO_INTERRUPTION",   // agent always finishes; default is barge-in
  turnCoverage: "TURN_INCLUDES_ALL_INPUT",
}})
```

## Running a Glove agent on an S2S model

Author the agent exactly as you always do — tools, prompt, store — and hand
it to `RealtimeAgent`. One definition, two runtimes: the same tools serve
text turns through the normal loop and voice turns through the provider's.

The cleanest form: the agent's MODEL SLOT carries the whole realtime
configuration, and `RealtimeAgent` derives the provider session from it —

```ts
import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";

const agent = new Glove({
  model: s2sDrivenModel({
    label: "s2s-front",
    provider: "openai",                    // or env: S2S_PROVIDER / key presence
    voice: "marin",                        // or env: S2S_VOICE
    turnDetection: { type: "semantic_vad", eagerness: "low" },   // typed knobs
  }),
  systemPrompt, store, displayManager, compaction_config,
}).fold(myTool).build();

const rt = new RealtimeAgent({ agent });   // adapter derived from the agent
```

— or pass an explicit `adapter` (it always wins over the model-slot config):

```ts
const rt = new RealtimeAgent({
  agent,                                   // a built Glove (IGloveRunnable)
  adapter: createS2SAdapter({ provider: "gemini" }),
  instructions: SPOKEN_PERSONA,            // optional: re-voice the text prompt for speech
  excludeTools: ["render_chart"],          // withhold tools that don't belong in a call
});

rt.on("user_said", (t) => log("caller:", t));
rt.on("agent_said", (t) => log("agent:", t));
await rt.start();

// transport mode: wire audio yourself
micStream.on("pcm", (pcm) => rt.sendAudio(pcm));
rt.adapter.on("audio", (pcm, format) => speaker.play(pcm, format.sampleRate));

// push async results into the live call — the model relays them out loud
rt.inject("the lookup finished: covered until 2031", { respond: true });
```

The agent's tool call guards (`glove.addToolCallGuard`) are asked about every
call, as in a text turn, and the model hears why one was refused.

**What the voice path does NOT do** (deliberately — the provider owns the
loop, so the Glove Executor never runs; with GPT-Live's
[`delegation: "client"`](#the-agent-does-the-thinking) it does, and none of this
applies):

- `requiresPermission` is not enforced — there is no permission prompt
  mid-call. Put gated tools in `excludeTools`.
- `display.pushAndWait` tools get no `handOver` and will throw. Exclude
  them too; voice-first tools should return descriptive `data` instead.
- Tool calls and transcripts are not persisted to the agent's store and do
  not fire subscriber events. Use `RealtimeAgent`'s own events
  (`user_said`, `agent_said`, `tool_started`, `tool_finished`) to log.

[`glove-realtime`](../glove-realtime)'s `RealtimeSession` does all three.

What IS shared with the text path: tool definitions and JSON schemas (via
`getToolJsonSchema`), Zod input validation before `run`, the system prompt,
and the `renderData`-stays-client-side contract — the bridge strips
`renderData` / `summary` before anything reaches the provider, exactly like
the model adapters do.

## Writing a new provider adapter

Implement `S2SAdapter`, then run the conformance suite against a fake
socket. The suite drives your adapter with synthetic descriptors that your
test harness translates into the provider's real wire shapes — so the cases
exercise your actual mapping code (see `tests/conformance.test.ts` for the
Gemini harness):

```ts
import { runConformance } from "glove-voice-s2s";

const results = await runConformance(() => makeAdapterAndFakeSocket());
```

Passing means the adapter is wired correctly against its own understanding
of the protocol. Only a live call proves the provider accepts the frames —
verify with credentials before shipping.

## Raw adapter usage (no Glove)

Server (mint an ephemeral token — API keys never reach the browser):

```ts
import { createOpenAIRealtimeToken } from "glove-voice-s2s/server";

const { token } = await createOpenAIRealtimeToken({
  apiKey: process.env.OPENAI_API_KEY!,
  instructions: NOVA_PERSONA,
  voice: "marin",
  tools: [{ name: "delegate_to_worker", description: "…", parameters: {…} }],
});
```

Browser:

```ts
import { OpenAIRealtimeAdapter } from "glove-voice-s2s";

const s2s = new OpenAIRealtimeAdapter({ getToken: () => fetchToken("/api/voice/s2s-token") });
s2s.on("tool_call", async ({ callId, name, arguments: args }) => {
  const result = await runWorker(JSON.parse(args).request); // your heavy agent
  s2s.sendToolResult(callId, result); // model relays it out loud
});
s2s.on("agent_transcript_done", (text) => console.log("nova:", text));
await s2s.connect();
```

The `S2SAdapter` interface is provider-agnostic — Gemini Live / Amazon Nova
Sonic implementations slot into the same contract.

See `examples/layered-voice` (`/s2s` page) for a full working integration
with true voice-to-voice measurement.

## Layers on top

- [`glove-voice-avatar`](../glove-voice-avatar) — a live face over this
  stack: `AvatarAdapter` contract + Tavus echo / Anam passthrough adapters,
  bridged with `attachAvatar(rt, avatar)`.
- [`glove-voice-livekit`](../glove-voice-livekit) — LiveKit as the room
  transport (`LiveKitTransport` + `attachRealtime`) and LiveKit avatars that
  join your room as participants.
- Runnable progression: `examples/s2s-rooms` → `avatar-rooms` →
  `livekit-rooms` (layered front agent + mesh worker + station rooms).

## Live memory context

`RealtimeAgent` reads the supplied runnable's `getRuntimeContext()` after connecting and after successful tool calls. Changed snapshots are injected silently (`respond: false`) without changing session instructions. The latest snapshot supersedes earlier snapshots in the provider session; voice session history can still contain older snapshots. State remains authoritative in the memory adapters.

Call `await realtime.refreshContext()` after external goal, form, or context changes. `await realtime.refreshSession()` updates instructions/tools and also refreshes context. These methods are asynchronous. The bridge does not automatically poll external storage before every audio turn. Initial context failures reject startup and disconnect; failures after a successful tool emit an error while preserving the committed tool's result.
