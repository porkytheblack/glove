import Link from "next/link";
import { BlogPostHeader } from "@/components/blog-post-header";
import { CodeBlock, CodeTabs } from "@/components/code-block";
import { DeferredTimeline } from "@/components/deferred-diagrams";
import { getPost, postMetadata } from "@/lib/blog";

const post = getPost("the-last-thing-an-agent-does")!;

export const metadata = postMetadata(post);

const tableWrapStyle: React.CSSProperties = { overflowX: "auto", WebkitOverflowScrolling: "touch", margin: "1.5rem 0" };

export default async function Post() {
  return (
    <div className="docs-content">
      <BlogPostHeader post={post} />

      <p className="blog-lede">
        Some things an agent does only make sense once it has stopped: hanging up a call, handing the conversation
        to a person, shutting itself down. A tool call cannot do them, because a tool call happens in the middle of
        the agent&apos;s work. Glove now has deferred tools: the agent decides during the turn, and the action
        happens after its reply.
      </p>

      <h2 id="never-last">A tool call is never the last thing</h2>

      <p>
        An agent is a loop. The model is asked what to do, it calls a tool, the result goes back to the model, and
        the model is asked again. It ends when the model answers without calling anything. Every tool call is
        followed by at least one more model request, because the model has to see what the tool did.
      </p>

      <p>
        That is the right design for almost every tool. It is the wrong one for a tool whose effect ends the
        conversation. Take a voice agent with an <code>end_call</code> tool. The caller says &quot;that&apos;s
        everything, thanks&quot;. The model calls <code>end_call</code>, the tool runs, and the line drops. The
        model is then asked for its reply, writes &quot;Glad I could help, goodbye!&quot;, and nobody is there to
        hear it.
      </p>

      <p>
        The agent wants to affect the world <em>after</em> it has finished speaking. The loop only lets it act{" "}
        <em>before</em>.
      </p>

      <h2 id="workarounds">Three workarounds, and what each gets wrong</h2>

      <p>Everyone who builds a voice agent meets this, and writes one of three things.</p>

      <CodeTabs
        tabs={[
          {
            label: "Wait and hope",
            filename: "end-call.ts",
            code: `agent.fold({
  name: "end_call",
  description: "End the call.",
  inputSchema: z.object({ reason: z.string() }),
  async do({ reason }) {
    // Long enough for the goodbye? Nobody knows how long the goodbye is.
    setTimeout(() => room.disconnect(reason), 4_000);
    return { status: "success", data: "Ending the call." };
  },
});`,
          },
          {
            label: "A magic phrase",
            filename: "call.ts",
            code: `// The prompt says: end your last message with [END_CALL].
const result = await agent.processRequest(heard);
const reply = result.messages[0].text ?? "";

await speak(reply.replace("[END_CALL]", ""));
if (reply.includes("[END_CALL]")) await room.disconnect("agent ended the call");`,
          },
          {
            label: "A flag",
            filename: "call.ts",
            code: `let hangUpAfterTurn = false;

agent.fold({
  name: "end_call",
  description: "End the call.",
  inputSchema: z.object({ reason: z.string() }),
  async do() {
    hangUpAfterTurn = true;
    return { status: "success", data: "The call will end." };
  },
});

const result = await agent.processRequest(heard);
await speak(result.messages[0].text ?? "");
if (hangUpAfterTurn) await room.disconnect("agent ended the call");`,
          },
        ]}
      />

      <ul>
        <li>
          <strong>Wait and hope</strong> guesses. Four seconds cuts off a long goodbye and leaves dead air after a
          short one. If the caller says &quot;oh, wait&quot; during the goodbye, the timer hangs up on them anyway.
        </li>
        <li>
          <strong>A magic phrase</strong> moves the action out of the tool system. There is no schema, no
          permission check and no record of it in the conversation, and one day the model says the phrase aloud.
        </li>
        <li>
          <strong>A flag</strong> is the closest. It is also a private protocol between one tool and one host. The
          model is told the call &quot;will end&quot; and never learns whether it did. An interruption has to
          remember to clear the flag. On a realtime model there is no <code>processRequest</code> to put the check
          after.
        </li>
      </ul>

      <p>
        All three are the same idea done by hand: <em>decide now, act later</em>. So that is what the tool system
        should offer.
      </p>

      <h2 id="deferred">Decide now, act after</h2>

      <CodeBlock
        filename="agent.ts"
        language="typescript"
        code={`agent.fold({
  name: "end_call",
  description: "End the call. Call it, then say goodbye: it runs after your reply.",
  inputSchema: z.object({ reason: z.string() }),
  deferred: true,
  async do({ reason }) {
    await room.disconnect(reason);
    return { status: "success", data: "The call ended." };
  },
});`}
      />

      <p>
        One field. A tool marked <code>deferred</code> is split in two. The <em>decision</em> happens when the
        model calls it, inside the loop, where a tool call belongs. The <em>action</em> happens when the turn is
        over.
      </p>

      <DeferredTimeline />

      <p>Four things make this more than a timer.</p>

      <ul>
        <li>
          <strong>It is checked when the model calls it.</strong> Permission is asked and the input is validated
          at call time. A refused or malformed call goes back to the model while it can still do something about
          it. Nothing is discovered to be wrong after the goodbye. (The speech-to-speech{" "}
          <code>RealtimeAgent</code> is the exception on permission: it runs tools without asking, so keep tools
          that need approval out of that call.)
        </li>
        <li>
          <strong>The model is told the truth.</strong> The call is answered with &quot;Queued: end_call runs once
          this turn ends, after your final reply. It has not run yet.&quot; The model knows to say goodbye, and
          knows not to say the call has already ended.
        </li>
        <li>
          <strong>It is cancelled if the reply does not land.</strong> If the turn is interrupted or fails, the
          queued call is dropped. A caller who talks over the goodbye is not hung up on.
        </li>
        <li>
          <strong>It is written down.</strong> What the call did, or that it was dropped, is saved to the
          conversation. The model reads it on the next turn. Your UI reads the same results as data. (
          <code>RealtimeAgent</code> keeps no history of its own: it tells the live model, and the record is
          yours to keep.)
        </li>
      </ul>

      <h2 id="ending-a-call">Ending a call</h2>

      <p>
        A speech-to-speech model hears the whole conversation: the words, the pause after them, the tone of
        &quot;okay, great&quot;. It is well placed to know a call is over, better than a silence timer. Give it the
        tool and it decides.
      </p>

      <CodeBlock
        filename="call.ts"
        language="typescript"
        code={`import { Glove } from "glove-core";
import { RealtimeAgent, s2sDrivenModel } from "glove-voice-s2s";
import { z } from "zod";

const agent = new Glove({ model: s2sDrivenModel({ provider: "openai" }), systemPrompt, store, displayManager, compaction_config })
  .fold(lookUpOrder)
  .fold({
    name: "end_call",
    description:
      "End the call. Call it when the caller has what they need, then say goodbye: it runs after you finish speaking.",
    inputSchema: z.object({ reason: z.string() }),
    deferred: true,
    async do({ reason }) {
      await rt.stop();
      await room.close(reason);
      return { status: "success", data: "The call ended." };
    },
  })
  .build();

const rt = new RealtimeAgent({ agent });
await rt.start();`}
      />

      <p>Here is the end of a call that goes to plan:</p>

      <CodeBlock
        filename="the call ends"
        language="text"
        code={`caller   That's everything, thanks.
model    calls end_call({ reason: "caller has what they need" })
glove    "Queued: end_call runs once this turn ends, after your final reply. It has not run yet…"
model    says "Glad I could help. Goodbye!"
         the speech finishes
glove    runs end_call: the session stops, the room closes`}
      />

      <p>And one that does not:</p>

      <CodeBlock
        filename="the caller interrupts"
        language="text"
        code={`model    calls end_call({ reason: "caller has what they need" })
glove    "Queued: end_call runs once this turn ends…"
model    says "Glad I could help. Good—"
caller   Oh, wait. Can you send that to my work email instead?
glove    drops end_call, and tells the model: "Did not run: the caller interrupted
         before the reply it was waiting for had finished."
model    says "Of course. What's the address?"`}
      />

      <p>
        Nobody wrote code for the second case. The cancellation comes from the rule that a deferred call belongs
        to its reply: no reply, no action. The model can call <code>end_call</code> again when the conversation
        is really over.
      </p>

      <p>
        In voice, &quot;after the reply&quot; has to mean after the reply has been <em>heard</em>. Speech takes
        longer to play than to generate, so the model is finished seconds before the caller stops hearing it.
        Each runtime waits in its own way. <code>GloveVoice</code>, the speech-to-text → model → text-to-speech
        pipeline, waits for audio playback to drain. <code>RealtimeSession</code> waits until no response is in
        flight and nothing is being spoken. <code>RealtimeAgent</code> waits for the speech that follows the
        acknowledgement to stop, and runs the tool anyway after five seconds if the model says nothing. You mark
        the tool and pick the runtime; the waiting is not yours to write.
      </p>

      <p>
        One caveat belongs to the transport. A provider reached over a server-side socket reports speech as
        finished when it has <em>sent</em> the audio, not when the caller has heard it. If what carries the audio
        to the caller buffers it (a phone bridge, a jitter buffer), wait for that buffer to drain inside the
        tool before closing the room. With WebRTC, and with <code>GloveVoice</code>, the runtime waits for real
        playback.
      </p>

      <h2 id="shutdown-sequences">Shutdown sequences</h2>

      <p>
        Ending well is usually several steps, and some belong before the goodbye and some after. A support agent
        handing a caller to a person has to write the handover note, tell the caller what is happening, transfer
        the call, and leave. Two of those need the model&apos;s attention. Two need it to have stopped.
      </p>

      <CodeBlock
        filename="handover.ts"
        language="typescript"
        code={`agent
  // Runs when called. The model reads the ticket number and can say it aloud.
  .fold({
    name: "write_handover_note",
    description: "Save a summary for the person taking over. Returns the ticket number.",
    inputSchema: z.object({ summary: z.string(), queue: z.enum(["billing", "technical"]) }),
    async do(note) {
      const ticket = await desk.createTicket(note);
      return { status: "success", data: \`Ticket \${ticket.id} is in the \${note.queue} queue.\` };
    },
  })
  // Runs after the reply: the caller hears who they are being passed to first.
  .fold({
    name: "transfer_call",
    description: "Transfer the caller to a queue. Call it, then tell the caller: it runs after your reply.",
    inputSchema: z.object({ queue: z.enum(["billing", "technical"]) }),
    deferred: true,
    async do({ queue }) {
      await phone.transfer(queue);
      return { status: "success", data: \`Transferred to \${queue}.\` };
    },
  })
  // Runs after the transfer: queued calls run in the order the model made them.
  .fold({
    name: "leave_call",
    description: "Leave the call once it has been transferred. Runs after your reply.",
    inputSchema: z.object({}),
    deferred: true,
    async do() {
      await rt.stop();
      return { status: "success", data: "Left the call." };
    },
  });`}
      />

      <p>
        The model calls all three in one turn and then speaks. The note is written at once, so the reply can
        include the ticket number. The transfer and the exit wait, and run in the order they were called. If the
        transfer fails, its error is recorded and <code>leave_call</code> still runs, because each queued call
        stands on its own. Put steps that must succeed together in one tool.
      </p>

      <p>
        The same shape fits anything the agent has to start and cannot be around for: a coding agent restarting
        the server that hosts it after applying an update, a kiosk assistant resetting itself for the next
        customer, a chat that signs the user out or sends them to another page. In each one the announcement
        needs the thing that the action takes away.
      </p>

      <h2 id="self-destruct">An agent that destroys itself</h2>

      <p>
        The extreme case is an agent that removes itself. One agent per job is a good pattern: a worker is
        created for a task, given a sandbox and credentials, and should leave nothing running when the task is
        done. The worker is the only one that knows it is done. So the worker has to pull the plug, and it cannot
        do that in the middle of reporting its result.
      </p>

      <CodeBlock
        filename="worker.ts"
        language="typescript"
        code={`const worker = new Glove({ model, store, systemPrompt, compaction_config })
  .fold(reconcileInvoices)
  .fold(fileReport)
  .fold({
    name: "self_destruct",
    description:
      "Shut this worker down for good. Call it last, when the job is finished, then give your final report. " +
      "It runs after your reply. Say you are shutting down, not that you have.",
    inputSchema: z.object({ reason: z.string() }),
    deferred: true,
    requiresPermission: true,        // asked when the model calls it, while it can still explain
    async do({ reason }) {
      await sandbox.destroy();       // the workspace, its files, its credentials
      await registry.retire(workerId, reason);
      process.exit(0);               // nothing after this line exists
    },
  })
  .build();

// Hold the shutdown until the final report has reached whoever asked for it.
worker.addDeferredToolGate?.(async (signal) => {
  await stream.flushed({ signal });
});`}
      />

      <p>We ran this against a scripted model to see the order for ourselves:</p>

      <CodeBlock
        filename="output"
        language="text"
        code={`1. report filed: 3 invoices reconciled
2. queued: self_destruct
3. reply: All three invoices are reconciled and the report is filed. Shutting down.
   (reply delivered)
4. destroying; the reply is already in the store`}
      />

      <p>Self-destruction makes every part of the design carry weight, so it is worth going through.</p>

      <ul>
        <li>
          <strong>The reply is saved before anything is destroyed.</strong> By the time a queued call runs, the
          final reply is in the store. Whoever reads the conversation later finds the report, even though the
          agent that wrote it is gone.
        </li>
        <li>
          <strong>The reply is delivered before anything is destroyed.</strong> That is the gate. The loop knows
          when the model has finished writing. Only the host knows when the text has reached the client, so the
          host tells it.
        </li>
        <li>
          <strong>Permission is asked at the right time.</strong> The person approves when the model asks, while
          the agent is still there to say why. The tool then runs without asking again. If approval takes a day
          and the process restarts in between, the queued call is rebuilt from the conversation when the turn is
          resumed.
        </li>
        <li>
          <strong>There is a way to stop it.</strong> Aborting the turn before the reply lands drops the call.
          The window to say &quot;no, wait&quot; is exactly as long as the reply.
        </li>
        <li>
          <strong>The agent cannot report on its own death.</strong> The reply is written before the tool runs,
          so it can say &quot;shutting down&quot; and cannot truthfully say &quot;I have shut down&quot;. The
          acknowledgement tells the model the tool has not run yet, and the tool&apos;s description should say
          the same.
        </li>
      </ul>

      <p>
        What happens afterwards depends on what was destroyed. If the agent only removes its workspace, or
        archives its own record in a registry, the process is still there: the turn ends normally, and the
        conversation gets its note that <code>self_destruct</code> ran. If the tool exits the process it is
        running in, as above, nothing after that line happens. The note is not written, <code>turn_end</code> is
        not emitted, and <code>processRequest</code> never resolves. That is fine when the process <em>is</em>{" "}
        the agent. It means the tool must finish everything that matters before the last line, and nothing
        should be waiting on the turn.
      </p>

      <h2 id="after">What &quot;after&quot; means</h2>

      <p>
        Working through these cases, &quot;after the agent has finished&quot; turned out to be three different
        moments. Deferred tools are explicit about each.
      </p>

      <div style={tableWrapStyle}>
        <table style={{ minWidth: 560 }}>
          <thead>
            <tr>
              <th>After…</th>
              <th>Who knows</th>
              <th>How</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>the model has stopped</td>
              <td>The loop</td>
              <td>The default. Queued calls run once the model answers without calling a tool.</td>
            </tr>
            <tr>
              <td>the reply has been delivered</td>
              <td>The host</td>
              <td>
                A gate: <code>agent.addDeferredToolGate(gate)</code>. The voice runtimes do this themselves.
              </td>
            </tr>
            <tr>
              <td>the outcome is known</td>
              <td>The conversation</td>
              <td>
                The results are saved as a message. The next turn&apos;s model reads it, and your code reads{" "}
                <code>deferred_tool_results</code>.
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <p>
        The third is easy to overlook. An agent that hands off and is later brought back into the conversation
        needs to know whether the handoff happened. A flag in host code cannot tell it. A message in the history
        does.
      </p>

      <h2 id="not-to-defer">What not to defer</h2>

      <p>
        A deferred call returns only its acknowledgement during the turn, so the model learns nothing from it
        until the next one. That rules out any tool whose result the reply depends on: lookups, searches,
        calculations. Deferring <code>look_up_order</code> gives a model that says it will look up the order and
        then stops.
      </p>

      <p>
        It is also the wrong tool for work that is merely slow. A report that takes ten minutes should not hold
        the turn open after the reply. That is what the <Link href="/docs/inbox">inbox</Link> is for: the tool
        returns at once and the result arrives later. Deferral is for a short action that has to come last.
      </p>

      <p>The test is one question: would running this now cut off, or contradict, the reply that announces it?</p>

      <h2 id="after-is-not-later">After is not later</h2>

      <p>
        &quot;After the reply&quot; is a moment in the same turn, a second or two away. &quot;Tomorrow at
        nine&quot;, &quot;in thirty days&quot; and &quot;every Monday&quot; are a different kind of request, and
        deferral is the wrong answer to them.
      </p>

      <p>
        The reason is where the queue lives. A deferred call is held in memory, by the process running the turn,
        until that turn ends. There is no durable job record. If the process stops between the reply and the
        call, the call is gone, and nothing runs it after a restart. That is the right trade for hanging up: a process that died took the call
        with it. It is the wrong trade for a refund check a customer was promised next week.
      </p>

      <p>
        Work that has to happen at a time belongs in a scheduler, and the way to give it to an agent is a tool
        that adds to the scheduler. That tool is an ordinary one. It runs when the model calls it, the job is
        stored before the tool returns, and the result is something the reply can use: &quot;I&apos;ve booked
        that for nine tomorrow&quot; is a true sentence by the time it is said.
      </p>

      <p>
        Foundry makes this a tool you do not write. Every Foundry agent has{" "}
        <code>glove_foundry_schedule</code>, which stores an activation and starts a new run of the agent when it
        is due, once or on a repeat. The activation is written to your data adapter before it is armed, so with
        an adapter that persists it is still there after a restart, and one that came due while the runtime was
        down fires when it starts again. The agent can list,
        change, pause and cancel its own schedules with <code>glove_foundry_schedules</code>, and{" "}
        <code>glove_foundry_sleep</code> covers &quot;wait, then carry on in this conversation&quot;.
      </p>

      <p>
        The two fit in one turn. A support agent that promises a follow-up and then ends the call makes two tool
        calls, and they are different on purpose:
      </p>

      <CodeBlock
        filename="one turn, two kinds of later"
        language="typescript"
        code={`// Runs now. Stored by Foundry, survives a restart, starts a new run tomorrow.
glove_foundry_schedule({
  timing: { kind: "at", at: "2026-12-10T09:00:00Z" },
  message: "Check whether the refund on order 4417 has cleared and send Amina the result.",
});

// Deferred. Held in memory for this turn, runs once the goodbye has been heard.
end_call({ reason: "follow-up booked" });`}
      />

      <div style={tableWrapStyle}>
        <table style={{ minWidth: 620 }}>
          <thead>
            <tr>
              <th></th>
              <th>Deferred tool</th>
              <th>Scheduled work</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>When</td>
              <td>The end of this turn</td>
              <td>A time: in an hour, on Friday, every morning</td>
            </tr>
            <tr>
              <td>Where it waits</td>
              <td>In memory, in the process running the turn</td>
              <td>In your data store</td>
            </tr>
            <tr>
              <td>If the process stops first</td>
              <td>The call is lost</td>
              <td>It runs when the runtime is back</td>
            </tr>
            <tr>
              <td>What runs</td>
              <td>The tool&apos;s <code>do</code>, with the input the model gave</td>
              <td>A new run of the agent, with a message to act on</td>
            </tr>
            <tr>
              <td>Can be changed or cancelled</td>
              <td>Only by aborting the turn</td>
              <td>Yes, by the agent or by you</td>
            </tr>
          </tbody>
        </table>
      </div>

      <p>
        Outside Foundry the shape is the same with your own queue: a plain tool that inserts the job and returns
        its id. Either way the rule is short. If losing the action in a crash would be a broken promise, schedule
        it. If the action only matters while this process and this conversation are alive, defer it. Deferral is
        deliberately the small one: no storage, no clock, nothing to run it again after a crash, one flag on a
        tool.
      </p>

      <p>
        The self-destructing worker shows the line clearly. &quot;Shut down now that the job is done&quot; is
        deferred. &quot;Delete this workspace in thirty days unless someone objects&quot; is a schedule, and the
        run it starts can call <code>self_destruct</code> when the day comes.
      </p>

      <h2 id="where">Where it runs</h2>

      <p>
        <code>deferred</code> is a field on tools in <code>glove-core</code>, and on <code>defineTool</code> and{" "}
        <code>ToolConfig</code> in <code>glove-react</code>. The text loop, <code>GloveVoice</code> in{" "}
        <code>glove-voice</code>, <code>RealtimeSession</code> in <code>glove-realtime</code> and{" "}
        <code>RealtimeAgent</code> in <code>glove-voice-s2s</code> all honour it, so the same tool definition ends
        a text chat, a pipeline call and a speech-to-speech call. The rules for each runtime, the events, and
        the cases where a queued call does not run are in the{" "}
        <Link href="/docs/deferred-tools">Deferred Tools</Link> guide.
      </p>
    </div>
  );
}
