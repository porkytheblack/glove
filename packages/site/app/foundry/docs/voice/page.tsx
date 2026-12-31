import Link from "next/link";
import { CodeBlock } from "@/components/code-block";
import { VoiceCallStory } from "@/components/foundry-stories";

export const metadata = {
  title: "Voice agents",
  description:
    "Run a Foundry agent as a live voice call with voiceCall: the same prompt, tools and memory as its text turns, a room for the audio, and delegation results and product events told at the next pause.",
};

export default function VoicePage() {
  return (
    <article className="docs-content">
      <span className="foundry-doc-kicker">Design your system / Voice agents</span>
      <h1>Voice agents</h1>
      <p className="blog-lede">
        A voice agent is an ordinary definition with a speech model and{" "}
        <code>run: voiceCall(...)</code>. The call uses the same prompt, tools, memory and
        context as the agent&apos;s text turns, saves what both sides say, and stays quick
        because anything slow goes to a <Link href="/foundry/docs/layered-agents">delegate</Link>.
        When a delegate finishes mid-call, the result is spoken at the next pause.
      </p>

      <VoiceCallStory />

      <p>The work a call hands off can also go to a <Link href="/foundry/docs/durable-subagents">durable subagent</Link>: a worker the agent owns that keeps its identity and data from one call to the next. The <Link href="/foundry/docs/durable-subagents/realtime-example">realtime front and researcher walkthrough</Link> pairs a live front with one.</p>

      <h2 id="define">Define the call</h2>
      <p>
        The model is <code>s2sDrivenModel(...)</code> from <code>glove-voice-s2s</code>: a
        realtime provider drives the turns. <code>voiceCall</code> from{" "}
        <code>glove-foundry/voice</code> is the <code>run</code>. Give it a room, which is
        where the audio comes from and goes to:
      </p>
      <CodeBlock
        filename="agents/assistant/call.ts"
        language="typescript"
        code={`import type { AgentAssemblyContext } from "glove-foundry";
import { voiceCall, webSocketRoom } from "glove-foundry/voice";
import { z } from "zod";

/** How the app starts a call: the port the page will connect to, and a one-time token. */
export const callRequest = z.object({
  call: z.object({ port: z.number().int().min(1024).max(65_535), token: z.string().min(24) }),
});

export function isCall(context: Pick<AgentAssemblyContext, "request">): boolean {
  return callRequest.safeParse(context.request.payload).success;
}

export const call = voiceCall({
  room: (context) => {
    const { call: room } = callRequest.parse(context.request.payload);
    return webSocketRoom({ port: room.port, token: room.token, agentName: "Iris" });
  },
  greeting: "The person just called. Greet them in one short sentence, by name if you know it.",
});`}
      />
      <p>
        One agent can take both calls and chat. Pick the model and the run by the request,
        as the{" "}
        <a href="https://github.com/porkytheblack/glove/tree/main/examples/foundry-layered-assistant">
          layered assistant
        </a>{" "}
        does:
      </p>
      <CodeBlock
        filename="agents/assistant/agent.ts"
        language="typescript"
        code={`model: (_agent, context) => (isCall(context) ? callModel() : interactorModel()),
systemPrompt: (_agent, context) => interactorPrompt(isCall(context)),
run: (agent, context) => (isCall(context) ? call(agent, context) : context.defaultRun()),

// lib/models.ts
export function callModel(): ModelAdapter {
  return s2sDrivenModel({ label: "assistant-call", provider: "openai", voice: "marin" });
}`}
      />
      <p>Start a call from your app by sending a message whose payload names the room:</p>
      <CodeBlock
        filename="app/api/calls/route.ts"
        language="typescript"
        code={`const token = randomBytes(24).toString("base64url");
await foundry.createConversation(personId, { id: \`\${personId}-call\` });
await foundry.send(personId, \`\${personId}-call\`, "call", { payload: { call: { port, token } } });
return Response.json({ url: \`ws://127.0.0.1:\${port}/call?token=\${token}\` });`}
      />

      <h2 id="what-runs">What the call runs</h2>
      <ul>
        <li>A <code>RealtimeAgent</code> over the assembled agent: its system prompt, its tools and its runtime context (memory, goals, open delegations), refreshed after every tool call.</li>
        <li>What the caller says and what the agent says are appended to the conversation&apos;s store, so the next text turn or call has the history.</li>
        <li>The greeting is sent once, when the first caller joins. Leave it out to wait for the caller to speak.</li>
        <li>The call ends when the room calls <code>end()</code>, nobody is connected for <code>idleMs</code> (2 minutes), <code>maxDurationMs</code> passes (30 minutes), or the run is cancelled.</li>
      </ul>

      <h2 id="tools">Which tools are on the call</h2>
      <p>
        A realtime session calls tools directly, mid-sentence. Two kinds don&apos;t belong
        there, so <code>voiceCall</code> keeps them off:
      </p>
      <ul>
        <li><strong>Foundry&apos;s bookkeeping tools</strong>: spawn, sleep, background, the workspace, shared inbox, tasks and environment tools. <code>glove_foundry_schedule</code>, <code>glove_foundry_delegate</code> and <code>glove_foundry_reply</code> stay.</li>
        <li><strong>Any tool with <code>requiresPermission</code></strong>. The realtime path has no approval step, so the tool would run ungated. Delegate that work to a worker, where it pauses on an <Link href="/foundry/docs/approvals">approval</Link> as usual.</li>
      </ul>
      <p>
        Add more with <code>realtime: {"{ excludeTools: [...] }"}</code>: anything that takes
        long enough to leave the caller in silence. The agent&apos;s{" "}
        <Link href="/docs/core#tool-call-guards">guards</Link> are asked before every call, as in
        a text turn.
      </p>

      <h2 id="thinking">Letting the agent&apos;s own model think</h2>
      <p>
        GPT-Live only talks, and by default a model at OpenAI thinks for it. With{" "}
        <code>delegation: &quot;client&quot;</code> the agent does that itself:
      </p>
      <CodeBlock
        filename="lib/models.ts"
        language="typescript"
        code={`export function callModel(): ModelAdapter {
  return s2sDrivenModel({
    provider: "openai-live",
    delegation: "client",
    textModel: createAdapter({ provider: "anthropic" }), // any model adapter
    instructions: "You are Nova. Speak briefly and naturally.",
  });
}`}
      />
      <p>
        Each request the voice model hands over is then a turn of the agent&apos;s loop in the
        call&apos;s conversation, with its prompt, tools, guards and memory, and GPT-Live tells
        the caller the reply. The voice model goes on talking meanwhile.
      </p>
      <ul>
        <li><strong>Tools.</strong> The tools kept off the call are kept from these turns too, so approvals still belong to a worker.</li>
        <li><strong>The transcript stays on.</strong> The model reads the request in the conversation, so <code>transcript: false</code> is refused. What is said during a turn is saved after it.</li>
        <li><strong>Hanging up.</strong> A turn that is running when the call ends is finished before the run ends, unless the run is cancelled. The run keeps its slot until then.</li>
        <li><strong>Events without <code>events</code>.</strong> One that wakes the agent during a call also runs on the text model. Its reply is saved and not spoken: use <Link href="#events">product events</Link> to tell it.</li>
      </ul>

      <h2 id="updates">Results during and after the call</h2>
      <p>
        The call listens on its conversation, so delegation results and questions reach it
        directly instead of starting a new run. It holds each one until neither side is
        speaking (eight seconds at most), then tells the model, which tells the caller. A
        question is put the same way: the model answers from what it knows with{" "}
        <code>glove_foundry_reply</code>, or asks the caller first. (GPT-Live with{" "}
        <a href="#thinking">client delegation</a> has the agent&apos;s own model send the answer.) The full update is also
        saved to the conversation. Change the wording with{" "}
        <code>announce: (update) =&gt; string | null</code>.
      </p>
      <p>
        When the caller has hung up, an update starts an ordinary run in that conversation
        with <code>source.kind</code> <code>&quot;delegation&quot;</code>. If your <code>run</code>{" "}
        sends it to <code>voiceCall</code>, the update is saved for the next turn; pass{" "}
        <code>offCall</code> to handle it another way. The layered assistant routes it to a
        text turn instead, so the result is waiting in the chat.
      </p>

      <h2 id="events">Product events on the call</h2>
      <p>
        Your product can tell a live call things too: a meeting moved, an order shipped. Send
        an addressed event to the call&apos;s conversation (<code>client.emitEvent</code> or{" "}
        <code>runtime.emitEvent</code>) and pass <code>events</code> to <code>voiceCall</code>:
      </p>
      <CodeBlock filename="agents/assistant/agent.ts" language="typescript" code={`run: voiceCall({
  room: (context) => myRoom(context),
  events: {
    // Which events this call tells; others are left to the run.
    accept: (event) => event.source === "acme:meetings",
    // Read the facts now, after the pause, not when the event was sent.
    prepare: async (event, context) => {
      const meeting = await meetings.get(event.metadata?.meetingId as string);
      if (!meeting || meeting.cancelled) return { suppress: "cancelled" };
      return { say: \`The \${meeting.title} meeting is now at \${meeting.time}.\` };
    },
    // Never attempted before the call ended (or no call was open): tell it in chat.
    afterCall: async (event, { effectId }) => {
      await chat.post({ idempotencyKey: effectId, text: \`Update: \${event.content}\` });
    },
  },
})`} />
      <ul>
        <li><strong>At a pause.</strong> An accepted event waits until neither side is speaking, with no time limit, and one is told at a time.</li>
        <li><strong>Fresh facts.</strong> <code>prepare</code> runs at that pause. It returns <code>{"{ say }"}</code> with what to tell now, or <code>{"{ suppress }"}</code> when nothing is due any more. If it throws, nothing is told and the event is tried again at a later pause. If speech starts while it reads, the next pause prepares it again. One failing event never holds up delegation updates or other events.</li>
        <li><strong>As product context, not the caller.</strong> The text goes to the model with the <code>system</code> role (Gemini Live, which has none mid-call, gets it as user text marked <code>[system]</code>). The transcript line is marked as framework event context, <code>[event from &lt;source&gt;] …</code>; change it with <code>transcript</code>.</li>
        <li><strong>Once.</strong> Each event has a durable delivery receipt, kept by the data adapter (see <Link href="#receipts">below</Link>).</li>
        <li><strong>No call open.</strong> An event that wakes the agent while nobody is calling opens no room: <code>afterCall</code> takes it, or it stays pending for the next run.</li>
      </ul>
      <h3 id="receipts">Delivery receipts and crashes</h3>
      <table>
        <thead><tr><th>Receipt</th><th>Meaning</th><th>When the event comes again</th></tr></thead>
        <tbody>
          <tr><td><code>queued</code></td><td>Never attempted. A call that ends leaves it here as proof nothing was said.</td><td>Told at the next call&apos;s pause, or handed to <code>afterCall</code>.</td></tr>
          <tr><td><code>dispatching</code></td><td>Recorded just before the provider is asked; a crash after that leaves the outcome unknown.</td><td>Held. Never told again by another run or call, never sent to chat instead. <code>resolveUncertain</code> may settle it from a provider receipt.</td></tr>
          <tr><td><code>accepted</code></td><td>The provider&apos;s transport took it. Not proof the caller heard it.</td><td>Acknowledged without telling it again. A missing transcript line is written once.</td></tr>
          <tr><td><code>suppressed</code></td><td><code>prepare</code> said nothing is due.</td><td>Acknowledged silently.</td></tr>
          <tr><td><code>redirecting</code> / <code>redirected</code></td><td>Handed to <code>afterCall</code> under an <code>effectId</code> derived from the event.</td><td>The same effect is retried with the same <code>effectId</code>; voice is never tried.</td></tr>
        </tbody>
      </table>
      <p>
        Receipts use the application&apos;s data adapter (<code>FileFoundryDataAdapter</code> and{" "}
        <code>MemoryFoundryDataAdapter</code> have them; a database adapter adds four methods,
        see <Link href="/foundry/docs/persistence#custom-adapter">Persistence</Link>). They are
        kept apart from the workspace, so agent workspace tools never see them. An event the call
        did not finish is not acknowledged: it stays pending and comes back, and its receipt
        decides what happens. Key your own side effects on <code>effectId</code>, and use{" "}
        <code>eventTranscriptMessageId(id)</code> to find an event&apos;s transcript line.
      </p>

      <h2 id="rooms">Rooms</h2>
      <p>
        A room connects the session to callers: <code>{"{ open(call), close() }"}</code>. It
        feeds caller audio to <code>call.realtime</code>, plays the agent&apos;s audio, and calls{" "}
        <code>call.joined()</code> and <code>call.left()</code> as people come and go.
      </p>
      <h3 id="websocket-room"><code>webSocketRoom</code></h3>
      <p>
        One WebSocket per call, served by the run on its own port. A caller connects to{" "}
        <code>ws://host:port/call?token=…</code>; a wrong token is refused, and a new
        connection replaces the old one. <code>GET /health</code> says whether someone is
        connected.
      </p>
      <table>
        <thead><tr><th>Direction</th><th>Frames</th></tr></thead>
        <tbody>
          <tr><td>Page → room</td><td>Binary PCM16 mono at <code>sampleRate</code> (16 kHz); JSON <code>{"{ t: \"say\", text }"}</code> to type instead of speak; <code>{"{ t: \"barge_in\" }"}</code> to stop the agent.</td></tr>
          <tr><td>Room → page</td><td>Binary PCM16 of the agent&apos;s voice; JSON <code>ready</code>, <code>utterance</code>, <code>speech</code> / <code>speech_end</code> (live captions), <code>state</code>, <code>tool</code>, <code>terminal</code> (the agent opened one: <code>{"{ id, url }"}</code>), <code>clear</code> (stop playback) and <code>error</code>. Types: <code>VoiceRoomServerMessage</code>, <code>VoiceRoomClientMessage</code>.</td></tr>
        </tbody>
      </table>
      <p>
        The braind-storm example&apos;s{" "}
        <a href="https://github.com/porkytheblack/glove/blob/main/examples/foundry-braind-storm/app/lib/use-briefing-call.ts">
          <code>use-briefing-call.ts</code>
        </a>{" "}
        is a browser client for this protocol, with audio worklets for capture and playback.
      </p>
      <h3 id="livekit-room">A LiveKit room</h3>
      <p>
        <code>glove-voice-livekit</code> joins a LiveKit room from the run. The connection
        goes out from your server, so it works anywhere the run can reach LiveKit:
      </p>
      <CodeBlock
        filename="agents/assistant/livekit-room.ts"
        language="typescript"
        code={`import type { FoundryVoiceRoom } from "glove-foundry/voice";
import { LiveKitTransport, attachRealtime, mintParticipantToken } from "glove-voice-livekit";

export async function liveKitRoom(roomName: string): Promise<FoundryVoiceRoom> {
  const transport = new LiveKitTransport({
    url: process.env.LIVEKIT_URL!,
    token: await mintParticipantToken(
      { apiKey: process.env.LIVEKIT_API_KEY!, apiSecret: process.env.LIVEKIT_API_SECRET! },
      { roomName, identity: "agent" },
    ),
  });
  let detach = () => {};
  return {
    async open(call) {
      transport.on("participant_connected", () => call.joined());
      transport.on("participant_disconnected", () => call.left());
      await transport.connect();
      for (const _ of transport.room.remoteParticipants.values()) call.joined();
      detach = attachRealtime(call.realtime, transport);
    },
    async close() {
      detach();
      await transport.disconnect();
    },
  };
}

// call.ts
export const call = voiceCall({ room: (context) => liveKitRoom(roomNameFor(context)) });`}
      />

      <h2 id="host">What the call does for the provider</h2>
      <p>
        Some providers leave part of a call to whoever hosts it. GPT-Live never says when
        its voice is heard, stays silent after a barge-in until it is let speak again, and
        sends the transcript in fragments. GPT-Live and Gemini Live both take a microphone
        that stops sending for a dead line. <code>voiceCall</code> does all of this, and
        only what the provider doesn&apos;t:
      </p>
      <ul>
        <li><strong>Pauses.</strong> It follows the sound it sent, so results and events are told when the agent has finished speaking.</li>
        <li><strong>After a barge-in.</strong> The agent is heard again once the reply that was cut off is over.</li>
        <li><strong>The transcript.</strong> Fragments become whole utterances, on both sides, in the order they were said.</li>
        <li><strong>A muted caller.</strong> Silence is sent while no audio comes, so the session stays open.</li>
      </ul>
      <p>
        Tune it with <code>realtime: {"{ host: { pauseMs, utteranceGapMs, resumeAfterMs, resumeWithinMs, silenceAfterMs } }"}</code>.
        Pass <code>host: false</code> if your room, or an adapter you wrapped, already does
        this: otherwise every pause and utterance is told twice.
      </p>

      <h2 id="options">Options</h2>
      <table>
        <thead><tr><th><code>voiceCall</code> option</th><th>Default / notes</th></tr></thead>
        <tbody>
          <tr><td><code>room</code></td><td>Required. A room, or <code>(context) =&gt; room</code> for one per call.</td></tr>
          <tr><td><code>greeting</code></td><td>None. Sent to the model once, when the first caller joins.</td></tr>
          <tr><td><code>idleMs</code></td><td>120 000. End after this long with nobody connected.</td></tr>
          <tr><td><code>maxDurationMs</code></td><td>1 800 000. End after this long in any case.</td></tr>
          <tr><td><code>openDelayMs</code></td><td>0. Wait this long after the session connects before opening the room.</td></tr>
          <tr><td><code>transcript</code></td><td><code>true</code>. Save both sides to the conversation&apos;s store. Can&apos;t be off when <Link href="#thinking">the agent&apos;s own model thinks</Link>.</td></tr>
          <tr><td><code>realtime</code></td><td>Passed to <code>RealtimeAgent</code>: <code>adapter</code>, <code>voice</code>, <code>instructions</code>, <code>excludeTools</code> (added to the defaults), <code>onToolCall</code>, <code>host</code> (on by default, see <Link href="#host">below</Link>).</td></tr>
          <tr><td><code>announce</code></td><td>How a delegation update is put to the model. Return <code>null</code> to keep it silent.</td></tr>
          <tr><td><code>announceMesh</code></td><td>How a message from a mesh peer is put to the model, for an agent on the <Link href="/foundry/docs/multi-agent#mesh">hosted mesh</Link>. Default: <code>announceMeshMessage</code>.</td></tr>
          <tr><td><code>announceTerminal</code></td><td>How what people did on a <Link href="/foundry/docs/terminals#voice">terminal</Link> is put to the model.</td></tr>
          <tr><td><code>announceVault</code></td><td>How the end of a call that waited for the person&apos;s yes, or a secret they saved in the <Link href="/foundry/docs/vault">vault</Link>, is put to the model.</td></tr>
          <tr><td><code>offCall</code></td><td>Handles a delegation update, a mesh message, an answer on a terminal or news from the vault that arrives when no call is live. Default: save it to the conversation.</td></tr>
          <tr><td><code>events</code></td><td>None. Tell addressed events on the call: <code>accept</code> (required), <code>prepare</code>, <code>afterCall</code>, <code>resolveUncertain</code>, <code>transcript</code>, <code>respond</code> (default <code>true</code>). See <Link href="#events">Product events</Link>.</td></tr>
        </tbody>
      </table>
      <p>
        The run returns <code>{"{ endedBecause, durationMs, turns, updatesSpoken, eventsTold? }"}</code>, and
        the trace shows <code>foundry.voice.call.open</code>, <code>caller.joined</code>,{" "}
        <code>caller.left</code>, <code>tool</code>, <code>request.started</code> and{" "}
        <code>request.finished</code> (what GPT-Live hands over to{" "}
        <Link href="#thinking">the agent&apos;s own model</Link>), <code>updates.spoken</code> and{" "}
        <code>call.ended</code>, plus <code>foundry.voice.event.*</code> for each event:{" "}
        <code>queued</code>, <code>prepare.failed</code>, <code>suppressed</code>,{" "}
        <code>accepted</code>, <code>uncertain</code>, <code>redirected</code>,{" "}
        <code>retained</code> and <code>transcript.repaired</code>.
      </p>

      <h2 id="deploy">Deploying</h2>
      <ul>
        <li><code>webSocketRoom</code> listens on its own port, separate from Foundry&apos;s. On a host with one public port, such as a <Link href="/foundry/docs/kuiper">Kuiper</Link> unit, put the room behind your own proxy or use a LiveKit room, which connects outward.</li>
        <li>A call holds a run, and one of <code>execution.maxConcurrent</code>&apos;s slots, for as long as it lasts. Size the limit for calls plus the workers they start.</li>
        <li>Provider keys stay on the server. Browsers only get the room&apos;s one-time token.</li>
      </ul>
    </article>
  );
}
