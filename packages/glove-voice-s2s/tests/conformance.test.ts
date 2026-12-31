// Every provider adapter runs the same suite against a fake socket.
//
// This is what makes "swap the provider" a claim rather than a hope: the
// adapters share no code, so the only thing guaranteeing they behave alike is
// a test that treats them identically.

import { mock, test } from "node:test";
import assert from "node:assert/strict";
import EventEmitter from "eventemitter3";
import { runConformance, type ConformanceContext } from "../src/conformance";
import { GeminiLiveAdapter, geminiSchema, type WebSocketLike } from "../src/gemini-live";
import { OpenAIRealtimeSocketAdapter } from "../src/openai-realtime-socket";

/** A socket that records what was sent and lets a test push frames back. */
class FakeSocket extends EventEmitter implements WebSocketLike {
  readyState = 1;
  sent: unknown[] = [];
  private handlers = new Map<string, Array<(ev: any) => void>>();

  /** `acceptSetup`: answer Gemini's setup frame, as the server does. */
  constructor(private readonly acceptSetup = true) {
    super();
  }

  send(data: string | ArrayBufferLike) {
    const frame = typeof data === "string" ? JSON.parse(data) : data;
    this.sent.push(frame);
    if (this.acceptSetup && frame.setup) queueMicrotask(() => this.fire("message", { data: '{"setupComplete":{}}' }));
  }
  close() {
    this.fire("close", {});
  }
  addEventListener(type: string, fn: (ev: any) => void) {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
    // The adapter attaches "open" after construction, so fire it on the next
    // tick — mirroring a real socket, and catching adapters that assume the
    // handler was registered before the connection completed.
    if (type === "open") queueMicrotask(() => fn({}));
  }
  fire(type: string, ev: unknown) {
    for (const fn of this.handlers.get(type) ?? []) fn(ev);
  }
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

/**
 * Translate the suite's synthetic `__conformance` descriptors into Gemini's
 * real wire frames, so every case drives the adapter's actual mapping code.
 */
function toGeminiFrame(message: any): unknown {
  switch (message?.__conformance) {
    case "tool_call":
      return {
        toolCall: {
          functionCalls: [
            { id: message.callId, name: message.name, args: JSON.parse(message.arguments || "{}") },
          ],
        },
      };
    case "user_transcript":
      // Fragments: the words end when the server says so, or the model answers.
      return { serverContent: { inputTranscription: { text: message.text, finished: message.isFinal } } };
    case "audio":
      return {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: Buffer.from(Int16Array.from(message.samples as number[]).buffer).toString(
                    "base64",
                  ),
                },
              },
            ],
          },
        },
      };
    default:
      return message;
  }
}

function geminiContext(): ConformanceContext {
  const socket = new FakeSocket();
  const adapter = new GeminiLiveAdapter({
    getToken: () => "test-token",
    socketFactory: () => socket,
  });
  return {
    adapter,
    // BINARY frames, deliberately: the real Gemini endpoint delivers its JSON
    // as binary WebSocket frames, and an adapter that only parses strings
    // passes a string-based fake while dropping every live message.
    inbound: (message) =>
      socket.fire("message", {
        data: new TextEncoder().encode(JSON.stringify(toGeminiFrame(message))),
      }),
    outbound: () => socket.sent,
    settle: () => new Promise((r) => setTimeout(r, 5)),
  };
}

test("Gemini tool schemas are projected onto Gemini's Schema subset", async () => {
  const socket = new FakeSocket();
  const adapter = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => socket });
  await adapter.connect({
    tools: [
      {
        name: "send_message",
        description: "send",
        // Exactly what z.toJSONSchema() emits — $schema and
        // additionalProperties are each enough for Gemini to reject the
        // whole setup and close the socket.
        parameters: {
          $schema: "https://json-schema.org/draft/2020-12/schema",
          type: "object",
          properties: {
            recipient: { type: "string", description: "who" },
            mode: { const: "async" },
            note: { type: ["string", "null"] },
            tags: { type: "array", items: { type: "string", $comment: "x" } },
          },
          required: ["recipient"],
          additionalProperties: false,
        },
      },
    ],
  });

  const setup = (socket.sent[0] as { setup: any }).setup;
  const params = setup.tools[0].functionDeclarations[0].parameters;
  const serialized = JSON.stringify(params);
  for (const banned of ["$schema", "additionalProperties", "$comment"]) {
    assert.ok(!serialized.includes(banned), `${banned} survived — Gemini rejects the whole session`);
  }
  assert.equal(params.properties.recipient.description, "who", "real fields must survive");
  assert.deepEqual(params.required, ["recipient"]);
  assert.deepEqual(params.properties.mode.enum, ["async"], "const should become a single-value enum");
  assert.equal(params.properties.note.type, "string");
  assert.equal(params.properties.note.nullable, true, "[\"string\",\"null\"] is Gemini's nullable");
  assert.equal(params.properties.tags.items.type, "string");
});

test("Zod's nullable (anyOf with a null branch) becomes Gemini's nullable", () => {
  // Exactly what z.toJSONSchema() emits for z.string().nullable() and a
  // nullable union: a {type: "null"} branch Gemini's Schema has no type for.
  const schema = geminiSchema({
    type: "object",
    properties: {
      note: { anyOf: [{ type: "string", description: "free text" }, { type: "null" }] },
      either: { anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
      plain: { anyOf: [{ type: "string" }, { type: "number" }] },
    },
  }) as any;
  assert.deepEqual(schema.properties.note, { type: "string", description: "free text", nullable: true });
  assert.equal(schema.properties.either.nullable, true);
  assert.deepEqual(schema.properties.either.anyOf, [{ type: "string" }, { type: "number" }]);
  assert.equal("nullable" in schema.properties.plain, false);
  assert.ok(!JSON.stringify(schema).includes('"null"'), "no null type may reach Gemini");
});

test("a refused setup rejects connect() with the provider's reason", async () => {
  // What a wrong key, model or schema looks like: the socket opens all the
  // same, takes the setup, and closes.
  const socket = new FakeSocket(false);
  const adapter = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => socket });
  const events: string[] = [];
  for (const event of ["connected", "disconnected", "error"] as const) adapter.on(event, () => void events.push(event));
  const connection = adapter.connect();
  await tick();
  assert.equal(adapter.isConnected, false, "an open socket is not a session");

  const refused = assert.rejects(connection, /1007.*Unknown name "\$schema".*never started/s);
  socket.fire("close", { code: 1007, reason: 'Unknown name "$schema" at \'setup.tools[0]\'' });
  await refused;
  assert.equal(adapter.isConnected, false);
  assert.deepEqual(events, [], "the rejection says it; nothing was connected");
});

test("connect() waits for setupComplete, and nothing goes out before it", async () => {
  const socket = new FakeSocket(false);
  const adapter = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => socket });
  let ready = false;
  const connection = adapter.connect().then(() => { ready = true; });
  await tick();
  adapter.sendAudio(new Int16Array(160));
  adapter.injectText("Greet the caller.");
  adapter.interrupt();
  assert.equal(ready, false);
  assert.equal(socket.sent.length, 1, "only the setup may precede setupComplete");

  socket.fire("message", { data: new TextEncoder().encode('{"setupComplete":{}}') });
  await connection;
  assert.equal(adapter.isConnected, true);
  adapter.injectText("Greet the caller.");
  assert.equal(socket.sent.length, 2);
  await adapter.disconnect();
});

test("connect() gives up when Gemini never answers, and when it is cancelled", async () => {
  const silent = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => new FakeSocket(false), connectTimeoutMs: 10 });
  await assert.rejects(silent.connect(), /timed out/);
  assert.equal(silent.isConnected, false);

  const cancelled = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => new FakeSocket(false) });
  const connection = cancelled.connect();
  const rejected = assert.rejects(connection, /cancelled/);
  await tick();
  await cancelled.disconnect();
  await rejected;

  // Hung up while the token was still being fetched: no socket may open later.
  let give!: (token: string) => void;
  let opened = 0;
  const late = new GeminiLiveAdapter({
    getToken: () => new Promise<string>((resolve) => { give = resolve; }),
    socketFactory: () => { opened++; return new FakeSocket(); },
  });
  const never = assert.rejects(late.connect(), /cancelled/);
  await late.disconnect();
  give("t");
  await never;
  assert.equal(opened, 0);
});

test("an abnormal close surfaces the provider's reason instead of silence", async () => {
  const socket = new FakeSocket();
  const adapter = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => socket });
  const errors: string[] = [];
  adapter.on("error", (err) => void errors.push(err.message));
  await adapter.connect();

  socket.fire("close", { code: 1008, reason: "The session timed out" });
  assert.deepEqual(errors, ["Gemini Live closed (1008): The session timed out"], "must not look like a clean disconnect");
  assert.equal(adapter.isConnected, false);

  // A normal close is not an error.
  const clean = new FakeSocket();
  const adapter2 = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => clean });
  const errors2: string[] = [];
  adapter2.on("error", (err) => void errors2.push(err.message));
  await adapter2.connect();
  clean.fire("close", { code: 1000 });
  assert.deepEqual(errors2, []);
});

test("Gemini frames decode from every wire shape: ArrayBuffer, Blob, string", async () => {
  for (const encode of [
    (s: string) => new TextEncoder().encode(s).buffer,          // ArrayBuffer
    (s: string) => new Blob([s]),                                // Blob (browser default)
    (s: string) => s,                                            // string (some proxies)
  ]) {
    const socket = new FakeSocket();
    const adapter = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => socket });
    await adapter.connect();
    const transcripts: string[] = [];
    adapter.on("user_transcript", (text) => void transcripts.push(text));
    socket.fire("message", {
      data: encode(JSON.stringify({ serverContent: { inputTranscription: { text: "hello" } } })),
    });
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(transcripts, ["hello"], `frame shape ${encode("x").constructor.name} was dropped`);
  }
});

// ── OpenAI Realtime (WebSocket transport) harness ────────────────────────────

/** Same idea as toGeminiFrame: synthetic descriptors become the provider's
 *  real wire shapes, so the adapter's actual mapping code runs. */
function toOpenAIFrame(message: any): unknown {
  switch (message?.__conformance) {
    case "tool_call":
      return {
        type: "response.function_call_arguments.done",
        call_id: message.callId,
        name: message.name,
        arguments: message.arguments,
      };
    case "user_transcript":
      return message.isFinal
        ? { type: "conversation.item.input_audio_transcription.completed", transcript: message.text }
        : { type: "conversation.item.input_audio_transcription.delta", delta: message.text };
    case "audio":
      return {
        type: "response.output_audio.delta",
        delta: Buffer.from(Int16Array.from(message.samples as number[]).buffer).toString("base64"),
      };
    default:
      return message;
  }
}

function openaiSocketContext(): ConformanceContext {
  const socket = new FakeSocket();
  const adapter = new OpenAIRealtimeSocketAdapter({
    getToken: () => "test-token",
    socketFactory: () => socket,
  });
  return {
    adapter,
    inbound: (message) => socket.fire("message", { data: JSON.stringify(toOpenAIFrame(message)) }),
    outbound: () => socket.sent,
    settle: () => new Promise((r) => setTimeout(r, 5)),
  };
}

test("OpenAIRealtimeSocketAdapter passes the S2S conformance suite", async () => {
  const results = await runConformance(openaiSocketContext);
  const failed = results.filter((r) => !r.passed);
  assert.equal(failed.length, 0, `\n${failed.map((f) => f.error).join("\n\n")}`);
});

test("OpenAI socket session.update carries formats, instructions and tools on connect", async () => {
  const ctx = openaiSocketContext();
  await ctx.adapter.connect({
    instructions: "You are Nova.",
    voice: "marin",
    tools: [{ name: "lookup", description: "d", parameters: { type: "object", properties: {} } }],
  });
  await ctx.settle();

  const update = (ctx.outbound()[0] as any);
  assert.equal(update.type, "session.update");
  assert.equal(update.session.instructions, "You are Nova.");
  assert.equal(update.session.tools[0].name, "lookup");
  assert.equal(update.session.audio.input.format.rate, 24_000);
  assert.equal(update.session.audio.output.voice, "marin");
  assert.ok(update.session.audio.input.turn_detection, "turn detection missing from setup");
});

test("OpenAI socket audio is 24 kHz both ways and mic PCM frames as append events", async () => {
  const ctx = openaiSocketContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  assert.equal(ctx.adapter.inputFormat.sampleRate, 24_000);
  ctx.adapter.sendAudio(Int16Array.from([1, 2, 3, 4]));
  const frame = ctx.outbound().find((f: any) => f.type === "input_audio_buffer.append") as any;
  assert.ok(frame, "sendAudio never framed an input_audio_buffer.append");

  const formats: number[] = [];
  ctx.adapter.on("audio", (_pcm, fmt) => formats.push(fmt.sampleRate));
  ctx.inbound({ __conformance: "audio", samples: [1, 2] });
  await ctx.settle();
  assert.deepEqual(formats, [24_000]);
});

test("OpenAI socket: user speech over agent speech emits interrupted", async () => {
  const ctx = openaiSocketContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  const events: string[] = [];
  ctx.adapter.on("interrupted", () => events.push("interrupted"));
  ctx.adapter.on("agent_speech_stopped", () => events.push("stopped"));

  ctx.inbound({ __conformance: "audio", samples: [1, 2] }); // agent starts speaking
  ctx.inbound({ type: "input_audio_buffer.speech_started" }); // user talks over
  await ctx.settle();

  assert.deepEqual(events, ["interrupted", "stopped"], "host was never told to flush its queue");
});

test("OpenAI socket: barge-in truncates the item to what was actually heard", async () => {
  const ctx = openaiSocketContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  // One second of audio arrives in a burst — playback has barely started.
  ctx.inbound({
    type: "response.output_audio.delta",
    item_id: "itm_1",
    delta: Buffer.from(new Int16Array(24_000).buffer).toString("base64"),
  });
  ctx.inbound({ type: "input_audio_buffer.speech_started" });
  await ctx.settle();

  const trunc = ctx.outbound().find((f: any) => f.type === "conversation.item.truncate") as any;
  assert.ok(trunc, "no truncate frame — the model still believes the full reply was heard");
  assert.equal(trunc.item_id, "itm_1");
  assert.ok(
    trunc.audio_end_ms < 1000,
    `audio_end_ms was ${trunc.audio_end_ms} — should be the heard prefix, not the full second`,
  );
});

test("OpenAI socket: no truncate when playback plainly finished", async () => {
  const ctx = openaiSocketContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  // ~1ms of audio, then wait well past it before interrupting.
  ctx.inbound({
    type: "response.output_audio.delta",
    item_id: "itm_2",
    delta: Buffer.from(new Int16Array(24).buffer).toString("base64"),
  });
  await new Promise((r) => setTimeout(r, 20));
  ctx.adapter.interrupt();
  await ctx.settle();

  const trunc = ctx.outbound().find((f: any) => f.type === "conversation.item.truncate");
  assert.equal(trunc, undefined, "truncated an item the caller heard in full");
});

test("GeminiLiveAdapter passes the S2S conformance suite", async () => {
  const results = await runConformance(geminiContext);
  const failed = results.filter((r) => !r.passed);
  assert.equal(
    failed.length,
    0,
    `\n${failed.map((f) => f.error).join("\n\n")}`,
  );
  assert.ok(results.length >= 8, `only ${results.length} cases ran`);
});

test("Gemini setup frame carries model, instructions and function declarations", async () => {
  const ctx = geminiContext();
  await ctx.adapter.connect({
    instructions: "You are Nova.",
    voice: "Puck",
    tools: [{ name: "lookup", description: "d", parameters: { type: "object", properties: {} } }],
  });
  await ctx.settle();

  const setup = (ctx.outbound()[0] as any).setup;
  assert.ok(setup, "first frame must be `setup` — Gemini rejects anything else");
  assert.match(setup.model, /^models\//);
  assert.equal(setup.systemInstruction.parts[0].text, "You are Nova.");
  assert.equal(setup.tools[0].functionDeclarations[0].name, "lookup");
  assert.deepEqual(setup.generationConfig.responseModalities, ["AUDIO"]);
  // Without these the host has no transcript of the call at all.
  assert.ok(setup.inputAudioTranscription);
  assert.ok(setup.outputAudioTranscription);
});

test("Gemini audio in is tagged 16 kHz while output is declared 24 kHz", async () => {
  const ctx = geminiContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  ctx.adapter.sendAudio(Int16Array.from([1, 2, 3, 4]));
  const frame = ctx.outbound().find((f: any) => f.realtimeInput) as any;
  assert.equal(frame.realtimeInput.audio.mimeType, "audio/pcm;rate=16000");

  // The asymmetry is the trap: feed 24k in or play 16k out and it sounds wrong
  // in opposite directions.
  assert.equal(ctx.adapter.inputFormat.sampleRate, 16_000);
  const formats: number[] = [];
  ctx.adapter.on("audio", (_pcm, fmt) => formats.push(fmt.sampleRate));
  ctx.inbound({ __conformance: "audio", samples: [1, 2] });
  await ctx.settle();
  assert.deepEqual(formats, [24_000]);
});

test("Gemini runtime text uses realtimeInput while silent seed context stays incomplete clientContent", async () => {
  const ctx = geminiContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  ctx.adapter.injectText("brief me", { respond: true });
  ctx.adapter.injectText("silent context", { respond: false });

  const frames = ctx.outbound() as any[];
  assert.deepEqual(frames.find((frame) => frame.realtimeInput?.text)?.realtimeInput, { text: "brief me" });
  const silent = frames.find((frame) => frame.clientContent);
  assert.equal(silent.clientContent.turnComplete, false);
  assert.equal(silent.clientContent.turns[0].parts[0].text, "silent context");
});

test("Gemini marks system-role runtime text, which it cannot send as a system turn", async () => {
  const ctx = geminiContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  ctx.adapter.injectText("The 3pm meeting moved to 4pm.", { respond: true, role: "system" });
  ctx.adapter.injectText("caller words", { respond: true });

  const texts = (ctx.outbound() as any[]).filter((frame) => frame.realtimeInput?.text).map((frame) => frame.realtimeInput.text);
  assert.deepEqual(texts, ["[system] The 3pm meeting moved to 4pm.", "caller words"]);
});

test("base64 audio round-trips without corrupting samples", async () => {
  const ctx = geminiContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  const original = Int16Array.from([0, 1, -1, 32767, -32768, 1234]);
  ctx.adapter.sendAudio(original);
  const frame = ctx.outbound().find((f: any) => f.realtimeInput) as any;

  const got: Int16Array[] = [];
  ctx.adapter.on("audio", (pcm) => got.push(pcm));
  ctx.inbound({
    serverContent: { modelTurn: { parts: [{ inlineData: { data: frame.realtimeInput.audio.data } }] } },
  });
  await ctx.settle();

  assert.deepEqual(Array.from(got[0]), Array.from(original));
});

test("a real Gemini tool call maps to tool_call and the result carries the id", async () => {
  const ctx = geminiContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  const calls: any[] = [];
  ctx.adapter.on("tool_call", (c) => calls.push(c));
  ctx.inbound({
    toolCall: { functionCalls: [{ id: "fc-1", name: "lookup", args: { q: "kestrel" } }] },
  });
  await ctx.settle();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].callId, "fc-1");
  assert.deepEqual(JSON.parse(calls[0].arguments), { q: "kestrel" });

  ctx.adapter.sendToolResult("fc-1", { status: "success" });
  const resp = ctx.outbound().find((f: any) => f.toolResponse) as any;
  assert.equal(resp.toolResponse.functionResponses[0].id, "fc-1");
});

test("turnComplete closes the agent utterance exactly once", async () => {
  const ctx = geminiContext();
  await ctx.adapter.connect({});
  await ctx.settle();

  const done: string[] = [];
  ctx.adapter.on("agent_transcript_done", (t) => done.push(t));
  ctx.inbound({ serverContent: { outputTranscription: { text: "Hello " } } });
  ctx.inbound({ serverContent: { outputTranscription: { text: "there." } } });
  ctx.inbound({ serverContent: { turnComplete: true } });
  ctx.inbound({ serverContent: { turnComplete: true } });
  await ctx.settle();

  assert.deepEqual(done, ["Hello there."], "a repeated turnComplete must not duplicate the line");
});

// ── what the caller said ─────────────────────────────────────────────────────

function geminiCall() {
  const socket = new FakeSocket();
  const adapter = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => socket });
  const log: string[] = [];
  adapter.on("user_transcript", (text, isFinal) => log.push(`${isFinal ? "user" : "partial"}: ${text}`));
  adapter.on("agent_transcript_done", (text) => log.push(`agent: ${text}`));
  for (const event of ["agent_speech_started", "agent_speech_stopped", "interrupted"] as const) adapter.on(event, () => log.push(event));
  const says = (serverContent: unknown) => socket.fire("message", { data: JSON.stringify({ serverContent }) });
  const audio = () => says({ modelTurn: { parts: [{ inlineData: { data: Buffer.from(new Int16Array(4).buffer).toString("base64") } }] } });
  return { adapter, log, says, audio };
}

test("fragments of what the caller says make one final transcript, before its answer", async () => {
  const { adapter, log, says, audio } = geminiCall();
  await adapter.connect();
  says({ inputTranscription: { text: "What's the" } });
  says({ inputTranscription: { text: " weather in" } });
  audio();
  // Transcription is on its own schedule: the last word trails the answer.
  says({ inputTranscription: { text: " Paris?" } });
  says({ outputTranscription: { text: "Sunny." } });
  says({ turnComplete: true });
  assert.deepEqual(log, [
    "partial: What's the",
    "partial:  weather in",
    "agent_speech_started",
    "partial:  Paris?",
    "user: What's the weather in Paris?",
    "agent: Sunny.",
    "agent_speech_stopped",
  ]);
  await adapter.disconnect();
});

test("a question that is transcribed after its answer has begun still comes first", async () => {
  const { adapter, log, says } = geminiCall();
  await adapter.connect();
  for (const [question, answer] of [["Is it raining?", "No."], ["And tomorrow?", "Yes."]]) {
    says({ outputTranscription: { text: answer } });
    says({ inputTranscription: { text: question } });
    says({ turnComplete: true });
  }
  assert.deepEqual(log.filter((entry) => !entry.startsWith("partial")), ["user: Is it raining?", "agent: No.", "user: And tomorrow?", "agent: Yes."]);
  await adapter.disconnect();
});

test("words that cut an answer short come after it, and aren't cut short themselves", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const greets of [false, true]) {
      const { adapter, log, says } = geminiCall();
      await adapter.connect();
      if (greets) adapter.injectText("Greet the caller.");
      says({ outputTranscription: { text: "Welcome to" } });
      says({ inputTranscription: { text: "I need" } });
      says({ interrupted: true });
      says({ turnComplete: true });
      says({ inputTranscription: { text: " a doctor." } });
      mock.timers.tick(1_000);
      assert.deepEqual(log.filter((entry) => !entry.startsWith("partial")), ["agent: Welcome to", "interrupted", "user: I need a doctor."]);
      await adapter.disconnect();
    }
  } finally {
    mock.timers.reset();
  }
});

test("a caller whom the model does not answer is still transcribed, after a pause or at the end", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { adapter, log, says } = geminiCall();
    await adapter.connect();
    says({ inputTranscription: { text: "Never" } });
    mock.timers.tick(900);
    says({ inputTranscription: { text: " mind." } });
    mock.timers.tick(900);
    assert.equal(log.includes("user: Never mind."), false);
    mock.timers.tick(100);
    assert.equal(log.at(-1), "user: Never mind.");
    says({ inputTranscription: { text: "Bye." } });
    await adapter.disconnect();
    assert.equal(log.at(-1), "user: Bye.");
  } finally {
    mock.timers.reset();
  }
});

test("an agent that is interrupted is reported as silent, with what it had said", async () => {
  const { adapter, log, says, audio } = geminiCall();
  await adapter.connect();
  says({ outputTranscription: { text: "The first thing" } });
  audio();
  says({ interrupted: true });
  says({ turnComplete: true });
  assert.deepEqual(log, ["agent_speech_started", "agent: The first thing", "interrupted", "agent_speech_stopped"]);
  await adapter.disconnect();
});

test("Gemini waits for a tool's answer, on models that would talk on without it", async () => {
  const setupFor = async (model?: string) => {
    const socket = new FakeSocket();
    const adapter = new GeminiLiveAdapter({ getToken: () => "t", socketFactory: () => socket, ...(model ? { model } : {}) });
    await adapter.connect({ tools: [{ name: "lookup", description: "d", parameters: { type: "object", properties: {} } }] });
    return (socket.sent[0] as any).setup.tools[0].functionDeclarations[0].behavior;
  };
  assert.equal(await setupFor(), "BLOCKING");
  assert.equal(await setupFor("models/gemini-3.8-live"), "BLOCKING");
  // These always wait, and have no such setting.
  assert.equal(await setupFor("models/gemini-3.1-flash-live-preview"), undefined);
  assert.equal(await setupFor("models/gemini-2.5-flash-native-audio-preview-12-2025"), undefined);
});
