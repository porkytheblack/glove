import type { ReactNode } from "react";
import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/packages", {
  description:
    "Every package Glove ships — what each one solves, how to install it, and the smallest snippet that uses it.",
});

function Pkg({
  name,
  tag,
  children,
}: {
  name: string;
  tag?: string;
  children?: ReactNode;
}) {
  return (
    <>
      {/* The tag sits outside the <h3> so the on-this-page rail reads the
          package name alone. */}
      <div className="pkg-head">
        <h3 id={name} className="pkg-name">
          {name}
        </h3>
        {tag && <span className="pkg-tag">{tag}</span>}
      </div>
      {children}
    </>
  );
}

export default function PackagesPage() {
  return (
    <div className="docs-content">
      <h1>All Packages</h1>

      <p>
        Glove is a monorepo of small, independently versioned packages. Nothing
        here is required except the runtime — you install the pieces the app
        actually needs, and each one has a single job. This page is the tour:
        what each package solves, how to install it, and the smallest snippet
        that puts it to work.
      </p>

      <div className="docs-note">
        <span className="docs-note-icon">›</span>
        <p>
          Everything below assumes you already have an agent — either a{" "}
          <code>Glove</code> builder or a built runnable. If not, start with the{" "}
          <a href="/docs/getting-started">Quickstart</a>. Deployment is covered
          by the <a href="/foundry/docs/deploy">Foundry deploy guide</a>.
        </p>
      </div>

      <h2 id="the-map">The map</h2>

      <table>
        <thead>
          <tr>
            <th>Family</th>
            <th>Packages</th>
            <th>Use it when</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Application framework</td>
            <td><code>glove-foundry</code></td>
            <td>Definitions, persisted instances, apps, events, schedules, conversations, runtime, and inspection need one coherent system.</td>
          </tr>
          <tr>
            <td>Runtime</td>
            <td>
              <code>glove-core</code>, <code>glove-react</code>,{" "}
              <code>glove-next</code>
            </td>
            <td>Always — this is the framework.</td>
          </tr>
          <tr>
            <td>Voice</td>
            <td>
              <code>glove-voice</code>, <code>-native</code>, <code>-s2s</code>,{" "}
              <code>-avatar</code>, <code>-livekit</code>,{" "}
              <code>glove-realtime</code>
            </td>
            <td>
              The interface is speech, not typing — or a live realtime session
              with audio, camera and screen.
            </td>
          </tr>
          <tr>
            <td>Memory &amp; data</td>
            <td>
              <code>glove-memory</code>, <code>glove-facts</code>,{" "}
              <code>glove-caches</code>,{" "}
              <code>glove-scratchpad</code>, <code>glove-sql</code>
            </td>
            <td>
              The agent must remember, or must reason over more data than fits
              in context.
            </td>
          </tr>
          <tr>
            <td>Sandboxes</td>
            <td>
              <code>glove-vfs</code>, <code>glove-working-environment</code>,{" "}
              <code>glove-env-*</code>
            </td>
            <td>
              The agent produces artifacts — documents, spreadsheets, decks,
              media.
            </td>
          </tr>
          <tr><td>Browsers &amp; coding sandboxes</td><td><code>glove-execution</code></td><td>The agent needs a live browser, commands, persistent files or a managed server through resource adapters.</td></tr>
          <tr>
            <td>Code execution</td>
            <td>
              <code>glove-js</code>, <code>glove-python</code>,{" "}
              <code>glove-lisp</code>
            </td>
            <td>
              Dozens of tools would blow the context window.
            </td>
          </tr>
          <tr>
            <td>Generative media</td>
            <td>
              <code>glove-image</code>, <code>glove-video</code>
            </td>
            <td>
              The agent generates, reviews, and refines visual media — with
              recurring subjects, scenes, references, timing, and lineage.
            </td>
          </tr>
          <tr>
            <td>Decisions</td>
            <td>
              <code>glove-classifier</code>
            </td>
            <td>
              Code or the agent needs fast, calibrated, typed judgements —
              routing, triage, scoring, guardrails — rather than generated text.
            </td>
          </tr>
          <tr>
            <td>Coordination</td>
            <td>
              <code>glove-mesh</code>, <code>glove-continuum-signal</code>
            </td>
            <td>More than one agent, or agents that run on a schedule.</td>
          </tr>
          <tr>
            <td>Screens &amp; secrets</td>
            <td>
              <code>glove-terminals</code>, <code>glove-vault</code>
            </td>
            <td>
              People should tap an answer instead of typing it, or the agent
              needs a password it shouldn&apos;t see.
            </td>
          </tr>
          <tr>
            <td>Integration</td>
            <td>
              <code>glove-mcp</code>, <code>glove-claude-agent</code>
            </td>
            <td>
              You want tools you did not write, or Claude Code to run the loop.
            </td>
          </tr>
        </tbody>
      </table>

      {/* ============================================================ */}
      <h2 id="application-framework">Application framework</h2>

      <Pkg name="glove-foundry" tag="agent application framework">
        <p>
          The application framework that runs Glove agents as a service. Agents
          are files (<code>agents/support/agent.ts</code>); Foundry adds persisted
          instances and conversations, a run queue, a typed client, REST and
          OpenAI-compatible endpoints, schedules, sleep and spawn, inbound
          integrations with playbooks, per-instance installed tools/apps/MCP,
          approvals, steering, and an inspector with WebChat at{" "}
          <code>localhost:4141</code>.
        </p>
        <CodeBlock filename="terminal" language="bash" code={`npx glove-foundry init my-agent-system
cd my-agent-system
pnpm install
pnpm dev`} />
        <p>→ <a href="/foundry">Foundry</a> · <a href="/foundry/docs/tutorial">Tutorial</a> · <a href="/foundry/docs">Handbook</a> · <a href="/foundry/docs/reference">API reference</a></p>
      </Pkg>

      <h2 id="runtime">Runtime</h2>

      <Pkg name="glove-core" tag="the runtime">
        <p>
          The agent loop, tool execution, model adapters, stores, subscribers, hooks, skills and subagents. Everything else in
          this list plugs into it. Works in Node and in the browser.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-core zod`}
        />
        <CodeBlock
          filename="agent.ts"
          language="typescript"
          code={`import { Glove, MemoryStore, createAdapter } from "glove-core";
import { z } from "zod";

export const agent = new Glove({
  store: new MemoryStore("session-1"),
  model: createAdapter({ provider: "anthropic", model: "claude-sonnet-5-6" }),
  systemPrompt: "You are a helpful assistant.",
  compaction_config: { compaction_instructions: "Summarize the conversation so far." },
})
  .fold({
    name: "get_weather",
    description: "Get current weather for a city",
    inputSchema: z.object({ city: z.string() }),
    async do(input) {
      return { status: "success", data: await weather.lookup(input.city) };
    },
  })
  .build();

await agent.processRequest("What's the weather in Tokyo?");`}
        />
        <p>
          → <a href="/docs/core">Core API reference</a> ·{" "}
          <a href="/docs/server-side">Server-side agents</a>
        </p>
      </Pkg>

      <Pkg name="glove-react" tag="React bindings">
        <p>
          Hooks and components for the client: <code>GloveClient</code>,{" "}
          <code>GloveProvider</code>, <code>useGlove</code>,{" "}
          <code>&lt;Render&gt;</code>, <code>defineTool</code> for typed tools
          and display props, plus <code>createRemoteStore</code>. Bundles{" "}
          <code>glove-core</code>.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-react zod`}
        />
        <CodeBlock
          filename="app/chat.tsx"
          language="tsx"
          code={`"use client";
import { useGlove, Render } from "glove-react";

export function Chat() {
  const glove = useGlove();
  return <Render glove={glove} renderMessage={({ entry }) => <p>{entry.text}</p>} />;
}`}
        />
        <p>
          → <a href="/docs/react">React reference</a> ·{" "}
          <a href="/docs/terminals">Terminals</a>
        </p>
      </Pkg>

      <Pkg name="glove-next" tag="Next.js route handlers">
        <p>
          One function that turns a route into a streaming (SSE) chat endpoint,
          holding your provider key server-side. Supports every provider the
          core adapter factory does, plus prompt caching and reasoning options.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-next`}
        />
        <CodeBlock
          filename="app/api/chat/route.ts"
          language="typescript"
          code={`import { createChatHandler } from "glove-next";

export const POST = createChatHandler({
  provider: "anthropic",
  model: "claude-sonnet-5-6",
  cache: true,
});`}
        />
        <p>
          → <a href="/docs/next">Next.js reference</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="voice">Voice</h2>

      <Pkg name="glove-voice" tag="cascade pipeline">
        <p>
          The classic pipeline — VAD → STT → agent → TTS — with barge-in,
          push-to-talk, narration control and speech-gated noise robustness (mic
          audio only reaches the STT provider once the VAD confirms speech).
          ElevenLabs adapters ship in the box, including Scribe v3 Live
          speech-to-text with turn prediction and live diarization, and batch
          Scribe v3 transcription of recordings; the contracts are open.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-voice`}
        />
        <CodeBlock
          filename="app/voice.tsx"
          language="tsx"
          code={`import { createElevenLabsAdapters } from "glove-voice";
import { useGloveVoice } from "glove-react/voice";

const { stt, createTTS } = createElevenLabsAdapters({
  // Tokens are minted server-side — the API key never reaches the browser.
  getSTTToken: () => fetch("/api/voice/stt-token").then(r => r.json()).then(d => d.token),
  getTTSToken: () => fetch("/api/voice/tts-token").then(r => r.json()).then(d => d.token),
  voiceId: "JBFqnCBsd6RMkjVDRZzb",
});

const { runnable } = useGlove({ tools, sessionId });
const voice = useGloveVoice({ runnable, voice: { stt, createTTS } });
// voice.mode: "idle" | "listening" | "thinking" | "speaking"`}
        />
        <p>
          → <a href="/docs/voice">Voice guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-voice-native" tag="React Native / Expo">
        <p>
          The pipeline is platform-neutral; only mic capture and playback are
          platform edges. This package supplies them for iOS and Android, backed
          by <code>react-native-audio-api</code> and{" "}
          <code>onnxruntime-react-native</code> (Silero VAD on-device).
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-voice-native`}
        />
        <CodeBlock
          filename="VoiceScreen.tsx"
          language="tsx"
          code={`import { withNativeAudio } from "glove-voice-native";
import { SileroVADNativeAdapter } from "glove-voice-native/silero-vad";

const vad = new SileroVADNativeAdapter();
await vad.init();

const voice = useGloveVoice({
  runnable,
  voice: withNativeAudio({ stt, createTTS, vad }),
});`}
        />
        <p>
          → <a href="/docs/voice#react-native">React Native &amp; Expo</a>
        </p>
      </Pkg>

      <Pkg name="glove-voice-s2s" tag="speech-to-speech">
        <p>
          Run a built Glove agent directly on a realtime speech-to-speech model
          (OpenAI Realtime, Gemini Live, GPT-Live). The cascade&apos;s ~1.3–1.6s
          voice-to-voice collapses to ~500–800ms, turn-taking is decided by the
          model listening, and your tools run unchanged through the same{" "}
          <code>Tool.run</code>.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-voice-s2s`}
        />
        <CodeBlock
          filename="realtime.ts"
          language="typescript"
          code={`import { RealtimeAgent, createS2SAdapter } from "glove-voice-s2s";

// Provider/model/credentials from args, falling back to S2S_* env vars.
const adapter = createS2SAdapter({ provider: "openai" });

const rt = new RealtimeAgent({ agent, adapter });
await rt.start();

// Push a result in from elsewhere and have the agent speak about it.
rt.inject("The order shipped.", { respond: true });`}
        />
        <p>
          → <a href="/docs/realtime-voice">Realtime voice &amp; avatars</a>
        </p>
      </Pkg>

      <Pkg name="glove-realtime" tag="realtime multimodal">
        <p>
          Run a built Glove agent on a realtime multimodal model (OpenAI
          Realtime, Gemini Live, GPT-Live, ElevenLabs Realtime). The adapter owns what lives on the
          provider&apos;s side: tool registration, context injection,
          compaction, and audio, text, image and video input.{" "}
          <code>RealtimeSession</code> runs the agent&apos;s tools through the
          Executor, enforces permissions, writes the call to the store, injects
          runtime context and the inbox, and reconnects or resumes when the
          provider drops.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-realtime`}
        />
        <CodeBlock
          filename="realtime.ts"
          language="typescript"
          code={`import { RealtimeSession, realtimeModel } from "glove-realtime";

// agent built with model: realtimeModel({ provider: "gemini", voice: "Puck" })
const session = new RealtimeSession({ agent, compaction: { contextLimit: 24_000 } });
session.on("audio", (pcm, format) => speaker.play(pcm, format.sampleRate));
await session.start();

session.sendAudio(micPcm);
session.sendVideoFrame(jpegFrame);
session.inject({ kind: "user", text: "The order shipped." });`}
        />
      </Pkg>

      <Pkg name="glove-voice-avatar" tag="a face over the voice">
        <p>
          An avatar provider is a lip-sync renderer over an audio stream — the
          same shape as the PCM a transport-mode S2S adapter already emits.{" "}
          <code>attachAvatar</code> is the one-call bridge; Tavus (echo mode)
          and Anam (audio passthrough) adapters ship, both passing the
          conformance suite.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-voice-avatar`}
        />
        <CodeBlock
          filename="avatar.ts"
          language="typescript"
          code={`import { TavusEchoAdapter, attachAvatar } from "glove-voice-avatar";

const avatar = new TavusEchoAdapter({
  apiKey: process.env.TAVUS_API_KEY!,   // server-side only
  faceId: process.env.TAVUS_FACE_ID!,
  // palId omitted → a minimal echo PAL is ensured, so the ONLY voice is the agent's.
  sendInteraction: (event) => duct.send({ t: "avatar_interaction", event }),
});

const detach = await attachAvatar(rt, avatar);
avatar.view; // { kind: "webrtc-room", url: … } — hand this to the client`}
        />
        <p>
          → <a href="/docs/realtime-voice#avatars">Avatars</a>
        </p>
      </Pkg>

      <Pkg name="glove-voice-livekit" tag="LiveKit transport + avatars">
        <p>
          LiveKit as an adapter rather than a rewrite. <code>LiveKitTransport</code>{" "}
          is the room leg — join, publish the agent&apos;s voice as a paced
          track, feed remote mics back as PCM, carry JSON on the data channel,
          with server-authoritative barge-in. The LiveKit Tavus/Anam avatars
          join your room as a second participant.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-voice-livekit`}
        />
        <CodeBlock
          filename="room.ts"
          language="typescript"
          code={`import { LiveKitTransport, attachRealtime, mintParticipantToken } from "glove-voice-livekit";

const transport = new LiveKitTransport({
  url: process.env.LIVEKIT_URL!,
  token: await mintParticipantToken(
    { apiKey: process.env.LIVEKIT_API_KEY!, apiSecret: process.env.LIVEKIT_API_SECRET! },
    { roomName: "call-42", identity: "agent" },
  ),
});

await transport.connect();
attachRealtime(rt, transport);   // mics → model, model → track, interrupt → flush
await rt.start();`}
        />
        <p>
          → <a href="/docs/realtime-voice#livekit">LiveKit</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="memory-and-data">Memory &amp; data</h2>

      <Pkg name="glove-memory" tag="long-term memory">
        <p>
          Five orthogonal subsystems, each an independent
          bring-your-own-storage adapter with its own tool surface: an{" "}
          <strong>entity</strong> graph (typed nodes with deterministic identity
          keys), <strong>episodic</strong> memory (an append-only, time-indexed,
          semantically searchable timeline), <strong>resources</strong> (a
          POSIX-style virtual filesystem the agent walks with{" "}
          <code>ls</code>/<code>read</code>/<code>grep</code>),{" "}
          <strong>context</strong> (the user&apos;s standing brief, injected into
          the system prompt every turn), and{" "}
          <a href="/docs/forms">
            <strong>forms</strong>
          </a>{" "}
          (structured collection over a conversation — Zod-authored definitions,
          lazily loaded, with colocated executors).
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-memory`}
        />
        <CodeBlock
          filename="memory.ts"
          language="typescript"
          code={`import {
  useMemoryReader, useEpisodicReader, useContext,
  InMemoryEntityAdapter, InMemoryEpisodicAdapter, InMemoryContextAdapter,
} from "glove-memory";

// Reference in-memory adapters ship for dev/test; implement the contracts
// (EntityMemoryAdapter, EpisodicMemoryAdapter, …) against your own storage.
const entities = new InMemoryEntityAdapter({ schema: ontology });

useMemoryReader(agent, entities);                      // read-only entity tools
useEpisodicReader(agent, new InMemoryEpisodicAdapter());
useContext(agent, new InMemoryContextAdapter());       // injected every turn

// Writes belong to a separate curator instance:
// useMemoryCurator(curator, entities);`}
        />
        <CodeBlock
          filename="forms.ts"
          language="typescript"
          code={`import { FormRegistry } from "glove-memory/forms";
import { useFormRunner, InMemoryFormAdapter } from "glove-memory";

const registry = new FormRegistry().register("travel-claim", {
  name: "Travel reimbursement claim",
  description: "Claimant, trip, travel and approval details.",
  load: () => import("./forms/travel-claim").then((m) => m.travelClaim),
});

// Folds seven glove_form_* tools and injects the one-line tier-0 status
// into the system prompt each turn.
const { runner } = useFormRunner(agent, new InMemoryFormAdapter({ schema }), {
  registry,
  subject: conversationId,
});`}
        />
        <p>
          The recommended shape is <em>not</em> to hang every memory tool off
          the main agent: build one subagent per retrieval task with{" "}
          <code>defineSubAgent</code> so each attaches only the adapter slice it
          needs and token cost scales with role, not with ontology size. Writes
          belong to a separate curator instance running over conversation
          history.
        </p>
        <p>
          → <a href="/docs/memory">Memory reference</a> ·{" "}
          <a href="/docs/memory/why">Why Memory</a>
        </p>
      </Pkg>

      <Pkg name="glove-facts" tag="shared evidence">
        <p>
          Scoped, revisioned evidence shared by goals, forms, text and voice
          agents. Capture information when it arrives with{" "}
          <code>useFacts</code> (it registers <code>record_fact</code>); prepare
          workflow requirements from that evidence later with a dedicated
          preparation agent. Capturing a fact never completes a workflow by itself.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-facts glove-memory`}
        />
        <p>
          → <a href="/docs/facts">Shared facts</a> · <a href="/docs/goals">Dynamic goals</a> ·{" "}
          <a href="/foundry/docs/guidance">In Foundry</a>
        </p>
      </Pkg>

      <Pkg name="glove-caches" tag="tables an agent designs">
        <p>
          Records that last, such as a shop&apos;s invoices or a team&apos;s
          tasks. The agent designs the tables. Every record is checked against
          them, a write happens whole or not at all, and saved queries work with
          no agent running.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-caches`}
        />
        <CodeBlock
          filename="agent.ts"
          language="typescript"
          code={`import { mountCaches } from "glove-caches";
import { FileCacheStore } from "glove-caches/file";

const caches = mountCaches(glove, {
  store: new FileCacheStore({ directory: "./data/caches" }),
  agent: "shop-assistant",
});

// The same caches for your code.
await caches.query({ cache: "shop", query: "unpaid" });`}
        />
        <p>
          → <a href="/docs/caches">Caches guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-scratchpad" tag="tools as a database">
        <p>
          A database emulator for LLM tool use. Resources become tables and the
          agent drives everything through one <code>execute_sql</code> tool:{" "}
          <code>information_schema</code> is discovery, <code>WHERE</code>{" "}
          clauses push arguments down to your handlers, transactions stage
          outbound effects as a real dry-run, and every statement is parsed
          before any tool runs. Benchmarked at up to 35× less context than
          equivalent tool definitions.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-scratchpad`}
        />
        <CodeBlock
          filename="scratchpad.ts"
          language="typescript"
          code={`import { Database, defineResource, mountDatabase } from "glove-scratchpad";
import { z } from "zod";

const db = await Database.create({ policy: { writes: true } });

db.register(defineResource({
  name: "github_pull_requests",
  volatility: "volatile",
  schema: z.object({
    number: z.number().int(),
    title: z.string(),
    state: z.string().describe("open | merged | closed"),
  }),
  keys: ["number"],
  // WHERE state = 'open' arrives as a binding — an argument, not a post-filter.
  select: (b) => github.listPRs({ state: b.one("state") }),
}));

mountDatabase(agent, { db });   // folds execute_sql + explain_sql, primes the prompt`}
        />
        <p>
          → <a href="/docs/scratchpad">Scratchpad guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-sql" tag="the SQL engine">
        <p>
          A zero-dependency, pure-JS Postgres-subset engine: runtime-built
          tables, joins, CTEs, set operations, subqueries and window functions,
          serialisable to bytes. It is the default backend for the scratchpad,
          and usable on its own wherever you want SQL without a database.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-sql`}
        />
        <CodeBlock
          filename="sql.ts"
          language="typescript"
          code={`import { MemoryBackend } from "glove-sql";

const be = await MemoryBackend.create();
await be.exec(\`CREATE TABLE orders (id int, total numeric, region text)\`);
await be.exec(\`INSERT INTO orders VALUES (1, 42.00, 'emea')\`);

const { rows } = await be.query(
  \`SELECT region, sum(total) AS revenue FROM orders GROUP BY region\`,
);

const bytes = await be.dump();   // serialise the whole database`}
        />
        <p>
          → <a href="/docs/sql">SQL engine reference</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="sandboxes">Sandboxes</h2>

      <Pkg name="glove-vfs" tag="the shared tree">
        <p>
          One virtual filesystem for a whole agent. The working environment, a{" "}
          <code>glove-memory</code> resource store and the REPLs mount the{" "}
          <em>same</em> tree instead of each keeping a private one, so a file the
          agent made can be filed and read by a script with no copy and no export
          step. <code>Vfs</code> is nine methods over bytes and paths; summaries,
          tags, links, provenance and search are optional capabilities detected
          with <code>hasMeta</code> / <code>hasSearch</code>. Zero dependencies.
        </p>
        <CodeBlock filename="terminal" language="bash" code={`pnpm add glove-vfs`} />
        <CodeBlock
          filename="fs.ts"
          language="typescript"
          code={`import { mountFs, inMemoryFs, hostDirectory, withAccess, withMeta } from "glove-vfs";
import { fsFns } from "glove-vfs/fns";
import { vfsResources } from "glove-vfs/resources";

const fs = withAccess(
  withMeta(mountFs([
    { at: "/",       fs: inMemoryFs() },
    { at: "/corpus", fs: hostDirectory("./docs", { mode: "readonly" }) },
  ]), { lexical: true }),
  { rules: [{ path: "/corpus", access: "read", note: "curated upstream" }] },
);

createWorkingEnvironment({ filesystem: fs });                              // scripts and verbs
useResourcesCurator(glove, vfsResources(fs, { schema, root: "/memory" })); // memory tools
session.registerFns(fsFns(fs));                                           // execute_js / _lisp`}
        />
        <p>
          Compose with <code>mountFs</code> (several backends, one namespace),{" "}
          <code>withAccess</code> (path-scoped read/write/none, enforced on the
          filesystem so it binds every surface at once) and <code>withMeta</code>{" "}
          (metadata and opt-in search in one hidden sidecar). Check a backend of
          your own against <code>runVfsConformance()</code>.
        </p>
        <p>
          → <a href="/docs/vfs">Virtual filesystem guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-working-environment" tag="persistent VFS">
        <p>
          A small, fast, in-memory sandboxed working environment: a virtual
          filesystem where state accumulates across tool calls. The agent writes
          scripts, runs them, inspects intermediates and iterates — with no
          networking, no host filesystem and no process spawning, because
          scripts only see the capabilities you inject. Zero-dependency core.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-working-environment`}
        />
        <CodeBlock
          filename="env.ts"
          language="typescript"
          code={`import { createWorkingEnvironment, mountWorkingEnvironment } from "glove-working-environment";
import { spreadsheets } from "glove-env-spreadsheets";

const env = await createWorkingEnvironment({
  stdlib: [spreadsheets()],
  limits: { runTimeoutMs: 30_000 },
});

await env.mount("./q3.xlsx", "/inbox/q3.xlsx");   // host-side door
mountWorkingEnvironment(agent, { env });          // model-facing verbs + preamble

const deliverables = await env.export("/out/**"); // → [{ path, bytes }]`}
        />
        <p>
          Back the tree with memory, a real directory (<code>hostDirectory</code>,
          copy-on-write), a snapshot, or object storage (<code>cachedRemote</code>
          ). Expose your own libraries to the model with{" "}
          <code>defineAdapter</code> (I/O), <code>defineBuilder</code> (stateful
          builder APIs), or <code>definePureModule</code> (pure, synchronous
          computation) — and your own <em>capabilities</em>, an MCP server or a
          plain async function, with <code>defineTools</code>.
        </p>
        <p>
          → <a href="/docs/working-environment">Working environment guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-env-*" tag="stdlib adapters">
        <p>
          An adapter bridges a real host library into the tree; the model
          experiences it as a typed importable module plus docs at{" "}
          <code>/std/&lt;name&gt;/</code>. Install only the formats your agent
          handles.
        </p>
        <table>
          <thead>
            <tr>
              <th>Package</th>
              <th>Module</th>
              <th>Gives the model</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <code>glove-env-documents</code>
              </td>
              <td>
                <code>env:documents</code>
              </td>
              <td>
                One document spec → PDF <em>and</em> DOCX; describe / merge /
                split / stamp; text extraction
              </td>
            </tr>
            <tr>
              <td>
                <code>glove-env-spreadsheets</code>
              </td>
              <td>
                <code>env:spreadsheets</code>
              </td>
              <td>
                <code>.xlsx</code> as plain-JSON records; write, append, CSV
                bridging, plus exceljs&apos;s own <code>Workbook</code>
              </td>
            </tr>
            <tr>
              <td>
                <code>glove-env-images</code>
              </td>
              <td>
                <code>env:images</code>
              </td>
              <td>
                Describe without decoding; resize / convert / crop / rotate /
                composite / contact sheets
              </td>
            </tr>
            <tr>
              <td>
                <code>glove-env-slides</code>
              </td>
              <td>
                <code>env:slides</code>
              </td>
              <td>
                PowerPoint decks from a spec, read back independently — outline,
                slide text, notes
              </td>
            </tr>
            <tr>
              <td>
                <code>glove-env-zip</code>
              </td>
              <td>
                <code>env:archives</code>
              </td>
              <td>
                zip / tar / tar.gz in and out, traversal- and bomb-safe. No
                dependencies
              </td>
            </tr>
            <tr>
              <td>
                <code>glove-env-media</code>
              </td>
              <td>
                <code>env:media</code>
              </td>
              <td>
                Video and audio via ffmpeg: describe, thumbnail, frames, clip,
                concat, transcode
              </td>
            </tr>
            <tr id="glove-env-render">
              <td>
                <code>glove-env-render</code>
              </td>
              <td>
                <code>env:render</code>
              </td>
              <td>
                Rasterize a PDF, deck or Word file to page PNGs — so the agent
                can look at what it made
              </td>
            </tr>
            <tr id="glove-env-motion">
              <td>
                <code>glove-env-motion</code>
              </td>
              <td>
                <code>env:motion</code>
              </td>
              <td>
                A React scene → mp4, GIF, PNG frames or a still, rendered
                deterministically. Reanimated scenes work unchanged
              </td>
            </tr>
            <tr id="glove-env-ocr">
              <td>
                <code>glove-env-ocr</code>
              </td>
              <td>
                <code>env:ocr</code>
              </td>
              <td>
                Scanned PDFs and photos of documents to text — bundled Tesseract
                WASM and English data, no network
              </td>
            </tr>
            <tr id="glove-env-email">
              <td>
                <code>glove-env-email</code>
              </td>
              <td>
                <code>env:email</code>
              </td>
              <td>
                Open .eml and Outlook .msg files — headers, body and attachments
                written into the tree
              </td>
            </tr>
            <tr>
              <td>
                <code>glove-env-fetch</code>
              </td>
              <td>
                <code>env:fetch</code>
              </td>
              <td>
                HTTP requests, downloads and uploads under host-owned network
                policy; non-public addresses blocked by default
              </td>
            </tr>
            <tr>
              <td>
                <code>glove-env-secret</code>
              </td>
              <td>
                <code>env:secret</code>
              </td>
              <td>
                Host-backed keystore: scripts see key names and references, not
                values, unless the host opts in
              </td>
            </tr>
            <tr id="glove-env-unlock">
              <td>
                <code>glove-env-unlock</code>
              </td>
              <td>
                no module of its own
              </td>
              <td>
                Password-protected PDF, Office and ZIP files unlocked with a
                known password: the <code>unlock()</code> that{" "}
                <code>env:documents</code>, <code>env:spreadsheets</code>,{" "}
                <code>env:slides</code>, <code>env:archives</code>,{" "}
                <code>env:render</code> and <code>env:ocr</code> each export
              </td>
            </tr>
            <tr id="glove-env-base">
              <td>
                <code>glove-env-base</code>
              </td>
              <td>
                <code>env:base</code>
              </td>
              <td>
                Mount a knowledge base (pages, blocks, collections) as markdown
                and records — bring a provider
              </td>
            </tr>
          </tbody>
        </table>
        <CodeBlock
          filename="env.ts"
          language="typescript"
          code={`import { documents } from "glove-env-documents";
import { images } from "glove-env-images";

const env = await createWorkingEnvironment({ stdlib: [documents(), images()] });`}
        />
        <p>
          → <a href="/docs/working-environment#adapters">Stdlib adapters</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="code-execution-pkgs">Code execution</h2>

      <p>
        Three surfaces over the <em>same</em> <code>ToolFn</code> catalog — one
        set of functions mounts on any of them unchanged. Pick the language your
        models are most fluent in.
      </p>

      <Pkg name="glove-execution" tag="browsers and coding sandboxes">
        <p>Mount browser workflows and persistent sandbox operations on an existing agent. The default scripting surface uses <code>glove-js</code>; direct tools are optional. Station 3 is the first backend, isolated in its own package entrypoint. Mounting never supplies or replaces the agent model.</p>
        <CodeBlock language="typescript" code={`import { mountBrowser, mountSandbox } from "glove-execution";
const browser = mountBrowser(agent, { adapter: browserAdapter });
const sandbox = mountSandbox(agent, { adapter: sandboxAdapter });`} />
        <p>Foundry can host providers on its existing managed Station with an optional application-level <code>stationDaemon</code> adapter. Core stays portable; applications choose resource grants and persistence.</p>
        <p>→ <a href="/docs/execution">Package guide and family diagram</a> · <a href="/foundry/docs/browser-and-sandbox">Runnable Operator walkthrough</a></p>
      </Pkg>

      <Pkg name="glove-js" tag="one execute_js tool">
        <p>
          A sandboxed JavaScript interpreter (acorn parse → whitelist validation
          → fuel-budgeted evaluation). The model discovers capabilities in-band,
          keeps big intermediates in the REPL instead of its context, and can
          branch — decide-and-act — inside a single call.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-js glove-scratchpad`}
        />
        <CodeBlock
          filename="js.ts"
          language="typescript"
          code={`import { JsSession, mountJs } from "glove-js";
import { fnsFromMcp } from "glove-scratchpad/fns/mcp";

const session = JsSession.create();
session.registerAll(await fnsFromMcp(githubConn));  // github__list_pull_requests, …

mountJs(agent, { session });`}
        />
        <p>
          → <a href="/docs/code-execution">Code execution guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-python" tag="one execute_python tool">
        <p>
          The same surface in Python — the language most models reach for when
          the task is “manipulate this data”. Keyword arguments, list
          comprehensions, f-strings; the same discovery tiers and the same
          off-context data flow.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-python glove-scratchpad`}
        />
        <CodeBlock
          filename="py.ts"
          language="typescript"
          code={`import { PySession, mountPy } from "glove-python";

const session = PySession.create();
session.registerAll(await fnsFromMcp(githubConn));

mountPy(agent, { session });`}
        />
      </Pkg>

      <Pkg name="glove-lisp" tag="one execute_lisp tool">
        <p>
          A tiny Clojure-flavored Lisp over the same catalog, plus the
          scratchpad&apos;s <code>ResourceTable</code> contract — so it can also
          stage several outbound effects, preview them, and{" "}
          <code>commit!</code> or <code>rollback!</code> as a real dry run.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-lisp glove-scratchpad`}
        />
        <CodeBlock
          filename="agent-program.clj"
          language="clojure"
          code={`;; What the model writes inside execute_lisp
(def prs (github_pull_requests {:state "open"}))   ; 320 rows stay in the REPL
(if (empty? (pagerduty_incidents {:urgency "high"}))
  (insert! :slack_messages {:channel "ops" :text "All clear."})
  (insert! :emails {:to_addr "oncall@acme.io" :subject "Incidents live"}))`}
        />
      </Pkg>


      {/* ============================================================ */}
      <h2 id="generative-media">Generative media</h2>

      <Pkg name="glove-image" tag="agentic image generation">
        <p>
          Image generation as a workflow rather than a single call: a prompt
          pipeline of <em>enhancer inbetweens</em>, durable characters and
          scenes spliced verbatim into every prompt, reference images with
          roles, editing, deterministic assembly, an optional vision model to
          review its own output, and per-call cost tracking. The image model is
          an adapter you bring.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-image`}
        />
        <CodeBlock
          filename="image.ts"
          language="typescript"
          code={`import {
  mountImage,
  InMemoryImageAssetStore,
  InMemoryImageLibrary,
  expandCharacters,
  expandScenes,
  styleDirective,
  openrouterImages,
} from "glove-image";

await mountImage(glove, {
  adapter: openrouterImages(),               // OPENROUTER_API_KEY
  assets: new InMemoryImageAssetStore(),
  library: new InMemoryImageLibrary(),
  pipeline: [expandCharacters(), expandScenes(), styleDirective("gouache, muted palette")],
});

// The agent then works in asset ids:
//   glove_image_character_save({ name: "mira", appearance: "..." })
//   glove_image_generate({ intent: "Mira at the harbor", characters: ["mira"] })
//   glove_image_regenerate({ asset: "img_...", tweak: "at dusk" })`}
        />
        <p>
          → <a href="/docs/image">Image workflows guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-video" tag="agentic video production">
        <p>
          Video generation as a directed production loop rather than a prompt
          wrapper: temporal recipes, reusable subjects and scenes, first-frame
          references from <code>glove-image</code>, provider job progress,
          evidence-backed review, a delivery gate, resumable multi-shot flows,
          and per-asset spend. The video model is an adapter you bring.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-video`}
        />
        <CodeBlock
          filename="video.ts"
          language="typescript"
          code={`import {
  mountVideo,
  openrouterVideo,
  defaultVideoPipeline,
  InMemoryVideoAssetStore,
  InMemoryVideoLibrary,
  InMemoryVideoFlowStore,
  InMemoryVideoReviewStore,
} from "glove-video";

await mountVideo(glove, {
  adapter: openrouterVideo(),
  assets: new InMemoryVideoAssetStore(),
  library: new InMemoryVideoLibrary(),
  flows: new InMemoryVideoFlowStore(),
  pipeline: defaultVideoPipeline(),
  review: {
    model: videoCapableReviewer,
    store: new InMemoryVideoReviewStore(),
    passingScore: 84,
  },
});

// The agent directs with glove_video_generate, watches with _review,
// revises weak drafts, and _deliver refuses anything without a pass.`}
        />
        <p>
          → <a href="/docs/video">Video workflows guide</a> ·{" "}
          <a href="/docs/video/gallery">agent-directed case study</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="decisions">Decisions</h2>

      <Pkg name="glove-classifier" tag="structured-decision models">
        <p>
          Classifier models don&apos;t write text: they take a state and typed
          questions — <code>noul</code> (yes/no), <code>choice</code>,{" "}
          <code>score</code> — and return typed answers with probabilities and
          confidence. Ships TypeSafe&apos;s Jev, an LLM-backed classifier over
          any <code>ModelAdapter</code>, a confidence-gated cascade between the
          two, agent tools, and integrations for the REPLs, working
          environments, browsers and Foundry transmissions, so agents can
          triage data without reading it.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-classifier`}
        />
        <CodeBlock
          filename="classify.ts"
          language="typescript"
          code={`import { jev, choice, noul, gate, mountClassifier, classifierFns } from "glove-classifier";

const model = jev();                          // TYPESAFE_API_KEY, jev-latest

const { answers } = await model.classify({
  state: ticket,
  questions: {
    team: choice("Which team should handle this?", ["billing", "technical", "sales"]),
    urgent: noul("Does this convey urgency?"),
  },
});
if (gate(answers.team) === "act") route(answers.team.choice);

// The full toolset: classify, batch, sources the agent never reads, presets, catalog
mountClassifier(glove, { classifier: model, sources: { inbox: { description: "Unread mail", load } } });

// In code: classifier.many({ items, questions, where }) in the REPLs, env:classifier in scripts
session.registerAll(classifierFns(model));`}
        />
        <p>
          → <a href="/docs/classifier">Classifier models guide</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="screens-and-secrets">Screens &amp; secrets</h2>

      <Pkg name="glove-terminals" tag="screens people answer">
        <p>
          Small screens an agent describes as plain data: options, a form, a
          list, a map. Each has a link that works in your app, in a chat app and
          in a browser. One answer counts once, and it starts a turn of its own
          however much later it comes.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-terminals`}
        />
        <CodeBlock
          filename="agent.ts"
          language="typescript"
          code={`import { mountTerminals } from "glove-terminals";
import { FileTerminalStore } from "glove-terminals/file";
import { createTerminalHandler } from "glove-terminals/http";

const terminals = await mountTerminals(glove, {
  store: new FileTerminalStore({ directory: "./data/terminals" }),
  agent: "ada",
  link: ({ token }) => \`https://go.example.com/t/\${token}\`,
});

// Request in, Response out: the page, the answers, the changes as they happen.
const handle = createTerminalHandler({ terminals, access: async ({ request }) => whoMay(request) });`}
        />
        <p>
          → <a href="/docs/terminals">Terminals guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-vault" tag="secrets it can't see">
        <p>
          The agent uses a person&apos;s password, API key or signing key by
          reference. A separate process puts in the real value at the last step,
          after the person said yes, and only for the site or tool the item was
          saved for.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-vault`}
        />
        <CodeBlock
          filename="agent.ts"
          language="typescript"
          code={`import { createVault, mountVault } from "glove-vault";
import { startExecutor } from "glove-vault/executor";
import { FileVaultStore } from "glove-vault/file";

const executor = await startExecutor({ folder: "./private/executor", keyService: true });
const vault = createVault({ owner: "me", store: new FileVaultStore("./private/vault"), executor });

mountVault(glove, { access: vault, agent: { id: "helper", name: "Helper" }, ownerStarted: true });`}
        />
        <p>
          → <a href="/docs/vault">Vault guide</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="coordination">Coordination</h2>

      <Pkg name="glove-mesh" tag="agents talking">
        <p>
          Direct, broadcast and acknowledged messaging between agents, riding
          the same inbox primitive the core already has, over a transport you
          bring (in-process, Redis, a queue, HTTP).
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-mesh`}
        />
        <CodeBlock
          filename="mesh.ts"
          language="typescript"
          code={`import { mountMesh, MeshNetwork, InMemoryMeshAdapter } from "glove-mesh";

const network = new MeshNetwork();

await mountMesh(planner, {
  adapter: new InMemoryMeshAdapter(network),
  identity: {
    id: "planner",
    name: "Planner",
    description: "Breaks work down and hands it to specialists.",
    capabilities: ["planning"],
  },
});

// Folds glove_mesh_send_message / _broadcast / _list_agents / _acknowledge.
// Inbound messages land in this agent's inbox and surface on its next turn —
// so the store must support the inbox methods.`}
        />
        <p>
          → <a href="/docs/mesh">Mesh guide</a> ·{" "}
          <a href="/docs/inbox">The inbox</a>
        </p>
      </Pkg>

      <Pkg name="glove-continuum-signal" tag="subprocess runtime">
        <p>
          Discovery, supervision, observability and IPC for agents running as
          subprocesses. <strong>Triggered</strong> agents are cold and wake per
          event (a call, a schedule fire, an inbound mesh message), resume their
          persistent store, run a turn and exit. <strong>Concurrent</strong>{" "}
          agents stay warm and are notified inline.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-continuum-signal`}
        />
        <CodeBlock
          filename="agents/baker.ts"
          language="typescript"
          code={`import { agent, z, ContinuumRunner, MemoryAdapter } from "glove-continuum-signal";

export const pizzaBaker = agent("pizza-baker")
  .input(z.object({ orderId: z.string() }))
  .triggered()
  .timeout(60_000)
  .retries(2)
  .every("5m").withInput({ orderId: "tick" })
  .factory(async (ctx) => buildGlove(ctx));

const runner = new ContinuumRunner({ adapter: new MemoryAdapter() });
runner.registerAgent(pizzaBaker, import.meta.url);
await runner.start();`}
        />
        <p>
          → <a href="/docs/continuum">Continuum guide</a>
        </p>
      </Pkg>

      {/* ============================================================ */}
      <h2 id="integration">Integration</h2>

      <Pkg name="glove-mcp" tag="Model Context Protocol">
        <p>
          Bridge any MCP server&apos;s tools into an agent as first-class tools.
          A <code>discovermcp</code> subagent lets the model find and activate
          servers from a catalogue mid-conversation. The framework&apos;s only
          auth seam is <code>getAccessToken(id)</code> — for the spec OAuth
          flow, <code>glove-mcp/oauth</code> has a provider for the MCP
          SDK&apos;s <code>auth()</code> and reference stores.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-mcp`}
        />
        <CodeBlock
          filename="mcp.ts"
          language="typescript"
          code={`import { mountMcp } from "glove-mcp";

await mountMcp(runnable, {
  adapter: myAdapter,          // getActive / activate / deactivate / getAccessToken
  entries: [{
    id: "notion",
    name: "Notion",
    description: "Search, read, and edit pages in a Notion workspace.",
    url: "https://mcp.notion.com/mcp",
    tags: ["docs", "notes", "wiki"],
  }],
  clientInfo: { name: "my-app", version: "1.0.0" },
});`}
        />
        <p>
          → <a href="/docs/mcp">MCP guide</a>
        </p>
      </Pkg>

      <Pkg name="glove-claude-agent" tag="Claude Agent SDK">
        <p>
          Run an agent on the Claude Agent SDK. Claude Code runs the agent loop
          and calls your tools; Glove&apos;s executor, permissions, events and
          store work as usual. Context and events differ a little: see the
          package README. Unofficial, and subject to Anthropic&apos;s
          terms: use an API key for anything other people will use.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-claude-agent @anthropic-ai/claude-agent-sdk`}
        />
        <CodeBlock
          filename="claude-agent.ts"
          language="typescript"
          code={`import { Glove, MemoryStore } from "glove-core";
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
model.attach(agent); // before the first request`}
        />
      </Pkg>

      {/* ============================================================ */}
      <h2 id="deprecated">Deprecated</h2>

      <Pkg name="glove-sqlite" tag="deprecated">
        <p>
          The SQLite <code>StoreAdapter</code>. Still published and still works,
          but it receives no new features — implement{" "}
          <code>StoreAdapter</code> against whatever storage your app already
          runs instead. The contract is small and documented in the{" "}
          <a href="/docs/core">Core API reference</a>.
        </p>
      </Pkg>

      <Pkg name="glove-egress" tag="deprecated">
        <p>
          Deprecated: still published, but no longer developed and not
          recommended for new agents. Today only two benchmarks use it.
        </p>
        <p>
          The one-eval-tool boundary already makes an agent context-efficient.
          This package makes it a <em>privacy</em> boundary and gives you the
          instruments to measure it: quantitative-information-flow metering,
          an enforced egress gate where programs must end in a bounded decision,
          and red-team extraction simulation.
        </p>
        <CodeBlock
          filename="terminal"
          language="bash"
          code={`pnpm add glove-egress`}
        />
        <CodeBlock
          filename="egress.ts"
          language="typescript"
          code={`import { egressFns, guardEffectFns, DEFAULT_EGRESS_POLICY, BoundaryMeter } from "glove-egress";

session.registerAll(egressFns(DEFAULT_EGRESS_POLICY));  // assert/count/choose/bucket/report
const guarded = guardEffectFns(catalog, DEFAULT_EGRESS_POLICY, onBlock);

const meter = new BoundaryMeter();
meter.cross("assertion", true, { decisionSpace: 2 });
meter.report(canaries);  // what actually crossed`}
        />
        <p>
          → <a href="/docs/egress">Egress control</a>
        </p>
      </Pkg>

      <Pkg name="glovebox" tag="deprecated">
        <p>
          <code>glovebox-core</code>, <code>glovebox-kit</code> and{" "}
          <code>glovebox-client</code> packaged sandboxed agents for a
          Glovebox server. They are deprecated; use{" "}
          <a href="/foundry">Glove Foundry</a> for new agent runtimes and
          deployments.
        </p>
      </Pkg>
    </div>
  );
}
