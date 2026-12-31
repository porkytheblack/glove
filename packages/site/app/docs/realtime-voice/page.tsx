import { CodeBlock } from "@/components/code-block";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/realtime-voice", {
  description:
    "Run a Glove agent on a speech-to-speech model, give it a live face, and put it in a LiveKit room. Compares RealtimeAgent with glove-realtime's RealtimeSession.",
});

export default function RealtimeVoicePage() {
  return (
    <div className="docs-content">
      <h1>Realtime Voice &amp; Avatars</h1>

      <p>
        The <a href="/docs/voice">cascade pipeline</a> — VAD → STT → LLM → TTS —
        bottoms out around <strong>1.3–1.6s</strong> voice-to-voice: every stage
        adds serial latency, and end-of-turn comes from a VAD, transcript
        heuristics or the STT provider&apos;s turn prediction{" "}
        (<a href="/docs/voice#stt-turn-mode">Scribe v3 Live</a>) rather than
        the model answering. A speech-to-speech model collapses the
        cascade — audio in, one model, audio out — with turn-taking decided by
        the model <em>listening</em>. Production S2S APIs run{" "}
        <strong>500–800ms</strong>.
      </p>

      <div className="docs-note">
        <span className="docs-note-icon">◆</span>
        <p>
          <strong>Choosing an architecture.</strong> A realtime model can run
          the agent&apos;s tools itself, or stay a thin front that delegates
          slow work to a text worker and relays the result with{" "}
          <code>rt.inject(…, &#123; respond: true &#125;)</code>.{" "}
          <a href="/docs/voice-architectures">Voice agent architectures</a>{" "}
          compares both with the pipeline shapes and shows the wiring.
        </p>
      </div>

      <h2 id="which-package">Two ways to put an agent on a realtime model</h2>

      <p>
        Start new realtime agents with <code>glove-realtime</code>, including
        voice-only agents with goals and spontaneous events. The older
        <code> glove-voice-s2s</code> runtime remains the compatibility path for
        existing avatar, LiveKit and Foundry <code>voiceCall</code> integrations.
        It is independent of the new package, not a required audio layer beneath
        it. Similarly named provider adapters are not interchangeable.
      </p>

      <table>
        <thead>
          <tr>
            <th></th>
            <th>
              <code>glove-voice-s2s</code> · <code>RealtimeAgent</code>
            </th>
            <th>
              <a href="/docs/realtime">
                <code>glove-realtime</code> · <code>RealtimeSession</code>
              </a>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Best for</td>
            <td>A thin voice front, avatars, LiveKit rooms, Foundry <code>voiceCall</code></td>
            <td>The whole agent on the call, including camera, screen or text output</td>
          </tr>
          <tr>
            <td>Tools</td>
            <td>
              <code>Tool.run</code> directly
            </td>
            <td>glove-core&apos;s Executor (validation, summaries, subagent events)</td>
          </tr>
          <tr>
            <td>
              <code>requiresPermission</code>
            </td>
            <td>Not enforced: exclude gated tools</td>
            <td>Enforced: display stack, a policy, or your function</td>
          </tr>
          <tr>
            <td>Store</td>
            <td>Not written: log from events</td>
            <td>Turns, tool calls with results, summaries; fresh sessions seeded from it</td>
          </tr>
          <tr>
            <td>Subscribers</td>
            <td>
              <code>RealtimeAgent</code>&apos;s own events
            </td>
            <td>The agent&apos;s subscribers get the same events as a text turn</td>
          </tr>
          <tr>
            <td>Context, goals, forms</td>
            <td>
              Snapshots after tools; call <code>refreshContext()</code> yourself
            </td>
            <td>Snapshots and turn preparation at every user turn, automatically</td>
          </tr>
          <tr>
            <td>Input / output</td>
            <td>Audio</td>
            <td>Audio, text, images, video frames in; audio or text out</td>
          </tr>
          <tr>
            <td>Long calls</td>
            <td>Provider-managed</td>
            <td>Reconnect, resumption, Glove-driven compaction</td>
          </tr>
        </tbody>
      </table>

      <p>
        The rest of this page covers the voice stack: <code>glove-voice-s2s</code>,
        avatars and LiveKit. For <code>glove-realtime</code>, see{" "}
        <a href="/docs/realtime">Realtime Agents</a>.
      </p>

      <p>Three packages layer on top of each other:</p>

      <table>
        <thead>
          <tr>
            <th>Package</th>
            <th>Adds</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>glove-voice-s2s</code>
            </td>
            <td>Run a built Glove agent on a realtime S2S model</td>
          </tr>
          <tr>
            <td>
              <code>glove-voice-avatar</code>
            </td>
            <td>A lip-synced face over the agent&apos;s audio</td>
          </tr>
          <tr>
            <td>
              <code>glove-voice-livekit</code>
            </td>
            <td>LiveKit as the room transport, plus LiveKit-native avatars</td>
          </tr>
        </tbody>
      </table>

      <p>
        The whole progression is preserved as runnable examples in the repo:{" "}
        <code>examples/layered-voice</code> → <code>server-voice</code> →{" "}
        <code>s2s-rooms</code> → <code>avatar-rooms</code> →{" "}
        <code>livekit-rooms</code>.
      </p>

      {/* ============================================================ */}
      <h2 id="s2s">Speech-to-speech</h2>

      <CodeBlock
        filename="terminal"
        language="bash"
        code={`pnpm add glove-voice-s2s`}
      />

      <h3 id="the-pieces">The pieces</h3>

      <table>
        <thead>
          <tr>
            <th>Piece</th>
            <th>What it is</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>S2SAdapter</code>
            </td>
            <td>
              The provider contract: one live session — audio in/out, tool calls
              as events, a text side-channel
            </td>
          </tr>
          <tr>
            <td>
              <code>OpenAIRealtimeAdapter</code>
            </td>
            <td>
              <strong>device</strong> mode (WebRTC, browser-only): owns the mic
              and plays the reply itself
            </td>
          </tr>
          <tr>
            <td>
              <code>OpenAIRealtimeSocketAdapter</code>
            </td>
            <td>
              <strong>transport</strong> mode (WebSocket, Node + browser): 24
              kHz PCM both ways
            </td>
          </tr>
          <tr>
            <td>
              <code>OpenAILiveAdapter</code>
            </td>
            <td>
              <strong>Server transport</strong> for GPT-Live: continuous 16/24
              kHz PCM with Responses delegation to Glove tools
            </td>
          </tr>
          <tr>
            <td>
              <code>GeminiLiveAdapter</code>
            </td>
            <td>
              <strong>transport</strong> mode: 16 kHz in, 24 kHz out — the mode
              a server-hosted room needs
            </td>
          </tr>
          <tr>
            <td>
              <code>RealtimeAgent</code>
            </td>
            <td>
              Runs a built Glove on an S2S model: its prompt and tools configure
              the session
            </td>
          </tr>
          <tr>
            <td>
              <code>createS2SAdapter</code>
            </td>
            <td>
              Provider/model/credential factory — args first, <code>S2S_*</code>{" "}
              env second
            </td>
          </tr>
          <tr>
            <td>
              <code>s2sDrivenModel</code>
            </td>
            <td>
              The Glove model slot for S2S-driven agents, optionally carrying
              the full realtime config
            </td>
          </tr>
          <tr>
            <td>
              <code>runConformance</code>
            </td>
            <td>The behavioural suite every adapter must pass</td>
          </tr>
        </tbody>
      </table>

      <p>
        Every adapter declares <code>mode: &quot;device&quot; | &quot;transport&quot;</code>{" "}
        so a host can refuse a mismatch loudly at startup instead of discovering
        silence on the first call. <strong>Device</strong> opens the microphone
        and plays the reply itself — least code, browser only.{" "}
        <strong>Transport</strong> moves PCM and nothing else: the only mode a
        server room or phone bridge can use, because there is no microphone in
        the process.
      </p>

      <h3 id="running-an-agent">Running a Glove agent on an S2S model</h3>

      <p>
        Author the agent exactly as you always do — tools, prompt, store — and
        hand it to <code>RealtimeAgent</code>. One definition, two runtimes: the
        same tools serve text turns through the normal loop and voice turns
        through the provider&apos;s.
      </p>

      <CodeBlock
        filename="voice-agent.ts"
        language="typescript"
        code={`import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";

// The cleanest form: the model slot carries the realtime config, and
// RealtimeAgent derives the provider session from the agent itself.
const agent = new Glove({
  model: s2sDrivenModel({
    label: "s2s-front",
    provider: "openai",                                        // or S2S_PROVIDER
    voice: "marin",                                            // or S2S_VOICE
    turnDetection: { type: "semantic_vad", eagerness: "low" }, // typed knobs
  }),
  systemPrompt, store, displayManager, compaction_config,
}).fold(myTool).build();

const rt = new RealtimeAgent({ agent });
await rt.start();`}
      />

      <p>Or pass an explicit adapter — it always wins over the model-slot config:</p>

      <CodeBlock
        filename="voice-agent.ts"
        language="typescript"
        code={`const rt = new RealtimeAgent({
  agent,                                    // a built Glove (IGloveRunnable)
  adapter: createS2SAdapter({ provider: "gemini" }),
  instructions: SPOKEN_PERSONA,             // re-voice the text prompt for speech
  excludeTools: ["render_chart"],           // withhold tools that don't belong in a call
});

rt.on("user_said", (t) => log("caller:", t));
rt.on("agent_said", (t) => log("agent:", t));
await rt.start();

// transport mode: wire audio yourself
micStream.on("pcm", (pcm) => rt.sendAudio(pcm));
rt.adapter.on("audio", (pcm, format) => speaker.play(pcm, format.sampleRate));

// push an async result into the live call — the model relays it out loud
rt.inject("the lookup finished: covered until 2031", { respond: true });`}
      />

      <div className="docs-note">
        <span className="docs-note-icon">›</span>
        <p>
          <strong>What the voice path deliberately does not do.</strong> The
          provider owns the loop, so the Glove Executor never runs:{" "}
          <code>requiresPermission</code> is not enforced (put gated tools in{" "}
          <code>excludeTools</code>); <code>display.pushAndWait</code> tools get
          no <code>handOver</code> and will throw (exclude them — voice-first
          tools should return descriptive <code>data</code> instead); and tool
          calls and transcripts are not persisted to the store or fired as
          subscriber events (use <code>RealtimeAgent</code>&apos;s own{" "}
          <code>user_said</code> / <code>agent_said</code> /{" "}
          <code>tool_started</code> / <code>tool_finished</code> events to log).{" "}
          <a href="/docs/realtime">
            <code>glove-realtime</code>
          </a>
          &apos;s <code>RealtimeSession</code> does all three.
        </p>
      </div>

      <p>
        What <em>is</em> shared with the text path: tool definitions and JSON
        schemas, Zod input validation before <code>run</code>, the system
        prompt, and the <code>renderData</code>-stays-client-side contract — the
        bridge strips <code>renderData</code> and <code>summary</code> before
        anything reaches the provider, exactly like the model adapters do.
      </p>

      <h3 id="live-context">Keeping a live session current</h3>

      <p>
        The provider holds the conversation, so changes on your side have to be
        pushed into it. <code>RealtimeAgent</code> has three methods for that:
      </p>

      <table>
        <thead>
          <tr>
            <th>Method</th>
            <th>What it does</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>inject(text, &#123; respond &#125;)</code>
            </td>
            <td>
              Pushes text into the live conversation.{" "}
              <code>respond: true</code> asks the model to say something about
              it (an async result has landed); <code>respond: false</code> is
              silent context (a correction, an overheard fact).
            </td>
          </tr>
          <tr>
            <td>
              <code>await refreshContext()</code>
            </td>
            <td>
              Reads the agent&apos;s <code>getRuntimeContext()</code> (its{" "}
              <code>addContextProvider</code> providers) and, if the snapshot
              changed, injects it silently, prefixed &ldquo;Current runtime
              context (supersedes earlier runtime snapshots)&rdquo;. Runs
              automatically after <code>start()</code> connects and after each
              successful tool call, before the result is sent. It does not
              poll: call it after goal, form or memory changes.
            </td>
          </tr>
          <tr>
            <td>
              <code>await refreshSession()</code>
            </td>
            <td>
              Re-sends the instructions (<code>instructions</code> or the
              agent&apos;s system prompt) and the exposed tools through{" "}
              <code>adapter.updateSession</code>, then calls{" "}
              <code>refreshContext()</code>. Use it after folding a tool or
              changing the prompt mid-call.
            </td>
          </tr>
        </tbody>
      </table>

      <CodeBlock
        filename="live-context.ts"
        language="typescript"
        code={`import { Glove, MemoryStore } from "glove-core";
import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";
import { z } from "zod";

const agent = new Glove({
  store: new MemoryStore("voice"),
  model: s2sDrivenModel({ label: "s2s-front", provider: "openai", voice: "marin" }),
  systemPrompt: "You are a delivery desk assistant.",
  serverMode: true,
  compaction_config: { compaction_instructions: "Summarize briefly." },
}).build();

// App-owned state the voice model should know about, without replying to it.
const order = { status: "packing" };
agent.addContextProvider(() => \`Order status: \${order.status}\`);

const rt = new RealtimeAgent({ agent });
await rt.start();                // first snapshot is injected silently

order.status = "shipped";
await rt.refreshContext();       // changed snapshot → injected silently, no reply

agent.fold({                     // a tool added mid-call
  name: "track_parcel",
  description: "Get the parcel's delivery window.",
  inputSchema: z.object({}),
  async do() {
    return { status: "success", data: { window: "2pm to 4pm" } };
  },
});
await rt.refreshSession();       // re-sends instructions + tools, then refreshes context

rt.inject("The courier confirmed delivery before 4pm.", { respond: true }); // spoken`}
      />

      <p>
        <a href="/docs/realtime">
          <code>RealtimeSession</code>
        </a>{" "}
        does all of this on its own. It refreshes context when each user turn
        starts, sends tool and prompt changes before a result goes back, and
        runs the agent&apos;s turn preparers so goals and forms stay current.
      </p>

      <p>
        A context failure during <code>start()</code> rejects and disconnects;
        a failure after a successful tool emits <code>error</code> and still
        sends the tool result. On GPT-Live, instruction refreshes append rather
        than replace, and a voice change needs a new session.
      </p>

      <h3 id="ending-the-call">Letting the agent end the call</h3>

      <p>
        A speech-to-speech model follows the conversation well enough to know
        when it is over. Give it a tool for that, and mark the tool{" "}
        <code>deferred: true</code> so it runs after the goodbye instead of in
        the middle of it:
      </p>

      <CodeBlock
        filename="voice-agent.ts"
        language="typescript"
        code={`const agent = new Glove({ model: s2sDrivenModel({ provider: "openai" }), systemPrompt, store, displayManager, compaction_config })
  .fold({
    name: "end_call",
    description: "End the call. Call it when the caller is done, then say goodbye: it runs after you finish speaking.",
    inputSchema: z.object({ reason: z.string() }),
    deferred: true,
    async do({ reason }) {
      await rt.stop();                 // the tool may stop its own session
      await room.close(reason);
      return { status: "success", data: "The call ended." };
    },
  })
  .build();

const rt = new RealtimeAgent({ agent, deferredToolReplyMs: 5_000 });
await rt.start();`}
      />

      <ul>
        <li>
          The model is answered at once with an acknowledgement, so it goes on
          to speak. The tool runs when that speech stops.
        </li>
        <li>
          If the model says nothing after the acknowledgement, the tool runs
          after <code>deferredToolReplyMs</code> (default 5 seconds).
        </li>
        <li>
          A caller who interrupts the goodbye keeps the call. The queued tool
          is dropped and the model is told, silently, that it did not run.
        </li>
        <li>
          On a server-side socket the provider finishes sending audio before
          the caller finishes hearing it. If your transport buffers audio,
          wait for the buffer to drain inside <code>do</code>.
        </li>
      </ul>

      <p>
        <a href="/docs/deferred-tools">Deferred Tools</a> has the full rules
        and the other runtimes.
      </p>

      <h3 id="configuration">Configuration</h3>

      <table>
        <thead>
          <tr>
            <th>Env</th>
            <th>Meaning</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>S2S_PROVIDER</code>
            </td>
            <td>
              <code>openai</code> (WS transport) | <code>openai-webrtc</code>{" "}
              (browser device) | <code>openai-live</code> (server WS) |{" "}
              <code>gemini</code>. Unset: whichever key
              exists, OpenAI first
            </td>
          </tr>
          <tr>
            <td>
              <code>S2S_MODEL</code>
            </td>
            <td>Model id; unset uses the provider default</td>
          </tr>
          <tr>
            <td>
              <code>OPENAI_API_KEY</code> / <code>GEMINI_API_KEY</code>
            </td>
            <td>
              The credential when no <code>getToken</code>/<code>apiKey</code>{" "}
              is passed — server-side only
            </td>
          </tr>
          <tr>
            <td>
              <code>S2S_TURN_DETECTION</code>
            </td>
            <td>
              OpenAI Realtime: <code>semantic_vad</code> (default) |{" "}
              <code>server_vad</code> (snappier barge-in)
            </td>
          </tr>
          <tr>
            <td><code>S2S_BACKEND_MODEL</code></td>
            <td>GPT-Live Responses backend; default <code>gpt-6-luna</code></td>
          </tr>
        </tbody>
      </table>

      <p>
        A missing credential fails at <strong>construction</strong> with the env
        var name, not at <code>connect()</code> with a 401. Realtime and Gemini
        expose their full turn-taking surface as typed config, so a mistyped
        field fails at compile time instead of being silently ignored:
      </p>

      <CodeBlock
        filename="turn-taking.ts"
        language="typescript"
        code={`// OpenAI — the model judges WHETHER you were done
createS2SAdapter({ provider: "openai", turnDetection: {
  type: "semantic_vad",
  eagerness: "low",              // low | medium | high | auto
}});

// …or threshold-driven
createS2SAdapter({ provider: "openai", turnDetection: {
  type: "server_vad",
  threshold: 0.6,                // how loud counts as speech
  silence_duration_ms: 700,      // trailing silence before end-of-turn
  prefix_padding_ms: 300,
  idle_timeout_ms: 10_000,
}});
// turnDetection: null → manual / push-to-talk

// Gemini
createS2SAdapter({ provider: "gemini", realtimeInput: {
  automaticActivityDetection: {
    startOfSpeechSensitivity: "START_SENSITIVITY_LOW",
    endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
    silenceDurationMs: 700,
  },
  activityHandling: "NO_INTERRUPTION",   // default is barge-in
}});`}
      />

      <h3 id="gpt-live">GPT-Live</h3>

      <p>
        Available in <code>glove-voice-s2s</code> 0.4.0. Select{" "}
        <code>openai-live</code> through the same factory or agent model slot.
        The voice model only talks. By default it delegates reasoning and tool
        selection to a Responses model at OpenAI, and{" "}
        <code>RealtimeAgent</code> executes the agent&apos;s existing tools; the{" "}
        <a href="#gpt-live-client-delegation">agent&apos;s own model</a> can do it
        instead. Selecting <code>gpt-live-1.2</code> on the <code>openai</code>
        adapter uses the wrong protocol.
      </p>

      <p>
        Live leaves four jobs to its host: saying when the agent is heard,
        letting it speak again after an interruption, making whole utterances
        of the transcript, and keeping the input stream going through mutes.
        Pass <code>host: true</code> and <code>RealtimeAgent</code> does them.
        Foundry&apos;s <code>voiceCall</code> does by default. Leave it off when
        your host reports its real playback itself.
      </p>

      <CodeBlock
        filename="live-agent.ts"
        language="typescript"
        code={`import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";

// Use this model in your existing Glove agent definition.
const model = s2sDrivenModel({
  provider: "openai-live",
  model: "gpt-live-1.2",             // default voice model
  backendModel: "gpt-6-luna",     // independent Responses model
  voice: "marin",
  sampleRate: 24000,               // or 16000, in both directions
  instructions: "Speak briefly. Delegate lookups before answering.",
});
// Build agent with this model, your tools, and your system prompt.
const rt = new RealtimeAgent({ agent, host: true });
rt.on("transcript", ({ role, delta, startMs, endMs }) => {
  // Preserve timed fragments and allow overlapping speakers.
});
rt.on("usage", ({ seconds, final }) => {
  // Cumulative duration: replace the previous snapshot, do not sum it.
});
await rt.start();
// You supply paced PCM and play audio events. host: true fills gaps with silence.
// On teardown, await rt.stop() before releasing the host resources.`}
      />

      <p>
        <code>OPENAI_API_KEY</code> authenticates the server WebSocket. Browser
        apps need a server relay or LiveKit; the Realtime token helper below
        does not create a Live session. <code>instructions</code> sets the voice
        persona; <code>backendInstructions</code> can override the backend&apos;s
        agent prompt. Parallel tool calls are off by default; when enabled,
        all tool results are collected before the backend continues once.
      </p>

      <ul>
        <li>
          <strong>Continuous captions:</strong> consume <code>transcript</code>
          fragments. Live itself emits no final <code>user_said</code> or{" "}
          <code>agent_said</code> turns; with <code>host: true</code> the
          fragments are grouped into them. <code>capabilities.transcripts</code>{" "}
          is <code>continuous</code>.
        </li>
        <li>
          <strong>Host playback:</strong> <code>capabilities.speechLifecycle</code>
          is <code>host</code>. <code>host: true</code> follows the sound that
          was sent and reports the agent&apos;s speech from it. Without it, feed
          actual playback state into{" "}
          <code>rt.adapter.notifyPlaybackState?.(speaking)</code>; missing packets
          and backend response completion do not establish a voice turn ending.{" "}
          <code>attachRealtime</code> relays PCM but does not fill input silence
          gaps or forward captions.
        </li>
        <li>
          <strong>Interruption:</strong> manual <code>interrupt()</code> flushes
          and mutes output until <code>resumeOutput?.()</code>, which{" "}
          <code>host: true</code> calls once the reply that was cut off is over.
          Tool work continues. Do not add Realtime VAD cancellation, audio
          commits, or <code>response.cancel</code>.
        </li>
        <li>
          <strong>Context:</strong> <code>respond: false</code> injects thinking;
          <code>respond: true</code> injects commentary that Live may paraphrase.
          Updates are split into bounded appends and are non-atomic. Instruction
          refreshes append; voice changes require a new session.
        </li>
        <li>
          <strong>Shutdown:</strong> await <code>rt.stop()</code> for final usage.
          Timeout or transport loss rejects with finalization unconfirmed.
          Voice duration and the model that does the thinking incur separate
          charges.
        </li>
      </ul>

      <h4 id="gpt-live-client-delegation">The agent does the thinking</h4>

      <p>
        With <code>delegation: &quot;client&quot;</code>, GPT-Live hands each
        request that needs a tool or some thought over to your app, and goes on
        talking. <code>RealtimeAgent</code> runs a turn of the agent&apos;s own
        loop on it and gives the reply back, which GPT-Live tells the caller in
        its own words. Give the model slot a text model to do it with:
      </p>

      <CodeBlock
        filename="live-agent.ts"
        language="typescript"
        code={`const model = s2sDrivenModel({
  provider: "openai-live",
  delegation: "client",
  textModel: createAdapter({ provider: "anthropic" }), // any model adapter
  instructions: "You are Nova. Speak briefly and naturally.",
});

const rt = new RealtimeAgent({ agent, excludeTools: ["issue_refund"] });
rt.on("delegation_finished", ({ ids, reply, error }) => {});
// Hanging up doesn't stop a turn that is running.
await rt.stop();
await rt.settled();`}
      />

      <ul>
        <li>
          These are ordinary turns, as from <code>processRequest</code>: the
          agent&apos;s prompt, tools, memory, subscribers, guards and approvals,
          saved to its store.
        </li>
        <li>
          GPT-Live sends an id and no text, so the model reads the request in the
          conversation. <code>host</code> and <code>transcript</code> (saving both
          sides) are on in this mode. Add your own lines with{" "}
          <code>rt.save(messages)</code>: they wait while a turn runs, so nothing
          lands between a tool call and its result.
        </li>
        <li>
          One turn runs at a time, and requests that come in meanwhile share the
          next. An interruption stops the talking and not the work;{" "}
          <code>rt.cancelDelegations()</code> gives up on it.
        </li>
        <li>
          The voice model never sees the tools. It is told in words what the agent
          can do: the first line of each tool&apos;s description, and its
          subagents, Foundry delegates and skills by name.
        </li>
        <li>
          Goals, forms, facts and memory work as in a text turn. They only learn
          what the caller said when it is handed over, so with any of them mounted
          the voice model is told to hand over each answer.
        </li>
        <li>
          A tool that needs an approval or <code>pushAndWait</code> holds the turn
          until somebody answers. List it in <code>excludeTools</code> unless
          somebody on the call can.
        </li>
        <li>
          <code>delegationInstructions</code> and <code>delegationPrompt</code>{" "}
          replace what the voice model and the agent&apos;s model are told about it.
        </li>
      </ul>

      <h4 id="gpt-live-limits">Limits</h4>

      <p>
        With Responses delegation the existing voice permission/display
        limitations still apply. In neither mode does this session run
        Foundry&apos;s durable lifecycle. Expose a tool backed by the Foundry
        client for work that needs an instance, conversation, and observable run.
        Protocol and local transport tests do not establish live account access
        or audible behavior. See the{" "}
        <a href="https://github.com/porkytheblack/glove/blob/main/packages/glove-voice-s2s/README.md#gpt-live">
          package guide
        </a> for the full contract.
      </p>

      <h3 id="browser-tokens">Browser Realtime sessions</h3>

      <p>API keys never reach the browser. Mint an ephemeral token server-side:</p>

      <CodeBlock
        filename="app/api/voice/s2s-token/route.ts"
        language="typescript"
        code={`import { createOpenAIRealtimeToken } from "glove-voice-s2s/server";

const { token } = await createOpenAIRealtimeToken({
  apiKey: process.env.OPENAI_API_KEY!,
  instructions: SPOKEN_PERSONA,
  voice: "marin",
  tools: [{ name: "delegate_to_worker", description: "…", parameters: {} }],
});`}
      />

      <CodeBlock
        filename="app/voice.tsx"
        language="typescript"
        code={`import { OpenAIRealtimeAdapter } from "glove-voice-s2s";

const s2s = new OpenAIRealtimeAdapter({
  getToken: () => fetchToken("/api/voice/s2s-token"),
});

s2s.on("tool_call", async ({ callId, name, arguments: args }) => {
  const result = await runWorker(JSON.parse(args).request);  // your heavy agent
  s2s.sendToolResult(callId, result);                        // relayed out loud
});

await s2s.connect();`}
      />

      {/* ============================================================ */}
      <h2 id="avatars">Avatars</h2>

      <p>
        A realtime avatar provider is a lip-sync renderer over an audio stream:
        PCM in, a talking face out on a WebRTC surface. That is exactly the
        shape of the <code>audio</code> events a transport-mode{" "}
        <code>S2SAdapter</code> already emits — so the avatar is a{" "}
        <strong>rendering layer</strong>, not a replacement for any of the
        stack. The mic path, tools and delegation are untouched.
      </p>

      <CodeBlock
        filename="the shape"
        language="text"
        code={`mic ──▶ S2S model (brain + voice) ──▶ agent PCM ──▶ AvatarAdapter ──▶ the face
          │ tool calls unchanged                          (provider WebRTC surface)
          ▼
     worker over the mesh`}
      />

      <CodeBlock
        filename="terminal"
        language="bash"
        code={`pnpm add glove-voice-avatar`}
      />

      <CodeBlock
        filename="avatar.ts"
        language="typescript"
        code={`import { RealtimeAgent } from "glove-voice-s2s";
import { TavusEchoAdapter, attachAvatar } from "glove-voice-avatar";

const rt = new RealtimeAgent({ agent });   // the voice stack, exactly as before
await rt.start();

const avatar = new TavusEchoAdapter({
  apiKey: process.env.TAVUS_API_KEY!,      // server-side only
  faceId: process.env.TAVUS_FACE_ID!,
  // palId omitted → ensureEchoPal() reuses-or-creates a MINIMAL echo PAL
  // (no greeting, no TTS layer) so the ONLY voice is ever the agent's.
  sendInteraction: (event) => duct.send({ t: "avatar_interaction", event }),
});

const detach = await attachAvatar(rt, avatar);

avatar.view; // { kind: "webrtc-room", url: "https://…" } — hand to the client`}
      />

      <p>
        <code>attachAvatar</code> is the whole bridge: <code>audio</code> →{" "}
        <code>sendAudio</code>, <code>agent_speech_stopped</code> →{" "}
        <code>endUtterance</code>, <code>interrupted</code> →{" "}
        <code>interrupt</code>. Barge-in therefore follows the voice
        automatically. <code>AvatarView</code> is a tagged union — a WebRTC room
        URL (Tavus/Daily) or an SDK session token (Anam) — so a client knows how
        to attach without knowing the provider.
      </p>

      <table>
        <thead>
          <tr>
            <th>Adapter</th>
            <th>Mode</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>
              <code>TavusEchoAdapter</code>
            </td>
            <td>
              Tavus <code>pipeline_mode: &quot;echo&quot;</code> — our PCM as base64
              24 kHz events; the caller joins the conversation&apos;s Daily room
            </td>
          </tr>
          <tr>
            <td>
              <code>AnamPassthroughAdapter</code>
            </td>
            <td>
              Anam audio-passthrough (Anam&apos;s own LLM/TTS stay out of the
              loop). The server mints the token, the browser owns the SDK
              session, so the adapter needs a <code>sendCommand</code> courier
            </td>
          </tr>
        </tbody>
      </table>

      <p>
        Writing your own? Implement <code>AvatarAdapter</code> —{" "}
        <code>connect()</code>, <code>sendAudio()</code>,{" "}
        <code>endUtterance()</code>, <code>interrupt()</code> (always safe,
        conformance-enforced) — and run <code>runAvatarConformance</code>{" "}
        against a fake transport.
      </p>

      {/* ============================================================ */}
      <h2 id="livekit">LiveKit</h2>

      <p>
        <code>glove-voice-livekit</code> is two halves sharing one room
        connection. <code>LiveKitTransport</code> is the room leg every
        LiveKit-backed voice host otherwise hand-rolls: join, publish the
        agent&apos;s voice as a paced WebRTC track, feed remote mic tracks back
        out as PCM events, carry JSON on the data channel. Barge-in is
        server-authoritative — <code>clear()</code> flushes the outbound{" "}
        <code>AudioSource</code> queue, so there is no client playback buffer to
        chase.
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

      <h3 id="livekit-avatars">With a face</h3>

      <p>
        <code>TavusLiveKitAvatar</code> and <code>AnamLiveKitAvatar</code>{" "}
        implement the same <code>AvatarAdapter</code> contract (and pass its
        conformance suite), so a face over LiveKit is interchangeable with the
        Daily-based one. Under the hood they speak LiveKit&apos;s published
        avatar protocol: the provider&apos;s worker{" "}
        <strong>joins your room as a second participant</strong> and publishes
        synchronized voice and face itself. A Glove agent is indistinguishable
        from a LiveKit Agents worker as far as the avatar can tell.
      </p>

      <CodeBlock
        filename="room-with-face.ts"
        language="typescript"
        code={`import { TavusLiveKitAvatar, mintAvatarToken } from "glove-voice-livekit";
import { attachAvatar } from "glove-voice-avatar";

// The avatar publishes the voice on the agent's behalf — don't double it.
const transport = new LiveKitTransport({ url, token, publishAgentAudio: false });
await transport.connect();
attachRealtime(rt, transport, { agentAudio: false });

const avatar = new TavusLiveKitAvatar({
  apiKey: process.env.TAVUS_API_KEY!,
  faceId: process.env.TAVUS_FACE_ID!,   // minimal echo PAL ensured automatically
  livekitUrl: url,
  avatarToken: await mintAvatarToken(creds, { roomName: "call-42" }),
});

await attachAvatar(rt, avatar);`}
      />

      <h2 id="related">Related</h2>

      <ul>
        <li>
          <a href="/docs/voice">Voice Pipeline</a> — the cascade, push-to-talk,
          noise robustness and React Native
        </li>
        <li>
          <a href="/docs/mesh">Mesh</a> — the heavy worker a thin voice front
          agent delegates to
        </li>
        <li>
          <a href="/docs/showcase/lola">Lola</a> — a voice-first app read end to
          end
        </li>
      </ul>
    </div>
  );
}
