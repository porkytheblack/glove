import Link from "next/link";
import { CodeBlock, CodeTabs } from "@/components/code-block";
import { DeferredTimeline } from "@/components/deferred-diagrams";
import { docsMetadata } from "@/lib/docs-nav";

export const metadata = docsMetadata("/docs/deferred-tools");

const tableWrapStyle: React.CSSProperties = { overflowX: "auto", WebkitOverflowScrolling: "touch", margin: "1.5rem 0" };

function Table({ headers, rows, code = true }: { headers: string[]; rows: string[][]; code?: boolean }) {
  return (
    <div style={tableWrapStyle}>
      <table style={{ minWidth: 560 }}>
        <thead>
          <tr>
            {headers.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([first, ...rest]) => (
            <tr key={first}>
              <td>{code ? <code>{first}</code> : first}</td>
              {rest.map((cell, index) => (
                <td key={index}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DeferredToolsPage() {
  return (
    <div className="docs-content">
      <h1>Deferred Tools</h1>

      <p>
        A tool normally runs the moment the model calls it. Some actions must not: ending a call, handing the
        conversation to a person, signing the user out, shutting the agent down. If the model calls{" "}
        <code>end_call</code> and it runs straight away, the line drops before the agent has said goodbye.
      </p>

      <p>
        Mark the tool <code>deferred: true</code> and Glove holds the call until the turn is over. The model is
        told the call is queued, finishes its reply, and the tool runs after that reply. It works the same way in
        the text loop, in <code>GloveVoice</code>, and in both realtime runtimes.
      </p>

      <DeferredTimeline />

      {/* ------------------------------------------------------------------ */}
      <h2 id="quick-start">Mark a tool deferred</h2>

      <p>
        One field. Everything else about the tool (its schema, its permission, its <code>do</code>) stays as it
        was.
      </p>

      <CodeTabs
        tabs={[
          {
            label: "glove-core",
            filename: "agent.ts",
            code: `import { Glove } from "glove-core";
import { z } from "zod";

const agent = new Glove({ model, store, systemPrompt, compaction_config })
  .fold({
    name: "end_call",
    description:
      "End the call. Call it when the caller has what they need, then say goodbye: it runs after your reply.",
    inputSchema: z.object({ reason: z.string() }),
    deferred: true,
    async do({ reason }) {
      await room.disconnect(reason);
      return { status: "success", data: "The call ended." };
    },
  })
  .build();`,
          },
          {
            label: "glove-react",
            filename: "tools.tsx",
            language: "tsx",
            code: `import { defineTool } from "glove-react";
import { z } from "zod";

export const signOut = defineTool({
  name: "sign_out",
  description: "Sign the user out. Call it, then confirm in one sentence: it runs after your reply.",
  inputSchema: z.object({}),
  deferred: true,
  async do() {
    await auth.signOut();
    return { status: "success", data: "Signed out." };
  },
});`,
          },
          {
            label: "ToolConfig",
            filename: "tools.ts",
            code: `import type { ToolConfig } from "glove-react";
import { z } from "zod";

export const handOff: ToolConfig<{ queue: string }> = {
  name: "hand_off",
  description: "Pass the conversation to a person. Call it, then tell the user who will pick it up.",
  inputSchema: z.object({ queue: z.string() }),
  deferred: true,
  async do({ queue }) {
    const ticket = await desk.assign(queue);
    return { status: "success", data: \`Assigned to \${queue} as \${ticket.id}.\` };
  },
};`,
          },
        ]}
      />

      <p>
        Say in the description that the tool runs after the reply. The model reads the description when it decides
        what to do, and a model that expects <code>end_call</code> to act at once will skip the goodbye.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="what-happens">What happens in the turn</h2>

      <h3 id="at-call-time">When the model calls it</h3>

      <p>
        The call is treated like any other up to the point of running. Its permission is checked, so a tool with{" "}
        <code>requiresPermission</code> still asks, once. Its input is validated, so a bad call is refused and the
        model can correct it. A call that passes both is put in a queue and answered with an acknowledgement:
      </p>

      <p>
        One runtime differs on permission. <code>RealtimeAgent</code> (<code>glove-voice-s2s</code>) runs tools
        directly and does not check <code>requiresPermission</code> for any tool, deferred or not. Keep tools
        that need approval out of that call with <code>excludeTools</code>, or use{" "}
        <code>RealtimeSession</code>, which does check.
      </p>

      <CodeBlock
        filename="what the model reads"
        language="text"
        code={`Queued: end_call runs once this turn ends, after your final reply. It has not run yet, and you do not need to call it again.`}
      />

      <p>
        That is a normal tool result, so the loop carries on: the model can call other tools, and then it writes
        its reply. On the <code>ToolResult</code> the acknowledgement carries <code>deferred: true</code>, which is
        how a UI tells it from a result.
      </p>

      <h3 id="at-turn-end">When the turn ends</h3>

      <p>
        After the final reply, queued calls run in the order the model made them. Permission is not asked again.
        They run before <code>turn_end</code> is emitted and before <code>processRequest</code> resolves, so a host
        awaiting the turn knows the action has happened. A queued call that throws or returns an error does not
        fail the turn: the reply was already given.
      </p>

      <h3 id="the-next-turn">What the next turn sees</h3>

      <p>
        What each call did is saved to the conversation as one message, so the model knows on the next turn
        whether the action happened. Your UI reads the same results from{" "}
        <code>message.deferred_tool_results</code>.
      </p>

      <CodeTabs
        tabs={[
          {
            label: "For the model",
            filename: "message.text",
            language: "xml",
            code: `<deferred_tool_results note="Tool calls queued during the turn above. Each one ran, or was dropped, when that turn ended.">
<deferred_tool_result tool="hand_off" call_id="call_7" status="success">
Assigned to billing as T-4182.
</deferred_tool_result>
</deferred_tool_results>`,
          },
          {
            label: "For your code",
            filename: "history.ts",
            code: `import { isDeferredToolResultsMessage } from "glove-core/core";

for (const message of await store.getMessages()) {
  if (!isDeferredToolResultsMessage(message)) continue;
  // The same ToolResult shape a tool call gets: tool_name, call_id, call_uid, result, duration_ms.
  // call_uid is the uid of the call the model made; the tool was handed the same one.
  for (const result of message.deferred_tool_results ?? []) {
    console.log(result.tool_name, result.result.status, result.result.data);
  }
}`,
          },
        ]}
      />

      <p>
        The message is marked <code>framework_context: &quot;deferred_tools&quot;</code>. It is sent to the model
        as user-role text because providers have no role for it, and it does not count as something the person
        said. <code>isDeferredToolResultsMessage</code> recognises it even with a store that drops the field.{" "}
        <code>useGlove</code> hides it from the timeline and shows each result on the tool call it belongs to.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="not-run">When a queued call does not run</h2>

      <p>
        A deferred call is a promise to act after the reply. If the reply never finishes, the promise is
        withdrawn, and the conversation says so.
      </p>

      <Table
        code={false}
        headers={["What happened", "The queued calls", "What is recorded"]}
        rows={[
          [
            "The turn finished",
            "Run, in call order",
            "Each call's own result",
          ],
          [
            "The turn was aborted (the signal fired, a caller spoke over the reply)",
            "Dropped",
            "aborted: did not run, the turn was aborted",
          ],
          [
            "The turn failed (the model or a tool threw)",
            "Dropped",
            "aborted: did not run, the turn failed",
          ],
          [
            "The reply was not delivered (GloveVoice: speech synthesis failed; RealtimeSession: the response failed)",
            "Dropped",
            "aborted: did not run",
          ],
          [
            "The tool was replaced (replaceTools) after the call was queued",
            "Not run: the check it passed was for the old tool",
            "error: the tool was replaced after this call was queued",
          ],
          [
            "An abort arrived while a queued call was running",
            "That call sees the signal; the ones behind it are dropped",
            "The running call's result, aborted for the rest",
          ],
          [
            "The turn was suspended at a deferred permission",
            "Kept for resumeToolCalls, in a new process too",
            "Nothing yet",
          ],
          [
            "A suspended turn was never resumed and a new request arrived",
            "Dropped",
            "aborted: did not run, the turn was never resumed",
          ],
        ]}
      />

      <p>
        The abort rule is the one that matters most in practice. A caller who interrupts the goodbye with
        &quot;wait, one more thing&quot; is not hung up on: the interruption aborts the turn, <code>end_call</code>{" "}
        is dropped, and the model reads on the next turn that it did not run. It can call it again when the
        conversation is really over.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="reply-delivered">Wait for the reply to be delivered</h2>

      <p>
        &quot;After the reply&quot; has two meanings. The model has finished writing it, and the person has
        received it. In a chat that streams text they are nearly the same moment. In voice they can be seconds
        apart, because speech takes longer to play than to generate.
      </p>

      <p>
        A <strong>deferred tool gate</strong> holds queued calls until your host says the reply has landed. Gates
        run once per turn, after the final reply, and only when something is queued.
      </p>

      <CodeBlock
        filename="server.ts"
        language="typescript"
        code={`// Hold queued calls until the streamed reply has reached the client.
const removeGate = agent.addDeferredToolGate?.(async (signal) => {
  await stream.flushed({ signal });   // your transport's "everything sent" promise
});

await agent.processRequest(message, signal);
removeGate?.();`}
      />

      <ul>
        <li>
          The gate gets the turn&apos;s abort signal. If the turn is aborted while a gate is waiting, the queued
          calls are dropped and the turn still returns its reply.
        </li>
        <li>
          A gate does not have to watch the signal. When the turn is aborted, Glove stops waiting for the gate.
        </li>
        <li>
          A gate that never resolves holds the turn open until it is aborted. If your transport can lose the
          client without telling you, race the gate with a timeout.
        </li>
        <li>
          A gate that throws for any other reason drops the queued calls and fails the turn with that error.
        </li>
        <li>
          <code>GloveVoice</code> registers its own gate, so you do not write one for the voice pipeline.
        </li>
      </ul>

      {/* ------------------------------------------------------------------ */}
      <h2 id="voice">Voice and realtime</h2>

      <p>
        Every voice runtime honours <code>deferred</code>. They differ in what &quot;the reply has finished&quot;
        means, because each one learns about speech in a different way.
      </p>

      <Table
        code={false}
        headers={["Runtime", "The queued call runs", "It is dropped when", "The record"]}
        rows={[
          [
            "GloveVoice (glove-voice)",
            "After the reply's speech has finished playing",
            "The user barges in, or the pipeline stops",
            "Saved to the store by the agent loop",
          ],
          [
            "RealtimeSession (glove-realtime)",
            "When the model's reply to the acknowledgement is over: no response in flight, nothing being spoken, no other tool running",
            "The person speaks over the reply, or the session is stopped",
            "Saved to the store, and given to the live model silently",
          ],
          [
            "RealtimeAgent (glove-voice-s2s)",
            "When the speech that follows the acknowledgement stops. If the model says nothing, after deferredToolReplyMs (5 seconds)",
            "The caller interrupts, or the agent is stopped",
            "Given to the live model silently. RealtimeAgent writes nothing to the store",
          ],
        ]}
      />

      <CodeTabs
        tabs={[
          {
            label: "Pipeline",
            filename: "voice.ts",
            code: `import { GloveVoice } from "glove-voice";

// The agent folded end_call with deferred: true. Nothing else to wire:
// GloveVoice holds the call until the goodbye has played. If end_call calls
// voice.stop(), also mark it unAbortable: stopping ends the turn it runs in.
const voice = new GloveVoice(agent, { stt, createTTS, turnMode: "vad" });
await voice.start();`,
          },
          {
            label: "RealtimeSession",
            filename: "call.ts",
            code: `import { RealtimeSession } from "glove-realtime";

const agent = new Glove({ model: realtimeModel({ provider: "openai" }), store, displayManager, systemPrompt, compaction_config })
  .fold({
    name: "end_call",
    description: "End the call. Call it, then say goodbye: it runs after you finish speaking.",
    inputSchema: z.object({ reason: z.string() }),
    deferred: true,
    async do({ reason }) {
      await session.stop();            // the tool may stop its own session
      await phone.hangUp(reason);
      return { status: "success", data: "The call ended." };
    },
  })
  .build();

const session = new RealtimeSession({ agent });
await session.start();`,
          },
          {
            label: "RealtimeAgent",
            filename: "call.ts",
            code: `import { RealtimeAgent, createS2SAdapter } from "glove-voice-s2s";

const rt = new RealtimeAgent({
  agent,                        // folded end_call with deferred: true
  adapter: createS2SAdapter({ provider: "openai" }),
  deferredToolReplyMs: 5_000,   // run anyway if the model stays silent this long
});
await rt.start();`,
          },
        ]}
      />

      <div className="docs-note">
        <span className="docs-note-icon" aria-hidden="true">◆</span>
        <p>
          A realtime provider on a server-side socket finishes <em>sending</em> audio before the caller finishes{" "}
          <em>hearing</em> it. If your transport buffers audio (a phone bridge, a jitter buffer), wait for that
          buffer to drain inside <code>do</code> before you hang up. With WebRTC, and with <code>GloveVoice</code>,
          the runtime already waits for real playback.
        </p>
      </div>

      <p>
        A deferred tool may stop the session it is running in. <code>RealtimeSession.stop()</code> and{" "}
        <code>RealtimeAgent.stop()</code> drop calls that are still queued, but they do not abort the one that
        called them.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="events">Events</h2>

      <p>
        Each call still has exactly one result, so a tool timeline needs no special case. Key it on{" "}
        <code>uid</code>, Glove&apos;s own id for the call: it is the same on all three events and on the result
        (<code>call_uid</code>), while the provider&apos;s <code>id</code> can repeat from turn to turn. See{" "}
        <Link href="/docs/core#tool-call-identity">Tool call identity</Link>.
      </p>

      <Table
        headers={["Event", "When", "Data"]}
        rows={[
          ["tool_use_deferred", "The call passed its checks and was queued", "{ id?, uid?, name, input }"],
          ["tool_use_start", "The queued call starts to run, at turn end", "{ id?, uid?, name, input, waited_ms }"],
          ["tool_use_result", "It finished, or was dropped (status aborted, with no start before it)", "{ tool_name, call_id?, call_uid?, result, id?, uid?, name?, duration_ms? }"],
        ]}
      />

      <CodeBlock
        filename="subscriber.ts"
        language="typescript"
        code={`agent.addSubscriber({
  async record(type, data) {
    // uid is Glove's id for the call (call_uid on the stored result); the provider's id can repeat.
    if (type === "tool_use_deferred") ui.mark(data.uid, "queued");
    if (type === "tool_use_start") ui.mark(data.uid, "running");
    if (type === "tool_use_result") ui.mark(data.uid, data.result.status);
  },
});`}
      />

      {/* ------------------------------------------------------------------ */}
      <h2 id="patterns">What to defer</h2>

      <p>
        Defer a tool when running it would cut off, or contradict, the reply that announces it. The post{" "}
        <Link href="/blog/the-last-thing-an-agent-does">The last thing an agent does</Link> works through each of
        these.
      </p>

      <Table
        code={false}
        headers={["Action", "Why it waits", "What do() does"]}
        rows={[
          ["End a call", "The goodbye has to be heard", "Close the room, hang up the line"],
          ["Hand off to a person", "The user should be told who is taking over", "Assign the ticket, mute the agent"],
          ["Sign out, close the session", "The confirmation needs a session to arrive on", "Revoke the token, clear the client"],
          ["Shut down, restart, self-destruct", "Nothing can be said afterwards", "Archive the instance, destroy the sandbox, exit the process"],
          ["Switch persona or mode", "The current reply belongs to the current mode", "Swap the prompt or tools for the next turn"],
        ]}
      />

      <p>
        Do not defer a tool whose result the model needs in order to answer. A deferred call returns only the
        acknowledgement during the turn, so <code>lookup_order</code> would tell the model nothing. Deferral is for
        effects, not for information.
      </p>

      <h3 id="not-a-scheduler">Not a scheduler</h3>

      <p>
        Deferral means the end of this turn, not a time. The queue is held in memory by the process running the
        turn, with no durable job record, so a process that stops between the reply and the call loses it and
        nothing runs it after a restart. (Within the turn a queued call that throws is still retried like any
        other tool, up to <code>maxRetries</code>.) That suits an action that only matters while the conversation is live,
        like hanging up.
      </p>

      <p>
        For &quot;tomorrow at nine&quot;, &quot;in thirty days&quot; or anything that must survive a restart, give
        the agent an ordinary tool that adds to a scheduler. It runs when the model calls it, the job is stored
        before it returns, and the reply can confirm it. A Foundry agent already has one:{" "}
        <code>glove_foundry_schedule</code> stores an activation and starts a new run when it is due, and{" "}
        <code>glove_foundry_sleep</code> continues the same conversation later. See{" "}
        <Link href="/foundry/docs/automation#schedules">Schedules</Link> in the Foundry docs. The two combine in one
        turn: schedule the follow-up, then call the deferred <code>end_call</code>.
      </p>

      {/* ------------------------------------------------------------------ */}
      <h2 id="reference">Reference</h2>

      <Table
        headers={["API", "Where", "What it is"]}
        rows={[
          ["deferred?: boolean", "fold, defineTool, ToolConfig, Tool", "Run this tool when the turn ends instead of when the model calls it."],
          ["addDeferredToolGate?(gate)", "IGloveRunnable", "Hold queued calls until gate(signal) resolves. Returns a function that removes the gate."],
          ["ToolResult.deferred", "glove-core", "True on the acknowledgement a deferred call is answered with."],
          ["Message.deferred_tool_results", "glove-core", "The results of the turn's deferred calls, on the message that reports them."],
          ["isDeferredToolResultsMessage(message)", "glove-core/core", "True for that message, with any store."],
          ["deferredToolResultsMessage(results)", "glove-core/core", "Build that message. For a runtime that runs tools itself."],
          ["deferredToolAcknowledgement(name)", "glove-core/core", "The text a queued call is answered with."],
          ["Executor.executeToolStack(…, deferral?)", "glove-core/core", "{ queue } collects deferred calls instead of running them; { settling: true } runs collected calls without asking permission again. Without it a deferred tool runs at once."],
          ["deferredToolReplyMs", "RealtimeAgent config", "How long to wait for the model's reply to start before running the call anyway. Default 5000."],
        ]}
      />

      <div className="docs-note">
        <span className="docs-note-icon" aria-hidden="true">◆</span>
        <p>
          Not the same as a <Link href="/docs/core#deferred-permissions">deferred permission</Link>, which
          suspends a turn until a person approves a call. A deferred tool delays the <em>run</em>; a deferred
          permission delays the <em>decision</em>. They compose: a turn suspended for approval keeps its queued
          calls and runs them when it is resumed.
        </p>
      </div>
    </div>
  );
}
